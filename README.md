<div align="center">
  <img src="public/scc.png" alt="Server Command Center Banner" width="720" />
  <h1>Server Command Center (SCC)</h1>
  <p><strong>A standalone, local-first desktop command center for managing Ubuntu Server, CentOS, and Linux infrastructure—with zero server-side agents. Please scroll down for HELP on FIRT TIME RUN INSTRUCTION</strong></p>

  ### 1. Direct Downloads (v0.1.1 — Compiled via GitHub Actions)

Click your operating system below to download the installer directly (or view all assets & SHA-256 checksums on the **[v0.1.1 Release Page](https://github.com/docisit/server-command-center/releases/tag/v0.1.1)**):

| Operating System | Architecture | Direct Download | Install Command / Notes |
| :--- | :--- | :--- | :--- |
| **Ubuntu / Debian** | `x86_64` | **[Server.Command.Center_0.1.1_amd64.deb](https://github.com/docisit/server-command-center/releases/download/v0.1.1/Server.Command.Center_0.1.1_amd64.deb)** (14.1 MB) | `sudo apt install ./Server.Command.Center_0.1.1_amd64.deb` |
| **CentOS / RHEL / Fedora** | `x86_64` | **[Server.Command.Center-0.1.1-1.x86_64.rpm](https://github.com/docisit/server-command-center/releases/download/v0.1.1/Server.Command.Center-0.1.1-1.x86_64.rpm)** (14.2 MB) | `sudo dnf install ./Server.Command.Center-0.1.1-1.x86_64.rpm` |
| **Linux (Portable)** | `x86_64` | **[Server.Command.Center_0.1.1_amd64.AppImage](https://github.com/docisit/server-command-center/releases/download/v0.1.1/Server.Command.Center_0.1.1_amd64.AppImage)** (88.3 MB) | `chmod +x Server.Command.Center_0.1.1_amd64.AppImage` |
| **Windows (10 / 11)** | `x64` | **[Server.Command.Center_0.1.1_x64-setup.exe](https://github.com/docisit/server-command-center/releases/download/v0.1.1/Server.Command.Center_0.1.1_x64-setup.exe)** (11.4 MB) • **[.msi](https://github.com)** | Double-click installer (`More info -> Run anyway` if SmartScreen prompts) |
| **macOS (Apple Silicon & Intel)** | `Universal` | **[Server.Command.Center_0.1.1_universal.dmg](https://github.com/docisit/server-command-center/releases/download/v0.1.1/Server.Command.Center_0.1.1_universal.dmg)** (26.6 MB) | Open `.dmg` & drag to Applications (Right-click -> `Open` on first launch) |

  <!-- License -->
  <p>
    <a href="https://github.com/docisit/server-command-center/blob/main/LICENSE">
      <img src="https://shields.io" alt="License" />
    </a>
  </p>

---

## Why Server Command Center?

Most server control panels force you to install heavy daemons, databases, or web agents directly on your production servers—increasing attack surface and consuming RAM. **Server Command Center runs 100% locally on your workstation** (built with **Rust / Tauri v2**, **Next.js**, and a bundled **Python diagnostic & RAG engine**) and connects to your servers over standard SSH.

* **Zero Server-Side Agents:** Connects agentlessly via native Rust SSH (`russh`) with Strict TOFU host fingerprint verification and OS Keychain credential/Ed25519 key storage.
* **Built for Ubuntu Server & CentOS:** Designed from the ground up for Ubuntu LTS (`22.04` / `24.04`) and CentOS/RHEL-family (`8` / `9`) bare-metal and VPS machines, with additional Linux distributions and OS upgrade workflows actively expanding.
* **Stateless Live Telemetry:** Inspects live system health, systemd services, firewall rules (`UFW` / `firewalld`), Nginx, SSL/Certbot, databases, and logs without leaving footprint files behind.
* **Double-Chain AI Co-Pilot:** Pairs local Ollama triage with local or cloud AI providers using a human-in-the-loop **Plan -> Diff -> Approve** workflow, an 80+ file structured sysadmin knowledge base, and 60-second firewall auto-rollback safety switches.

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

* **Zero-Agent SSH & OS Keychain Vault:** Connects directly over SSH (including hardened non-standard ports like `2222` with port `22` closed) with private keys encrypted inside your native OS Keychain (`libsecret`, Windows Credential Manager, or macOS Keychain).
* **Double-Chain AI Co-Pilot (Local 6 GB VRAM + Hybrid Token-Saver):**
  * **Stage 1 (Triage):** A lightweight local Ollama model (`qwen2.5:3b`, ~1.9 GB) compresses pre-scrubbed logs into a ~300-character factual **Triage Digest**—evicting itself from VRAM (`keep_alive: 0`) before Stage 2 loads, keeping raw logs off cloud APIs, and cutting API token usage by 85–95%.
  * **Stage 2 (Reasoning & Action Plan):** Routes the compact digest + matched Playbook to either a local Ollama planner (`gemma2:9b` ~5.4 GB or `qwen2.5-coder:7b` ~4.7 GB) or your own **OpenAI, Anthropic Claude, or Google Gemini** API key.
  * **Plan -> Diff -> Approve:** Every file edit or system command is previewed with diffs and explicit user confirmation before execution.
* **Full-Stack Server Management Panels:**
  * **Web & Runtimes:** Nginx, Apache, PHP-FPM, Composer/Drush (Drupal `settings.php` `0444`/`0555` hardening), Node.js, and PM2 (`ecosystem.config.js` & `.env.production` auto-discovery).
  * **Databases:** PostgreSQL & MariaDB/MySQL user/privilege management, localhost binding checks, and Co-Pilot DB security audits.
  * **Security & Networking:** UFW / firewalld with 60-second dead-man rollback protection, Fail2ban jail audits, WireGuard VPN server & peer generator, Let's Encrypt SSL monitoring, and on-demand ClamAV, Lynis, Trivy, and rkhunter scanners.
  * **Mail Stack & DNS:** Postfix, Dovecot, OpenDKIM, SPF/DKIM/DMARC/PTR diagnostics, mobile auto-connect profiles, and DNS zone management.
  * **Backups, Migrator & Fleet:** Isolated per-subdomain backups, `rclone` cloud sync, Plesk/cPanel/Virtualmin site migration, Docker & Swarm mesh, and Minecraft server management.

---

## Installation & Quick Start

### 1. Download & Install
Grab the latest release compiled directly via GitHub Actions from the **[Releases Page](https://github.com)** (supports Ubuntu `22.04+`, Debian `12+`, CentOS/RHEL/Fedora `8/9+`, Windows `10/11`, and macOS `12+`):

* **Ubuntu / Debian:** `.deb` or `.AppImage`
  ```bash
  sudo apt install ./"Server Command Center_0.1.0_amd64.deb"

## HELP - IMPORTANT FIRST RUN INSTRUCTIONS ###

• CentOS / RHEL / Fedora: .rpm or .AppImage
• Windows (10 / 11): .msi or .exe
• macOS (Apple Silicon & Intel): .dmg
First-Launch Security Prompt Note: All installers are compiled directly from public source in GitHub Actions. Because v0.1.x binaries are not yet commercially code-signed, Windows SmartScreen or macOS Gatekeeper may display an "Unknown Publisher" prompt on first launch. 2. will be baked into my next update.  

### 2. First-Time Server Connection (Key + Sudoers Onboarding)
Server Command Center uses **Ed25519 SSH key authentication** stored in your local OS Keychain—never transmitting passwords to your server.

1. Open **Server Command Center**, generate (or import) an **Ed25519 SSH key** in your local Keychain Vault, and click **Copy Public Key**.
2. Log into your Ubuntu or CentOS server once (via your VPS web console or existing terminal) to authorize your key and enable non-interactive `sudo` for live telemetry and approved **Plan -> Diff -> Approve** actions:
   ```bash
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   echo "PASTE_YOUR_PUBLIC_KEY_HERE" >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys

3. Log into your Ubuntu or CentOS server once (via your VPS web console or existing terminal) and authorize the key:bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "PASTE_YOUR_PUBLIC_KEY_HERE" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
Use code with caution.

4. Enter your server's IP, SSH username, and port in Server Command Center and click Connect (approve the Strict TOFU host fingerprint prompt on first connect).

### Setting Up the AI Co-Pilot (Local Ollama & Hybrid Cloud)

1. Install Ollama (Local Workstation or LAN GPU Server)

Install Ollama on your workstation (or a dedicated LAN GPU box such as http://192.168.10.100:11434):
• Linux:bash
curl -fsSL https://ollama.com/install.sh | sh
Use code with caution.
• macOS / Windows: Download the installer from ollama.com.

2. Pull the Stage 1 & Stage 2 Models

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

3. Configure Double-Chain in Server Command Center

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


## How to Contribute a Knowledge Card

1. Add or update your .json card in the appropriate folder under engine/memory/knowledge/.
2. Register the entry in engine/memory/knowledge/index.json.
3. Run the automated validator before opening a Pull Request:bash
python3 scripts/validate_knowledge.py
Use code with caution.
4. Open a Pull Request—GitHub Actions will automatically validate your JSON schema and related cross-references so every user benefits from the shared knowledge pool.

License

Licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later). See LICENSE for details.

---

## NOTE FOR DEVELOPER  ##
Updates and Upgrades are coming.  Your feedback will help imporve Server Command Center.  I welcome anyone who wants to help improve our code base. This is a tool to help any System Admin, from Novice to Advanced, and my goal is to provide all the tools and features one needs to maintain their Servers.  Thank you in advanced for any tips, suggestions, or comments for improvement.  I use this myself.   I am adding Livekit, WebRTC , CoTurn, and better help for Wordpress and Drupal users. Plus updating the layout.  

#itisandiamit #docdidit #servercommandcenter #ubuntu #systemadmin #linux #server #baremetal #scc #admintools #github #webhosting #controlpanel #webtools 
   