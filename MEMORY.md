# Server Command Center (SCC) — Project Memory & Architecture Map

## 1. Core Vision & Product Philosophy
- **Goal:** A lightweight, local-first, cross-platform desktop server & fleet management console (Windows, macOS, Ubuntu Linux) that replaces bloated, expensive control panels (Plesk, cPanel, Virtualmin) without installing heavy web agents on managed servers.
- **Target UX ("Human-in-the-Loop Co-Pilot"):** Users want visual tools, clear status cards, and a **Plan-Diff-Approve** workflow with automatic safety rollbacks (like a 60-second firewall dead-man switch) so they stay in control and never lock themselves out of production servers.
- **Key Differentiators (Based on 2023–2026 Plesk / cPanel / Virtualmin Surveys):**
  1. Subdomains treated as isolated, first-class citizens portable via `.scc.tar.gz` archives.
  2. Universal "Escape Hatch" migrator importing Plesk, cPanel, and Virtualmin backups.
  3. Unified firewall abstraction supporting both `ufw` (Debian/Ubuntu) and `firewalld` (RHEL/AlmaLinux) + Fail2ban jails.
  4. Built-in public DNS & Mail Deliverability diagnostics (including bare-metal PTR/rDNS verification + support ticket generator) and External SMTP Smarthost relay toggles.
  5. One-click staging site cloning, WireGuard private VPN peer generation, and event-triggered/scheduled backups.

---

## 2. Tech Stack & Strict Architectural Rules
- **Frontend:** Next.js 16 (Static Export: `output: 'export'`), React, TypeScript, Tailwind CSS (`src/`).
- **Desktop & SSH Control Plane:** Tauri v2 + Rust (`src-tauri/src/`), using `russh` for agentless SSH execution, Strict TOFU host key pinning, and OS Keychain (`keyring`) for Ed25519 private keys.
  - *Rule:* Tauri commands expect camelCase `keyId` from TypeScript (`keyId: params.key_id`) mapped to `key_id: String` in Rust.
- **Orchestration & Diagnostic Engine:** Standalone Python CLI (`engine/`) inside an isolated `engine/venv/`, invoked via stdin/stdout JSON by Rust (`src-tauri/src/engine.rs` -> `run_engine_action`).
  - *Rule:* Never run a separate Django/Flask web server or require PostgreSQL on the client workstation. Keep Python pure JSON CLI logic called by Rust.

---

## 3. Exact Directory & File Map

