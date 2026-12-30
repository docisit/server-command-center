# Contributing

Thank you for contributing to Sentinel WatchDawg.

## Before You Start

- Use descriptive branches and focused pull requests.
- Do not include credentials, private keys, server addresses, API logs, backup files, or sysadmin data.
- Test server operations against disposable or staging machines when possible.
- Treat SSH hardening, firewall changes, database changes, mail changes, and migrations as destructive operations.

## Development Checks

Install frontend dependencies and run:

```bash
npm install
npm run lint
npm run build
python3 scripts/validate_knowledge.py
```

For desktop changes:

```bash
npm run tauri dev
```

## Knowledge Base Contributions

Knowledge cards live under `engine/memory/knowledge/`:

- `config/` — configuration cards
- `app/` — application cards
- `concepts/` — architecture and UI concepts
- `os/` — operating-system profiles
- `playbooks/` — diagnostic and setup runbooks

For every card:

1. Use the existing JSON structure and filename convention.
2. Register the stem in `engine/memory/knowledge/index.json`.
3. Keep `related` references valid.
4. Avoid invented addresses, credentials, and host-specific values.
5. Run `python3 scripts/validate_knowledge.py`.

Pull requests that change engine actions should include a reproducible test or smoke test for both success and rejection cases.

## Pull Requests

Include:

- A clear summary of behavior changed.
- Platforms and distributions tested.
- Commands and configuration exercised.
- Rollback or recovery considerations.
- Screenshots for visible UI changes.
