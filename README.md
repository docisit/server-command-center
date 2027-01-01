<div align="center">
  <img src="public/scc.png" alt="Server Command Center Banner" width="720" />
  <h1>Server Command Center (SCC)</h1>
  <p><strong>A standalone, local-first desktop command center for managing Ubuntu Server, CentOS, and Linux infrastructure—with zero server-side agents. Scroll down for First-Time Run Instructions.</strong></p>

  <p>
    <a href="https://github.com/docisit/server-command-center/blob/main/LICENSE">
      <img src="public/screenshots/gnu-affer--general-public-lic-v3.png" alt="License: AGPL-3.0-or-later" />
    </a>
    <a href="https://github.com/docisit/server-command-center/releases/tag/v0.1.6>
      <img src="public/scc.png" alt="Release v0.1.6" />
    </a>
  </p>
</div>

### 1. Direct Downloads (`v0.1.6` — Compiled via GitHub Actions)

Click your operating system below to download the installer directly (or view all assets & SHA-256 checksums on the **[v0.1.6 Release Page](https://github.com/docisit/server-command-center/releases/tag/v0.1.6)**):

| Operating System | Architecture | Direct Download | Install Command / Notes |
| :--- | :--- | :--- | :--- |
| **Ubuntu / Debian** | `x86_64` | **[Server.Command.Center_0.1.6_amd64.deb](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_amd64.deb)** (41.9 MB) | `sudo apt install ./Server.Command.Center_0.1.6_amd64.deb` |
| **CentOS / RHEL / Fedora** | `x86_64` | **[Server.Command.Center-0.1.6-1.x86_64.rpm](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center-0.1.6-1.x86_64.rpm)** (42 MB) | `sudo dnf install ./Server.Command.Center-0.1.6-1.x86_64.rpm` |
| **Linux (Portable)** | `x86_64` | **[Server.Command.Center_0.1.6_amd64.AppImage](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_amd64.AppImage)** (116 MB) | `chmod +x Server.Command.Center_0.1.6_amd64.AppImage` |
| **Windows (10 / 11)** | `x64` | **[Server.Command.Center_0.1.6_x64-setup.exe](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_x64-setup.exe)** (26.5 MB) • **[.msi](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_x64_en-US.msi)** (28.5 MB) | Double-click installer (`More info -> Run anyway` if SmartScreen prompts) |
| **macOS (Apple Silicon M1–M4)** | `aarch64` | **[Server.Command.Center_0.1.6_aarch64.dmg](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_aarch64.dmg)** (27.1 MB) | Open `.dmg` and drag to Applications |
| **macOS (Intel)** | `x86_64` | **[Server.Command.Center_0.1.6_x64.dmg](https://github.com/docisit/server-command-center/releases/download/v0.1.6/Server.Command.Center_0.1.6_amd64.AppImage)** (28.3 MB) | Open `.dmg` and drag to Applications |

---

## Why Server Command Center?

Most server control panels force you to install heavy daemons, databases, or web agents directly on your production servers—increasing attack surface and consuming RAM. **Server Command Center runs 100% locally on your workstation** (built with **Rust / Tauri v2**, **Next.js**, and a standalone **Python diagnostic & RAG engine sidecar**) and connects to your servers over standard SSH.

* **Zero Server-Side Agents:** Connects agentlessly over SSH with Strict TOFU host fingerprint verification and OS Keychain credential/Ed25519 key storage.
* **Built for Ubuntu Server & CentOS:** Designed from the ground up for Ubuntu LTS (`22.04` / `24.04`) and CentOS/RHEL-family (`8` / `9`) bare-metal and VPS machines, with additional Linux distributions and OS upgrade workflows actively expanding.
* **Stateless Live Telemetry:** Inspects live system health, systemd services, firewall rules (`UFW` / `firewalld`), Nginx, SSL/Certbot, databases, and logs without leaving footprint files behind.
* **Double-Chain AI Co-Pilot with Sandbox & 4-Way Confidence Gates:** Pairs local Ollama triage with local or cloud AI providers using domain-scoped tool filtering, isolated LXC/namespace dry-runs, a **4-way confidence Approve/Deny** console, an 80+ file structured sysadmin knowledge base, and 60-second firewall/SSH auto-rollback safety switches.

---

## Screenshots

| Fleet Management & Live Telemetry | Security Audit & Hardening |
| :---: | :---: |
| ![Fleet Management](public/screenshots/Fleet-Management.png) | ![Security Audits](public/screenshots/security-audits.png) |
| **AI Co-Pilot (Plan -> Diff -> Approve)** | **UFW / firewalld & Fail2ban Controls** |
| ![AI Verify & Apply Plan](public/screenshots/ai-verify-apply-plan.png) | ![UFW & Fail2ban](public/screenshots/ufw-firewall-Fail2ban-controls.png) |

<details>
<summary><strong>Click to view more screenshots (OS Health, Docker Swarm, Mail Stack, Backups & WireGuard)</strong></summary>
<br />

| OS Health & Upgrades | Docker & Swarm Mesh |
| :---: | :---: |
| ![OS Health](public/screenshots/os-health-monitor.png) | ![Docker & Swarm](public/screenshots/docker-docker-swarms.png) |
| **Full Email Server & Webmail Stack** | **Automated & Off-Site Backups** |
| ![Email Server Stack](public/screenshots/email-server-stack.png) | ![Offsite Backups](public/screenshots/offsited-backup.png) |
| **WireGuard VPN & Peer Manager** | **Integrated SSH Terminal** |
| ![WireGuard](public/screenshots/mange-wireguard.png) | ![Terminal](public/screenshots/Terminal.png) |

</details>

---

## Key Features

* **Zero-Agent SSH & OS Keychain Vault:** Connects directly over SSH (including hardened non-standard ports with port `22` closed after hardening) with private keys encrypted inside your native OS Keychain (`libsecret`, Windows Credential Manager, or macOS Keychain).
* **Double-Chain AI Co-Pilot (Local 6 GB VRAM + Hybrid Token-Saver):**
  * **Stage 1 (Triage):** A lightweight local Ollama model (`qwen2.5:3b`, ~1.9 GB) compresses pre-scrubbed logs into a ~300-character factual **Triage Digest**—evicting itself from VRAM (`keep_alive: 0`) before Stage 2 loads, keeping raw logs off cloud APIs, and cutting API token usage by 85–95%.
  * **Stage 2 (Domain-Scoped Reasoning & Action Plan):** Filters the tool manifest to the active audit domain and routes the compact digest + matched Playbook to either a local Ollama planner (`gemma2:9b` ~5.4 GB or `qwen2.5-coder:7b` ~4.7 GB) or your own **OpenAI, Anthropic Claude, or Google Gemini** API key.
  * **Isolated Sandbox & 3-Attempt Retry Loop:** Test proposed remediation scripts inside an ephemeral LXC/Linux namespace (`Attempt 1/3 -> 3/3`) before touching live infrastructure.
  * **4-Way Confidence Approve/Deny Console:** Every proposal gives you weighted operator controls (**Approve & Save Pattern**, **Approve Once**, **Deny & Retry**, and **Block Pattern**) with optional operator notes saved to your local fixes vault.
* **Full-Stack Server Management Panels:**
  * **Web & Runtimes:** Nginx, Apache, PHP-FPM, Composer/Drush (Drupal `settings.php` `0444`/`0555` hardening), Node.js, and PM2 (`ecosystem.config.js` & `.env.production` auto-discovery).
  * **Databases:** PostgreSQL & MariaDB/MySQL user/privilege management, localhost binding checks, and Co-Pilot DB security audits.
  * **Security & Networking:** UFW / firewalld with 60-second dead-man rollback protection, Fail2ban jail audits, WireGuard VPN server & peer generator, Let's Encrypt SSL monitoring, and on-demand ClamAV, Lynis, Trivy, and rkhunter scanners.
  * **Mail Stack & DNS:** Postfix, Dovecot, OpenDKIM, SPF/DKIM/DMARC/PTR diagnostics, mobile auto-connect profiles, and DNS zone management.
  * **Backups, Migrator & Fleet:** Isolated per-subdomain backups, `rclone` cloud sync, Plesk/cPanel/Virtualmin site migration, Docker & Swarm mesh, and Minecraft server management.

---

## Help — Important First-Run Instructions

### 1. Download & Install
Grab the latest release compiled directly via GitHub Actions from the **[Releases Page](https://github.com/docisit/server-command-center/releases/tag/v0.1.6)** (supports Ubuntu `22.04+`, Debian `12+`, CentOS/RHEL/Fedora `8/9+`, Windows `10/11`, and macOS `12+`):

* **Ubuntu / Debian:** `.deb` or `.AppImage`
  ```bash
  sudo apt install ./Server.Command.Center_0.1.6_amd64.deb
Use code with caution.
• CentOS / RHEL / Fedora: .rpm or .AppImagebash
sudo dnf install ./Server.Command.Center-0.1.6-1.x86_64.rpm
Use code with caution.
• Windows (10 / 11): .msi or .exe
• macOS (Apple Silicon & Intel): .dmg
First-Launch Security Prompt Note: All installers are compiled directly from public source in GitHub Actions. Because v0.1.x binaries are not yet commercially code-signed, Windows SmartScreen (More info -> Run anyway) or macOS Gatekeeper may display an "Unknown Publisher" prompt on first launch.

2. First-Time Server Connection (Key + Sudoers Onboarding)

Server Command Center uses Ed25519 SSH key authentication stored in your local OS Keychain—never transmitting passwords to your server.
1. Open Server Command Center, generate (or import) an Ed25519 SSH key in your local Keychain Vault, and click Copy Public Key.
2. Log into your Ubuntu or CentOS server once (via your VPS web console or existing terminal) to authorize your public key:bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "PASTE_YOUR_PUBLIC_KEY_HERE" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
Use code with caution.
3. Enter your server's IP, SSH username, and port (22 for initial onboarding, or your hardened SSH port) in Server Command Center and click Connect (approve the Strict TOFU host fingerprint prompt on first connect).

3. Setting Up the AI Co-Pilot (Local Ollama & Hybrid Cloud)

1. Install Ollama (Local Workstation or LAN GPU Server):
Install Ollama on your workstation (or a dedicated LAN GPU box):
	• Linux:bash
curl -fsSL https://ollama.com | sh
Use code with caution.
	• macOS / Windows: Download the installer from ollama.com.
2. Pull the Stage 1 & Stage 2 Models:
SCC's Double-Chain pipeline is tuned for 6 GB+ VRAM GPUs by running Stage 1 and Stage 2 sequentially with automatic VRAM eviction in between:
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
(Tip: If running Ollama on another machine on your LAN, set OLLAMA_HOST=0.0.0.0:11434 on the Ollama host and enter http://<lan-ip>:11434 in SCC's AI Co-Pilot settings.)
3. Configure Double-Chain in Server Command Center:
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

SCC's Co-Pilot is powered by structured JSON knowledge cards under engine/memory/knowledge/:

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

---
### How to Contribute a Knowledge Card

1. Add or update your .json card in the appropriate folder under engine/memory/knowledge/.
2. Register the entry in engine/memory/knowledge/index.json.
3. Run the automated validator before opening a Pull Request:bash
python3 scripts/validate_knowledge.py
Use code with caution.
4. Open a Pull Request—GitHub Actions will automatically validate your JSON schema and related cross-references so every user benefits from the shared knowledge pool.
---
License

Licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later). See LICENSE for details.

## Note From the Developer

Updates and upgrades are coming regularly, and your feedback directly helps improve Server Command Center. Anyone who wants to contribute to the codebase or knowledge pool is welcome! This is a tool built to help any System Admin, from novice to advanced, with everything needed to maintain their servers—and I use it on my own bare-metal infrastructure every day.
Up Next: Adding LiveKit, WebRTC, and coturn management, deeper WordPress and Drupal workflows, and a refined UI layout. Thank you in advance for any tips, suggestions, or comments!

#itisandiamit #docdidit #servercommandcenter #ubuntu #systemadmin #linux #server #baremetal #scc #admintools #github #webhosting #controlpanel #webtools