```text
~/server-command-center/
├── MEMORY.md                               # This architecture & roadmap reference
├── engine/                                 # Python JSON CLI Engine
│   ├── venv/                               # Isolated Python virtual environment (pydantic, dnspython)
│   ├── ai_tools_manifest.json              # Strict JSON schemas + examples for 14 engine actions (injected into AI system prompt)
│   ├── cli.py                              # Single stdin/stdout JSON router called by Rust
│   ├── firewall/
│   │   ├── schemas.py                      # Neutral FirewallRule & FirewallBackend models
│   │   ├── detector.py                     # ufw vs firewalld detection & SSH-safe install plans
│   │   ├── drivers.py                      # UfwDriver & FirewalldDriver command translators
│   │   └── executor.py                     # 60-second dead-man switch rollback plan generator
│   ├── migrator/
│   │   ├── schemas.py                      # SccSiteManifest (.scc.tar.gz standard)
│   │   ├── parsers.py                      # Auto-detects Plesk, cPanel, Virtualmin archives
│   │   ├── packager.py                     # Remote .scc packager & one-click staging cloner
│   │   └── cloud_backup.py                 # Off-site rclone sync plans ([scc_offsite] S3 remote setup + push/pull sync)
│   ├── diagnostics/
│   │   ├── dns_mail.py                     # Public DNS (1.1.1.1/8.8.8.8) & bare-metal PTR/FCrDNS audit
│   │   ├── smarthost.py                    # Postfix external SMTP relay (Mailgun/SES/SendGrid) plans
│   │   ├── webmail.py                      # One-click SnappyMail / Roundcube webmail Plan-Diff-Approve installer
│   │   └── dovecot_repair.py               # Dovecot virtual passwd-file auth repair plan (10-auth.conf includes + doveconf -n validation)
│   ├── games/
│   │   └── minecraft.py                    # Minecraft server install (PaperMC/Vanilla/Fabric) + control plans (start/stop/restart/status/backup/whitelist/op)
│   └── network/
│       └── wireguard.py                    # WireGuard server init & client peer .conf generator
├── src-tauri/src/                          # Rust Tauri v2 Backend
│   ├── lib.rs                              # Registers all Tauri commands in generate_handler![]
│   ├── ssh.rs                              # russh sessions, TOFU verification, run_remote_command, run_ssh_script, transfer_file_between_servers (hub relay), list_server_ips
│   ├── engine.rs                           # Spawns engine/venv/bin/python engine/cli.py via stdin/stdout JSON
│   ├── vault.rs                            # OS Keyring Ed25519 key storage
│   ├── firewall.rs                         # Native UFW & Fail2ban Rust handlers
│   ├── domains.rs                          # Nginx & SSL inventory scanner + provision/delete domain command builders (bind IP, site root, user isolation, starters)
│   ├── mail.rs / mail_stack.rs             # Postfix, Dovecot, OpenDKIM & BIND9 handlers + virtual passwd-file auth enforcement (10-auth.conf: !include auth-passwdfile.conf.ext, disable auth-system)
│   ├── databases.rs / users.rs / cron.rs   # DB, Linux user, and cron backup handlers
│   └── ai.rs / audit.rs / self_health.rs   # AI Co-Pilot bridge (loads engine/ai_tools_manifest.json into system prompt, deterministic log pre-scrubber, 2-stage double-chain for Ollama), audits, local health
└── src/                                    # Next.js Frontend
    ├── app/page.tsx                        # Main dashboard, tab navigation & global A-/A/A+ text-size switcher
    ├── lib/tauri-bridge.ts                 # Typed invoke() wrappers for all Rust & Python engine commands
    ├── lib/mail-autoconnect.ts             # Shared device auto-connect builders: autoconfig XML + Apple .mobileconfig + file download helper
    └── components/
        ├── DomainInventoryPanel.tsx        # Domain/subdomain list, SSL status & unified Create Website/Subdomain wizard (bind IP, isolation, starters A/B/C)
        ├── DomainManageCockpit.tsx         # Per-domain overview + deep-links (Users/Databases/Mail/Files/Apps) passing focusedSite context
        ├── DomainEnvPanel.tsx              # .env editor per site
        ├── UserManagementPanel.tsx         # Linux system users & SSH keys
        ├── DatabaseManagementPanel.tsx     # MySQL/MariaDB/PostgreSQL databases & users
        ├── MailServerPanel.tsx             # Postfix/Dovecot/OpenDKIM daemons, mailboxes, DKIM generator + "Device Auto-Connect Setup" card (publish well-known autoconfig XML, Apple .mobileconfig)
        ├── VirtualMailManager.tsx          # Single mailbox CRUD surface (virtual domains, mailboxes, forwarding, mobile config via shared mail-autoconnect helpers)
        ├── DnsMailDiagnosticsPanel.tsx     # Public DNS & bare-metal PTR/rDNS audit + support ticket copy
        ├── SmarthostRelayCard.tsx          # External SMTP Smarthost relay toggle
        ├── WebmailInstallerCard.tsx        # One-click SnappyMail/Roundcube webmail installer (domain selector, SSL, Plan-Diff-Approve, Open Webmail ↗) mounted in Mail tab
        ├── MinecraftServerPanel.tsx        # Dedicated Minecraft tab: Quick Setup wizard (PaperMC/Vanilla/Fabric, RAM slider, EULA), live controls, world backup, whitelist/OP
        ├── CloudBackupSyncCard.tsx         # Off-site cloud backup sync (rclone → R2/B2/S3/Wasabi): presets, masked setup plan, daily 3AM cron, push/pull quick actions (Files tab, below MigrationStagingPanel)
        ├── FirewallFail2banPanel.tsx       # UFW/firewalld switcher, rules, Fail2ban jails, threat blocklist
        ├── FirewallPlanCard.tsx            # Plan-Diff-Approve card with 60s dead-man countdown
        ├── CronBackupPanel.tsx             # Scheduled cron backups & fleet pulls
        ├── MigrationStagingPanel.tsx       # Plesk/cPanel/Virtualmin importer (accepts importPreset + target dir), staging cloner, .scc packager + Tab 4 One-Click Fleet Server Transfer
        ├── NetworkDnsPanel.tsx             # Network interfaces & local DNS
        ├── WireGuardVpnPanel.tsx           # WireGuard private VPN setup & peer generator
        ├── AiCoPilotPanel.tsx              # Human-in-the-loop AI drawer: [SCC_ACTION] playbooks + [SCC_ENGINE_ACTION] engine tools with EngineActionCard (Plan-Diff-Approve)
        └── [DockerManagerPanel, Pm2ManagerPanel, Pm2EcosystemManager, FileManagerPanel, SslMonitorPanel, SwarmMeshPanel, SystemdQuotaPanel, UbuntuStackPanel, ExtensionsHubPanel, SccSelfHealthPanel, SecurityAuditPanel, SshTerminalPanel].tsx

• Single Mailbox & DNS Audit Surface: VirtualMailManager.tsx owns all mailbox CRUD; DnsMailDiagnosticsPanel.tsx owns public DNS & bare-metal PTR audits; MailServerPanel.tsx handles daemons and DKIM/BIND9 generation.
• Single Firewall Execution Path: All firewall rule changes must go through FirewallPlanCard.tsx (with the 60-second dead-man rollback switch)—never add direct-apply bypass buttons.
• Flat Sibling Layout: Mount panels as sibling <section> blocks inside page.tsx rather than nesting <section> components inside one another; keep DomainManageCockpit.tsx as a summary + deep-link overview outside the main grid.

---

## 4. AI Co-Pilot Engine Tool Protocol (Plan-Diff-Approve)

### Manifest (`engine/ai_tools_manifest.json`, v1.3)
Strict JSON schemas + examples for the 14 engine actions the AI may propose:
`firewall.execution_plan`, `firewall.install_plan`, `diagnostics.dns_mail`, `diagnostics.smarthost_plan`, `diagnostics.webmail_plan`, `diagnostics.dovecot_auth_repair`,
`migrator.staging_plan`, `migrator.pack_site`, `migrator.inspect_archive`, `migrator.cloud_backup_setup`, `migrator.cloud_backup_sync`,
`network.wg_init_plan`, `network.wg_peer_plan`, `games.mc_install_plan`.

### Rust system prompt injection (`src-tauri/src/ai.rs`)
- `BASE_SYSTEM_PROMPT` = original persona text (+ anti-IP-hallucination clause: only reference attacker/client IPs observed verbatim in logs/user prompt, placeholder convention `<ATTACKER_IP_FROM_LOG>`, never invent or reuse example IPs).
- `EMBEDDED_TOOLS_MANIFEST = include_str!("../../engine/ai_tools_manifest.json")` — compile-time fallback for packaged builds.
- `load_tools_manifest()` reads the live `engine/ai_tools_manifest.json` (relative to `CARGO_MANIFEST_DIR/..`) first so manifest edits apply without recompiling; falls back to the embedded copy.
- `build_system_prompt()` minifies the manifest JSON (`serde_json::to_string`) and appends it between `=== ENGINE TOOL MANIFEST ===` markers plus the ENGINE ACTION PROTOCOL rules: emit ONE payload per request wrapped in `[SCC_ENGINE_ACTION]{...json...}[/SCC_ENGINE_ACTION]`, no markdown fences, never invent actions, never claim execution (human approves first), secrets only inside JSON, and the strict anti-parroting rule: **“NEVER emit a ban_ip or ufw rule with an IP address unless that exact IPv4/IPv6 address appears verbatim in the provided logs or user prompt. Never invent or copy example IPs.”**
- All 4 providers (ollama / openai / anthropic / gemini) now send `system_prompt` computed per request by `build_system_prompt()`.
- `preprocess_log_context()` deterministic pre-scrubber + Ollama two-stage **double-chain** pipeline (`AiChatRequest.double_chain`/`triage_model` with `doubleChain`/`triageModel` serde aliases, `run_ai_prompt(app: Option<&AppHandle>, req)`), see §12.

### Frontend (`src/components/AiCoPilotPanel.tsx`)
- `extractEngineActions(reply)` — parses `[SCC_ENGINE_ACTION]...[/SCC_ENGINE_ACTION]` blocks (whitelist `ENGINE_ACTION_NAMES`), salvages an unclosed trailing tag, and falls back to fenced ```json blocks containing `{"action": ...}`. Strips payloads from the visible transcript.
- Legacy `[SCC_ACTION]{type,target,reason,params}` playbook protocol (15 types, Verify & Apply) is unchanged; `buildContextSummary` now also states the ENGINE TOOL PROTOCOL so the model uses the right wrapper per request.
- `buildEnginePlan(action, activeServer)` maps each manifest action to existing `tauri-bridge.ts` `run_engine_action` wrappers:
  - firewall.execution_plan → `getFirewallExecutionPlan` (returns wrapped_execution_script + confirm_command for the 60s lockfile dead-man switch)
  - firewall.install_plan → `getFirewallInstallPlan`; smarthost → `buildSmarthostPlan` (+ revert script); staging → `buildStagingClonePlan`; pack_site → `buildSitePackPlan` (fills default SccSiteManifest fields); wg init/peer → `buildWireGuardInitPlan` / `buildWireGuardPeerPlan`; webmail → `buildWebmailPlan`; Dovecot auth repair → `buildDovecotAuthRepairPlan` (+ revert script); Minecraft → `buildMinecraftInstallPlan`; cloud backup setup → `buildCloudBackupSetupPlan` (+ revert script); cloud backup sync → `buildCloudBackupSyncPlan`
  - Read-only reports: `runDnsMailAudit`, `inspectMigrationArchive`
- `EngineActionCard` (same file): **Generate Plan / Run Audit** → preview diff card (commands + rollback/revert) → **Approve & Run on <host>** executes `run_ssh_script` → for firewall execution plans arms a 60s countdown and **Confirm Connection** runs `plan.confirm_command` via SSH (otherwise the remote nohup rollback fires); smarthost offers "Revert to Direct MX"; wg peer output shows the client `.conf`. Every SSH execution appends an `[OBSERVED ENGINE RESULT]` transcript message and `appendAuditMemory` entry (category `verified-engine-action`).
- Reminder: `run_engine_action` returns only the `data` payload; on Python `ok:false` Rust surfaces the `error` string as a rejected promise.

