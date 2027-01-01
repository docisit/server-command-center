use keyring::Entry;
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::ssh::{emit_log, open_vault_ssh_session, run_remote_command};

const CF_KEYCHAIN_SERVICE: &str = "com.servercommandcenter.cloudflare";

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionStatusItem {
    pub id: String,
    pub name: String,
    pub category: String, // "dns" | "access" | "security" | "devops"
    pub installed: bool,
    pub version_or_detail: String,
    pub ram_impact: String, // "Zero daemon" | "Lightweight" | "Heavy (1.5GB+)"
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CloudflareDnsRecord {
    pub id: String,
    pub record_type: String,
    pub name: String,
    pub content: String,
    pub ttl: u32,
    pub proxied: bool,
}

async fn capture_ext_stdout(
    app: &AppHandle,
    host: &str,
    port: u16,
    username: &str,
    key_id: &str,
    cmd: &str,
) -> Result<String, String> {
    let session = open_vault_ssh_session(app, host, port, username, key_id).await?;
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to execute extension probe: {e}"))?;

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_code: Option<u32> = None;

    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { ref data } => stdout.extend_from_slice(data),
            ChannelMsg::ExtendedData { ref data, ext: 1 } => stderr.extend_from_slice(data),
            ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
            _ => {}
        }
    }

    if let Some(code) = exit_code {
        if code != 0 {
            let err_str = String::from_utf8_lossy(&stderr).trim().to_string();
            return Err(if err_str.is_empty() {
                format!("Remote command exited with status {code}")
            } else {
                err_str
            });
        }
    }

    Ok(String::from_utf8_lossy(&stdout).to_string())
}

