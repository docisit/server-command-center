import json
import os
import re
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("SCC_ENGINE_DIR") or Path(__file__).resolve().parent.parent)
KNOWLEDGE_ROOT = ENGINE_ROOT / "memory" / "knowledge"
INDEX_PATH = KNOWLEDGE_ROOT / "index.json"

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from",
    "in", "is", "it", "of", "on", "or", "that", "the", "this", "to", "with",
}


def _norm_word(w: str) -> str:
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def _tokenize(text: str) -> set[str]:
    raw = re.findall(r"[a-z0-9]+", text.lower())
    return {_norm_word(w) for w in raw if w not in STOPWORDS}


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
        doc.setdefault("kind", meta.get("kind"))
        doc.pop("environment_facts", None)
        playbooks.append(doc)
    return playbooks


def _compact(doc: dict) -> dict:
    out = {
        "stem": doc.get("stem"),
        "kind": doc.get("kind"),
        "title": doc.get("title") or doc.get("name"),
        "summary": doc.get("summary") or doc.get("description"),
        "ui_path": doc.get("ui_path"),
        "uses_tools": doc.get("uses_tools", []),
        "do_not_flag": doc.get("do_not_flag", []),
        "steps": doc.get("steps", []),
        "verify": doc.get("verify", []),
    }
    if doc.get("key_ideas"):
        out["key_ideas"] = doc["key_ideas"]
    if doc.get("common_questions"):
        out["common_questions"] = doc["common_questions"]
    if doc.get("common_issues"):
        out["common_issues"] = doc["common_issues"]
    if doc.get("fixes"):
        out["fixes"] = doc["fixes"]
    return out


def retrieve_relevant_knowledge(query: str, triage_digest: str = "", top_k: int = 2) -> dict:
    playbooks = _load_playbooks()
    if not playbooks:
        return {
            "matches": [],
            "matched_count": 0,
            "note": "no playbooks found under knowledge/playbooks/",
        }

    # Weight the user's explicit query higher than noisy log digest tokens
    user_tokens = _tokenize(query)
    digest_tokens = _tokenize(triage_digest) - user_tokens
    if not user_tokens and not digest_tokens:
        return {"matched_count": 1, "matches": [_compact(playbooks[0])]}

    scored = []
    for item in playbooks:
        stem_tokens = _tokenize(item.get("stem", ""))
        tags = _tokenize(" ".join(item.get("tags", [])))
        title_tokens = _tokenize(
            f"{item.get('title', '')} {item.get('name', '')} {item.get('summary', '')} {item.get('description', '')}"
        )
        body_text = " ".join(
            item.get("steps", [])
            + item.get("key_ideas", [])
            + [str(x) for x in item.get("common_issues", [])]
        )
        body_tokens = _tokenize(body_text)

        score = (
            len(user_tokens & stem_tokens) * 8
            + len(user_tokens & tags) * 6
            + len(user_tokens & title_tokens) * 4
            + len(user_tokens & body_tokens) * 1
            + len(digest_tokens & tags) * 3
            + len(digest_tokens & title_tokens) * 2
        )
        # Prefer actionable playbooks/concepts slightly over raw config schemas when tied
        if item.get("kind") == "playbooks":
            score += 0.5
        elif item.get("kind") == "concepts":
            score += 0.25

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