### Double-chain UI & deterministic IP guardrail (`AiCoPilotPanel.tsx`, see §12)
- **"Double-Chain (6GB VRAM)"** toggle + **Stage 1 Triage Model** input (`qwen2.5:3b`) next to the primary model selector (Ollama default now prefers `gemma2:9b`); stage indicator chip bar (Stage 1 Triage → VRAM Clear Gate → Stage 2 Planner) driven by `onProvisionLog` events with step `"ai-chain"`; transcript "sending" line shows the active stage.
- Deterministic post-model guardrail at render time: `isRfc5737PlaceholderIp` (203.0.113.*, 198.51.100.*, 192.0.2.*), `ipAppearsVerbatimInContext` (token-boundary substring match against per-message `groundingText`), `legacyActionGuardPass` / `engineActionGuardPass` (ban_ip target, ufw_* sourceIp, firewall.execution_plan rule.source_ip), and `legacyActionDedupeKey` / `engineActionDedupeKey` dedupe via per-render `seen*ActionKeys` sets; discarded count shown as an amber "Guardrail" note.

---

## 5. Domain Focus Context (Cockpit Deep-Link → Auto-Scan → Domain Filter)

### `src/app/page.tsx`
- New `focusedSite: DomainSite | null` state, set when a cockpit deep-link fires via `onNavigateTab(tab, site)`; cleared by "Show All Server Resources" or switching server profiles.
- `focusBanner` JSX (`bg-[#0b1224]/80`): compact "Focused on Domain: `<primary_domain>`" banner rendered at the top of the domains / users / databases / mail / files tab panes, with **← Back to Site Cockpit** (`setSelectedDomainSite(focusedSite)` reopens the cockpit) and **Show All Server Resources** (`setFocusedSite(null)`).
- `focusedSite` prop passed to: `Pm2ManagerPanel`, `UserManagementPanel`, `DatabaseManagementPanel`, `MailServerPanel`, `VirtualMailManager`, `FileManagerPanel`, `DockerManagerPanel`. `DnsMailDiagnosticsPanel` gets a `key` derived from the effective domain (focusedSite → discoveredDomains[0]) so `defaultDomain` re-seeds on focus change.

### `src/components/DomainManageCockpit.tsx`
- `AUTHORITATIVE_TAB_LINKS` = Users & Tenants, Databases, Mail & Mobile Auto-Config, Files, **Apps & Runtimes** (`tab: "domains"`, host of Pm2ManagerPanel + Pm2EcosystemManager).
- Deep-link click: `onNavigateTab(link.tab, site); onClose();` — `onNavigateTab` signature is `(tab: CockpitTab, site?: DomainSite | null) => void`.

### Target panel behaviors (all accept optional `focusedSite?: DomainSite | null`)
- **FileManagerPanel**: auto-fetches the directory listing when `startPath` OR `focusedSite` resolves a path (`focusedSite.upstream_or_root` when absolute, else `/var/www/<primary_domain>`); `onStartPathConsumed` still fires for explicit file-open from DomainInventory.
- **UserManagementPanel**: auto-scans on mount + focus change; pins `focusedSite.owner_user` at the top with a "DOMAIN OWNER" badge and auto-selects them (SSH keys, password, quota immediately visible).
- **DatabaseManagementPanel**: auto-scans on mount + focus change; matches DBs/DB users against `primary_domain`, sanitized domain (dots→`_`), first label, and `owner_user`; matched rows sorted first with FOCUS badges and auto-selected; Create form pre-filled with `<sanitized_domain>` / `<sanitized_domain>_user`.
- **MailServerPanel**: when `focusedSite` set → auto-scans mail stack, sets DKIM selector domain to `focusedSite.primary_domain` (option list unions focusedSite + discoveredDomains) and `mail.<domain>` hostname.
- **VirtualMailManager**: focus effect re-probes inventory + pins selected domain to the focused domain; domain pills and mailbox table filtered to `@<focusedSite.primary_domain>`; "+ Add Domain" / "+ Add Email" pre-fill the focused domain; empty-state message when no mailboxes exist yet.
- **Pm2ManagerPanel**: focus triggers auto-scan and sets `domainFilter` to the focused domain; `matchSiteForProcess` matches proc name/script_path against domain, first label, upstream filesystem root, or upstream `:port`; FOCUSED badge.
- **DockerManagerPanel**: focus triggers auto-scan; `matchSiteForContainer` matches name/image against domain/first label and container ports against upstream `:port`; matched containers sorted first with FOCUSED badge.
- Auto-scan effects use the existing `// eslint-disable-next-line react-hooks/set-state-in-effect` pattern → lint baseline stays at 13 pre-existing errors / 2 warnings.

---

## 6. One-Click Fleet Transfer & Global Text Size Switcher

### Rust hub relay (`src-tauri/src/ssh.rs`, `src-tauri/src/files.rs`, registered in `lib.rs`)
- Tauri command `transfer_file_between_servers(app, source_host, source_port, source_username, source_key_id, source_path, target_host, target_port, target_username, target_key_id, target_path)`.
- Flow: (1) open source session via `open_vault_ssh_session`, exec `build_transfer_download_base64_command` (continuous base64 stream, 256 MB guard = `TRANSFER_MAX_ARCHIVE_BYTES`) and read raw `ChannelMsg::Data` without logging base64; `sanitize_transfer_download_base64` + `decode_transfer_base64` → bytes; (2) write to `std::env::temp_dir()/scc-transfer-<epoch_ms>-<filename>`; (3) read the temp file back, `encode_transfer_base64`, stream into the target's stdin over SSH (`run_remote_command_with_stdin` — `channel.data(chunk)` in 32 KB chunks + `eof()`): `build_transfer_stage_base64_command` (`sudo -n tee <target>.sccb64`, backs up existing target to `/tmp/scc-file-backups`) then `run_remote_command(build_transfer_finalize_base64_command)` (`base64 -d` → `sudo -n mv` → chmod 600 → rm part → echoes `FILE_UPLOADED:<path>`); (4) ALWAYS delete the local temp file (success or failure); summary string reports bytes moved.
- Live progress logs use step `"fleet-transfer"` via `emit_log` → flows to the page terminal (`provision-log` events) and to the panel's local console (`onProvisionLog` filtered by step).
- Note: `run_remote_command_with_stdin` is the stdin-streaming sibling of `run_remote_command` (russh 0.50 `Channel::data` accepts any `AsyncRead` — `&[u8]` works; SSH window flow control is handled by the session task).

### TypeScript bridge (`src/lib/tauri-bridge.ts`)
- `buildSiteRestorePlan({archive_path, domain, target_site_dir, target_nginx_path, db_name?, db_engine?})` → `run_engine_action` `action: "migrator.restore_site"` → `SiteRestorePlan {domain, summary, preview_commands, wrapped_execution_script}` (Python `engine/migrator/packager.py::build_restore_command`, routed in `engine/cli.py`).
- `transferFileBetweenServers({source: {host, port, username, key_id, remote_path}, target: {...}})` → invokes `transfer_file_between_servers` with camelCase args (`sourceHost`, `sourcePort`, `sourceUsername`, `sourceKeyId`, `sourcePath`, `targetHost`, ...).

### Fleet Transfer UI (`MigrationStagingPanel.tsx`, `DomainManageCockpit.tsx`, `page.tsx`)
- `MigrationStagingPanel` props: `activeServer`, `profiles?: ServerProfile[]` (all saved fleet nodes from `page.tsx`), `focusedSite?`, `onLog?`.
- **Tab 4 “4. Fleet Server Transfer”**: target select from `profiles` excluding `activeServer` (first non-active node auto-selected); source/target web root + nginx paths; optional DB name + engine (none/mysql/mariadb/postgres). Preview builds pack plan (`migrator.pack_site`) + restore plan (`migrator.restore_site`, archive_path = pack archive path) and renders the 3-step Plan-Diff-Approve card: **Step 1 Pack on Source → Step 2 Relay Archive via Hub (temp buffer) → Step 3 Restore & Reload Nginx on Target**. One click runs: `runSshScript`(pack on source) → `transferFileBetweenServers` → `runSshScript`(restore on target); live console merges local step lines + Rust `fleet-transfer` log lines.
- `DomainManageCockpit.tsx` has a “🚀 Transfer to Another Server” quick button → `onNavigateTab("files", site); onClose();`; MigrationStagingPanel's `focusedSite` effect switches to Tab 4 and prefills the domain + paths (web root from `upstream_or_root` when absolute, else `/var/www/<domain>`).

