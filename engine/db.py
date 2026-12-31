import os
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

ENGINE_ROOT = Path(os.environ.get("SCC_ENGINE_DIR") or Path(__file__).resolve().parent)


def _default_db_path() -> Path:
    if os.environ.get("SCC_DATA_DIR"):
        return Path(os.environ["SCC_DATA_DIR"]) / "scc_memory.sqlite"
    if getattr(sys, "frozen", False):
        return Path.home() / ".server-command-center" / "scc_memory.sqlite"
    return ENGINE_ROOT / "scc_memory.sqlite"


DB_PATH = _default_db_path()

SCHEMA = """
CREATE TABLE IF NOT EXISTS facts (
  id            INTEGER PRIMARY KEY,
  host_id       INTEGER,
  subject       TEXT NOT NULL,
  predicate     TEXT NOT NULL,
  object        TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  source        TEXT NOT NULL DEFAULT 'user',
  verified_at   TEXT NOT NULL DEFAULT (datetime('now')),
  superseded_by INTEGER,
  superseded_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS facts_one_active
  ON facts (COALESCE(host_id, 0), subject, predicate)
  WHERE active = 1;

CREATE TABLE IF NOT EXISTS fixes (
  id             INTEGER PRIMARY KEY,
  fingerprint    TEXT NOT NULL,
  symptom        TEXT NOT NULL,
  proposal_json  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'proposed',
  confidence     INTEGER NOT NULL DEFAULT 0,
  failure_reason TEXT,
  host_id        INTEGER,
  file_type      TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  verified_at    TEXT,
  applied_at     TEXT,
  rolled_back_at TEXT
);

CREATE INDEX IF NOT EXISTS fixes_by_fingerprint
  ON fixes (fingerprint, status, confidence DESC);

CREATE TABLE IF NOT EXISTS hosts (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  ssh_host     TEXT NOT NULL,
  ssh_port     INTEGER NOT NULL DEFAULT 22,
  ssh_user     TEXT NOT NULL,
  os           TEXT,
  role         TEXT,
  wireguard_ip TEXT,
  last_seen_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id          INTEGER PRIMARY KEY,
  host_id     INTEGER,
  title       TEXT,
  model       TEXT,
  purpose     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at    TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id             INTEGER PRIMARY KEY,
  session_id     INTEGER NOT NULL,
  role           TEXT NOT NULL,
  content        TEXT NOT NULL,
  model          TEXT,
  tokens_in      INTEGER,
  tokens_out     INTEGER,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS messages_by_session
  ON messages (session_id, created_at);

CREATE TABLE IF NOT EXISTS audit_runs (
  id          INTEGER PRIMARY KEY,
  host_id     INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  target      TEXT,
  model       TEXT,
  status      TEXT NOT NULL DEFAULT 'running',
  summary     TEXT,
  tester_feedback TEXT,
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_findings (
  id            INTEGER PRIMARY KEY,
  audit_id      INTEGER NOT NULL,
  severity      TEXT NOT NULL,
  line          INTEGER,
  issue         TEXT NOT NULL,
  why           TEXT,
  fingerprint   TEXT,
  ignored       INTEGER NOT NULL DEFAULT 0,
  ignore_reason TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS audit_findings_by_audit
  ON audit_findings (audit_id, severity);
"""

SEED_FACTS = [
    (None, "ssh", "onboarding_default_port", "22", "user"),
    (None, "ssh", "hardening_port_policy", "suggest_unique_high_port", "user"),
    (None, "ssh", "policy", "22_closed_after_hardening", "user"),
    (None, "fail2ban", "sshd_port_policy", "match_active_sshd_port", "user"),
    (None, "layout", "static_root", "/var/www/<domain>/public_html", "user"),
    (None, "layout", "app_root", "/opt/<app>", "user"),
    (None, "layout", "drupal_root", "/opt/drupal", "user"),
    (None, "layout", "nextjs_root", "/opt/<nextjs-app>", "user"),
    (None, "layout", "wp_root", "/var/www/<domain>/public_html", "user"),
]


