use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UfwRuleItem {
    pub rule_number: u32,
    pub to: String,
    pub action: String,
    pub from: String,
    pub raw_line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fail2banJailStatus {
    pub name: String,
    pub currently_failed: u32,
    pub total_failed: u32,
    pub currently_banned: u32,
    pub total_banned: u32,
    pub banned_ips: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FirewallSecurityReport {
    pub ufw_installed: bool,
    pub ufw_active: bool,
    pub default_incoming: String,
    pub rules: Vec<UfwRuleItem>,
    pub fail2ban_installed: bool,
    pub fail2ban_running: bool,
    pub jails: Vec<Fail2banJailStatus>,
}

/// Non-destructive probe for UFW numbered rules and per-jail Fail2ban banned IPs.
pub fn build_firewall_probe_command() -> &'static str {
    r#"
    echo "===UFW_CHECK==="
    if command -v ufw >/dev/null 2>&1; then
        echo "INSTALLED|yes"
        UFW_OUT=$(sudo -n ufw status numbered 2>/dev/null || ufw status numbered 2>/dev/null || echo "Status: inactive")
        printf "%s\n" "$UFW_OUT"
        UFW_VERB=$(sudo -n ufw status verbose 2>/dev/null || true)
        printf "%s\n" "$UFW_VERB" | grep -i '^Default:' || true
    else
        echo "INSTALLED|no"
    fi

    echo "===F2B_CHECK==="
    if command -v fail2ban-client >/dev/null 2>&1; then
        echo "INSTALLED|yes"
        if F2B_ROOT=$(sudo -n fail2ban-client status 2>/dev/null); then
            echo "RUNNING|yes"
            JAILS=$(printf "%s\n" "$F2B_ROOT" | awk -F'Jail list:' '/Jail list:/ {print $2}' | tr ',' ' ')
            for j in $JAILS; do
                j_clean=$(echo "$j" | xargs)
                [ -z "$j_clean" ] && continue
                echo "===JAIL:$j_clean==="
                sudo -n fail2ban-client status "$j_clean" 2>/dev/null || true
            done
        else
            echo "RUNNING|no"
        fi
    else
        echo "INSTALLED|no"
    fi
    echo "===END_FW_PROBE==="
    "#
}

pub fn parse_firewall_probe_output(stdout: &str) -> FirewallSecurityReport {
    let ufw_sec = extract_between(stdout, "===UFW_CHECK===", "===F2B_CHECK===");
    let f2b_sec = extract_between(stdout, "===F2B_CHECK===", "===END_FW_PROBE===");

    let ufw_installed = ufw_sec.contains("INSTALLED|yes");
    let ufw_active = ufw_sec.to_lowercase().contains("status: active");

    let mut default_incoming = String::from("deny (incoming)");
    let mut rules: Vec<UfwRuleItem> = Vec::new();

    for line in ufw_sec.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Default:") {
            default_incoming = trimmed.replace("Default:", "").trim().to_string();
        } else if trimmed.starts_with('[') && trimmed.contains(']') {
            // Example: "[ 1] 22/tcp                     ALLOW IN    Anywhere"
            if let Some((num_part, rest)) = trimmed.trim_start_matches('[').split_once(']') {
                if let Ok(rule_number) = num_part.trim().parse::<u32>() {
                    let cols: Vec<&str> = rest
                        .split("  ")
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .collect();
                    let to = cols.first().copied().unwrap_or("").to_string();
                    let action = cols.get(1).copied().unwrap_or("").to_string();
                    let from = cols.get(2).copied().unwrap_or("Anywhere").to_string();
                    rules.push(UfwRuleItem {
                        rule_number,
                        to,
                        action,
                        from,
                        raw_line: trimmed.to_string(),
                    });
                }
            }
        }
    }

    let fail2ban_installed = f2b_sec.contains("INSTALLED|yes");
    let fail2ban_running = f2b_sec.contains("RUNNING|yes");

    let mut jails: Vec<Fail2banJailStatus> = Vec::new();
    let mut current_jail: Option<Fail2banJailStatus> = None;

    for line in f2b_sec.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("===JAIL:") {
            if let Some(prev) = current_jail.take() {
                jails.push(prev);
            }
            let name = rest.trim_end_matches("===").trim().to_string();
            current_jail = Some(Fail2banJailStatus {
                name,
                currently_failed: 0,
                total_failed: 0,
                currently_banned: 0,
                total_banned: 0,
                banned_ips: vec![],
            });
        } else if let Some(ref mut j) = current_jail {
            if let Some((_, val)) = trimmed.split_once("Currently failed:") {
                j.currently_failed = val.trim().parse().unwrap_or(0);
            } else if let Some((_, val)) = trimmed.split_once("Total failed:") {
                j.total_failed = val.trim().parse().unwrap_or(0);
            } else if let Some((_, val)) = trimmed.split_once("Currently banned:") {
                j.currently_banned = val.trim().parse().unwrap_or(0);
            } else if let Some((_, val)) = trimmed.split_once("Total banned:") {
                j.total_banned = val.trim().parse().unwrap_or(0);
            } else if let Some((_, val)) = trimmed.split_once("Banned IP list:") {
                j.banned_ips = val
                    .split_whitespace()
                    .map(|ip| ip.trim().to_string())
                    .filter(|ip| !ip.is_empty())
                    .collect();
            }
        }
    }
    if let Some(last) = current_jail {
        jails.push(last);
    }

    FirewallSecurityReport {
        ufw_installed,
        ufw_active,
        default_incoming,
        rules,
        fail2ban_installed,
        fail2ban_running,
        jails,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

pub fn build_ufw_add_rule_command(
    port: u16,
    protocol: &str, // "tcp" | "udp" | "any"
    action: &str,   // "allow" | "deny"
    source_ip: Option<&str>,
    ssh_port: u16,
) -> Result<String, String> {
    if port == 0 {
        return Err("Invalid port number.".into());
    }
    if action == "deny" && port == ssh_port {
        return Err(format!(
            "Safety lock: Refusing to deny your active SSH port ({ssh_port})."
        ));
    }
    let proto_suffix = match protocol {
        "tcp" => "/tcp",
        "udp" => "/udp",
        "any" | "" => "",
        _ => return Err("Protocol must be tcp, udp, or any.".into()),
    };
    let verb = match action {
        "allow" => "allow",
        "deny" => "deny",
        _ => return Err("Action must be allow or deny.".into()),
    };

    if let Some(src) = source_ip {
        let trimmed = src.trim();
        if !trimmed.is_empty() {
            if !trimmed
                .chars()
                .all(|c| c.is_ascii_digit() || c == '.' || c == '/' || c == ':')
            {
                return Err("Invalid source IP/CIDR format.".into());
            }
            return Ok(format!(
                "set -e && sudo ufw {verb} from {trimmed} to any port {port} proto {} && echo 'UFW_RULE_ADDED'",
                if protocol == "udp" { "udp" } else { "tcp" }
            ));
        }
    }

    Ok(format!(
        "set -e && sudo ufw {verb} {port}{proto_suffix} && echo 'UFW_RULE_ADDED'"
    ))
}

pub fn build_ufw_delete_rule_command(
    rule_number: u32,
    rule_target: &str,
    ssh_port: u16,
) -> Result<String, String> {
    if rule_number == 0 {
        return Err("Invalid UFW rule number.".into());
    }
    let ssh_str = ssh_port.to_string();
    if rule_target.starts_with(&format!("{ssh_str}/"))
        || rule_target == ssh_str
        || rule_target.eq_ignore_ascii_case("OpenSSH")
    {
        return Err(format!(
            "Safety lock: Cannot delete UFW rule #{rule_number} ({rule_target}) because it protects your active SSH port ({ssh_port})."
        ));
    }

    Ok(format!(
        "set -e && sudo ufw --force delete {rule_number} && echo 'UFW_RULE_DELETED:{rule_number}'"
    ))
}

pub fn build_fail2ban_action_command(
    action: &str, // "reload" | "unban"
    jail: Option<&str>,
    ip: Option<&str>,
) -> Result<String, String> {
    match action {
        "reload" => Ok("set -e && sudo fail2ban-client reload && echo 'F2B_RELOADED'".into()),
        "unban" => {
            let j = jail.unwrap_or("").trim();
            let target_ip = ip.unwrap_or("").trim();
            if j.is_empty()
                || !j
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err("Invalid Fail2ban jail name.".into());
            }
            if target_ip.is_empty()
                || !target_ip
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '.' || c == ':')
            {
                return Err("Invalid IP address to unban.".into());
            }
            Ok(format!(
                "set -e && sudo fail2ban-client set {j} unbanip {target_ip} && echo 'F2B_UNBANNED:{target_ip}'"
            ))
        }
        "ban" => {
            let j = jail.unwrap_or("sshd").trim();
            let target_ip = ip.unwrap_or("").trim();
            if j.is_empty()
                || !j
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err("Invalid Fail2ban jail name.".into());
            }
            if target_ip.is_empty()
                || target_ip == "127.0.0.1"
                || target_ip == "::1"
                || !target_ip
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '.' || c == ':' || c == '/')
            {
                return Err("Invalid or protected IP/CIDR address to ban.".into());
            }
            Ok(format!(
                "set -e && sudo -n ufw insert 1 deny from {target_ip} to any >/dev/null 2>&1 || true; sudo -n fail2ban-client set {j} banip {target_ip} 2>/dev/null || true; echo 'F2B_BANNED:{target_ip}'"
            ))
        }
        "sync_threat_blocklist" => Ok(
            r#"set -e && curl -fsSL --max-time 10 https://spamhaus.org | awk -F';' '/^[0-9]/ {gsub(/ /, "", $1); print $1}' | head -n 40 | while read -r cidr; do [ -n "$cidr" ] && sudo -n ufw insert 1 deny from "$cidr" to any >/dev/null 2>&1 || true; done && echo 'THREAT_FEED_SYNCED'"#.into()
        ),
        _ => Err("Unsupported Fail2ban action.".into()),
    }
}