### Global Text Size Switcher (`src/app/page.tsx`)
- `FONT_SCALE_STEPS = [15, 16, 18, 20]` (Compact / Standard / Large / XL), persisted in `localStorage["scc_font_scale_px"]`, applied via `document.documentElement.style.fontSize` (Tailwind rem units scale the whole UI).
- Header control: compact `A-` / `A` (reset to 16px Standard) / `A+` buttons + active label readout (`Standard · 16px`, shown on xl+ screens). Lazy `useState` initializer guards `typeof window === "undefined"` for static-export prerender.

---

## 7. Unified Create Website / Subdomain Wizard (Bind IP, User Isolation, Starters)

### Server IP detection
- `network.rs`: `ServerIpList { primary_ipv4, ipv4, ipv6 }`, `build_server_ip_probe_command()` (`ip -4 route get 1.1.1.1` + `ip -o addr show scope global` for v4/v6), `parse_server_ip_list()` (primary first, dedupe, drops `fe80::` link-local).
- `ssh.rs`: Tauri command `list_server_ips(host, port, username, key_id)` → `ServerIpList`; registered in `lib.rs`.
- Bridge: `listServerIps(params)` → `invoke("list_server_ips", ...)`.

### Provision command extensions (`domains.rs::build_provision_domain_command`)
`ProvisionDomainRequest` gained optional fields (backward compatible — legacy callers unchanged):
- `bind_ip`: optional IP; validates `[0-9a-f.:]` and emits `listen <ip>:80;` / `listen [<ipv6>]:80;`. Empty / `"*"` keeps `listen 80; listen [::]:80;`.
- `site_root`: optional validated absolute web root (chars `[A-Za-z0-9._/-]`, no `..`); defaults to legacy `/home/<owner>/public_html/<dom>`.
- `create_user`: when true → `STEP_0_USER` runs `useradd -m -s /bin/bash "<owner>"` (idempotent `id -u` guard) + `usermod -aG www-data`.
- `starter`: `"index-html"` (default/legacy), `"index-php"` (PHP starter), `"app-dir"` (app/ folder only), `"none"` (import scaffolding without starter page).
- Webroot step now: `mkdir -p <web_root>` → starter scaffold → `chown -R <owner>:<owner> <web_root>` → `chmod 750 <web_root>`; legacy `chmod 750 /home/<owner>` only when no explicit `site_root`.
- Nginx server block uses `{listen_directives}` from `bind_ip`; `site_type` still `static` | `proxy` (+ legacy drupal/nextjs/django).

### Frontend wizard (`DomainInventoryPanel.tsx`)
Props: `activeServer`, `discoveredDomains`, `selectedDomain`, `onSelectDomain`, `onOpenDomainFiles`, `onOpenImporter(domain, targetDir)`, `onReportLoaded`, `onSelectDomainForAudit`, `onLog`. Button renamed `+ New Website / Subdomain`.
- **Mode toggle**: Primary Domain (domain input + include-www alias) vs Subdomain (Parent Domain dropdown from `discoveredDomains` filtered non-www → falls back to local scan report, Subdomain Prefix input, live `<prefix>.<parent>` FQDN preview). `computedFqdn` drives everything.
- **Ownership & Folder Isolation** (subdomain mode): Isolated User & Root (default) → owner = `sanitizeLinuxUser(fqdn)` (`[^a-z0-9]→_`, digit-prefix gets `s`, max 32 chars) + root `/var/www/<fqdn>/public_html`, `create_user: true`; Shared Parent User → owner = parent site's `owner_user` + root `/var/www/<parent>/subdomains/<prefix>/public_html`, `create_user: false`.
- **Bind IP Address dropdown**: "All Server IPs (*)" + `listServerIps` result (IPv4 with `• primary` marker + IPv6), probed when the wizard opens (`useEffect` on `[showWizard, activeServer?.host]`), with graceful fallback if probe fails.
- **Project Starter** (radio cards):
  - A — Create Website (Static / PHP): sub-choice index.html vs index.php; `site_type: static`, `starter: index-html|index-php`, root `<base>/public_html`.
  - B — Create App (Node.js / Python / Docker Proxy): upstream port input; `site_type: proxy`, `proxy_port`, `starter: app-dir`, root `<base>/app`.
  - C — Import Website Backup: `site_type: static`, `starter: none` scaffolding; after success calls `onOpenImporter(fqdn, siteRoot)`.
- `nginxPreviewText` reflects bind-IP listen directive, chosen site root, and proxy_pass when App starter selected. Submit disabled unless FQDN matches `^[a-z0-9.-]+\.[a-z0-9-]+$` (and SSL email valid when enabled).
- **Option C → Importer handoff**: `page.tsx` `onOpenImporter` sets `migrationImportPreset {id, domain, targetDir}`, clears `focusedSite`, switches to the Files tab; `MigrationStagingPanel` prop `importPreset` effect opens Tab 1 and prefills `importDomain` + new `importTargetDir` field ("Target Site Directory (restore destination)") beside archive path & domain.

---

## 8. One-Click Webmail Installer & Minecraft Server Manager

### Engine: `engine/diagnostics/webmail.py` → `diagnostics.webmail_plan`
- `WebmailInstallConfig { domain, client: "snappymail"|"roundcube", enable_ssl, certbot_email?, imap_host/port (127.0.0.1:993), smtp_host/port (127.0.0.1:587) }`.
- `build_webmail_plan(cfg)` → `{ summary, webmail_domain ("webmail.<domain>"), webmail_url, client, web_root ("/var/www/webmail.<domain>/public_html"), preview_commands, wrapped_execution_script }`.
- Script steps: `apt-get install php-fpm php-curl php-xml php-mbstring php-zip php-intl php-gd php-sqlite3` + PHP-FPM socket auto-detect; SnappyMail downloads `snappymail.eu/repository/latest.tar.gz` (fallback: GitHub latest release zip via API) and writes `data/_data_/_default_/domains/<domain>.json` (+ `default.json`) with IMAP SSL 127.0.0.1:993 / SMTP STARTTLS 127.0.0.1:587; Roundcube installs `roundcube-core roundcube-sqlite3` via debconf preseed (SQLite, includes `/etc/roundcube/debian-db-roundcube.php`) and writes `config/config.inc.php` with `ssl://` IMAP / `tls://` SMTP + random `des_key`; Nginx vhost (sites-available/conf.d fallback) → `try_files ... /index.php?$query_string`, PHP fastcgi via `snippets/fastcgi-php.conf`, `/data/` + Roundcube `config|temp|logs|SQL|bin` denied, dotfiles blocked except `.well-known`, `nginx -t` failure rolls back the vhost; optional `certbot --nginx --redirect -m <email> -d webmail.<domain>`.
- Placeholder-template pattern: scripts use `@@TOKEN@@` placeholders with `.replace()`; **sub-templates (client step / ssl step / firewall step) must be pre-substituted BEFORE insertion into the main template chain** (insertion after the chain leaves tokens unreplaced).

