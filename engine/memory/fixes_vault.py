import json
import os
import sqlite3
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(__file__)
DB_PATH = os.path.join(BASE_DIR, "scc_fixes.db")
JSON_EXPORT_PATH = os.path.join(BASE_DIR, "known_fixes.json")

def _get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS verified_fixes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            service TEXT NOT NULL,
            symptom TEXT NOT NULL,
            root_cause TEXT NOT NULL,
            fix_script TEXT NOT NULL,
            verified_in_sandbox INTEGER NOT NULL DEFAULT 0,
            times_reused INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    return conn

def export_to_json(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        "SELECT id, service, symptom, root_cause, fix_script, verified_in_sandbox, times_reused, created_at FROM verified_fixes ORDER BY id DESC"
    ).fetchall()
    payload = {
        "version": "1.0",
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "total_fixes": len(rows),
        "fixes": [dict(r) for r in rows],
    }
    with open(JSON_EXPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)

def save_verified_fix(
    service: str,
    symptom: str,
    root_cause: str,
    fix_script: str,
    verified_in_sandbox: bool = False,
) -> dict:
    conn = _get_conn()
    now = datetime.now(timezone.utc).isoformat()
    cur = conn.execute(
        """
        INSERT INTO verified_fixes (service, symptom, root_cause, fix_script, verified_in_sandbox, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (service.strip().lower(), symptom.strip(), root_cause.strip(), fix_script.strip(), 1 if verified_in_sandbox else 0, now),
    )
    conn.commit()
    fix_id = cur.lastrowid
    export_to_json(conn)
    conn.close()
    return {"saved": True, "id": fix_id, "json_path": JSON_EXPORT_PATH}

def search_known_fixes(query: str, limit: int = 3) -> dict:
    conn = _get_conn()
    if not os.path.exists(JSON_EXPORT_PATH):
        export_to_json(conn)

    tokens = [t.lower() for t in query.split() if len(t) >= 3]
    rows = conn.execute("SELECT * FROM verified_fixes ORDER BY id DESC").fetchall()

    scored = []
    for r in rows:
        haystack = f"{r['service']} {r['symptom']} {r['root_cause']}".lower()
        score = sum(1 for t in tokens if t in haystack)
        if score > 0:
            scored.append((score, dict(r)))

    scored.sort(key=lambda x: x[0], reverse=True)
    matches = [item for _, item in scored[:limit]]
    conn.close()
    return {"matched_count": len(matches), "fixes": matches}