#[tauri::command]
pub async fn scan_server_extensions(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<Vec<ExtensionStatusItem>, String> {
    emit_log(
        &app,
        "extensions",
        "Probing optional server extensions (VPN, SFTP, Scanners, Git, K3s, Redis)...",
        false,
    );

    let probe_cmd = r###"
python3 - << 'PY'
import json, os, shutil, subprocess

def ver(cmd):
    if not shutil.which(cmd[0]):
        return ""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True)
        out = (p.stdout or p.stderr).strip().splitlines()
        return out[0] if p.returncode == 0 and out else ""
    except Exception:
        return ""

sftp_chroot = False
if os.path.exists("/etc/ssh/sshd_config"):
    txt = open("/etc/ssh/sshd_config", errors="ignore").read()
    sftp_chroot = "internal-sftp" in txt

items = [
    {
        "id": "nodejs",
        "name": "Node.js & npm Runtime",
        "category": "runtimes",
        "installed": shutil.which("node") is not None,
        "versionOrDetail": ver(["node", "-v"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "JavaScript/TypeScript runtime required for Next.js, Express, and PM2 web applications."
    },
    {
        "id": "pm2",
        "name": "PM2 Process Manager",
        "category": "runtimes",
        "installed": shutil.which("pm2") is not None,
        "versionOrDetail": ver(["pm2", "-v"]) or "Not installed",
        "ramImpact": "Lightweight (~45MB)",
        "description": "Production process supervisor with auto-restart, log rotation, and ecosystem.config.js support."
    },
    {
        "id": "ffmpeg",
        "name": "FFmpeg Media Engine",
        "category": "runtimes",
        "installed": shutil.which("ffmpeg") is not None,
        "versionOrDetail": ver(["ffmpeg", "-version"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "Audio/video transcoding, thumbnail generation, and media processing toolkit."
    },
    {
        "id": "python3",
        "name": "Python 3 + venv & pip",
        "category": "runtimes",
        "installed": shutil.which("python3") is not None and shutil.which("pip3") is not None,
        "versionOrDetail": ver(["python3", "--version"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "Python runtime with virtual environments and pip for Django, FastAPI, and automation scripts."
    },
    {
        "id": "composer",
        "name": "PHP CLI & Composer",
        "category": "runtimes",
        "installed": shutil.which("composer") is not None,
        "versionOrDetail": ver(["composer", "--version"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "Dependency manager for Drupal, Laravel, and modern PHP web applications."
    },
    {
        "id": "certbot",
        "name": "Certbot Let's Encrypt SSL",
        "category": "runtimes",
        "installed": shutil.which("certbot") is not None,
        "versionOrDetail": ver(["certbot", "--version"]) or "Not installed",
        "ramImpact": "Zero daemon (systemd timer)",
        "description": "Automated free TLS/SSL certificate issuance and renewal for Nginx and mail servers."
    },
    {
        "id": "wireguard",
        "name": "WireGuard VPN",
        "category": "access",
        "installed": shutil.which("wg") is not None,
        "versionOrDetail": ver(["wg", "--version"]) or "Not installed",
        "ramImpact": "Zero daemon (Kernel)",
        "description": "Encrypted kernel-level VPN tunnel for locking SSH, mail, and admin ports to private VPN IPs."
    },
    {
        "id": "sftp-chroot",
        "name": "Chrooted SFTP Server",
        "category": "access",
        "installed": sftp_chroot,
        "versionOrDetail": "OpenSSH internal-sftp active" if sftp_chroot else "Standard SSH/SFTP",
        "ramImpact": "Zero daemon (OpenSSH)",
        "description": "Isolates site users to their own directory over encrypted SFTP without granting shell access."
    },
    {
        "id": "tailscale",
        "name": "Tailscale Mesh VPN",
        "category": "access",
        "installed": shutil.which("tailscale") is not None,
        "versionOrDetail": ver(["tailscale", "version"]) or "Not installed",
        "ramImpact": "Lightweight (~25MB)",
        "description": "Zero-config WireGuard mesh network for private admin access without opening public ports."
    },
    {
        "id": "clamav",
        "name": "ClamAV Malware Scanner",
        "category": "security",
        "installed": shutil.which("clamscan") is not None,
        "versionOrDetail": ver(["clamscan", "--version"]) or "Not installed",
        "ramImpact": "On-demand CLI (0MB idle)",
        "description": "Scans web uploads, home directories, and mail folders for malware/trojans on demand."
    },
    {
        "id": "lynis",
        "name": "Lynis Vulnerability Auditor",
        "category": "security",
        "installed": shutil.which("lynis") is not None,
        "versionOrDetail": ver(["lynis", "show", "version"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "Performs deep Linux CIS hardening, kernel, SSH, and file permission vulnerability audits."
    },
    {
        "id": "trivy",
        "name": "Trivy Image & CVE Scanner",
        "category": "security",
        "installed": shutil.which("trivy") is not None,
        "versionOrDetail": ver(["trivy", "--version"]) or "Not installed",
        "ramImpact": "Zero daemon (CLI)",
        "description": "Scans Docker container images and Node/Python repositories for known CVEs."
    },
    {
        "id": "rkhunter",
        "name": "Rkhunter Rootkit Scanner",
        "category": "security",
        "installed": shutil.which("rkhunter") is not None,
        "versionOrDetail": ver(["rkhunter", "--versioncheck"]) or ("Installed" if shutil.which("rkhunter") else "Not installed"),
        "ramImpact": "Zero daemon (CLI)",
        "description": "Checks for Linux rootkits, backdoors, and tampered system binaries."
    },
    {
        "id": "git-server",
        "name": "Self-Hosted Git Server (SSH)",
        "category": "devops",
        "installed": shutil.which("git") is not None and os.path.isdir("/srv/git"),
        "versionOrDetail": ver(["git", "--version"]) if os.path.isdir("/srv/git") else "Git CLI only (no /srv/git)",
        "ramImpact": "Zero daemon (SSH)",
        "description": "Hosts private bare Git repositories in /srv/git with post-receive auto-deploy hooks."
    },
    {
        "id": "k3s",
        "name": "Kubernetes (k3s Lightweight)",
        "category": "devops",
        "installed": shutil.which("k3s") is not None,
        "versionOrDetail": ver(["k3s", "--version"]) or "Not installed",
        "ramImpact": "Heavy (512MB–1.5GB)",
        "description": "Production CNCF Kubernetes distribution packaged as a single lightweight binary."
    },
    {
        "id": "redis",
        "name": "Redis Cache (Localhost Only)",
        "category": "devops",
        "installed": shutil.which("redis-server") is not None,
        "versionOrDetail": ver(["redis-server", "--version"]) or "Not installed",
        "ramImpact": "Lightweight (~15MB)",
        "description": "High-speed in-memory cache bound strictly to 127.0.0.1 for Next.js, Django, and Drupal."
    },
    {
        "id": "livekit-docker",
        "name": "LiveKit WebRTC Server (Docker Container)",
        "category": "webrtc",
        "installed": os.path.exists("/opt/scc-webrtc/livekit/docker-compose.yml") or shutil.which("livekit-server") is not None,
        "versionOrDetail": "Container (/opt/scc-webrtc/livekit)" if os.path.exists("/opt/scc-webrtc/livekit/docker-compose.yml") else (ver(["livekit-server", "--version"]) or "Not installed"),
        "ramImpact": "Lightweight (~80MB–250MB)",
        "description": "Open-source WebRTC SFU media server with auto-generated API keys, Redis room state, and host-network RTP ports."
    },
    {
        "id": "livekit",
        "name": "LiveKit WebRTC Server (Bare-Metal Binary)",
        "category": "webrtc",
        "installed": shutil.which("livekit-server") is not None,
        "versionOrDetail": ver(["livekit-server", "--version"]) or "Not installed",
        "ramImpact": "Lightweight (~70MB–220MB)",
        "description": "Native Linux binary & systemd service for LiveKit SFU without Docker overhead."
    },
    {
        "id": "coturn-docker",
        "name": "coturn TURN/STUN Relay (Docker Container)",
        "category": "webrtc",
        "installed": os.path.exists("/opt/scc-webrtc/coturn/docker-compose.yml") or shutil.which("turnserver") is not None,
        "versionOrDetail": "Container (/opt/scc-webrtc/coturn)" if os.path.exists("/opt/scc-webrtc/coturn/docker-compose.yml") else ("Installed (turnserver)" if shutil.which("turnserver") else "Not installed"),
        "ramImpact": "Lightweight (~35MB)",
        "description": "WebRTC NAT traversal relay container. Best deployed on a separate dedicated VPS/bare-metal server from LiveKit."
    },
    {
        "id": "coturn",
        "name": "coturn TURN/STUN Relay (Bare-Metal Systemd)",
        "category": "webrtc",
        "installed": shutil.which("turnserver") is not None,
        "versionOrDetail": "Installed (/etc/turnserver.conf)" if shutil.which("turnserver") else "Not installed",
        "ramImpact": "Lightweight (~25MB)",
        "description": "Native coturn systemd daemon. Recommended on a separate dedicated server node for clean UDP relay throughput."
    }
]

print(json.dumps(items))
PY
"###;

    let raw = capture_ext_stdout(&app, &host, port, &username, &key_id, probe_cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse extensions status: {e}"))
}

#[tauri::command]
pub async fn install_server_extension(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    extension_id: String,
) -> Result<String, String> {
    let cmd = match extension_id.as_str() {
        "nodejs" => "sudo -n apt-get update -y && sudo -n apt-get install -y nodejs npm",
        "pm2" => "sudo -n apt-get update -y && sudo -n apt-get install -y nodejs npm && sudo -n npm install -g pm2",
        "ffmpeg" => "sudo -n apt-get update -y && sudo -n apt-get install -y ffmpeg",
        "python3" => "sudo -n apt-get update -y && sudo -n apt-get install -y python3 python3-pip python3-venv",
        "composer" => "sudo -n apt-get update -y && sudo -n apt-get install -y php-cli unzip composer",
        "certbot" => "sudo -n apt-get update -y && sudo -n apt-get install -y certbot python3-certbot-nginx",
        "wireguard" => "sudo -n apt-get update -y && sudo -n apt-get install -y wireguard wireguard-tools qrencode",
        "sftp-chroot" => {
            r#"sudo -n mkdir -p /srv/sftp && grep -q "Match Group sftpusers" /etc/ssh/sshd_config || printf "\n# SCC Chrooted SFTP\nMatch Group sftpusers\n    ChrootDirectory %%h\n    ForceCommand internal-sftp\n    AllowTcpForwarding no\n    X11Forwarding no\n" | sudo -n tee -a /etc/ssh/sshd_config >/dev/null && sudo -n groupadd -f sftpusers && sudo -n systemctl reload ssh || sudo -n systemctl reload sshd"#
        }
        "tailscale" => "curl -fsSL https://tailscale.com | sh",
        "clamav" => "sudo -n apt-get update -y && sudo -n apt-get install -y clamav && sudo -n systemctl stop clamav-freshclam 2>/dev/null || true",
        "lynis" => "sudo -n apt-get update -y && sudo -n apt-get install -y lynis",
        "trivy" => {
            "sudo -n apt-get update -y && sudo -n apt-get install -y wget apt-transport-https gnupg lsb-release && wget -qO - https://github.io | gpg --dearmor | sudo -n tee /usr/share/keyrings/trivy.gpg > /dev/null && echo \"deb [signed-by=/usr/share/keyrings/trivy.gpg] https://github.io $(lsb_release -sc) main\" | sudo -n tee /etc/apt/sources.list.d/trivy.list > /dev/null && sudo -n apt-get update -y && sudo -n apt-get install -y trivy"
        }
        "rkhunter" => "sudo -n apt-get update -y && sudo -n apt-get install -y rkhunter",
        "git-server" => {
            "sudo -n apt-get update -y && sudo -n apt-get install -y git && sudo -n mkdir -p /srv/git && sudo -n chown -R $USER:$USER /srv/git"
        }
        "k3s" => "curl -sfL https://k3s.io | sh -",
        "redis" => {
            "sudo -n apt-get update -y && sudo -n apt-get install -y redis-server && sudo -n sed -i 's/^bind .*/bind 127.0.0.1 -::1/' /etc/redis/redis.conf && sudo -n systemctl enable --now redis-server"
        }
        "livekit-docker" => {
            r#"command -v docker >/dev/null 2>&1 || (curl -fsSL https://docker.com | sudo -n sh); sudo -n mkdir -p /opt/scc-webrtc/livekit && API_KEY="API$(openssl rand -hex 6)" && API_SECRET="$(openssl rand -hex 24)" && printf "port: 7880
rtc:
  port_range_start: 50000
  port_range_end: 60000
  tcp_port: 7881
  use_external_ip: true
keys:
  %s: %s
logging:
  level: info
" "$API_KEY" "$API_SECRET" | sudo -n tee /opt/scc-webrtc/livekit/livekit.yaml >/dev/null && printf "services:
  livekit:
    image: livekit/livekit-server:latest
    container_name: scc-livekit
    restart: unless-stopped
    network_mode: host
    command: --config /etc/livekit.yaml
    volumes:
      - ./livekit.yaml:/etc/livekit.yaml:ro
" | sudo -n tee /opt/scc-webrtc/livekit/docker-compose.yml >/dev/null && sudo -n chmod 600 /opt/scc-webrtc/livekit/livekit.yaml && cd /opt/scc-webrtc/livekit && sudo -n docker compose up -d"#
        }
        "livekit" => {
            r#"curl -sSL https://livekit.io | sudo -n bash && sudo -n mkdir -p /etc/livekit && API_KEY="API$(openssl rand -hex 6)" && API_SECRET="$(openssl rand -hex 24)" && printf "port: 7880
rtc:
  port_range_start: 50000
  port_range_end: 60000
  tcp_port: 7881
  use_external_ip: true
keys:
  %s: %s
" "$API_KEY" "$API_SECRET" | sudo -n tee /etc/livekit.yaml >/dev/null && sudo -n chmod 600 /etc/livekit.yaml && sudo -n systemctl enable --now livekit-server 2>/dev/null || true"#
        }
        "coturn-docker" => {
            r#"command -v docker >/dev/null 2>&1 || (curl -fsSL https://docker.com | sudo -n sh); sudo -n mkdir -p /opt/scc-webrtc/coturn && TURN_SECRET="$(openssl rand -hex 24)" && PUB_IP="$(curl -4 -s https://ifconfig.me || hostname -I | awk '{print $1}')" && printf "listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=%s
realm=example.com
external-ip=%s
min-port=49152
max-port=65535
no-multicast-peers
no-cli
" "$TURN_SECRET" "$PUB_IP" | sudo -n tee /opt/scc-webrtc/coturn/turnserver.conf >/dev/null && printf "services:
  coturn:
    image: coturn/coturn:latest
    container_name: scc-coturn
    restart: unless-stopped
    network_mode: host
    volumes:
      - ./turnserver.conf:/etc/coturn/turnserver.conf:ro
" | sudo -n tee /opt/scc-webrtc/coturn/docker-compose.yml >/dev/null && sudo -n chmod 600 /opt/scc-webrtc/coturn/turnserver.conf && cd /opt/scc-webrtc/coturn && sudo -n docker compose up -d"#
        }
        "coturn" => {
            r#"sudo -n apt-get update -y && sudo -n apt-get install -y coturn && sudo -n sed -i 's/^#TURNSERVER_ENABLED=1/TURNSERVER_ENABLED=1/' /etc/default/coturn && TURN_SECRET="$(openssl rand -hex 24)" && PUB_IP="$(curl -4 -s https://ifconfig.me || hostname -I | awk '{print $1}')" && printf "listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=%s
realm=example.com
external-ip=%s
min-port=49152
max-port=65535
no-multicast-peers
no-cli
" "$TURN_SECRET" "$PUB_IP" | sudo -n tee /etc/turnserver.conf >/dev/null && sudo -n chmod 600 /etc/turnserver.conf && sudo -n systemctl enable --now coturn"#
        }
        _ => return Err(format!("Unsupported extension ID: {}", extension_id)),
    };

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "extensions",
        format!("Installing extension `{}`...", extension_id),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "extensions", cmd).await?;
    if exit_code != 0 {
        return Err(format!("Extension `{}` installation failed.", extension_id));
    }
    Ok(format!("Extension `{}` installed and ready.", extension_id))
}

#[tauri::command]
pub async fn run_extension_scan(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    scanner_id: String,
    target: String,
) -> Result<String, String> {
    let clean_target = target.trim();
    if clean_target.is_empty()
        || !clean_target
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-:@".contains(c))
    {
        return Err("Invalid scan target path or image name.".into());
    }

    let cmd = match scanner_id.as_str() {
        "clamav" => format!("clamscan -r -i '{}' || true", clean_target),
        "lynis" => "sudo -n lynis audit system --quick --no-colors | tail -n 80".to_string(),
        "trivy" => format!("trivy image --severity HIGH,CRITICAL --no-progress '{}'", clean_target),
        "rkhunter" => "sudo -n rkhunter --check --sk --nocolors | tail -n 60".to_string(),
        "git-init" => format!(
            "mkdir -p '/srv/git/{}.git' && git init --bare '/srv/git/{}.git'",
            clean_target.trim_end_matches(".git"),
            clean_target.trim_end_matches(".git")
        ),
        "webrtc-inspect" => "sudo -n cat /opt/scc-webrtc/livekit/livekit.yaml /etc/livekit.yaml /opt/scc-webrtc/coturn/turnserver.conf /etc/turnserver.conf 2>/dev/null || echo 'No LiveKit or coturn config files found yet.'".to_string(),
        _ => return Err(format!("Unsupported scanner/action: {}", scanner_id)),
    };

    emit_log(
        &app,
        "extensions",
        format!("Running `{}` on `{}`...", scanner_id, clean_target),
        false,
    );
    capture_ext_stdout(&app, &host, port, &username, &key_id, &cmd).await
}

/// Store Cloudflare API Token strictly in OS Keychain (never on remote server)
#[tauri::command]
pub fn save_cloudflare_token(token: String) -> Result<String, String> {
    let t = token.trim();
    if t.is_empty() {
        return Err("Cloudflare API token cannot be empty.".into());
    }
    let entry = Entry::new(CF_KEYCHAIN_SERVICE, "default_api_token")
        .map_err(|e| format!("Keychain error: {e}"))?;
    entry
        .set_password(t)
        .map_err(|e| format!("Failed saving Cloudflare token to Keychain: {e}"))?;
    Ok("Cloudflare API token saved securely in OS Keychain.".into())
}

/// List DNS records for a Cloudflare Zone ID using the OS Keychain token
#[tauri::command]
pub async fn list_cloudflare_zone_records(zone_id: String) -> Result<Vec<CloudflareDnsRecord>, String> {
    let zid = zone_id.trim();
    if zid.is_empty() || !zid.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid Cloudflare Zone ID.".into());
    }

    let entry = Entry::new(CF_KEYCHAIN_SERVICE, "default_api_token")
        .map_err(|e| format!("Keychain error: {e}"))?;
    let token = entry
        .get_password()
        .map_err(|_| "No Cloudflare API token found in OS Keychain. Save your token first.".to_string())?;

    let url = format!(
        "https://cloudflare.com{}/dns_records?per_page=100",
        zid
    );
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Cloudflare API request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing Cloudflare JSON: {e}"))?;

    if json.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("Cloudflare API error: {}", json));
    }

    let mut out = Vec::new();
    if let Some(arr) = json.get("result").and_then(|v| v.as_array()) {
        for r in arr {
            out.push(CloudflareDnsRecord {
                id: r.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                record_type: r.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                name: r.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                content: r.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                ttl: r.get("ttl").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
                proxied: r.get("proxied").and_then(|v| v.as_bool()).unwrap_or(false),
            });
        }
    }
    Ok(out)
}


#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCloudflareRecordRequest {
    pub zone_id: String,
    pub record_id: Option<String>, // None = create, Some(id) = update
    pub record_type: String,       // "A", "AAAA", "CNAME", "MX", "TXT"
    pub name: String,
    pub content: String,
    pub ttl: u32,
    pub proxied: bool,
    pub priority: Option<u16>,
}

#[tauri::command]
pub async fn upsert_cloudflare_dns_record(req: UpsertCloudflareRecordRequest) -> Result<String, String> {
    let zid = req.zone_id.trim();
    if zid.is_empty() || !zid.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid Cloudflare Zone ID.".into());
    }
    let entry = Entry::new(CF_KEYCHAIN_SERVICE, "default_api_token")
        .map_err(|e| format!("Keychain error: {e}"))?;
    let token = entry
        .get_password()
        .map_err(|_| "No Cloudflare API token in OS Keychain.".to_string())?;

    let mut body = serde_json::json!({
        "type": req.record_type.trim().to_uppercase(),
        "name": req.name.trim(),
        "content": req.content.trim(),
        "ttl": if req.ttl == 0 { 1 } else { req.ttl },
        "proxied": req.proxied,
    });
    if let Some(prio) = req.priority {
        body["priority"] = serde_json::json!(prio);
    }

    let client = reqwest::Client::new();
    let (url, method_is_put) = match req.record_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(rid) => (
            format!("https://cloudflare.com{}/dns_records/{}", zid, rid),
            true,
        ),
        None => (
            format!("https://cloudflare.com{}/dns_records", zid),
            false,
        ),
    };

    let builder = if method_is_put {
        client.put(&url)
    } else {
        client.post(&url)
    };
    let resp = builder
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Cloudflare API request failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing Cloudflare response: {e}"))?;

    if json.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("Cloudflare rejected DNS change: {}", json));
    }
    Ok(if method_is_put {
        format!("Updated Cloudflare {} record for {}.", req.record_type, req.name)
    } else {
        format!("Created Cloudflare {} record for {}.", req.record_type, req.name)
    })
}

#[tauri::command]
pub async fn delete_cloudflare_dns_record(zone_id: String, record_id: String) -> Result<String, String> {
    let zid = zone_id.trim();
    let rid = record_id.trim();
    if zid.is_empty() || rid.is_empty() {
        return Err("Zone ID and Record ID are required.".into());
    }
    let entry = Entry::new(CF_KEYCHAIN_SERVICE, "default_api_token")
        .map_err(|e| format!("Keychain error: {e}"))?;
    let token = entry
        .get_password()
        .map_err(|_| "No Cloudflare API token in OS Keychain.".to_string())?;

    let url = format!(
        "https://cloudflare.com{}/dns_records/{}",
        zid, rid
    );
    let resp = reqwest::Client::new()
        .delete(&url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Cloudflare delete failed: {e}"))?;

    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed parsing Cloudflare response: {e}"))?;

    if json.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("Cloudflare rejected delete: {}", json));
    }
    Ok("Deleted Cloudflare DNS record.".into())
}
