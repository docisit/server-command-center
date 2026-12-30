#!/usr/bin/env python3
import json, os, sys

ROOT = os.path.join("engine", "memory", "knowledge")
FOLDERS = ["config", "app", "os", "concepts", "playbooks"]

def main() -> int:
    index_data = json.load(open(os.path.join(ROOT, "index.json"), encoding="utf-8"))
    entries = index_data.get("entries", {})
    idx_stems = set(entries.keys())
    errors = checked = 0

    for kind in FOLDERS:
        folder_path = os.path.join(ROOT, kind)
        if not os.path.isdir(folder_path):
            continue
        for fname in sorted(os.listdir(folder_path)):
            if not fname.endswith(".json"):
                continue
            checked += 1
            stem = os.path.splitext(fname)[0]
            fpath = os.path.join(folder_path, fname)
            if stem not in entries:
                print(f"[UNINDEXED] {fpath}")
                errors += 1
            try:
                doc = json.load(open(fpath, encoding="utf-8"))
            except Exception as exc:
                print(f"[INVALID JSON] {fpath}: {exc}")
                errors += 1
                continue
            reqs = ("title", "summary", "steps", "tags") if kind == "playbooks" else ("name", "kind", "what")
            for req in reqs:
                if not doc.get(req):
                    print(f"[MISSING FIELD] {fpath}: {req}")
                    errors += 1
            for rel in doc.get("related", []):
                if rel not in idx_stems:
                    print(f"[BAD RELATED] {fpath} -> {rel}")
                    errors += 1

    print(f"Validated {checked} knowledge files ({len(idx_stems)} indexed). Errors: {errors}")
    return 1 if errors else 0

if __name__ == "__main__":
    sys.exit(main())
