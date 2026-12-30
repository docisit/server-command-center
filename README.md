# Sentinel WatchDawg — Server Command Center (Lil Dawg on Guard)

**Sentinel WatchDawg (Server Command Center)** is a zero-agent, desktop-first Linux server management console and AI Co-Pilot built with **Tauri v2 (Rust)**, **Next.js**, and a **Python diagnostic & RAG engine**.

Manage Ubuntu 24.04 and CentOS/RHEL 9 servers over hardened SSH using OS Keychain-isolated credentials, **Plan -> Diff -> Approve** AI remediation, and a structured 80+ file sysadmin knowledge base.

---

## Key Features

- **Zero-Agent SSH & OS Keychain Vault:** Connects directly over SSH (including hardened non-standard ports like `22`) with private keys encrypted inside your native OS Keychain (`libsecret`, Windows Credential Manager, or macOS Keychain).
- **Double-Chain AI Co-Pilot (Local 6 GB VRAM + Hybrid Token-Saver):**
  - **Stage 1 (Triage):** A lightweight local Ollama model (`qwen2.5:3b`, ~1.9 GB) compresses pre-scrubbed logs into a ~300-character factual **Triage Digest**—evicting itself from VRAM (`keep_alive: 0`) before Stage 2 loads, keeping raw logs off cloud APIs, and cutting API token usage by 85–95%.
  - **Stage 2 (Reasoning & Action Plan):** Routes the compact digest + matched Playbook to either a local Ollama planner (`gemma2:9b` ~5.4 GB or `qwen2.5-coder:7b` ~4.7 GB) or your own **OpenAI, Anthropic Claude, or Google Gemini** API key.
  - **Plan -> Diff -> Approve:** Every file edit or system command is previewed with diffs and explicit user confirmation before execution.
- **Full-Stack Server Management Panels:**
  - **Web & Runtimes:** Nginx, Apache, PHP-FPM, Composer/Drush (Drupal `settings.php` `0444`/`0555` hardening), Node.js, and PM2 (`ecosystem.config.js` & `.env.production` auto-discovery).
  - **Databases:** PostgreSQL & MariaDB/MySQL user/privilege management, localhost binding checks, and Co-Pilot DB security audits.
  - **Security & Networking:** UFW / firewalld with 60-second dead-man rollback protection, Fail2ban jail audits, WireGuard VPN server & peer generator, Let's Encrypt SSL monitoring, and on-demand ClamAV, Lynis, Trivy, and rkhunter scanners.
  - **Mail Stack & DNS:** Postfix, Dovecot, OpenDKIM, SPF/DKIM/DMARC/PTR diagnostics, and Cloudflare DNS zone bridge.
  - **Backups, Migrator & Fleet:** Isolated per-subdomain backups, `rclone` cloud sync, Plesk/cPanel/Virtualmin site migration, Docker & Swarm mesh, and Minecraft server management.

---

## Quick Start

### Option 1: One-Click Desktop Installer
Download the latest release for your OS from **GitHub Releases**:
- **Ubuntu / Debian:** `Server Command Center_<ver>_amd64.deb`
  ```bash
  sudo apt install ./"Server Command Center_0.1.0_amd64.deb"


### Setting Up the AI Co-Pilot (Local Ollama & Hybrid Cloud)  ###


1. Install Ollama (Local Workstation or LAN GPU Server)

Install Ollama on your workstation (or a dedicated LAN GPU box such as http://192.168.10.100:11434):
• Linux:bash
curl -fsSL https://ollama.com | sh
Use code with caution.
• macOS / Windows: Download the installer from ollama.com.

2. Pull the Stage 1 & Stage 2 Models

Sentinel WatchDawg's Double-Chain pipeline is tuned for 6 GB+ VRAM GPUs by running Stage 1 and Stage 2 sequentially with automatic VRAM eviction in between:
• Stage 1 (Required for Double-Chain Triage — 1.9 GB):bash
ollama pull qwen2.5:3b
Use code with caution.
• Stage 2 (Choose Your Primary Planner Model):
	• Best overall sysadmin & security reasoning (5.4 GB):bash
ollama pull gemma2:9b
Use code with caution.
	• Fastest code, config & shell generation (4.7 GB):bash
ollama pull qwen2.5-coder:7b
Use code with caution.
(Tip: If running Ollama on another machine on your LAN, set OLLAMA_HOST=0.0.0.0:11434 on the Ollama host and enter http://<lan-ip>:11434 in Sentinel WatchDawg's AI Co-Pilot settings.)

3. Configure Double-Chain in Sentinel WatchDawg

1. Open the AI Co-Pilot panel and click Endpoint & Keys (or refresh Ollama).
2. Local Private Mode:
	• Select Local Ollama (Private).
	• Set Stage 2 Model to gemma2:9b or qwen2.5-coder:7b.
	• Check Double-Chain and verify Stage 1 Triage is set to qwen2.5:3b.
3. Hybrid Token-Saver Mode (Local Stage 1 + Cloud API Stage 2):
	• Keep Ollama running locally with qwen2.5:3b pulled.
	• Select OpenAI, Anthropic, or Gemini as your Stage 2 provider and save your API key into your OS Keychain.
	• Keep Double-Chain (qwen2.5:3b) enabled—Stage 1 strips and summarizes raw logs locally on your GPU first, sending only the compact ~300-character Triage Digest to your cloud API.

Community Knowledge Pool (Contributing New Cards)

Sentinel WatchDawg's Co-Pilot is powered by structured JSON knowledge cards under engine/memory/knowledge/:

Folder	Purpose	Filename Convention
config/
	Config files on disk (key_fields, common_issues, fixes, do_not_flag)	<stem>.json
app/
	Installable server software (detect, install, verify, rollback)	app-<name>.json
concepts/
	UI panels & architectural concepts (key_ideas, common_questions)	<stem>.json
os/
	OS profiles & package/service conventions	<os>-<ver>.json
playbooks/
	Multi-step diagnostic & setup runbooks (tags, steps, do_not_flag)	<playbook_id>.json


How to Contribute a Knowledge Card

1. Add or update your .json card in the appropriate folder under engine/memory/knowledge/.
2. Register the entry in engine/memory/knowledge/index.json.
3. Run the automated validator before opening a Pull Request:bash
python3 scripts/validate_knowledge.py
Use code with caution.
4. Open a Pull Request—GitHub Actions will automatically validate your JSON schema and related cross-references so every Sentinel WatchDawg user benefits from the shared knowledge pool.

---

### Quick Check Before Pushing
Remember to replace `docisit` in the `git clone` URL inside `README.md` with your actual GitHub username before running `git add README.md && git commit -m "docs: add Sentinel WatchDawg README with Ollama model & knowledge pool guide" && git push`.