def _configure_connection(conn: sqlite3.Connection) -> sqlite3.Connection:
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def seed_facts(conn: sqlite3.Connection) -> int:
    """Insert the default facts once. INSERT OR IGNORE + the facts_one_active
    unique index means repeated calls never duplicate rows."""
    seeded = 0
    for row in SEED_FACTS:
        cur = conn.execute(
            """INSERT OR IGNORE INTO facts
               (host_id, subject, predicate, object, source)
               VALUES (?, ?, ?, ?, ?)""",
            row,
        )
        seeded += cur.rowcount
    conn.commit()
    return seeded

def load_seed_files(conn: sqlite3.Connection) -> int:
    """Run every *.sql file in engine/seeds/ once at startup. Idempotent
    because the files use INSERT OR IGNORE / INSERT OR REPLACE."""
    seeds_dir = ENGINE_ROOT / "seeds"
    if not seeds_dir.exists():
        return 0
    loaded = 0
    for f in sorted(seeds_dir.glob("*.sql")):
        conn.executescript(f.read_text())
        loaded += 1
    conn.commit()
    return loaded

def init_db() -> None:
    """Create initial tables and version tracking if they don't exist."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DB_PATH) as conn:
        _configure_connection(conn)
        conn.executescript(SCHEMA)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            """
        )
        seed_facts(conn)
        load_seed_files(conn) 


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn = _configure_connection(conn)
    conn.executescript(SCHEMA)
    return conn


@contextmanager
def db_session() -> Iterator[sqlite3.Connection]:
    """Context manager that auto-commits on success, rolls back on error, and closes."""
    conn = get_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def add_host(
    conn: sqlite3.Connection,
    name: str,
    ssh_host: str,
    ssh_user: str,
    ssh_port: int = 22,
    os: str | None = None,
    role: str | None = None,
    extra_facts: list[tuple[str, str, str]] | None = None,
) -> int:
    """Insert a host and optional per-host facts.

    extra_facts is a list of (subject, predicate, object) tuples scoped to
    this host. Example for a migrated Plesk server:

        extra_facts=[
            ("layout", "app_root", "/var/www/<domain>/"),
            ("layout", "static_root", "/var/www/<domain>/public_html"),
            ("layout", "drupal_root", "/var/www/<domain>/"),
        ]

    Facts are inserted with INSERT OR IGNORE so a second call is a no-op for
    facts. The hosts table has UNIQUE(name), so a second call for the same
    host name raises sqlite3.IntegrityError — catch that or check first.
    """
    cur = conn.execute(
        """INSERT INTO hosts (name, ssh_host, ssh_user, ssh_port, os, role)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (name, ssh_host, ssh_user, ssh_port, os, role),
    )
    host_id = cur.lastrowid
    for subject, predicate, obj in (extra_facts or []):
        conn.execute(
            """INSERT OR IGNORE INTO facts
               (host_id, subject, predicate, object, source)
               VALUES (?, ?, ?, ?, 'user')""",
            (host_id, subject, predicate, obj),
        )
    conn.commit()
    return host_id


def add_host_with_layout(
    conn: sqlite3.Connection,
    name: str,
    ssh_host: str,
    ssh_user: str,
    ssh_port: int = 22,
    os: str | None = None,
    role: str | None = None,
    layout_app_root: str | None = None,
    layout_static_root: str | None = None,
) -> int:
    """Insert a host and optional per-host layout overrides. Thin wrapper
    around add_host() that builds the extra_facts list."""
    extra: list[tuple[str, str, str]] = []
    if layout_app_root:
        extra.append(("layout", "app_root", layout_app_root))
    if layout_static_root:
        extra.append(("layout", "static_root", layout_static_root))
    return add_host(conn, name, ssh_host, ssh_user, ssh_port, os, role, extra)
