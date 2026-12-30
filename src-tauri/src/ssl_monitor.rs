use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::ssh::{emit_log, open_vault_ssh_session, run_remote_command};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SslCertItem {
    pub cert_name: String,
    pub domains: Vec<String>,
    pub expiry_date: String,
    pub days_remaining: i64,
    pub status: String, // "healthy" | "expiring_soon" | "expired"
    pub cert_path: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SslInventoryReport {
    pub certbot_installed: bool,
    pub auto_renew_timer_active: bool,
    pub next_timer_run: String,
    pub certificates: Vec<SslCertItem>,
}

async fn capture_ssl_stdout(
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
        .map_err(|e| format!("Failed to execute SSL probe: {e}"))?;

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

fn is_safe_cert_name(s: &str) -> bool {
    let s = s.trim();
    !s.is_empty()
        && s.len() <= 253
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

#[tauri::command]
pub async fn scan_ssl_certificates(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<SslInventoryReport, String> {
    emit_log(
        &app,
        "ssl",
        "Probing Certbot certificates & systemd auto-renewal timer...",
        false,
    );

    let probe_cmd = r###"
python3 - << 'PY'
import json, re, shutil, subprocess
from datetime import datetime, timezone

installed = shutil.which("certbot") is not None
timer_active = subprocess.run(
    ["systemctl", "is-active", "certbot.timer"], capture_output=True, text=True
).stdout.strip() == "active"

timer_next = ""
t_list = subprocess.run(
    ["systemctl", "list-timers", "certbot.timer", "--no-legend", "--no-pager"],
    capture_output=True, text=True
).stdout.strip()
if t_list:
    timer_next = t_list.split("UTC")[0].strip() if "UTC" in t_list else t_list[:28].strip()

certs = []
if installed:
    out = subprocess.run(
        ["sudo", "-n", "certbot", "certificates"], capture_output=True, text=True
    ).stdout
    blocks = out.split("Certificate Name:")
    for b in blocks[1:]:
        lines = b.splitlines()
        name = lines[0].strip()
        domains = []
        expiry_str = ""
        days_rem = 0
        cert_path = ""
        for l in lines[1:]:
            ls = l.strip()
            if ls.startswith("Domains:"):
                domains = ls.split(":", 1)[1].strip().split()
            elif ls.startswith("Expiry Date:"):
                m = re.search(r"Expiry Date:\s*([0-9-]+ [0-9:+]+)", ls)
                if m:
                    expiry_str = m.group(1)
                    try:
                        dt = datetime.fromisoformat(expiry_str)
                        now = datetime.now(timezone.utc)
                        days_rem = int((dt - now).total_seconds() // 86400)
                    except Exception:
                        pass
                vm = re.search(r"VALID:\s*(\d+)\s*days", ls)
                if vm:
                    days_rem = int(vm.group(1))
                elif "INVALID: EXPIRED" in ls:
                    days_rem = -1
            elif ls.startswith("Certificate Path:"):
                cert_path = ls.split(":", 1)[1].strip()

        status = "healthy"
        if days_rem < 0:
            status = "expired"
        elif days_rem <= 30:
            status = "expiring_soon"

        certs.append({
            "certName": name,
            "domains": domains,
            "expiryDate": expiry_str or "Unknown",
            "daysRemaining": days_rem,
            "status": status,
            "certPath": cert_path,
        })

print(json.dumps({
    "certbotInstalled": installed,
    "autoRenewTimerActive": timer_active,
    "nextTimerRun": timer_next or "Scheduled via systemd",
    "certificates": certs,
}))
PY
"###;

    let raw = capture_ssl_stdout(&app, &host, port, &username, &key_id, probe_cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse SSL certificate report: {e}"))
}

#[tauri::command]
pub async fn renew_ssl_certificate(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    cert_name: Option<String>,
) -> Result<String, String> {
    let cmd = match cert_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => {
            if !is_safe_cert_name(name) {
                return Err(format!("Invalid certificate name: {}", name));
            }
            format!(
                "sudo -n certbot renew --cert-name '{}' --force-renewal --non-interactive && sudo -n nginx -t && sudo -n systemctl reload nginx",
                name
            )
        }
        None => {
            "sudo -n certbot renew --non-interactive && sudo -n nginx -t && sudo -n systemctl reload nginx".to_string()
        }
    };

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "ssl",
        format!(
            "Renewing Let's Encrypt SSL certificate ({})...",
            cert_name.as_deref().unwrap_or("all due certificates")
        ),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "ssl", &cmd).await?;
    if exit_code != 0 {
        return Err("Certbot renewal failed. Check DNS A record pointing to this server and port 80/443 access.".into());
    }
    Ok(format!(
        "SSL certificate renewed and Nginx reloaded ({}).",
        cert_name.as_deref().unwrap_or("all due certificates")
    ))
}

#[tauri::command]
pub async fn enable_certbot_auto_renew(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let cmd = "sudo -n systemctl enable --now certbot.timer";
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "ssl", "Enabling systemd certbot.timer auto-renewal...", false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "ssl", cmd).await?;
    if exit_code != 0 {
        return Err("Failed to enable certbot.timer.".into());
    }
    Ok("Certbot systemd auto-renewal timer enabled and active.".into())
}