### Engine: `engine/games/minecraft.py` → `games.mc_install_plan`, `games.mc_control_plan`
- `MinecraftInstallConfig { server_name, engine: paper|vanilla|fabric, mc_version ("1.21.4" or "latest"), ram_gb, port (25565), motd, gamemode, difficulty, max_players, whitelist, accept_eula, open_firewall }` — `accept_eula` must be true or plan is rejected.
- Install script: Java 21 (`openjdk-21-jre-headless`) + curl/unzip/screen → isolated system user `minecraft` (`useradd -r -m -d /opt/minecraft -s /usr/sbin/nologin`) → server jar at `/opt/minecraft/<name>/server.jar` (Paper: PaperMC API v2 builds then fill.papermc.io v3 fallback; Vanilla: Mojang version manifest → `server.jar`; Fabric: meta.fabricmc.net loader/installer → server launcher jar; `latest` resolved via Mojang manifest) → `eula.txt` (`eula=true`) + `server.properties` (port, motd, gamemode, difficulty, max-players, white-list) → hardened systemd unit `/etc/systemd/system/minecraft-<name>.service` (`screen -DmS mc-<name> java -Xms/-Xmx<ram>G G1GC flags -jar server.jar nogui`, `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full`, `ProtectHome=true`, `ReadWritePaths`) → UFW/firewalld port open (tcp+udp) → `systemctl restart` + `is-active`.
- Returns `{ summary, server_name, service_name, server_dir, engine, mc_version, port, ram_gb, accept_eula, preview_commands, wrapped_execution_script }`.
- `MinecraftControlConfig { server_name, action: start|stop|restart|status|backup|whitelist_add|op_add, player? }` → control plans: start/stop/restart via `systemctl` + `is-active`; status via `systemctl is-active/show/status`; backup → `/tmp/scc_backups/mc_<name>.tar.gz` (`tar -czf ... world* server.properties`); whitelist_add/op_add via live console `su -s /bin/sh minecraft -c 'screen -S mc-<name> -p 0 -X stuff "whitelist add <player>$(printf "\r")"'` (player validated `[A-Za-z0-9_]{1,16}`, server must be active).

### CLI routing (`engine/cli.py`)
- `diagnostics.webmail_plan` → `build_webmail_plan(WebmailInstallConfig(**payload.get("config", payload)))`; `games.mc_install_plan` / `games.mc_control_plan` → same `payload.get("config", payload)` tolerant form (accepts both `{config:{...}}` manifest shape and flat payloads).

### Bridge (`src/lib/tauri-bridge.ts`)
- `buildWebmailPlan(config)` → `WebmailPlan`; `buildMinecraftInstallPlan(config)` → `MinecraftInstallPlan`; `buildMinecraftControlPlan(config)` → `MinecraftControlPlan` (+ `MinecraftControlAction` union).

### Frontend
- **`WebmailInstallerCard.tsx`** (mounted in Mail tab right after `SmarthostRelayCard`, keyed by effective domain so the domain selector re-seeds on focus change): domain `<select>` from `focusedSite` + `discoveredDomains` (free-text fallback), SnappyMail vs Roundcube cards, SSL checkbox + certbot email, Preview → Plan-Diff card (`preview_commands` + Approve & Install via `runSshScript`) → success banner with **Open Webmail ↗** link (`target="_blank"`).
- **`MinecraftServerPanel.tsx`** (`bg-[#0b1224]/80`, dedicated **Minecraft** tab in `WorkspaceTab` union + tabs array with cube icon, pane rendered after the Docker pane): Quick Setup Wizard (server name, engine select, version, port, max players, gamemode, difficulty, MOTD, RAM slider 2–16 GB, whitelist toggle, EULA checkbox gating the Preview button) → install Plan-Diff-Approve card → Live Server Controls (target server name, Start/Stop/Restart/Status/💾 World Backup buttons, Player Name + Add to Whitelist / Grant OP, all built via `games.mc_control_plan` → compact Plan-Diff card → Approve & Run; parses `systemctl is-active` output into ACTIVE/INACTIVE/FAILED status badge; last output shown in mono `<pre>`).

### Manifest & AI Co-Pilot
- `ai_tools_manifest.json` v1.1 (11 tools) adds `diagnostics.webmail_plan` and `games.mc_install_plan`. `AiCoPilotPanel.tsx` `ENGINE_ACTION_NAMES` whitelist mirrors the manifest exactly (verified 11 == 11); `buildEnginePlan` handles both via `buildWebmailPlan` / `buildMinecraftInstallPlan` (mc engine/gamemode/difficulty values validated as literal unions).

### Verification snapshot
- Engine smoke: all cases via `engine/venv/bin/python engine/cli.py` → `ok:true`, zero leftover `@@` tokens, every generated script passes `bash -n`; negative cases (no EULA, bad player, SSL without email) rejected.
- `npx tsc --noEmit` exit 0, `npm run build` exit 0, `cargo check` exit 0, ESLint unchanged at baseline 13 errors / 2 warnings.

---

## 9. Off-Site Cloud Backup Sync (rclone)

