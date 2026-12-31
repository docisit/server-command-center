import json
import os
import re
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("SCC_ENGINE_DIR") or Path(__file__).resolve().parent.parent)
KNOWLEDGE_ROOT = ENGINE_ROOT / "memory" / "knowledge"
INDEX_PATH = KNOWLEDGE_ROOT / "index.json"


def _tokenize(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9_.-]+", text.lower()))


def _load_index() -> dict:
    if not INDEX_PATH.exists():
        return {}
    try:
        data = json.loads(INDEX_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data.get("entries", {})


def _load_playbooks() -> list[dict]:
    entries = _load_index()
    playbooks: list[dict] = []
    for stem, meta in entries.items():
        if meta.get("kind") not in ("playbooks", "config", "concepts"):
            continue
        path = KNOWLEDGE_ROOT / meta["path"]
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        doc.setdefault("stem", stem)
        doc.pop("environment_facts", None)
        playbooks.append(doc)
    return playbooks


def _compact(doc: dict) -> dict:
    return {
        "stem": doc.get("stem"),
        "title": doc.get("title"),
        "summary": doc.get("summary"),
        "ui_path": doc.get("ui_path"),
        "uses_tools": doc.get("uses_tools", []),
        "do_not_flag": doc.get("do_not_flag", []),
        "steps": doc.get("steps", []),
        "verify": doc.get("verify", []),
    }


def retrieve_relevant_knowledge(query: str, triage_digest: str = "", top_k: int = 2) -> dict:
    playbooks = _load_playbooks()
    if not playbooks:
        return {
            "matches": [],
            "matched_count": 0,
            "note": "no playbooks found under knowledge/playbooks/",
        }

    query_tokens = _tokenize(f"{query} {triage_digest}")
    if not query_tokens:
        return {"matched_count": 1, "matches": [_compact(playbooks[0])]}

    scored = []
    for item in playbooks:
        tags = {t.lower() for t in item.get("tags", [])}
        title_tokens = _tokenize(item.get("title", "") + " " + item.get("summary", ""))
        body_tokens = _tokenize(" ".join(item.get("steps", [])))
        score = (
            len(query_tokens & tags) * 5
            + len(query_tokens & title_tokens) * 3
            + len(query_tokens & body_tokens) * 1
        )
        if score > 0:
            scored.append((score, item))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    top = [item for _, item in scored[:top_k]]

    if not top:
        overview = next(
            (p for p in playbooks if p.get("stem") == "ui_navigation_overview"),
            None,
        )
        if overview:
            top = [overview]
        elif playbooks:
            top = [playbooks[0]]

    return {
        "matched_count": len(top),
        "matches": [_compact(item) for item in top],
    }


def get_knowledge(stem: str) -> dict | None:
    entries = _load_index()
    meta = entries.get(stem)
    if not meta:
        return None
    path = KNOWLEDGE_ROOT / meta["path"]
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    doc.setdefault("stem", stem)
    return doc


def resolve_by_path(file_path: str) -> str | None:
    entries = _load_index()
    for stem, meta in entries.items():
        if meta.get("kind") not in ("config", "concepts"):
            continue
        doc = get_knowledge(stem) or {}
        for pat in doc.get("detect", []):
            if file_path.startswith(pat):
                return stem
    return None


def resolve_by_command(cmd: str) -> str | None:
    entries = _load_index()
    for stem, meta in entries.items():
        if meta.get("kind") != "app":
            continue
        doc = get_knowledge(stem) or {}
        if cmd in doc.get("detect", []):
            return stem
    return None