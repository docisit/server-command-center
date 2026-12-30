use crate::domains::DomainSite;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerUserAccount {
    pub username: String,
    pub uid: u32,
    pub gid: u32,
    pub home_dir: String,
    pub shell: String,
    pub has_sudo: bool,
    pub ssh_keys_count: usize,
    pub is_locked: bool,
    pub owned_domains: Vec<String>,
    pub role_label: String, // "Admin (Sudo)" | "Site Tenant" | "Restricted / System"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserInventoryReport {
    pub users: Vec<ServerUserAccount>,
}

/// Non-destructive probe to list human/site accounts (UID >= 1000), sudo status, and SSH keys.
pub fn build_user_probe_command() -> &'static str {
    r#"echo "===USERS_START==="; SUDO_USERS=$(getent group sudo wheel admin 2>/dev/null | awk -F: '{print $4}' | tr ',' ' '); getent passwd | awk -F: -v sudo_list=" $SUDO_USERS " '($3 >= 1000 || $6 ~ /^\/home\//) && $1 != "nobody" && $1 != "syslog" { is_sudo = (index(sudo_list, " " $1 " ") > 0) ? "yes" : "no"; print "USER|" $1 "|" $3 "|" $4 "|" $6 "|" $7 "|" is_sudo "|0|no" }'; echo "===USERS_END===""#
}

pub fn parse_user_probe_output(stdout: &str, domains: &[DomainSite]) -> UserInventoryReport {
    let mut users: Vec<ServerUserAccount> = Vec::new();

    for line in stdout.lines() {
        if let Some(rest) = line.trim().strip_prefix("USER|") {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() == 8 {
                let username = parts[0].trim().to_string();
                let uid = parts[1].trim().parse::<u32>().unwrap_or(1000);
                let gid = parts[2].trim().parse::<u32>().unwrap_or(1000);
                let home_dir = parts[3].trim().to_string();
                let shell = parts[4].trim().to_string();
                let has_sudo = parts[5].trim() == "yes";
                let ssh_keys_count = parts[6].trim().parse::<usize>().unwrap_or(0);
                let is_locked = parts[7].trim() == "yes";

                let owned_domains: Vec<String> = domains
                    .iter()
                    .filter(|d| d.owner_user == username)
                    .map(|d| d.primary_domain.clone())
                    .collect();

                let role_label = if has_sudo {
                    "Admin (Sudo)".to_string()
                } else if shell.contains("nologin") || shell.contains("false") {
                    "SFTP / Isolated Site User".to_string()
                } else {
                    "Site Tenant".to_string()
                };

                users.push(ServerUserAccount {
                    username,
                    uid,
                    gid,
                    home_dir,
                    shell,
                    has_sudo,
                    ssh_keys_count,
                    is_locked,
                    owned_domains,
                    role_label,
                });
            }
        }
    }

    users.sort_by_key(|u| u.uid);
    UserInventoryReport { users }
}

