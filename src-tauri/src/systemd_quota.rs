use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::ssh::{emit_log, open_vault_ssh_session, run_remote_command};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SystemdUnitItem {
    pub unit: String,        // e.g. "nginx.service"
    pub load_state: String,  // "loaded"
    pub active_state: String,// "active" | "failed" | "inactive"
    pub sub_state: String,   // "running" | "dead" | "exited"
    pub enabled_state: String, // "enabled" | "disabled" | "static"
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DomainDiskUsageItem {
    pub domain: String,
    pub path: String,
    pub owner_user: String,
    pub web_used_mb: f64,
    pub mail_used_mb: f64,
    pub fs_quota_limit_mb: Option<u64>,
    pub fs_quota_used_mb: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemdAndQuotaReport {
    pub services: Vec<SystemdUnitItem>,
    pub fs_quota_supported: bool,
    pub root_disk_summary: String,
    pub domain_usage: Vec<DomainDiskUsageItem>,
}

async fn capture_sq_stdout(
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
        .map_err(|e| format!("Failed to execute probe: {e}"))?;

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

fn is_safe_unit_name(u: &str) -> bool {
    let u = u.trim();
    !u.is_empty()
        && u.len() <= 128
        && u.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-@".contains(c))
}

#[tauri::command]
pub async fn scan_systemd_and_quotas(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<SystemdAndQuotaReport, String> {
    emit_log(
        &app,
        "systemd",
        "Probing systemd service units & domain/mail disk quotas...",
        false,
    );

    let probe_cmd = r###"
python3 - << 'PY'
import glob, json, os, subprocess

# 1. Systemd units
svcs = []
enabled_map = {}
uf_proc = subprocess.run(
    ["systemctl", "list-unit-files", "--type=service", "--no-legend", "--no-pager"],
    capture_output=True, text=True
)
for line in uf_proc.stdout.splitlines():
    parts = line.split()
    if len(parts) >= 2:
        enabled_map[parts[0]] = parts[1]

lu_proc = subprocess.run(
    ["systemctl", "list-units", "--type=service", "--all", "--no-legend", "--no-pager"],
    capture_output=True, text=True
)
for line in lu_proc.stdout.splitlines():
    clean = line.lstrip("● ").strip()
    parts = clean.split(None, 4)
    if len(parts) >= 4 and parts[0].endswith(".service"):
        unit = parts[0]
        svcs.append({
            "unit": unit,
            "loadState": parts[1],
            "activeState": parts[2],
            "subState": parts[3],
            "enabledState": enabled_map.get(unit, "static"),
            "description": parts[4] if len(parts) > 4 else "",
        })

# 2. Root disk summary & Linux quota support
df_out = subprocess.run(["df", "-h", "/"], capture_output=True, text=True).stdout.splitlines()
root_summary = df_out[1] if len(df_out) > 1 else "Unknown"

rep_proc = subprocess.run(["sudo", "-n", "repquota", "-u", "/"], capture_output=True, text=True)
fs_quota_supported = rep_proc.returncode == 0
user_quotas = {}
if fs_quota_supported:
    for line in rep_proc.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1] in ("--", "+-", "-+", "++"):
            # blocks in 1K units -> MB
            used_kb = int(parts[2]) if parts[2].isdigit() else 0
            hard_kb = int(parts[4]) if parts[4].isdigit() else (int(parts[3]) if parts[3].isdigit() else 0)
            user_quotas[parts[0]] = (round(used_kb / 1024), round(hard_kb / 1024))

# 3. Domain disk usage across /var/www/*, /home/*/*, and /var/mail/vhosts/*
domain_paths = {}
for pattern in ["/var/www/*", "/opt/*", "/home/*/*"]:
    for p in glob.glob(pattern):
        if os.path.isdir(p) and not os.path.islink(p):
            name = os.path.basename(p)
            if "." in name and not name.startswith("."):
                domain_paths[name] = p

mail_domains = set()
mf = subprocess.run(
    ["sudo", "-n", "find", "/var/mail/vhosts", "-mindepth", "1", "-maxdepth", "1", "-type", "d"],
    capture_output=True, text=True
)
if mf.returncode == 0:
    for line in mf.stdout.splitlines():
        d = os.path.basename(line.strip())
        if "." in d:
            mail_domains.add(d)

all_doms = sorted(set(domain_paths.keys()) | mail_domains)

def dir_mb(path):
    if not path:
        return 0.0
    if os.path.isdir(path) and os.access(path, os.R_OK | os.X_OK):
        total = 0
        for root, _, files in os.walk(path):
            for f in files:
                try:
                    total += os.path.getsize(os.path.join(root, f))
                except OSError:
                    pass
        return round(total / (1024 * 1024), 2)
    # Fallback via whitelisted `sudo -n find ... -exec stat` for restricted vmail/root directories
    sp = subprocess.run(
        ["sudo", "-n", "find", path, "-type", "f", "-printf", "%s\n"],
        capture_output=True, text=True
    )
    if sp.returncode == 0:
        total = sum(int(x) for x in sp.stdout.split() if x.isdigit())
        return round(total / (1024 * 1024), 2)
    return 0.0

domain_usage = []
for dom in all_doms:
    wpath = domain_paths.get(dom, "")
    owner = "root"
    if wpath and os.path.exists(wpath):
        try:
            import pwd
            owner = pwd.getpwuid(os.stat(wpath).st_uid).pw_name
        except Exception:
            pass
    q_used, q_lim = user_quotas.get(owner, (None, None))
    domain_usage.append({
        "domain": dom,
        "path": wpath or f"/var/mail/vhosts/{dom}",
        "ownerUser": owner,
        "webUsedMb": dir_mb(wpath),
        "mailUsedMb": dir_mb(f"/var/mail/vhosts/{dom}"),
        "fsQuotaLimitMb": q_lim if q_lim and q_lim > 0 else None,
        "fsQuotaUsedMb": q_used,
    })

print(json.dumps({
    "services": svcs,
    "fsQuotaSupported": fs_quota_supported,
    "rootDiskSummary": root_summary,
    "domainUsage": domain_usage,
}))
PY
"###;

    let raw = capture_sq_stdout(&app, &host, port, &username, &key_id, probe_cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse systemd/quota report: {e}"))
}

#[tauri::command]
pub async fn control_systemd_unit(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    unit: String,
    action: String, // "start" | "stop" | "restart" | "enable" | "disable"
) -> Result<String, String> {
    let unit = unit.trim().to_string();
    if !is_safe_unit_name(&unit) {
        return Err(format!("Invalid systemd unit name: {}", unit));
    }

    let valid_action = match action.as_str() {
        "start" | "stop" | "restart" | "enable" | "disable" => action.as_str(),
        _ => return Err(format!("Unsupported systemd action: {}", action)),
    };

    if valid_action == "stop" || valid_action == "disable" {
        let lower = unit.to_lowercase();
        if lower == "ssh.service" || lower == "sshd.service" {
            return Err("Safety block: Refusing to stop or disable SSH daemon.".into());
        }
    }

    let cmd = format!("sudo -n systemctl {} '{}'", valid_action, unit);
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "systemd",
        format!("Running `systemctl {} {}`...", valid_action, unit),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "systemd", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to {} unit {}.", valid_action, unit));
    }
    Ok(format!("Executed `systemctl {} {}` successfully.", valid_action, unit))
}

#[tauri::command]
pub async fn fetch_systemd_unit_logs(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    unit: String,
) -> Result<String, String> {
    let unit = unit.trim().to_string();
    if !is_safe_unit_name(&unit) {
        return Err(format!("Invalid systemd unit name: {}", unit));
    }
    let cmd = format!("sudo -n journalctl -u '{}' -n 45 --no-pager", unit);
    capture_sq_stdout(&app, &host, port, &username, &key_id, &cmd).await
}

#[tauri::command]
pub async fn set_linux_user_disk_quota(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    linux_user: String,
    limit_mb: u64,
) -> Result<String, String> {
    let u = linux_user.trim();
    if u.is_empty()
        || u == "root"
        || !u
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid non-root Linux username for filesystem quota.".into());
    }

    let soft_kb = limit_mb.saturating_mul(1024);
    let hard_kb = soft_kb.saturating_add(soft_kb / 10); // 10% grace headroom
    let cmd = format!(
        "sudo -n setquota -u '{}' {} {} 0 0 /",
        u, soft_kb, hard_kb
    );

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "systemd",
        format!("Setting filesystem disk quota for user `{}` to {} MB...", u, limit_mb),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "systemd", &cmd).await?;
    if exit_code != 0 {
        return Err(
            "Failed to apply Linux filesystem quota (ensure `quota` package & usrquota mount option are enabled on `/`)."
                .into(),
        );
    }
    Ok(format!("Set disk quota for `{}` to {} MB.", u, limit_mb))
}