### Engine: `engine/migrator/cloud_backup.py` → `migrator.cloud_backup_setup`, `migrator.cloud_backup_sync`
- `PROVIDER_PRESETS` map (`cloudflare` → rclone provider `Cloudflare`, endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`; `backblaze` → `Backblaze`, `https://s3.us-west-004.backblazeb2.com`, `us-west-004`; `aws` → `AWS`, `https://s3.us-east-1.amazonaws.com`, `us-east-1`; `wasabi` → `Wasabi`, `https://s3.us-east-1.wasabisys.com`, `us-east-1`; `other` → `Other` requiring explicit endpoint). Fixed remote name `scc_offsite` (`REMOTE_NAME`).
- `CloudBackupSetupConfig { provider, endpoint, access_key_id, secret_access_key, region, bucket, remote_prefix, retention_days?, enable_daily_cron, local_dir (/tmp/scc_backups) }`. Validation: bucket `[A-Za-z0-9._-]{2,63}`, prefix/local_dir path-sanitized, region `[a-z0-9-]+`, endpoint must be `http(s)://…` (AWS may be blank → derived `https://s3.<region>.amazonaws.com`), access key id charset, secret single-line ≥8 chars.
- `build_rclone_setup_plan(cfg)` steps: install rclone if missing (rclone.org install script, apt fallback) → write/refresh `[scc_offsite]` block in `$HOME/.config/rclone/rclone.conf` (awk section strip + quoted heredoc, chmod 600; `type = s3`, `provider`, `env_auth = false`, credentials, region, endpoint, `acl = private`) → verify with `rclone lsd scc_offsite:<bucket>` → `rclone mkdir scc_offsite:<bucket>/<prefix>` → optional `rclone delete --min-age <N>d` retention → optional cron `0 3 * * * $RCLONE_BIN copy /tmp/scc_backups scc_offsite:<bucket>/<prefix> --log-file /tmp/scc_rclone_sync.log --log-level INFO` (+ `&& delete --min-age Nd` when retention set), installed idempotently via `crontab -l | grep -v 'SCC-RCLONE-SYNC'` marker. Returns `{ summary, remote_name, remote_target, provider, provider_label, rclone_provider, endpoint, region, bucket, remote_prefix, retention_days, daily_cron, local_dir, preview_commands, wrapped_execution_script, revert_commands, wrapped_revert_script }`. **`secret_access_key` appears as `<REDACTED>` in `preview_commands` only; the real secret lives in `wrapped_execution_script` (quoted heredoc).**
- Revert script: strips `[scc_offsite]` from rclone.conf + removes `SCC-RCLONE-SYNC` cron line.
- `CloudBackupSyncConfig { bucket, remote_prefix, direction: push|pull, local_dir, mode: copy|sync }`; `build_rclone_sync_plan(cfg)`: push → `rclone <copy|sync> /tmp/scc_backups scc_offsite:<bucket>/<prefix> --fast-list --transfers 4 --checkers 8` + `rclone lsl` listing; pull → `rclone copy scc_offsite:<bucket>/<prefix> /tmp/scc_backups` (always copy) + `ls -lh` listing. Both guard with `ERR_RCLONE_NOT_INSTALLED` when rclone missing. Returns `{ summary, direction, bucket, remote_prefix, remote_target, local_dir, mode, preview_commands, wrapped_execution_script }`.
- CLI routing: `migrator.cloud_backup_setup` / `migrator.cloud_backup_sync` → `**payload.get("config", payload)` tolerant form.

### Bridge (`src/lib/tauri-bridge.ts`)
- `CloudBackupProvider` union + `CloudBackupSetupPlan` / `CloudBackupSyncPlan` interfaces; `buildCloudBackupSetupPlan(config)` and `buildCloudBackupSyncPlan(config)` → `run_engine_action`.

### Frontend (`src/components/CloudBackupSyncCard.tsx`, mounted in Files/Backups tab directly below `MigrationStagingPanel`, keyed by `activeProfile.id`/host so the prefix re-seeds per server)
- Props: `activeServer`, `onLog?`. Styled `bg-[#0b1224]/80`.
- **Quick Provider Presets**: Cloudflare R2 / Backblaze B2 / AWS S3 / Wasabi buttons pre-fill endpoint template (e.g. `https://ACCOUNT_ID.r2.cloudflarestorage.com`) + region.
- **Configuration Form**: Bucket Name, Endpoint URL, Region, Server Prefix (defaults `activeServer?.label || activeServer?.host`), Access Key ID, Secret Access Key (password input), optional Retention (days), checkbox **“Enable Automated Daily Off-Site Sync (3:00 AM)”** with live cron preview; **Preview Plan** → setup Plan-Diff card (`preview_commands` masked, **Approve & Configure on <host>** via `runSshScript`, plus **Remove Remote & Disable Cron** running `wrapped_revert_script`).
- **After setup succeeds**: `configured {bucket, prefix}` state enables **Cloud Sync Quick Actions**: **⬆ Push Backups Off-Site Now** / **⬇ Pull Off-Site Archives to Server** → `buildCloudBackupSyncPlan` → compact Plan-Diff card → **Approve & Run** via `runSshScript` → output `<pre>` console; all actions log via `onLog("cloud-backup", …)`.

### Manifest & AI Co-Pilot
- `ai_tools_manifest.json` **v1.2 (13 tools)** adds `migrator.cloud_backup_setup` and `migrator.cloud_backup_sync`; `AiCoPilotPanel.tsx` `ENGINE_ACTION_NAMES` mirrors the manifest exactly (verified 13 == 13); `buildEnginePlan` maps setup → `buildCloudBackupSetupPlan` (ssh_plan incl. `revertScript` “Remove Remote & Disable Cron”) and sync → `buildCloudBackupSyncPlan`.

### Verification snapshot
- Engine smoke (`/tmp/scc_cloud_smoke.py`): 7 plan cases OK (R2+cron+retention, B2 defaults, AWS derived endpoint, Wasabi, push copy, push sync, pull), secret absent from previews & `<REDACTED>` present, secret present in script, all scripts + revert scripts pass `bash -n`, 5 negative cases rejected.
- `npx tsc --noEmit` exit 0, `npm run build` exit 0, `cargo check` exit 0, ESLint baseline unchanged (13 errors / 2 warnings).

---

## 10. Dovecot Virtual Auth — Installer Fix & Repair Plan

### Problem
- `99-scc-mail.conf` (written by `mail_stack.rs::build_install_mail_stack_command`) defines `passdb passwd-file → /etc/dovecot/users` (scheme SHA512-CRYPT) + `userdb static (uid/gid vmail, home=/var/mail/vhosts/%d/%n)` + the Postfix `private/auth` socket — but the installer never touched `/etc/dovecot/conf.d/10-auth.conf`, where Ubuntu ships `!include auth-system.conf.ext` active and `#!include auth-passwdfile.conf.ext` commented. On hosts where auth-system is unavailable/disabled Dovecot fails with **“No passdbs specified in configuration file”**; small local LLMs tend to propose `driver = pam`, which is wrong for virtual mailboxes.

### Rust fixes (`src-tauri/src/mail_stack.rs`, `src-tauri/src/mail.rs`)
- `mail_stack.rs` now exports:
  - `DOVECOT_AUTH_PASSWDFILE_EXT` — canonical `auth-passwdfile.conf.ext` content: `passdb { driver = passwd-file; args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users }` + `userdb { driver = static; args = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n }`.
  - `build_dovecot_auth_fix_snippet()` — idempotent shell block (sudo convention matching the mail scripts): comments out `!include auth-system.conf.ext` via `sed -E`, deletes any existing/commented `auth-passwdfile.conf.ext` include and appends `!include auth-passwdfile.conf.ext`, writes `auth-passwdfile.conf.ext` via quoted heredoc (`SCC_DOVECOT_EOF`), `chmod 644`, then `sudo doveconf -n >/dev/null` (fails fast — never silently falls back to PAM).
- `build_install_mail_stack_command` runs the snippet right after writing `99-scc-mail.conf` (before starting `dovecot`).
- `build_create_mailbox_command` (used by `create_server_mailbox`) runs the same snippet before `systemctl reload postfix dovecot`.
- `mail.rs::save_virtual_mailbox` (VirtualMailManager path) python script now includes `ensure_dovecot_virtual_auth()` (runs before postmap/reload) — **hardened** after a real `CalledProcessError: ['sudo','-n','doveconf','-n'] exit 1` failure:
  - `sudo_denied(stderr)` detects passwordless-sudo problems (`a password is required`, `terminal is required`, `not allowed to run sudo`, `may not run sudo`, `not in the sudoers`); `sudo_fail_hint(args, stderr)` returns an actionable message explaining NOPASSWD sudoers is missing for the SSH user (with the exact failing `sudo -n …` command and sudo's stderr); `sudo_step(args, input_text)` wraps every `sudo -n` call and raises that message instead of a bare CalledProcessError.
  - ALWAYS (re)writes `/etc/dovecot/conf.d/auth-passwdfile.conf.ext` with BOTH `passdb` (`driver = passwd-file`, `args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users`) AND `userdb` (`driver = static`, `args = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n`) — no longer only "if missing" — so saving a mailbox can never leave Dovecot without a passdb.
  - Patches `10-auth.conf` (auth-system → `#!include`, dedupe + append `!include auth-passwdfile.conf.ext`); if `sudo -n test -f` is denied → raises sudo hint, if the file is genuinely absent it continues (99-scc-mail.conf still supplies passdb).
  - `doveconf -n` is now run with captured stdout/stderr: sudo denial → NOPASSWD hint; output containing `No passdbs specified` → tells user to run `diagnostics.dovecot_auth_repair`; other failure → includes exit code + doveconf stderr; success without `driver = passwd-file` → explicit "no passwd-file passdb active" error.
  - The try/except around `ensure_dovecot_virtual_auth()` prints `SCC_DOVECOT_AUTH_ERROR: <one-line message>` to stdout and exits 1; Rust `save_virtual_mailbox` scans `output` for that prefix and returns `Failed to save mailbox <email>: <detail>` so the UI shows the actionable cause instead of a generic message.
- Mock-verified patch transform: active `!include auth-system.conf.ext` → `#!include auth-system.conf.ext`; `#!include auth-passwdfile.conf.ext` replaced by single active `!include auth-passwdfile.conf.ext` at EOF; idempotent across repeated runs.

### Engine: `engine/diagnostics/dovecot_repair.py` → `diagnostics.dovecot_auth_repair`
- `DovecotAuthRepairConfig { users_file (/etc/dovecot/users), mail_home (/var/mail/vhosts/%d/%n), vmail_user (vmail), vmail_group (vmail), restart_dovecot (true) }` — path validators (absolute, no `..`, `%` allowed in mail_home) + unix account-name validator.
- `build_dovecot_auth_repair_plan(cfg)` returns `{ summary, users_file, mail_home, vmail_user, vmail_group, auth_conf, passwdfile_conf, preview_commands, wrapped_execution_script, revert_commands, wrapped_revert_script }`.
- Script flow: backup `10-auth.conf` → `.scc.bak` (+ `auth-passwdfile.conf.ext` → `.scc.bak`; creates a minimal auth conf if missing) → ensure users file exists (0640 root:dovecot) → write `auth-passwdfile.conf.ext` (passdb passwd-file SHA512-CRYPT + userdb static vmail) → patch `10-auth.conf` (comment `!include auth-system.conf.ext`, dedupe + append `!include auth-passwdfile.conf.ext`) → `doveconf -n` validation: on non-zero exit or output containing `No passdbs specified` or missing `driver = passwd-file` → restore both `.scc.bak` backups and exit 1 with `ERR_*_ROLLING_BACK`; warns if `driver = pam` still present (never adds it) → restart dovecot (optional) + `is-active`. Revert script restores `.scc.bak` files, re-validates `doveconf -n`, restarts dovecot.
- CLI routing: `diagnostics.dovecot_auth_repair` → `DovecotAuthRepairConfig(**payload.get("config", payload))`.

### Manifest & AI Co-Pilot
- `ai_tools_manifest.json` **v1.3 (14 tools)** adds `diagnostics.dovecot_auth_repair`; description begins **“Use when logs show 'No passdbs specified' or Dovecot virtual mailbox auth failures.”** and explicitly says **NEVER propose `driver = pam` / system-user auth for virtual domains**.
- `src/lib/tauri-bridge.ts`: `DovecotAuthRepairPlan` + `buildDovecotAuthRepairPlan(config?)`.
- `AiCoPilotPanel.tsx`: whitelist mirrors manifest (verified 14 == 14); `buildEnginePlan` maps the action to an `ssh_plan` with `rollback` + `revertScript` (“Restore Previous Dovecot Auth Config”).

### Anti-hallucination hardening (example-IP parroting)
- The legacy `[SCC_ACTION]` few-shot examples actually live in `AiCoPilotPanel.tsx::buildContextSummary()` (sent as `server_context`), not in `ai.rs`. The `ban_ip` example target was a literal `203.0.113.45` and small local models parroted it while diagnosing Dovecot errors (emitting bogus `ban_ip` / `ufw_deny_port` actions). It is now replaced with `<ATTACKER_IP_FROM_LOG>` everywhere (grep confirms zero remaining `203.0.113.45`).
- The strict rule sentence is injected in BOTH prompt paths: `ai.rs::build_system_prompt()` (system prompt) and `AiCoPilotPanel.tsx` `[SCC_ACTION]` protocol text (server context, where the few-shot lives).
- Defense in depth in `AiCoPilotPanel.tsx`: `isValidIpOrCidr(raw)` helper validates IPv4/IPv6 (+ optional `/prefix`, rejects `<…>` placeholders/whitespace); `handleVerifyAndApplyAction` now refuses `ban_ip` targets and non-empty `ufw_*` `sourceIp` values that are not syntactically valid IPs/CIDRs before calling `controlFail2ban` / `addUfwPortRule`.

### Verification snapshot
- Dovecot smoke (`/tmp/scc_dovecot_smoke.py`): default + custom no-restart plans `ok:true`, no leftover `@@` tokens, repair + revert scripts pass `bash -n`, required lines present (`!include auth-passwdfile.conf.ext`, `sed` disabling auth-system, `driver = passwd-file`, `doveconf -n`, `.scc.bak`), no `driver = pam` emitted, 4 negative cases rejected; cloud + webmail/Minecraft engine smokes still green.
- `cargo check` exit 0, `npx tsc --noEmit` exit 0, `npm run build` exit 0, ESLint unchanged at baseline (13 errors / 2 warnings).

---

## 11. Device Auto-Connect — Well-Known Autoconfig XML & Apple `.mobileconfig`

### Rust (`src-tauri/src/mail.rs`, registered in `lib.rs`)
- `build_mail_autoconfig_xml(domain, mail_hostname?)` → Thunderbird/Android `config-v1.1.xml`: `emailProvider id=<domain>`, `incomingServer type="imap"` `mail.<domain>` port 993 `SSL`, `outgoingServer type="smtp"` port 587 `STARTTLS`, `username %EMAILADDRESS%`, `authentication password-cleartext`; validates domain + host via `is_valid_domain`.
- `build_publish_mail_autoconfig_command(domain, mail_hostname?)` → SSH script (sudo convention): writes `/var/www/scc-autoconfig/<domain>/config-v1.1.xml` + shared Nginx snippet `/etc/nginx/snippets/scc-mail-autoconfig.conf` (`location = /.well-known/autoconfig/mail/config-v1.1.xml { default_type application/xml; alias /var/www/scc-autoconfig/$host/config-v1.1.xml; }` — exact-match location wins over dotfile-deny regexes), finds the vhost via `grep -rlE "^[[:space:]]*server_name[^;]*[[:space:]]<domain_re>([[:space:]]|;)" /etc/nginx/sites-available /etc/nginx/conf.d`, backs it up to `.scc.bak`, injects `include /etc/nginx/snippets/scc-mail-autoconfig.conf;` right after the matching `server_name` line via awk (idempotent: skips if include already present; rolls back if insertion failed), then `nginx -t` (rolls back vhost on failure) and `systemctl reload nginx`; finishes `AUTOCONFIG_PUBLISHED:https://<domain>/.well-known/...`.
- Tauri commands: `render_mail_autoconfig_xml(domain, mail_hostname?) -> String` (sync preview) and `publish_mail_autoconfig(app, host, port, username, key_id, domain, mail_hostname?)` (async SSH publish; logs step `"mail"`).
- Bridge: `renderMailAutoconfigXml({domain, mail_hostname?})`, `publishMailAutoconfig({host, port, username, key_id, domain, mail_hostname?})`.

### Shared TS helpers (`src/lib/mail-autoconnect.ts`)
- `xmlEscape`, `randomUuid` (crypto.randomUUID + insecure-context fallback), `buildMailAutoconfigXml(domain, mailHost)` (client-side mirror for local XML download), `buildAppleMobileConfigXml({email, user, domain, mailHost, displayName?, password?})` → `com.apple.mail.managed` payload (IMAP 993 SSL, SMTP 587, `OutgoingPasswordSameAsIncomingPassword`, optional embedded passwords, identifiers `org.scc.mail.<domain>.<user>` / `org.scc.profile.<domain>.<user>`), `triggerFileDownload(filename, content, mime)`.
- `VirtualMailManager.tsx` was refactored to use these helpers for its existing "Mobile Auto-Config" modal (removes inline XML templates, fixes escaping, adds UUID fallback).

### UI (`MailServerPanel.tsx` — "Device Auto-Connect Setup" card in the Mail tab)
- State: `acDomain` (seeded from `focusedSite` / `discoveredDomains[0]` / scan default), `acMailbox`, `acDisplayName`, `acPreviewXml`, `acBuildingPreview`, `acPublishing`, `acNotice`, `acError`; derived `effectiveAcDomain`, `effectiveAcHost` (reuses `mailHostname`, default `mail.<domain>`), `mailboxOptions` from `report.mailboxes`.
- Domain select (union of `dkimDomainOptions`) + Mail Server Hostname input + **Preview XML** (`renderMailAutoconfigXml` → mono `<pre>`) + **Publish Autoconfig** (`publishMailAutoconfig` → success/error notice, logs `"mail"`).
- Mailbox select (from scanned `report.mailboxes`, free-text fallback) + optional Sender Display Name + **Download Apple .mobileconfig** (`buildAppleMobileConfigXml` + `triggerFileDownload`, filename `<user>_<domain>.mobileconfig`, logs `"mail"`); hint line explains one-tap install + password prompt.
- Device usage: Thunderbird/Android auto-discover `mail.<domain>` (IMAP 993 SSL / SMTP 587 STARTTLS) from the well-known URL; iPhone/iPad/Mac install the `.mobileconfig` in one tap.

### Verification snapshot
- Extracted the embedded `save_virtual_mailbox` python + publish bash script from `mail.rs` and validated: `ast.parse` OK (both passdb+userdb + sudo hint code present), `bash -n` OK; mock-Nginx test confirmed the vhost grep matches `example.com.conf` (not `notexample.com.conf`), awk inserts the include after `server_name`, and re-runs are idempotent.
- `cargo check` exit 0, `npx tsc --noEmit` exit 0, `npm run build` exit 0, ESLint unchanged at baseline (13 errors / 2 warnings).

---

## 12. AI Co-Pilot: Deterministic Log Pre-Scrubber & Two-Stage Double-Chain (6 GB VRAM)

### `src-tauri/src/ai.rs` — `preprocess_log_context(raw) -> PreprocessedLog { original_lines, output_lines, scrubbed }`
- Pure Rust, no `regex` crate (byte-level manual parsing): `skip_iso_timestamp` (`YYYY-MM-DD[T ]HH:MM:SS[.fff][Z|±HH[:MM]]`), `skip_bsd_syslog_timestamp` (`Dec 26 21:17:04` / `Dec  6 21:17:04`), `split_daemon_prefix` (`daemon[123]:` → `daemon:`), `strip_uptime_bracket` (kernel `[ 1234.567890]`), `normalize_log_line`.
- `normalize_log_line` only rewrites lines that look like log lines (leading timestamp, or explicit `daemon[pid]:` bracket) so context lines like `Active Server: web01 (...)` pass through untouched. Syslog `host daemon[pid]: msg` → `daemon: msg`.
- `preprocess_log_context` counts identical normalized lines and emits `[xN] line` at first occurrence (e.g. `[x42] kernel: [UFW BLOCK] IN=eth0 SRC=… DPT=25`), preserves every unique IP/port/error string, caps at 400 unique lines with an omission note. Called on `server_context` in `run_ai_prompt` for ALL providers (logs shrink 50–70%+); emits an `ai-chain` stat line when it shrinks the context.
- Unit tests in `ai.rs` (`#[cfg(test)] mod tests`): timestamp/host/PID stripping + `[x2]` collapsing + non-log line preservation; unique IPs/ports kept.

### Double-chain pipeline (`run_ai_prompt(app: Option<&tauri::AppHandle>, req)`)
- `AiChatRequest` gained `double_chain: Option<bool>` + `triage_model: Option<String>` with `#[serde(alias = "doubleChain")]` / `#[serde(alias = "triageModel")]`; `lib.rs::ask_ai_copilot(app: AppHandle, request)` passes `Some(&app)` so `emit_log(app, "ai-chain", …)` reaches the UI. Ollama default model when blank is now `gemma2:9b`.
- Trigger: `provider == "ollama" && double_chain.unwrap_or(false)` → `run_double_chain(...)`:
  - **Stage 1** — `call_ollama_chat(..., &triage_model [default qwen2.5:3b], ..., keep_alive: Some(0))` with `STAGE1_TRIAGE_SYSTEM_PROMPT` (outputs ONLY a Triage Digest: `VERBATIM_IPS / PORTS / SERVICES / ERRORS / KEY_FACTS`; forbids invented/RFC 5737 placeholder IPs and `<ATTACKER_IP_FROM_LOG>`; no commands/JSON). `keep_alive: 0` tells Ollama to evict Stage 1 from VRAM immediately.
  - **VRAM Clear Gate** — `wait_for_ollama_unload` polls `GET {base}/api/ps` every 300 ms up to 5 s until `triage_model` (name matches exact/`:latest`/`name:`/`/{target}`) is no longer listed; on timeout or unreachable `/api/ps` the caller sleeps an 800 ms fallback. Emits `ai-chain` lines for each transition.
  - **Stage 2** — `call_ollama_chat` with primary `model` + full `build_system_prompt()` (manifest) and a user message containing ONLY `=== STAGE 1 TRIAGE DIGEST === … END ===` + original question (raw logs never sent to Stage 2). Returns `AiChatResponse { provider: "ollama", model: primary_model, reply }`.
- Helper `emit_ai_chain` → `crate::ssh::emit_log(handle, "ai-chain", line, false)`; non-chain ollama path reuses `call_ollama_chat` with the pre-scrubbed `full_user_message`.

### Frontend (`AiCoPilotPanel.tsx`, `tauri-bridge.ts`)
- `AiChatRequest` TS interface adds `double_chain?/triage_model?` + camelCase `doubleChain?/triageModel?`; `handleSendPrompt` captures `contextSummary` once, sends `doubleChain: true` + `triageModel` when Ollama + toggle on, stores `groundingText = contextSummary + user prompt` on the assistant `ChatMessage`, and appends `• DOUBLE-CHAIN` to the provider label.
- Header (Ollama only): **“Double-Chain (6GB VRAM)”** toggle + Stage 1 Triage Model input (`qwen2.5:3b`); primary model auto-preference picks `gemma2:9b` when present in `ollamaStatus.models` (`refreshOllama` + `handleProviderChange`). Stage chip bar `Stage 1 Triage → VRAM Clear Gate → Stage 2 Planner` with active (pulse)/done (✓) states, driven by `onProvisionLog` filtering `step === "ai-chain"` (vram-gate checked before stage-1 regex so “VRAM clear gate passed — Stage 1 unloaded” maps to the gate); transcript “sending” line mirrors the active stage.
- **Deterministic post-model guardrail** (render-time, independent of model behaviour): `isRfc5737PlaceholderIp` (203.0.113.*, 198.51.100.*, 192.0.2.*), `ipAppearsVerbatimInContext` (token-boundary substring check against `groundingText`), `isGroundedIpAllowed`, `legacyActionGuardPass` (ban_ip target, ufw_* sourceIp), `engineActionGuardPass` (firewall.execution_plan `rule.source_ip`), plus `legacyActionDedupeKey` / `engineActionDedupeKey` dedupe via per-render `seenLegacyActionKeys` / `seenEngineActionKeys` sets (repeated cards across the transcript collapse). Discarded actions surface as an amber “Guardrail: discarded N action(s)…” note.

### Verification snapshot
- `cargo test --lib ai::tests` → 2 passed (pre-scrubber strip/collapse + unique IP/port preservation).
- `cargo check` exit 0, `npx tsc --noEmit` exit 0, `npm run build` exit 0, ESLint unchanged at baseline (13 errors / 2 warnings).