/// Validates and builds a safe command to provision a new isolated site tenant user.
/// Validates and builds a safe command to provision a per-site isolated tenant user.
pub fn build_create_site_user_command(
    username: &str,
    grant_sudo: bool,
    ssh_public_key: Option<&str>,
    assigned_domain: Option<&str>,
    isolation_mode: Option<&str>, // "sftp_chroot" | "scoped_shell" | "sudo_admin"
) -> Result<String, String> {
    if username.is_empty()
        || username.len() > 32
        || !username
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        || !username.chars().next().unwrap().is_ascii_lowercase()
    {
        return Err(
            "Invalid Linux username. Use lowercase letters, numbers, '-' or '_', starting with a letter."
                .into(),
        );
    }

    let clean_domain = assigned_domain
        .map(|d| d.trim().to_lowercase())
        .filter(|d| !d.is_empty());

    if let Some(ref dom) = clean_domain {
        if dom.len() > 253
            || !dom.contains('.')
            || !dom
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            return Err(format!("Invalid assigned domain: {}", dom));
        }
    }

    let mode = if grant_sudo {
        "sudo_admin"
    } else {
        isolation_mode.unwrap_or("sftp_chroot")
    };

    let shell = match mode {
        "sftp_chroot" => "/usr/sbin/nologin",
        _ => "/bin/bash",
    };

    let sudo_cmd = if mode == "sudo_admin" {
        format!("sudo usermod -aG sudo {username} 2>/dev/null || sudo usermod -aG wheel {username} 2>/dev/null || true")
    } else {
        String::from("true")
    };

    let chroot_setup = if mode == "sftp_chroot" {
        format!(
            r#"
            sudo groupadd -f sftp_tenants
            sudo usermod -aG sftp_tenants "{username}"
            sudo chown root:root "/home/{username}"
            sudo chmod 755 "/home/{username}"
            if [ ! -f /etc/ssh/sshd_config.d/99-scc-sftp-chroot.conf ]; then
                sudo mkdir -p /etc/ssh/sshd_config.d
                printf 'Match Group sftp_tenants\n    ChrootDirectory %%h\n    ForceCommand internal-sftp\n    AllowTcpForwarding no\n    X11Forwarding no\n' | sudo tee /etc/ssh/sshd_config.d/99-scc-sftp-chroot.conf >/dev/null
                sudo sshd -t && sudo systemctl reload ssh 2>/dev/null || sudo systemctl reload sshd 2>/dev/null || true
            fi
            "#
        )
    } else {
        format!(
            r#"
            sudo chown "{username}:{username}" "/home/{username}"
            sudo chmod 750 "/home/{username}"
            "#
        )
    };

    let site_dir_setup = if let Some(ref dom) = clean_domain {
        format!(
            r#"
            sudo mkdir -p "/home/{username}/domains/{dom}/public_html"
            sudo ln -sfn "/home/{username}/domains/{dom}/public_html" "/home/{username}/public_html"
            sudo chown -R "{username}:{username}" "/home/{username}/domains"
            sudo chmod 750 "/home/{username}/domains" "/home/{username}/domains/{dom}"
            if [ -d "/var/www/{dom}" ]; then
                sudo chown -R "{username}:{username}" "/var/www/{dom}"
            fi
            "#
        )
    } else {
        format!(
            r#"
            sudo mkdir -p "/home/{username}/public_html"
            sudo chown -R "{username}:{username}" "/home/{username}/public_html"
            "#
        )
    };

    let key_setup = if let Some(pub_key) = ssh_public_key {
        let trimmed = pub_key.trim();
        if !trimmed.is_empty() {
            if trimmed.contains('\'') || trimmed.contains('\n') || trimmed.contains('\r') {
                return Err("Invalid SSH public key format.".into());
            }
            format!(
                r#"
                sudo mkdir -p /home/{username}/.ssh
                echo '{trimmed}' | sudo tee -a /home/{username}/.ssh/authorized_keys >/dev/null
                sudo chmod 700 /home/{username}/.ssh
                sudo chmod 600 /home/{username}/.ssh/authorized_keys
                sudo chown -R {username}:{username} /home/{username}/.ssh
                "#
            )
        } else {
            String::from("true")
        }
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        if id "{username}" >/dev/null 2>&1; then
            echo "ERR_USER_EXISTS"
            exit 1
        fi
        sudo useradd -m -s "{shell}" "{username}"
        {chroot_setup}
        {site_dir_setup}
        sudo usermod -aG "{username}" www-data 2>/dev/null || sudo usermod -aG "{username}" nginx 2>/dev/null || true
        {sudo_cmd}
        {key_setup}
        echo "CREATED_OK:{username}"
        "#
    ))
}

pub fn build_update_user_password_command(
    target_user: &str,
    new_password: &str,
) -> Result<String, String> {
    if target_user.is_empty()
        || !target_user
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid target username.".into());
    }
    if new_password.len() < 8
        || new_password.contains('\'')
        || new_password.contains('\n')
        || new_password.contains('\r')
    {
        return Err("Password must be at least 8 characters without single quotes or newlines.".into());
    }

    Ok(format!(
        r#"
        set -e
        printf '%s:%s\n' '{target_user}' '{new_password}' | sudo chpasswd
        echo "PASSWD_UPDATED:{target_user}"
        "#
    ))
}

pub fn build_toggle_user_sudo_command(
    target_user: &str,
    grant_sudo: bool,
) -> Result<String, String> {
    if target_user.is_empty()
        || !target_user
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid target username.".into());
    }

    if grant_sudo {
        Ok(format!(
            "set -e && sudo usermod -aG sudo {target_user} && echo 'SUDO_GRANTED:{target_user}'"
        ))
    } else {
        Ok(format!(
            "set -e && sudo gpasswd -d {target_user} sudo && echo 'SUDO_REVOKED:{target_user}'"
        ))
    }
}

pub fn build_delete_site_user_command(
    target_user: &str,
    connected_user: &str,
    remove_home: bool,
) -> Result<String, String> {
    if target_user.is_empty()
        || target_user == "root"
        || target_user == connected_user
        || !target_user
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err(
            "Safety lock: Cannot delete root, the active SSH user, or an invalid username.".into(),
        );
    }

    let flag = if remove_home { "-r" } else { "" };
    Ok(format!(
        r#"
        set -e
        sudo userdel {flag} "{target_user}"
        echo "USER_DELETED:{target_user}"
        "#
    ))
}
