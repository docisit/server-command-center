use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::AppHandle;

use crate::ssh::{emit_log, open_vault_ssh_session, run_remote_command};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Pm2ProcessInfo {
    pub pm_id: i64,
    pub name: String,
    pub status: String,
    pub cpu: f64,
    pub memory_mb: f64,
    pub restarts: i64,
    pub uptime_ms: i64,
    pub script_path: String,
    pub exec_user: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Pm2InventoryReport {
    pub node_installed: bool,
    pub node_version: String,
    pub pm2_installed: bool,
    pub pm2_version: String,
    pub processes: Vec<Pm2ProcessInfo>,
}

pub(crate) fn build_pm2_probe_command() -> &'static str {
    r###"
echo "===NODE==="
node -v 2>/dev/null || echo "NONE"
echo "===PM2_VER==="
pm2 -v 2>/dev/null || echo "NONE"
echo "===PM2_JLIST==="
pm2 jlist 2>/dev/null || echo "[]"
"###
}

pub(crate) fn parse_pm2_probe_output(raw: &str) -> Pm2InventoryReport {
    let mut node_version = String::from("Not Installed");
    let mut node_installed = false;
    let mut pm2_version = String::from("");
    let mut pm2_installed = false;
    let mut jlist_raw = String::from("[]");

    let mut section = "";
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        match t {
            "===NODE===" | "===PM2_VER===" | "===PM2_JLIST===" => {
                section = t;
                continue;
            }
            _ => {}
        }
        match section {
            "===NODE===" => {
                if t != "NONE" {
                    node_installed = true;
                    node_version = t.to_string();
                }
            }
            "===PM2_VER===" => {
                if t != "NONE" {
                    pm2_installed = true;
                    pm2_version = t.to_string();
                }
            }
            "===PM2_JLIST===" => {
                if t.starts_with('[') {
                    jlist_raw = t.to_string();
                }
            }
            _ => {}
        }
    }

    let mut processes: Vec<Pm2ProcessInfo> = Vec::new();
    if let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(&jlist_raw) {
        for item in items {
            let pm_id = item.get("pm_id").and_then(|v| v.as_i64()).unwrap_or(0);
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            let pm2_env = item.get("pm2_env");
            let status = pm2_env
                .and_then(|e| e.get("status"))
                .and_then(|v| v.as_str())
                .unwrap_or("stopped")
                .to_string();
            let restarts = pm2_env
                .and_then(|e| e.get("restart_time"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let uptime_ms = pm2_env
                .and_then(|e| e.get("pm_uptime"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let script_path = pm2_env
                .and_then(|e| e.get("pm_exec_path"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let exec_user = pm2_env
                .and_then(|e| e.get("username"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let monit = item.get("monit");
            let cpu = monit
                .and_then(|m| m.get("cpu"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let mem_bytes = monit
                .and_then(|m| m.get("memory"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let memory_mb = (mem_bytes / (1024.0 * 1024.0) * 10.0).round() / 10.0;

            processes.push(Pm2ProcessInfo {
                pm_id,
                name,
                status,
                cpu,
                memory_mb,
                restarts,
                uptime_ms,
                script_path,
                exec_user,
            });
        }
    }

    Pm2InventoryReport {
        node_installed,
        node_version,
        pm2_installed,
        pm2_version,
        processes,
    }
}

pub(crate) fn build_install_pm2_command() -> &'static str {
    "sudo apt-get update -y && sudo apt-get install -y nodejs npm && sudo npm install -g pm2 && pm2 startup"
}

pub(crate) fn build_pm2_action_command(action: &str, target: Option<&str>) -> Result<String, String> {
    let clean_target = match target {
        Some(t) if !t.trim().is_empty() => {
            let t = t.trim();
            if !t.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
                return Err(format!("Invalid PM2 target name: {}", t));
            }
            Some(t)
        }
        _ => None,
    };

    match action {
        "start" => Ok(format!("pm2 start {}", clean_target.unwrap_or("all"))),
        "restart" => Ok(format!("pm2 restart {} --update-env", clean_target.unwrap_or("all"))),
        "stop" => Ok(format!("pm2 stop {}", clean_target.unwrap_or("all"))),
        "delete" => Ok(format!("pm2 delete {}", clean_target.unwrap_or("all"))),
        "save" => Ok("pm2 save".to_string()),
        "logs" => Ok(format!("pm2 logs {} --lines 50 --nostream", clean_target.unwrap_or("all"))),
        _ => Err(format!("Unsupported PM2 action: {}", action)),
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EcosystemAppEntry {
    pub name: String,
    pub script: String,
    pub args: String,
    pub cwd: String,
    pub exec_mode: String,
    pub instances: String,
    pub autorestart: bool,
    pub env: HashMap<String, String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EcosystemFile {
    pub path: String,
    pub apps: Vec<EcosystemAppEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveEcosystemRequest {
    pub path: String,
    pub apps: Vec<EcosystemAppEntry>,
    pub start_or_reload: bool,
}

async fn capture_pm2_eco_stdout(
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
        .map_err(|e| format!("Failed to execute PM2 command: {e}"))?;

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

fn is_safe_eco_path(p: &str) -> bool {
    let p = p.trim();
    p.starts_with('/')
        && !p.contains("..")
        && !p.contains('\n')
        && !p.contains('\r')
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
}

fn eco_base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
pub async fn scan_pm2_ecosystems(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    extra_paths: Option<Vec<String>>,
) -> Result<Vec<EcosystemFile>, String> {
    emit_log(
        &app,
        "pm2",
        "Discovering PM2 ecosystem.config.js files from running processes & web roots...",
        false,
    );

    let extra_json = serde_json::to_string(&extra_paths.unwrap_or_default())
        .unwrap_or_else(|_| "[]".into());

    let scan_cmd = format!(r###"
python3 - << 'PY'
import glob, json, os, subprocess

extra_dirs = json.loads({extra_json:?})
candidates = set()
search_dirs = set()

jproc = subprocess.run(["pm2", "jlist"], capture_output=True, text=True)
if jproc.returncode == 0 and jproc.stdout.strip().startswith("["):
    try:
        for item in json.loads(jproc.stdout.strip()):
            env = item.get("pm2_env") or {{}}
            for key in ("pm_cwd", "PWD"):
                d = env.get(key)
                if d and os.path.isdir(d):
                    search_dirs.add(d)
            exec_p = env.get("pm_exec_path")
            if exec_p and os.path.exists(exec_p):
                search_dirs.add(os.path.dirname(exec_p))
    except Exception:
        pass

for ng in glob.glob("/etc/nginx/sites-enabled/*"):
    try:
        for line in open(ng, errors="ignore"):
            parts = line.strip().rstrip(";").split()
            if len(parts) == 2 and parts[0] == "root" and os.path.isdir(parts[1]):
                search_dirs.add(parts[1])
    except Exception:
        pass

for d in extra_dirs:
    d = str(d).strip()
    if d.endswith((".js", ".cjs")) and os.path.isfile(d):
        candidates.add(os.path.realpath(d))
    elif d and os.path.isdir(d):
        search_dirs.add(d)

for d in search_dirs:
    for fname in ("ecosystem.config.js", "ecosystem.config.cjs"):
        fp = os.path.join(d, fname)
        if os.path.isfile(fp):
            candidates.add(os.path.realpath(fp))
    parent = os.path.dirname(d.rstrip("/"))
    for fname in ("ecosystem.config.js", "ecosystem.config.cjs"):
        fp = os.path.join(parent, fname)
        if os.path.isfile(fp):
            candidates.add(os.path.realpath(fp))

for pattern in [
    "/var/www/*/ecosystem.config.*",
    "/var/www/*/*/ecosystem.config.*",
    "/home/*/ecosystem.config.*",
    "/home/*/*/ecosystem.config.*",
    "/opt/*/ecosystem.config.*",
    "/opt/*/*/ecosystem.config.*",
    "/srv/*/ecosystem.config.*",
]:
    for p in glob.glob(pattern):
        if p.endswith((".js", ".cjs")) and os.path.isfile(p):
            candidates.add(os.path.realpath(p))

results = []
for path in sorted(candidates):
    node_code = """
    try {{
      const cfg = require(process.argv[1]);
      const apps = Array.isArray(cfg.apps) ? cfg.apps : [];
      console.log(JSON.stringify(apps));
    }} catch (e) {{
      process.stderr.write(String(e));
      process.exit(1);
    }}
    """
    proc = subprocess.run(["node", "-e", node_code, path], capture_output=True, text=True)
    parsed_apps = []
    if proc.returncode == 0 and proc.stdout.strip():
        try:
            raw_apps = json.loads(proc.stdout.strip())
            for a in raw_apps:
                args_val = a.get("args", "")
                if isinstance(args_val, list):
                    args_val = " ".join(str(x) for x in args_val)
                env_raw = a.get("env") or {{}}
                env_clean = {{str(k): str(v) for k, v in env_raw.items()}}
                parsed_apps.append({{
                    "name": str(a.get("name", "")),
                    "script": str(a.get("script", "")),
                    "args": str(args_val or ""),
                    "cwd": str(a.get("cwd", os.path.dirname(path))),
                    "execMode": str(a.get("exec_mode", "fork")),
                    "instances": str(a.get("instances", "1")),
                    "autorestart": bool(a.get("autorestart", True)),
                    "env": env_clean,
                }})
        except Exception:
            pass
    results.append({{"path": path, "apps": parsed_apps}})

print(json.dumps(results))
PY
"###, extra_json = extra_json);

    let raw = capture_pm2_eco_stdout(&app, &host, port, &username, &key_id, &scan_cmd).await?;
    let files: Vec<EcosystemFile> = serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse ecosystem JSON: {e}"))?;
    Ok(files)
}

#[tauri::command]
pub async fn save_pm2_ecosystem(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    req: SaveEcosystemRequest,
) -> Result<String, String> {
    let path = req.path.trim().to_string();
    if !is_safe_eco_path(&path)
        || !(path.ends_with("ecosystem.config.js") || path.ends_with("ecosystem.config.cjs"))
    {
        return Err(
            "Ecosystem path must be an absolute path ending in ecosystem.config.js or ecosystem.config.cjs"
                .into(),
        );
    }

    if req.apps.is_empty() {
        return Err("Add at least one app entry before saving ecosystem.config.js.".into());
    }

    let apps_json = serde_json::to_string_pretty(&req.apps)
        .map_err(|e| format!("Failed to serialize apps: {e}"))?;

    let py_script = format!(
        r###"
import json, os, subprocess

target_path = {path:?}
apps_in = json.loads({apps_json:?})
do_reload = {do_reload}

js_apps = []
for a in apps_in:
    entry = {{
        "name": a["name"].strip(),
        "script": a["script"].strip(),
        "cwd": a["cwd"].strip() or os.path.dirname(target_path),
        "exec_mode": a["execMode"].strip() or "fork",
        "instances": int(a["instances"]) if a["instances"].strip().isdigit() else (a["instances"].strip() or 1),
        "autorestart": bool(a["autorestart"]),
    }}
    if a["args"].strip():
        entry["args"] = a["args"].strip()
    if a.get("env"):
        entry["env"] = a["env"]
    js_apps.append(entry)

content = "// Managed by Server Command Center\nmodule.exports = {{\n  apps: " + json.dumps(js_apps, indent=2) + "\n}};\n"

os.makedirs(os.path.dirname(target_path), exist_ok=True)
with open(target_path, "w") as f:
    f.write(content)

subprocess.run(["node", "--check", target_path], check=True)

if do_reload:
    subprocess.run(["pm2", "startOrReload", target_path, "--update-env"], check=True)
    subprocess.run(["pm2", "save"], check=True)
"###,
        path = path,
        apps_json = apps_json,
        do_reload = if req.start_or_reload { "True" } else { "False" }
    );

    let encoded = eco_base64_encode(py_script.as_bytes());
    let cmd = format!("echo '{}' | base64 -d | python3 -", encoded);

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "pm2",
        format!(
            "Writing {} ({} app(s)){}...",
            path,
            req.apps.len(),
            if req.start_or_reload {
                " & reloading PM2"
            } else {
                ""
            }
        ),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "pm2", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to save or reload {}. Check PM2 logs.", path));
    }

    Ok(if req.start_or_reload {
        format!("Saved {} and ran pm2 startOrReload --update-env + pm2 save.", path)
    } else {
        format!("Saved {} cleanly.", path)
    })
}

#[tauri::command]
pub async fn control_pm2_ecosystem(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
    action: String,
) -> Result<String, String> {
    let path = path.trim().to_string();
    if !is_safe_eco_path(&path) {
        return Err("Invalid ecosystem file path.".into());
    }

    let cmd = match action.as_str() {
        "startOrReload" => format!("pm2 startOrReload '{}' --update-env && pm2 save", path),
        "restart" => format!("pm2 restart '{}' --update-env && pm2 save", path),
        "stop" => format!("pm2 stop '{}'", path),
        _ => return Err(format!("Unsupported ecosystem action: {}", action)),
    };

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "pm2",
        format!("Executing `pm2 {}` on {}...", action, path),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "pm2", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("PM2 ecosystem `{}` failed on {}.", action, path));
    }
    Ok(format!("PM2 `{}` completed on {}.", action, path))
}


#[tauri::command]
pub async fn discover_project_env_files(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: Option<String>,
    extra_paths: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let dom = domain.unwrap_or_default().trim().to_lowercase();
    let extra_json = serde_json::to_string(&extra_paths.unwrap_or_default())
        .unwrap_or_else(|_| "[]".into());

    let cmd = format!(r###"
python3 - << 'PY'
import glob, json, os, re, subprocess

dom = {dom:?}
extra_dirs = json.loads({extra_json:?})
dirs = set()
explicit_files = set()
subfolders = ("backend", "frontend", "server", "client", "api", "web")

def add_project_dir(base):
    if not base or not os.path.isdir(base):
        return
    real = os.path.realpath(base)
    dirs.add(real)
    for sub in subfolders:
        sp = os.path.join(real, sub)
        if os.path.isdir(sp):
            dirs.add(os.path.realpath(sp))

jproc = subprocess.run(["pm2", "jlist"], capture_output=True, text=True)
if jproc.returncode == 0 and jproc.stdout.strip().startswith("["):
    try:
        for item in json.loads(jproc.stdout.strip()):
            env = item.get("pm2_env") or {{}}
            add_project_dir(env.get("pm_cwd"))
            exec_path = env.get("pm_exec_path")
            if exec_path:
                add_project_dir(os.path.dirname(exec_path))
    except Exception:
        pass

for pat in ["/var/www/*", "/var/www/*/*", "/opt/*", "/opt/*/*", "/home/*/*", "/srv/*"]:
    for p in glob.glob(pat):
        if os.path.isdir(p):
            add_project_dir(p)

for d in extra_dirs:
    add_project_dir(str(d))

# Parse ecosystem.config.js / .cjs files for cwd and env_file references
for d in list(dirs):
    for eco_name in ("ecosystem.config.js", "ecosystem.config.cjs", "ecosystem.config.mjs"):
        eco_path = os.path.join(d, eco_name)
        if os.path.isfile(eco_path):
            try:
                txt = open(eco_path, errors="ignore").read()
                for m in re.findall(r"""(?:cwd|env_file)\s*:\s*['"]([^'"]+)['"]""", txt):
                    cand = m if m.startswith("/") else os.path.normpath(os.path.join(d, m))
                    if os.path.isdir(cand):
                        add_project_dir(cand)
                    elif os.path.isfile(cand):
                        explicit_files.add(os.path.realpath(cand))
            except Exception:
                pass

found = set(explicit_files)
env_names = (".env.production", ".env", ".env.local", ".env.staging")
for d in dirs:
    for fn in env_names:
        fp = os.path.join(d, fn)
        if os.path.isfile(fp):
            found.add(os.path.realpath(fp))

dom_prefix = dom.split(".")[0] if dom else ""
def rank(p):
    pl = p.lower()
    dom_match = 0 if (dom and (dom in pl or (dom_prefix and dom_prefix in pl))) else 1
    prod_match = 0 if p.endswith(".env.production") else 1
    return (dom_match, prod_match, p)

print(json.dumps(sorted(found, key=rank)))
PY
"###, dom = dom, extra_json = extra_json);

    let raw = capture_pm2_eco_stdout(&app, &host, port, &username, &key_id, &cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse discovered .env list: {e}"))
}
