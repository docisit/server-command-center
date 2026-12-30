import sqlite3
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent / "scc_memory.sqlite"

SCHEMA = """
-- paste the three CREATE TABLE statements above here
"""

def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn