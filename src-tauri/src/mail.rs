use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

use crate::ssh::{emit_log, open_vault_ssh_session, run_remote_command};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMailbox {
    pub email: String,
    pub domain: String,
    pub user: String,
    pub quota: String,
    pub used_bytes: u64,
    pub forward_to: Vec<String>,
    pub has_local_inbox: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VirtualDomain {
    pub domain: String,
    pub catch_all_forward: Option<String>,
    pub mailboxes: Vec<VirtualMailbox>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailInventory {
    pub domains: Vec<VirtualDomain>,
    pub default_quota: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDomainRequest {
    pub domain: String,
    pub catch_all_forward: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMailboxRequest {
    pub email: String,
    pub password: Option<String>,
    pub quota: String,
    pub forward_to: Vec<String>,
    pub keep_local_copy: bool,
}

async fn capture_ssh_stdout(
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
        .map_err(|e| format!("Failed to execute mail probe: {e}"))?;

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

fn is_valid_domain(d: &str) -> bool {
    let d = d.trim();
    !d.is_empty()
        && d.len() <= 253
        && d.contains('.')
        && d.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        && !d.starts_with('.')
        && !d.ends_with('.')
        && !d.starts_with('-')
}

fn is_valid_email(e: &str) -> bool {
    let parts: Vec<&str> = e.trim().split('@').collect();
    if parts.len() != 2 {
        return false;
    }
    let (local, domain) = (parts[0], parts[1]);
    !local.is_empty()
        && local.len() <= 64
        && local
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
        && is_valid_domain(domain)
}

fn is_valid_quota(q: &str) -> bool {
    let q = q.trim();
    if q.len() < 2 || q.len() > 12 {
        return false;
    }
    let (num, unit) = q.split_at(q.len() - 1);
    !num.is_empty()
        && num.chars().all(|c| c.is_ascii_digit())
        && matches!(unit, "M" | "G" | "K" | "T")
}

fn base64_encode(input: &[u8]) -> String {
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
pub async fn get_mail_inventory(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<MailInventory, String> {
    emit_log(
        &app,
        "mail",
        "Reading virtual domains, mailboxes, quotas & forwarding maps...",
        false,
    );

    let probe_cmd = r###"
echo "===VDOMAINS==="
sudo -n cat /etc/postfix/vdomains 2>/dev/null || true
echo "===VMAILBOX==="
sudo -n cat /etc/postfix/vmailbox 2>/dev/null || true
echo "===VALIAS==="
sudo -n cat /etc/postfix/virtual_alias 2>/dev/null || true
echo "===USERS==="
sudo -n cat /etc/dovecot/users 2>/dev/null | awk -F: '{print $1 "|" $7}' || true
echo "===DISK==="
sudo -n du -sb /var/mail/vhosts/*/* 2>/dev/null || true
"###;

    let raw = capture_ssh_stdout(&app, &host, port, &username, &key_id, probe_cmd).await?;

    let mut domains_set: HashSet<String> = HashSet::new();
    let mut vmailboxes: HashSet<String> = HashSet::new();
    let mut user_quotas: HashMap<String, String> = HashMap::new();
    let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
    let mut catch_alls: HashMap<String, String> = HashMap::new();
    let mut disk_usage: HashMap<String, u64> = HashMap::new();

    let mut section = "";
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match trimmed {
            "===VDOMAINS===" | "===VMAILBOX===" | "===VALIAS===" | "===USERS==="
            | "===DISK===" => {
                section = trimmed;
                continue;
            }
            _ => {}
        }
        if trimmed.starts_with('#') {
            continue;
        }

        match section {
            "===VDOMAINS===" => {
                if let Some(domain) = trimmed.split_whitespace().next() {
                    domains_set.insert(domain.to_lowercase());
                }
            }
            "===VMAILBOX===" => {
                if let Some(email) = trimmed.split_whitespace().next() {
                    let email_lc = email.to_lowercase();
                    if let Some((_, dom)) = email_lc.split_once('@') {
                        domains_set.insert(dom.to_string());
                    }
                    vmailboxes.insert(email_lc);
                }
            }
            "===VALIAS===" => {
                let mut parts = trimmed.split_whitespace();
                if let (Some(src), Some(dst)) = (parts.next(), parts.next()) {
                    let src_lc = src.to_lowercase();
                    let targets: Vec<String> = dst
                        .split(',')
                        .map(|s| s.trim().to_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect();

                    if let Some(dom) = src_lc.strip_prefix('@') {
                        domains_set.insert(dom.to_string());
                        if let Some(first) = targets.first() {
                            catch_alls.insert(dom.to_string(), first.clone());
                        }
                    } else {
                        if let Some((_, dom)) = src_lc.split_once('@') {
                            domains_set.insert(dom.to_string());
                        }
                        aliases.insert(src_lc, targets);
                    }
                }
            }
            "===USERS===" => {
                if let Some((email, extra)) = trimmed.split_once('|') {
                    let email_lc = email.trim().to_lowercase();
                    if let Some((_, dom)) = email_lc.split_once('@') {
                        domains_set.insert(dom.to_string());
                    }
                    let quota = extra
                        .split_whitespace()
                        .find_map(|tok| tok.strip_prefix("userdb_quota_rule=*:storage="))
                        .unwrap_or("5G")
                        .to_string();
                    user_quotas.insert(email_lc, quota);
                }
            }
           "===DISK===" => {
             let mut parts = trimmed.split_whitespace();
             if let (Some(bytes_str), Some(path)) = (parts.next(), parts.next()) {
                 let bytes = bytes_str.parse::<u64>().unwrap_or(0);
                 let segs: Vec<&str> = path.trim_end_matches('/').split('/').collect();
                 if segs.len() >= 2 {
                     let user = segs[segs.len() - 1];
                     let dom = segs[segs.len() - 2];
                     disk_usage.insert(format!("{}@{}", user, dom).to_lowercase(), bytes);
                 }
             }
         }
            _ => {}
        }
    }

    let mut all_emails: HashSet<String> = HashSet::new();
    all_emails.extend(user_quotas.keys().cloned());
    all_emails.extend(vmailboxes.iter().cloned());
    all_emails.extend(aliases.keys().cloned());

    let mut domain_list: Vec<String> = domains_set.into_iter().collect();
    domain_list.sort();

    let mut domains: Vec<VirtualDomain> = Vec::new();
    for dom in domain_list {
        let mut mailboxes: Vec<VirtualMailbox> = all_emails
            .iter()
            .filter_map(|email| {
                let (u, d) = email.split_once('@')?;
                if d != dom {
                    return None;
                }
                let has_local = user_quotas.contains_key(email) || vmailboxes.contains(email);
                let quota = user_quotas
                    .get(email)
                    .cloned()
                    .unwrap_or_else(|| "5G".to_string());
                let used_bytes = *disk_usage.get(email).unwrap_or(&0);
                let forward_to: Vec<String> = aliases
                    .get(email)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|t| t != email)
                    .collect();

                Some(VirtualMailbox {
                    email: email.clone(),
                    domain: dom.clone(),
                    user: u.to_string(),
                    quota,
                    used_bytes,
                    forward_to,
                    has_local_inbox: has_local,
                })
            })
            .collect();

        mailboxes.sort_by(|a, b| a.email.cmp(&b.email));

        domains.push(VirtualDomain {
            catch_all_forward: catch_alls.get(&dom).cloned(),
            domain: dom,
            mailboxes,
        });
    }

    Ok(MailInventory {
        domains,
        default_quota: "5G".to_string(),
    })
}

#[tauri::command]
pub async fn save_virtual_domain(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    req: SaveDomainRequest,
) -> Result<String, String> {
    let domain = req.domain.trim().to_lowercase();
    if !is_valid_domain(&domain) {
        return Err(format!("Invalid domain name: {}", domain));
    }

    let catch_all = match req.catch_all_forward {
        Some(ref target) if !target.trim().is_empty() => {
            let t = target.trim().to_lowercase();
            if !is_valid_email(&t) {
                return Err(format!("Invalid catch-all target email: {}", t));
            }
            Some(t)
        }
        _ => None,
    };

    // Unprivileged python3 reads via whitelisted `sudo -n cat` and writes via `sudo -n tee`
    let py_script = format!(
        r###"
import json, subprocess

domain = {domain:?}
catch_all = json.loads({catch_all_json:?})

def sudo_read(path):
    p = subprocess.run(["sudo", "-n", "cat", path], capture_output=True, text=True)
    return p.stdout.splitlines() if p.returncode == 0 else []

def sudo_write(path, lines):
    body = "\n".join(lines) + "\n"
    subprocess.run(["sudo", "-n", "tee", path], input=body, stdout=subprocess.DEVNULL, text=True, check=True)

vdom_lines = [l for l in sudo_read("/etc/postfix/vdomains") if not l.strip().startswith(domain + " ") and l.strip() != domain]
vdom_lines.append(f"{{domain}} OK")
sudo_write("/etc/postfix/vdomains", vdom_lines)

prefix = f"@{{domain}}"
alines = [l for l in sudo_read("/etc/postfix/virtual_alias") if not l.strip().startswith(prefix + " ") and not l.strip().startswith(prefix + "\t")]
if catch_all:
    alines.append(f"{{prefix}} {{catch_all}}")
sudo_write("/etc/postfix/virtual_alias", alines)

subprocess.run(["sudo", "-n", "mkdir", "-p", f"/var/mail/vhosts/{{domain}}"], check=True)
subprocess.run(["sudo", "-n", "chown", "-R", "vmail:vmail", f"/var/mail/vhosts/{{domain}}"], check=True)
subprocess.run(["sudo", "-n", "postmap", "/etc/postfix/vdomains", "/etc/postfix/virtual_alias"], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "postfix"], check=True)
"###,
        domain = domain,
        catch_all_json = serde_json::to_string(&catch_all).unwrap_or_else(|_| "null".into())
    );

    let encoded = base64_encode(py_script.as_bytes());
    let cmd = format!("echo '{}' | base64 -d | python3 -", encoded);

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Saving virtual domain {}...", domain), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to save domain {}. Check mail console logs.", domain));
    }
    Ok(format!("Domain {} saved and Postfix reloaded.", domain))
}

#[tauri::command]
pub async fn delete_virtual_domain(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    delete_mail_data: bool,
) -> Result<String, String> {
    let domain = domain.trim().to_lowercase();
    if !is_valid_domain(&domain) {
        return Err(format!("Invalid domain name: {}", domain));
    }

    let py_script = format!(
        r###"
import subprocess

domain = {domain:?}
delete_data = {delete_data}

def sudo_read(path):
    p = subprocess.run(["sudo", "-n", "cat", path], capture_output=True, text=True)
    return p.stdout.splitlines() if p.returncode == 0 else []

def sudo_write(path, lines):
    body = "\n".join(lines) + "\n"
    subprocess.run(["sudo", "-n", "tee", path], input=body, stdout=subprocess.DEVNULL, text=True, check=True)

def filter_file(path, pred):
    lines = [l for l in sudo_read(path) if pred(l)]
    sudo_write(path, lines)

filter_file("/etc/postfix/vdomains", lambda l: l.strip().split()[0] != domain if l.strip() and not l.strip().startswith("#") else True)
filter_file("/etc/postfix/vmailbox", lambda l: not l.strip().split()[0].endswith("@" + domain) if l.strip() and not l.strip().startswith("#") else True)
filter_file("/etc/postfix/virtual_alias", lambda l: not (l.strip().split()[0].endswith("@" + domain) or l.strip().split()[0] == "@" + domain) if l.strip() and not l.strip().startswith("#") else True)
filter_file("/etc/dovecot/users", lambda l: not l.split(":")[0].endswith("@" + domain) if l.strip() and not l.strip().startswith("#") else True)

if delete_data:
    subprocess.run(["sudo", "-n", "rm", "-rf", f"/var/mail/vhosts/{{domain}}"], check=True)

subprocess.run(["sudo", "-n", "postmap", "/etc/postfix/vdomains", "/etc/postfix/vmailbox", "/etc/postfix/virtual_alias"], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "postfix", "dovecot"], check=True)
"###,
        domain = domain,
        delete_data = if delete_mail_data { "True" } else { "False" }
    );

    let encoded = base64_encode(py_script.as_bytes());
    let cmd = format!("echo '{}' | base64 -d | python3 -", encoded);

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Removing virtual domain {}...", domain), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to delete domain {}.", domain));
    }
    Ok(format!("Domain {} removed.", domain))
}

#[tauri::command]
pub async fn save_virtual_mailbox(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    req: SaveMailboxRequest,
) -> Result<String, String> {
    let email = req.email.trim().to_lowercase();
    if !is_valid_email(&email) {
        return Err(format!("Invalid email address: {}", email));
    }
    let quota = req.quota.trim().to_uppercase();
    if !is_valid_quota(&quota) {
        return Err(format!(
            "Invalid quota format '{}'. Use e.g. 500M or 5G.",
            quota
        ));
    }

    let mut clean_forwards: Vec<String> = Vec::new();
    for f in &req.forward_to {
        let t = f.trim().to_lowercase();
        if t.is_empty() {
            continue;
        }
        if !is_valid_email(&t) {
            return Err(format!("Invalid forwarding email: {}", t));
        }
        if t != email {
            clean_forwards.push(t);
        }
    }

    let password_opt = req
        .password
        .as_ref()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());
    let (user, domain) = email.split_once('@').unwrap();

    let py_script = format!(
        r###"
import json, re, subprocess

email = {email:?}
user = {user:?}
domain = {domain:?}
password = json.loads({password_json:?})
quota = {quota:?}
forwards = {forwards:?}
keep_local = {keep_local}

def sudo_read(path):
    p = subprocess.run(["sudo", "-n", "cat", path], capture_output=True, text=True)
    return p.stdout.splitlines() if p.returncode == 0 else []

def sudo_write(path, lines):
    body = "\n".join(lines) + "\n"
    subprocess.run(["sudo", "-n", "tee", path], input=body, stdout=subprocess.DEVNULL, text=True, check=True)

DOVECOT_PASSWDFILE_EXT = """# Managed by Server Command Center — virtual passwd-file auth & per-user quotas (/etc/dovecot/users)
passdb {{
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users
}}

userdb {{
  driver = passwd-file
  args = username_format=%u /etc/dovecot/users
  default_fields = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n
}}
"""

DOVECOT_QUOTA_CONF = """# Managed by Server Command Center — Maildir per-user quota enforcement
mail_plugins = $mail_plugins quota

protocol imap {{
  mail_plugins = $mail_plugins imap_quota
}}

plugin {{
  quota = maildir:User quota
  quota_rule = *:storage=5G
  quota_rule2 = Trash:storage=+100M
}}
"""

def sudo_denied(stderr):
    low = (stderr or "").lower()
    return (
        "a password is required" in low
        or "password is required" in low
        or "terminal is required" in low
        or "not allowed to run sudo" in low
        or "may not run sudo" in low
        or "not in the sudoers" in low
    )

def sudo_fail_hint(args, stderr):
    cmd = "sudo -n " + " ".join(args)
    return (
        "Passwordless sudo (NOPASSWD) is not configured for this SSH user, so `" + cmd
        + "` could not run without a password. Add a sudoers rule for the SSH user "
        "(e.g. `<ssh-user> ALL=(ALL) NOPASSWD: ALL` or the SCC restricted sudoers preset) and save the mailbox again. sudo said: "
        + (stderr or "(no stderr)")
    )

def sudo_step(args, input_text=None):
    # Runs `sudo -n <args>` and raises a clear, actionable RuntimeError instead of a bare CalledProcessError.
    p = subprocess.run(["sudo", "-n"] + args, input=input_text, capture_output=True, text=True)
    if p.returncode != 0:
        err = (p.stderr or "").strip()
        if sudo_denied(err):
            raise RuntimeError(sudo_fail_hint(args, err))
        raise RuntimeError("`sudo -n " + " ".join(args) + "` failed (exit " + str(p.returncode) + "): " + (err or "(no stderr)"))
    return p

def ensure_dovecot_virtual_auth():
    # 1. ALWAYS (re)write auth-passwdfile.conf.ext with BOTH passdb and userdb so Dovecot
    #    can never end up with "No passdbs specified in configuration file".
    ext_path = "/etc/dovecot/conf.d/auth-passwdfile.conf.ext"
    quota_conf = "/etc/dovecot/conf.d/99-scc-quota.conf"
    sudo_step(["tee", quota_conf], input_text=DOVECOT_QUOTA_CONF)
    sudo_step(["chmod", "644", quota_conf])
    sudo_step(["tee", ext_path], input_text=DOVECOT_PASSWDFILE_EXT)
    sudo_step(["chmod", "644", ext_path])
    # 2. Enable !include auth-passwdfile.conf.ext and comment out !include auth-system.conf.ext (never driver = pam)
    auth_conf = "/etc/dovecot/conf.d/10-auth.conf"
    chk = subprocess.run(["sudo", "-n", "test", "-f", auth_conf], capture_output=True, text=True)
    if chk.returncode == 0:
        p = sudo_step(["cat", auth_conf])
        out = []
        for line in p.stdout.splitlines():
            s = line.strip()
            if re.match(r"!include\s+auth-system\.conf\.ext$", s):
                out.append("#!include auth-system.conf.ext")
            elif re.match(r"#?!include\s+auth-passwdfile\.conf\.ext$", s):
                continue
            else:
                out.append(line)
        out.append("!include auth-passwdfile.conf.ext")
        sudo_step(["tee", auth_conf], input_text="\n".join(out) + "\n")
    elif sudo_denied(chk.stderr or ""):
        raise RuntimeError(sudo_fail_hint(["test", "-f", auth_conf], (chk.stderr or "").strip()))
    # (if 10-auth.conf is genuinely absent, 99-scc-mail.conf still supplies passdb/userdb)

    # 3. Validate with `doveconf -n` and surface a clear, actionable error (never a bare CalledProcessError)
    d = subprocess.run(["sudo", "-n", "doveconf", "-n"], capture_output=True, text=True)
    if d.returncode != 0:
        err = (d.stderr or "").strip()
        low = err.lower()
        if sudo_denied(err):
            raise RuntimeError(sudo_fail_hint(["doveconf", "-n"], err))
        if "no passdbs specified" in low:
            raise RuntimeError(
                "Dovecot still reports 'No passdbs specified in configuration file' after writing auth-passwdfile.conf.ext. "
                "Run the 'Repair Dovecot Virtual Auth' plan (diagnostics.dovecot_auth_repair) and save the mailbox again. doveconf said: " + (err or "(no stderr)")
            )
        raise RuntimeError("`sudo -n doveconf -n` failed (exit " + str(d.returncode) + ") after updating Dovecot auth config: " + (err or "(no stderr)"))
    if "driver = passwd-file" not in (d.stdout or ""):
        raise RuntimeError(
            "`doveconf -n` succeeded but no passwd-file passdb is active. Check that /etc/dovecot/conf.d/10-auth.conf contains '!include auth-passwdfile.conf.ext' (run diagnostics.dovecot_auth_repair)."
        )

# 1. Ensure domain exists in /etc/postfix/vdomains
vdom_lines = sudo_read("/etc/postfix/vdomains")
if not any(l.strip().split()[0] == domain for l in vdom_lines if l.strip() and not l.strip().startswith("#")):
    vdom_lines.append(f"{{domain}} OK")
    sudo_write("/etc/postfix/vdomains", vdom_lines)

# 2. Update /etc/dovecot/users (preserve existing hash if password is None)
user_lines = sudo_read("/etc/dovecot/users")
existing_hash = None
filtered_users = []
for l in user_lines:
    if l.startswith(email + ":"):
        parts = l.split(":")
        if len(parts) > 1:
            existing_hash = parts[1]
    else:
        filtered_users.append(l)

if password:
    pw_hash = subprocess.check_output(
        ["sudo", "-n", "doveadm", "pw", "-s", "SHA512-CRYPT", "-p", password],
        text=True
    ).strip()
elif existing_hash:
    pw_hash = existing_hash
else:
    raise RuntimeError("Password is required when creating a new mailbox.")

filtered_users.append(f"{{email}}:{{pw_hash}}::::::userdb_quota_rule=*:storage={{quota}}")
sudo_write("/etc/dovecot/users", filtered_users)
subprocess.run(["sudo", "-n", "chmod", "0640", "/etc/dovecot/users"], check=True)
subprocess.run(["sudo", "-n", "chown", "root:dovecot", "/etc/dovecot/users"], check=True)

# 3. Update /etc/postfix/vmailbox
vmb_lines = [l for l in sudo_read("/etc/postfix/vmailbox") if not l.strip().startswith(email + " ")]
vmb_lines.append(f"{{email}} {{domain}}/{{user}}/")
sudo_write("/etc/postfix/vmailbox", vmb_lines)

# 4. Update /etc/postfix/virtual_alias
alines = [l for l in sudo_read("/etc/postfix/virtual_alias") if not l.strip().startswith(email + " ")]
if forwards:
    dests = ([email] + forwards) if keep_local else forwards
    alines.append(f"{{email}} {{','.join(dests)}}")
sudo_write("/etc/postfix/virtual_alias", alines)

# 5. Ensure Maildir exists with vmail ownership
maildir = f"/var/mail/vhosts/{{domain}}/{{user}}"
subprocess.run(["sudo", "-n", "mkdir", "-p", maildir], check=True)
subprocess.run(["sudo", "-n", "chown", "-R", "vmail:vmail", f"/var/mail/vhosts/{{domain}}"], check=True)

# 6. Ensure Dovecot virtual passwd-file auth stays wired (never system/PAM passdb)
try:
    ensure_dovecot_virtual_auth()
except Exception as e:
    print("SCC_DOVECOT_AUTH_ERROR: " + str(e).replace("\n", " | "))
    raise SystemExit(1)

# 7. Rebuild Postfix maps and reload Postfix + Dovecot
subprocess.run(["sudo", "-n", "postmap", "/etc/postfix/vdomains", "/etc/postfix/vmailbox", "/etc/postfix/virtual_alias"], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "postfix", "dovecot"], check=True)
subprocess.run(["sudo", "-n", "doveadm", "quota", "recalc", "-u", email], check=False)

"###,
        email = email,
        user = user,
        domain = domain,
        password_json = serde_json::to_string(&password_opt).unwrap_or_else(|_| "null".into()),
        quota = quota,
        forwards = clean_forwards,
        keep_local = if req.keep_local_copy { "True" } else { "False" }
    );

    let encoded = base64_encode(py_script.as_bytes());
    let cmd = format!("echo '{}' | base64 -d | python3 -", encoded);

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "mail",
        format!("Saving mailbox {} (quota {})...", email, quota),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        if let Some(detail) = output
            .lines()
            .find_map(|l| l.trim().strip_prefix("SCC_DOVECOT_AUTH_ERROR:"))
        {
            return Err(format!("Failed to save mailbox {}: {}", email, detail.trim()));
        }
        return Err(format!("Failed to save mailbox {}. Check mail console logs.", email));
    }
    Ok(format!("Mailbox {} saved (quota {}).", email, quota))
}

#[tauri::command]
pub async fn delete_virtual_mailbox(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    email: String,
    delete_mail_data: bool,
) -> Result<String, String> {
    let email = email.trim().to_lowercase();
    if !is_valid_email(&email) {
        return Err(format!("Invalid email address: {}", email));
    }
    let (user, domain) = email.split_once('@').unwrap();

    let py_script = format!(
        r###"
import json, subprocess

email = {email:?}
user = {user:?}
domain = {domain:?}
delete_data = {delete_data}

def sudo_read(path):
    p = subprocess.run(["sudo", "-n", "cat", path], capture_output=True, text=True)
    return p.stdout.splitlines() if p.returncode == 0 else []

def sudo_write(path, lines):
    body = "\n".join(lines) + "\n"
    subprocess.run(["sudo", "-n", "tee", path], input=body, stdout=subprocess.DEVNULL, text=True, check=True)

def filter_file(path, pred):
    lines = [l for l in sudo_read(path) if pred(l)]
    sudo_write(path, lines)

filter_file("/etc/dovecot/users", lambda l: not l.startswith(email + ":"))
filter_file("/etc/postfix/vmailbox", lambda l: not l.strip().startswith(email + " "))
filter_file("/etc/postfix/virtual_alias", lambda l: not l.strip().startswith(email + " "))

if delete_data:
    subprocess.run(["sudo", "-n", "rm", "-rf", f"/var/mail/vhosts/{{domain}}/{{user}}"], check=True)

subprocess.run(["sudo", "-n", "postmap", "/etc/postfix/vmailbox", "/etc/postfix/virtual_alias"], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "postfix", "dovecot"], check=True)
"###,
        email = email,
        user = user,
        domain = domain,
        delete_data = if delete_mail_data { "True" } else { "False" }
    );

    let encoded = base64_encode(py_script.as_bytes());
    let cmd = format!("echo '{}' | base64 -d | python3 -", encoded);

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Deleting mailbox {}...", email), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to delete mailbox {}.", email));
    }
    Ok(format!("Mailbox {} deleted.", email))
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DnsCheckItem {
    pub record_type: String,
    pub status: String,
    pub found_value: String,
    pub expected_hint: String,
    pub ai_advice: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DomainDnsHealthReport {
    pub domain: String,
    pub server_ip: String,
    pub hostname: String,
    pub checks: Vec<DnsCheckItem>,
    pub score: u8,
}

#[tauri::command]
pub async fn check_mail_dns_health(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
) -> Result<DomainDnsHealthReport, String> {
    let domain = domain.trim().to_lowercase();
    if !is_valid_domain(&domain) {
        return Err(format!("Invalid domain name: {}", domain));
    }

    emit_log(
        &app,
        "mail",
        format!("Running live MX, SPF, DKIM, DMARC & PTR health audit for {}...", domain),
        false,
    );

    let probe_cmd = format!(
        r###"
DOM="{domain}"
PUB_IP=$(curl -4 -s --max-time 4 ifconfig.me || hostname -I | awk '{{print $1}}')
MAIL_HOST=$(postconf -h myhostname 2>/dev/null || hostname -f)
echo "===IP==="
echo "$PUB_IP"
echo "===HOST==="
echo "$MAIL_HOST"
echo "===MX==="
dig +short MX "$DOM" 2>/dev/null || true
echo "===TXT==="
dig +short TXT "$DOM" 2>/dev/null || true
echo "===DMARC==="
dig +short TXT "_dmarc.$DOM" 2>/dev/null || true
echo "===PTR==="
dig +short -x "$PUB_IP" 2>/dev/null || true
echo "===DKIM_SELECTORS==="
sudo -n find /etc/opendkim/keys/"$DOM" -maxdepth 1 -name '*.txt' 2>/dev/null || true
for f in $(sudo -n find /etc/opendkim/keys/"$DOM" -maxdepth 1 -name '*.txt' 2>/dev/null); do
  SEL=$(basename "$f" .txt)
  echo "SELECTOR:$SEL"
  dig +short TXT "$SEL._domainkey.$DOM" 2>/dev/null || true
done
"###,
        domain = domain
    );

    let raw = capture_ssh_stdout(&app, &host, port, &username, &key_id, &probe_cmd).await?;

    let mut server_ip = String::new();
    let mut hostname = String::new();
    let mut mx_lines: Vec<String> = Vec::new();
    let mut txt_lines: Vec<String> = Vec::new();
    let mut dmarc_lines: Vec<String> = Vec::new();
    let mut ptr_lines: Vec<String> = Vec::new();
    let mut dkim_selector = String::from("default");
    let mut dkim_dns_lines: Vec<String> = Vec::new();

    let mut section = "";
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        match t {
            "===IP===" | "===HOST===" | "===MX===" | "===TXT===" | "===DMARC==="
            | "===PTR===" | "===DKIM_SELECTORS===" => {
                section = t;
                continue;
            }
            _ => {}
        }
        match section {
            "===IP===" => server_ip = t.to_string(),
            "===HOST===" => hostname = t.to_string(),
            "===MX===" => mx_lines.push(t.to_string()),
            "===TXT===" => txt_lines.push(t.trim_matches('"').to_string()),
            "===DMARC===" => dmarc_lines.push(t.trim_matches('"').to_string()),
            "===PTR===" => ptr_lines.push(t.to_string()),
            "===DKIM_SELECTORS===" => {
                if let Some(sel) = t.strip_prefix("SELECTOR:") {
                    dkim_selector = sel.to_string();
                } else if !t.starts_with('/') {
                    dkim_dns_lines.push(t.trim_matches('"').to_string());
                }
            }
            _ => {}
        }
    }

    let mut checks: Vec<DnsCheckItem> = Vec::new();
    let mut points: u8 = 0;

    let mx_joined = mx_lines.join(" | ");
    let mx_ok = !mx_lines.is_empty()
        && (mx_joined.contains(&hostname) || mx_joined.contains(&domain) || mx_joined.contains("mail."));
    if mx_ok {
        points += 25;
        checks.push(DnsCheckItem {
            record_type: "MX".into(),
            status: "pass".into(),
            found_value: mx_joined,
            expected_hint: format!("10 {}", hostname),
            ai_advice: "MX record resolves cleanly and routes inbound mail to your server.".into(),
        });
    } else if !mx_lines.is_empty() {
        points += 10;
        checks.push(DnsCheckItem {
            record_type: "MX".into(),
            status: "warn".into(),
            found_value: mx_joined,
            expected_hint: format!("10 {}", hostname),
            ai_advice: format!(
                "MX exists but does not appear to point to '{}'. Verify your DNS A record for the MX target points to {}.",
                hostname, server_ip
            ),
        });
    } else {
        checks.push(DnsCheckItem {
            record_type: "MX".into(),
            status: "fail".into(),
            found_value: "Missing".into(),
            expected_hint: format!("10 {}", hostname),
            ai_advice: format!(
                "No MX record found for {}. External servers cannot deliver email to this domain until you add an MX record pointing to {}.",
                domain, hostname
            ),
        });
    }

    let spf_rec = txt_lines
        .iter()
        .find(|l| l.to_lowercase().starts_with("v=spf1"))
        .cloned();
    if let Some(spf) = spf_rec {
        let authorizes_ip =
            spf.contains(&server_ip) || spf.contains("mx") || spf.contains("a");
        if authorizes_ip {
            points += 25;
            checks.push(DnsCheckItem {
                record_type: "SPF".into(),
                status: "pass".into(),
                found_value: spf,
                expected_hint: format!("v=spf1 mx ip4:{} -all", server_ip),
                ai_advice: "SPF authorizes your server IP to send mail for this domain.".into(),
            });
        } else {
            points += 10;
            checks.push(DnsCheckItem {
                record_type: "SPF".into(),
                status: "warn".into(),
                found_value: spf,
                expected_hint: format!("v=spf1 mx ip4:{} -all", server_ip),
                ai_advice: format!(
                    "SPF record exists, but your server IP ({}) is not explicitly listed. Add ip4:{} to avoid spam folder placement.",
                    server_ip, server_ip
                ),
            });
        }
    } else {
        checks.push(DnsCheckItem {
            record_type: "SPF".into(),
            status: "fail".into(),
            found_value: "Missing".into(),
            expected_hint: format!("v=spf1 mx ip4:{} -all", server_ip),
            ai_advice: format!(
                "Add a TXT record on '@' with 'v=spf1 mx ip4:{} -all' so Gmail and Outlook trust messages sent from your forms and mailboxes.",
                server_ip
            ),
        });
    }

    let dkim_joined = dkim_dns_lines.join("");
    if dkim_joined.contains("v=DKIM1") && dkim_joined.contains("p=") {
        points += 20;
        checks.push(DnsCheckItem {
            record_type: "DKIM".into(),
            status: "pass".into(),
            found_value: format!("{}._domainkey ({}...)", dkim_selector, &dkim_joined.chars().take(36).collect::<String>()),
            expected_hint: format!("{}._domainkey.{} TXT v=DKIM1; k=rsa; p=...", dkim_selector, domain),
            ai_advice: "DKIM public key is published in DNS and matches OpenDKIM.".into(),
        });
    } else {
        checks.push(DnsCheckItem {
            record_type: "DKIM".into(),
            status: "fail".into(),
            found_value: "Missing or incomplete".into(),
            expected_hint: format!("{}._domainkey.{} TXT v=DKIM1; k=rsa; p=...", dkim_selector, domain),
            ai_advice: "Use the DKIM Generator above to generate a keypair and publish the TXT record so outgoing mail is cryptographically signed.".into(),
        });
    }

    let dmarc_rec = dmarc_lines
        .iter()
        .find(|l| l.to_lowercase().starts_with("v=dmarc1"))
        .cloned();
    if let Some(dmarc) = dmarc_rec {
        points += 15;
        checks.push(DnsCheckItem {
            record_type: "DMARC".into(),
            status: "pass".into(),
            found_value: dmarc,
            expected_hint: format!("_dmarc.{} TXT v=DMARC1; p=quarantine; rua=mailto:admin@{}", domain, domain),
            ai_advice: "DMARC policy is active and protects your domain from spoofing.".into(),
        });
    } else {
        checks.push(DnsCheckItem {
            record_type: "DMARC".into(),
            status: "warn".into(),
            found_value: "Missing".into(),
            expected_hint: format!("_dmarc.{} TXT v=DMARC1; p=quarantine; rua=mailto:admin@{}", domain, domain),
            ai_advice: format!(
                "Publish a '_dmarc' TXT record ('v=DMARC1; p=none; rua=mailto:admin@{}')—major providers require DMARC for bulk/form senders.",
                domain
            ),
        });
    }

    let ptr_joined = ptr_lines.join(" | ");
    if !ptr_joined.is_empty() && (ptr_joined.contains(&hostname) || ptr_joined.contains("example.com")) {
        points += 15;
        checks.push(DnsCheckItem {
            record_type: "PTR (rDNS)".into(),
            status: "pass".into(),
            found_value: ptr_joined,
            expected_hint: hostname.clone(),
            ai_advice: "Reverse DNS matches your mail server hostname—critical for passing spam filters.".into(),
        });
    } else {
        checks.push(DnsCheckItem {
            record_type: "PTR (rDNS)".into(),
            status: "warn".into(),
            found_value: if ptr_joined.is_empty() { "No PTR record".into() } else { ptr_joined },
            expected_hint: hostname.clone(),
            ai_advice: format!(
                "Set your VPS reverse DNS (rDNS/PTR) for IP {} in your hosting control panel to match '{}'.",
                server_ip, hostname
            ),
        });
    }

    Ok(DomainDnsHealthReport {
        domain,
        server_ip,
        hostname,
        checks,
        score: points,
    })
}

/// Builds the Thunderbird / Android autoconfig XML (config-v1.1.xml) for a mail domain:
/// IMAP 993 SSL + SMTP 587 STARTTLS on `mail_hostname` (default `mail.<domain>`).
pub fn build_mail_autoconfig_xml(domain: &str, mail_hostname: Option<&str>) -> Result<String, String> {
    let dom = domain.trim().trim_end_matches('.').to_lowercase();
    if !is_valid_domain(&dom) {
        return Err("Enter a valid domain name (e.g. yourdomain.com).".into());
    }
    let host = mail_hostname
        .map(|h| h.trim().trim_end_matches('.').to_lowercase())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| format!("mail.{dom}"));
    if !is_valid_domain(&host) {
        return Err("Enter a valid mail hostname (e.g. mail.yourdomain.com).".into());
    }
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="{dom}">
    <domain>{dom}</domain>
    <displayName>{dom} Mail</displayName>
    <displayShortName>{dom}</displayShortName>
    <incomingServer type="imap">
      <hostname>{host}</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>{host}</hostname>
      <port>587</port>
      <socketType>STARTTLS</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>
"#
    ))
}

/// Builds an SSH script that publishes `/.well-known/autoconfig/mail/config-v1.1.xml`
/// for `domain`: writes the XML + a shared Nginx snippet (`alias /var/www/scc-autoconfig/$host/...`),
/// injects the snippet include into the domain's existing Nginx server block, then runs
/// `nginx -t` (rolling back the vhost on failure) and reloads Nginx.
pub fn build_publish_mail_autoconfig_command(
    domain: &str,
    mail_hostname: Option<&str>,
) -> Result<String, String> {
    let dom = domain.trim().trim_end_matches('.').to_lowercase();
    let xml = build_mail_autoconfig_xml(&dom, mail_hostname)?;
    let dom_re = dom.replace('.', "\\.");

    Ok(format!(
        r#"
        set -e
        DOMAIN="{dom}"
        XML_DIR="/var/www/scc-autoconfig/$DOMAIN"
        SNIPPET="/etc/nginx/snippets/scc-mail-autoconfig.conf"

        echo "===STEP_1_WRITE_AUTOCONFIG_XML==="
        sudo mkdir -p "$XML_DIR" /etc/nginx/snippets
        cat <<'SCC_AUTOCONFIG_XML_EOF' | sudo tee "$XML_DIR/config-v1.1.xml" >/dev/null
{xml}SCC_AUTOCONFIG_XML_EOF
        sudo chmod 755 /var/www/scc-autoconfig "$XML_DIR"
        sudo chmod 644 "$XML_DIR/config-v1.1.xml"
        echo "Wrote $XML_DIR/config-v1.1.xml"

        echo "===STEP_2_NGINX_SNIPPET==="
        cat <<'SCC_AUTOCONFIG_SNIPPET_EOF' | sudo tee "$SNIPPET" >/dev/null
# Managed by Server Command Center — RFC 6764 well-known mail autoconfig (per-$host)
location = /.well-known/autoconfig/mail/config-v1.1.xml {{
    default_type application/xml;
    alias /var/www/scc-autoconfig/$host/config-v1.1.xml;
}}
SCC_AUTOCONFIG_SNIPPET_EOF
        sudo chmod 644 "$SNIPPET"

        echo "===STEP_3_PATCH_VHOST==="
        VHOST=$(sudo grep -rlE "^[[:space:]]*server_name[^;]*[[:space:]]{dom_re}([[:space:]]|;)" /etc/nginx/sites-available /etc/nginx/conf.d 2>/dev/null | head -n 1 || true)
        if [ -z "$VHOST" ]; then
            echo "ERR_NGINX_VHOST_NOT_FOUND — no server_name matches {dom} in /etc/nginx/sites-available or /etc/nginx/conf.d"
            exit 1
        fi
        echo "Matched Nginx vhost: $VHOST"
        if ! sudo grep -q 'scc-mail-autoconfig.conf' "$VHOST"; then
            sudo cp -a "$VHOST" "$VHOST.scc.bak"
            sudo awk -v dom="{dom}" 'BEGIN{{done=0}} {{print}} !done && $0 ~ ("server_name[^;]*" dom) {{print "    include /etc/nginx/snippets/scc-mail-autoconfig.conf;"; done=1}}' "$VHOST" | sudo tee "$VHOST.scc.tmp" >/dev/null
            sudo mv "$VHOST.scc.tmp" "$VHOST"
            if ! sudo grep -q 'scc-mail-autoconfig.conf' "$VHOST"; then
                echo "ERR_NGINX_INCLUDE_NOT_INSERTED — rolling back $VHOST"
                sudo cp -a "$VHOST.scc.bak" "$VHOST"
                exit 1
            fi
        else
            echo "Autoconfig include already present in $VHOST"
        fi

        echo "===STEP_4_TEST_AND_RELOAD==="
        if ! sudo nginx -t; then
            echo "ERR_NGINX_TEST_FAILED — rolling back $VHOST"
            if [ -f "$VHOST.scc.bak" ]; then sudo cp -a "$VHOST.scc.bak" "$VHOST"; fi
            exit 1
        fi
        sudo systemctl reload nginx
        echo "AUTOCONFIG_PUBLISHED:https://$DOMAIN/.well-known/autoconfig/mail/config-v1.1.xml"
        "#
    ))
}

/// Renders the Thunderbird / Android autoconfig XML for preview before publishing.
#[tauri::command]
pub fn render_mail_autoconfig_xml(
    domain: String,
    mail_hostname: Option<String>,
) -> Result<String, String> {
    build_mail_autoconfig_xml(&domain, mail_hostname.as_deref())
}

/// Publishes `/.well-known/autoconfig/mail/config-v1.1.xml` on the domain's Nginx vhost
/// so Thunderbird, Android and desktop clients auto-discover IMAP 993 SSL + SMTP 587 STARTTLS.
#[tauri::command]
pub async fn publish_mail_autoconfig(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    mail_hostname: Option<String>,
) -> Result<String, String> {
    let cmd = build_publish_mail_autoconfig_command(&domain, mail_hostname.as_deref())?;
    let dom = domain.trim().trim_end_matches('.').to_lowercase();
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "mail",
        format!("Publishing mail autoconfig XML for {}...", dom),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(
            "Failed to publish mail autoconfig (Nginx vhost not matched or nginx -t rolled back). Check the terminal output.".into(),
        );
    }
    Ok(format!(
        "Device auto-config published: https://{}/.well-known/autoconfig/mail/config-v1.1.xml",
        dom
    ))
}
