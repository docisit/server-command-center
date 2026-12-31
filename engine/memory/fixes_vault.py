import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from db import get_conn

ENGINE_ROOT = Path(os.environ.get("SCC_ENGINE_DIR") or Path(__file__).resolve().parent.parent)
JSON_EXPORT_PATH = ENGINE_ROOT / "memory" / "known_fixes.json"


def compute_fingerprint(action: str, payload: dict) -> str:
    canonical = json.dumps({"action": action, "payload": payload}, sort_keys=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]


def lookup_fix(action: str, payload: dict, host_name: str | None = None) -> dict:
    fp = compute_fingerprint(action, payload)
    conn = get_conn()
    row = conn.execute(
        """
        SELECT id, fingerprint, symptom, status, confidence, failure_reason, verified_at, applied_at
        FROM fixes
        WHERE fingerprint = ?
        ORDER BY confidence DESC, id DESC
        LIMIT 1
        """,
        (fp,),
    ).fetchone()
    attempts = conn.execute(
        "SELECT COUNT(*) AS cnt FROM fixes WHERE fingerprint = ? AND status = 'sandbox_failed'",
        (fp,),
    ).fetchone()["cnt"]
    conn.close()
    return {
        "fingerprint": fp,
        "found": row is not None,
        "record": dict(row) if row else None,
        "failed_attempts": attempts,
    }


def record_sandbox_attempt(
    action: str,
    payload: dict,
    summary: str,
    passed: bool,
    attempt: int = 1,
    failure_reason: str = "",
) -> dict:
    fp = compute_fingerprint(action, payload)
    conn = get_conn()
    now = datetime.now(timezone.utc).isoformat()
    status = "sandbox_passed" if passed else "sandbox_failed"
    conf = 1 if passed else -1
    cur = conn.execute(
        """
        INSERT INTO fixes (fingerprint, symptom, proposal_json, status, confidence, failure_reason, file_type, verified_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            fp,
            summary.strip(),
            json.dumps({"action": action, "payload": payload, "attempt": attempt}),
            status,
            conf,
            failure_reason.strip() if not passed else None,
            action,
            now if passed else None,
        ),
    )
    conn.commit()
    fix_id = cur.lastrowid
    conn.close()
    return {
        "id": fix_id,
        "fingerprint": fp,
        "status": status,
        "attempt": attempt,
        "can_retry": (not passed) and attempt < 3,
    }


def record_operator_decision(
    action: str,
    payload: dict,
    summary: str,
    decision: str,
    note: str = "",
    sandbox_verified: bool = False,
) -> dict:
    """
    decision:
      - approve_high: verified reusable pattern (+2 confidence, status='verified')
      - approve_low:  one-off edge case (+0 confidence, status='applied_once')
      - deny_low:     wrong approach, retryable (-1 confidence, status='retry_requested')
      - deny_high:    dangerous/false positive (-100 confidence, status='blocked')
    """
    fp = compute_fingerprint(action, payload)
    conn = get_conn()
    now = datetime.now(timezone.utc).isoformat()

    mapping = {
        "approve_high": ("verified", 3 if sandbox_verified else 2, now),
        "approve_low": ("applied_once", 0, now),
        "deny_low": ("retry_requested", -1, None),
        "deny_high": ("blocked", -100, None),
    }
    status, delta, applied_ts = mapping.get(decision, ("proposed", 0, None))

    existing = conn.execute(
        "SELECT id, confidence FROM fixes WHERE fingerprint = ? ORDER BY id DESC LIMIT 1",
        (fp,),
    ).fetchone()

    if existing:
        new_conf = -100 if decision == "deny_high" else (existing["confidence"] + delta)
        conn.execute(
            """
            UPDATE fixes
            SET status = ?, confidence = ?, failure_reason = COALESCE(NULLIF(?, ''), failure_reason),
                applied_at = COALESCE(?, applied_at)
            WHERE id = ?
            """,
            (status, new_conf, note.strip(), applied_ts, existing["id"]),
        )
        fix_id = existing["id"]
    else:
        cur = conn.execute(
            """
            INSERT INTO fixes (fingerprint, symptom, proposal_json, status, confidence, failure_reason, file_type, applied_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fp,
                summary.strip(),
                json.dumps({"action": action, "payload": payload}),
                status,
                delta,
                note.strip() or None,
                action,
                applied_ts,
            ),
        )
        fix_id = cur.lastrowid

    conn.commit()
    conn.close()
    return {
        "id": fix_id,
        "fingerprint": fp,
        "decision": decision,
        "status": status,
    }
