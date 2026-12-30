use crate::domains::DomainSite;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditCheckItem {
    pub id: String,
    pub category: String, // "ssh" | "firewall" | "intrusion" | "web" | "system"
    pub title: String,
    pub status: String,   // "pass" | "warn" | "fail" | "info"
    pub detail: String,
    pub remediation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainAuditResult {
    pub domain: String,
    pub has_https: bool,
    pub redirects_to_https: bool,
    pub ssl_status: String,
    pub ssl_days_remaining: Option<i64>,
    pub hsts_enabled: bool,
    pub dotenv_exposed: bool,
    pub overall_grade: String, // "A" | "B" | "C" | "F"
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerAuditReport {
    pub security_score: u8,
    pub hostname: String,
    pub uptime: String,
    pub load_average: String,
    pub memory_summary: String,
    pub disk_summary: String,
    pub ufw_active: bool,
    pub fail2ban_active: bool,
    pub fail2ban_jails: Vec<String>,
    pub listening_ports: Vec<String>,
    pub checks: Vec<AuditCheckItem>,
    pub domain_audits: Vec<DomainAuditResult>,
}

/// Non-destructive read-only probe for host perimeter, services, health, and domain headers.
pub fn build_security_audit_command(domains: &[DomainSite]) -> String {
    let domain_list: Vec<String> = domains
        .iter()
        .map(|d| format!("{}:{}", d.primary_domain, if d.has_https { "https" } else { "http" }))
        .collect();
    let domains_arg = domain_list.join(" ");

    format!(
        r#"
        echo "===HOST_HEALTH==="
        echo "HOSTNAME|$(hostname)"
        echo "UPTIME|$(uptime -p 2>/dev/null || uptime)"
        echo "LOAD|$(cut -d' ' -f1-3 /proc/loadavg)"
        echo "MEM|$(free -h | awk '/^Mem:/ {{print $3 " / " $2}}')"
        echo "DISK|$(df -h / | awk 'NR==2 {{print $3 " / " $2 " (" $5 ")"}}')"

        echo "===SSHD_CONFIG==="
        if SSHD_OUT=$(sudo -n sshd -T 2>/dev/null); then
            printf "%s\n" "$SSHD_OUT" | grep -E '^(port|permitrootlogin|passwordauthentication|pubkeyauthentication|maxauthtries|kbdinteractiveauthentication) ' || true
        else
            echo "SSHD_UNAVAILABLE"
        fi

        echo "===UFW_STATUS==="
        if UFW_OUT=$(sudo -n ufw status verbose 2>/dev/null); then
            printf "%s\n" "$UFW_OUT"
        elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
            echo "Status: active (firewalld)"
        else
            echo "Status: inactive_or_unreadable"
        fi

        echo "===FAIL2BAN==="
        if F2B_OUT=$(sudo -n fail2ban-client status 2>/dev/null); then
            printf "%s\n" "$F2B_OUT"
        elif systemctl is-active --quiet fail2ban 2>/dev/null; then
            echo "Status: active"
            echo "|- Jail list:   sshd (systemd active)"
        else
            echo "F2B_INACTIVE"
        fi

        echo "===OPEN_PORTS==="
        ss -tulnpH 2>/dev/null | awk '{{print $1 "|" $5 "|" $7}}' | head -n 40

        echo "===DOMAIN_CHECKS==="
        for entry in {domains_arg}; do
            dom="${{entry%%:*}}"
            scheme="${{entry##*:}}"
            hsts="no"
            dotenv="no"
            if command -v curl >/dev/null 2>&1; then
                headers=$(curl -sI -k --max-time 4 "${{scheme}}://${{dom}}/" 2>/dev/null || true)
                if printf "%s" "$headers" | grep -qi '^strict-transport-security:'; then
                    hsts="yes"
                fi
                env_code=$(curl -s -o /dev/null -w "%{{http_code}}" -k --max-time 3 "${{scheme}}://${{dom}}/.env" 2>/dev/null || echo "000")
                if [ "$env_code" = "200" ]; then
                    dotenv="yes"
                fi
            fi
            echo "DOMCHECK|${{dom}}|${{hsts}}|${{dotenv}}"
        done
        echo "===END_AUDIT==="
        "#
    )
}

pub fn parse_security_audit_output(stdout: &str, domains: &[DomainSite]) -> ServerAuditReport {
    let health_sec = extract_between(stdout, "===HOST_HEALTH===", "===SSHD_CONFIG===");
    let sshd_sec = extract_between(stdout, "===SSHD_CONFIG===", "===UFW_STATUS===");
    let ufw_sec = extract_between(stdout, "===UFW_STATUS===", "===FAIL2BAN===");
    let f2b_sec = extract_between(stdout, "===FAIL2BAN===", "===OPEN_PORTS===");
    let ports_sec = extract_between(stdout, "===OPEN_PORTS===", "===DOMAIN_CHECKS===");
    let dom_sec = extract_between(stdout, "===DOMAIN_CHECKS===", "===END_AUDIT===");

    let mut hostname = String::from("unknown");
    let mut uptime = String::from("unknown");
    let mut load_average = String::from("0.00 0.00 0.00");
    let mut memory_summary = String::from("—");
    let mut disk_summary = String::from("—");

    for line in health_sec.lines() {
        if let Some(v) = line.strip_prefix("HOSTNAME|") {
            hostname = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("UPTIME|") {
            uptime = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("LOAD|") {
            load_average = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("MEM|") {
            memory_summary = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("DISK|") {
            disk_summary = v.trim().to_string();
        }
    }

    let mut checks: Vec<AuditCheckItem> = Vec::new();
    let mut score: i32 = 100;

    // 1. SSH Checks
    if sshd_sec.contains("SSHD_UNAVAILABLE") {
        checks.push(AuditCheckItem {
            id: "ssh-probe".into(),
            category: "ssh".into(),
            title: "SSHD Runtime Policy Inspection".into(),
            status: "warn".into(),
            detail: "Could not read `sudo -n sshd -T`.".into(),
            remediation: Some("Add `/usr/sbin/sshd -T` to `/etc/sudoers.d/scc-readonly`.".into()),
        });
        score -= 5;
    } else {
        let root_login = get_kv(&sshd_sec, "permitrootlogin").unwrap_or("unknown");
        if root_login == "no" {
            checks.push(AuditCheckItem {
                id: "ssh-root".into(),
                category: "ssh".into(),
                title: "Root SSH Login Disabled".into(),
                status: "pass".into(),
                detail: "PermitRootLogin is set to `no`.".into(),
                remediation: None,
            });
        } else {
            checks.push(AuditCheckItem {
                id: "ssh-root".into(),
                category: "ssh".into(),
                title: "Root SSH Login Allowed".into(),
                status: "fail".into(),
                detail: format!("PermitRootLogin is currently `{root_login}`."),
                remediation: Some("Set `PermitRootLogin no` in `/etc/ssh/sshd_config` and reload sshd.".into()),
            });
            score -= 15;
        }

        let pass_auth = get_kv(&sshd_sec, "passwordauthentication").unwrap_or("unknown");
        if pass_auth == "no" {
            checks.push(AuditCheckItem {
                id: "ssh-pass".into(),
                category: "ssh".into(),
                title: "SSH Password Authentication Disabled".into(),
                status: "pass".into(),
                detail: "Key-only authentication is enforced (`PasswordAuthentication no`).".into(),
                remediation: None,
            });
        } else {
            checks.push(AuditCheckItem {
                id: "ssh-pass".into(),
                category: "ssh".into(),
                title: "SSH Password Login Enabled".into(),
                status: "fail".into(),
                detail: format!("PasswordAuthentication is `{pass_auth}` (check `/etc/ssh/sshd_config.d/50-cloud-init.conf`)."),
                remediation: Some("Set `PasswordAuthentication no` and `KbdInteractiveAuthentication no`.".into()),
            });
            score -= 15;
        }

        let ssh_port = get_kv(&sshd_sec, "port").unwrap_or("22");
        checks.push(AuditCheckItem {
            id: "ssh-port".into(),
            category: "ssh".into(),
            title: "SSH Listening Port".into(),
            status: if ssh_port != "22" { "pass".into() } else { "info".into() },
            detail: format!("SSHD is listening on port `{ssh_port}`."),
            remediation: if ssh_port == "22" {
                Some("Optional: move SSH to a non-standard port to cut automated scan noise.".into())
            } else {
                None
            },
        });
    }

    // 2. UFW Firewall Check
    let ufw_active = ufw_sec.to_lowercase().contains("status: active");
    if ufw_active {
        checks.push(AuditCheckItem {
            id: "ufw-active".into(),
            category: "firewall".into(),
            title: "Host Firewall Active".into(),
            status: "pass".into(),
            detail: "UFW / host firewall is active and filtering inbound traffic.".into(),
            remediation: None,
        });
    } else {
        checks.push(AuditCheckItem {
            id: "ufw-active".into(),
            category: "firewall".into(),
            title: "Host Firewall Inactive or Unreadable".into(),
            status: "fail".into(),
            detail: "UFW did not report `Status: active`.".into(),
            remediation: Some("Verify `sudo ufw status` and ensure default deny incoming is active.".into()),
        });
        score -= 20;
    }

    // 3. Fail2ban Check
    let mut fail2ban_jails: Vec<String> = Vec::new();
    let fail2ban_active = !f2b_sec.contains("F2B_INACTIVE") && f2b_sec.contains("Jail list:");
    if fail2ban_active {
        for line in f2b_sec.lines() {
            if let Some((_, list)) = line.split_once("Jail list:") {
                fail2ban_jails = list
                    .split(',')
                    .map(|j| j.trim().to_string())
                    .filter(|j| !j.is_empty())
                    .collect();
            }
        }
        checks.push(AuditCheckItem {
            id: "f2b-active".into(),
            category: "intrusion".into(),
            title: "Fail2ban Intrusion Prevention".into(),
            status: "pass".into(),
            detail: format!("Active with {} jail(s): {}", fail2ban_jails.len(), fail2ban_jails.join(", ")),
            remediation: None,
        });
    } else {
        checks.push(AuditCheckItem {
            id: "f2b-active".into(),
            category: "intrusion".into(),
            title: "Fail2ban Not Detected".into(),
            status: "warn".into(),
            detail: "Fail2ban service did not return active jails.".into(),
            remediation: Some("Enable fail2ban with `sshd` and `nginx` jails.".into()),
        });
        score -= 10;
    }

    // 4. Open Ports Check (flag Redis 6379 or MySQL 3306 bound to 0.0.0.0 / *)
    let mut listening_ports: Vec<String> = Vec::new();
    let mut exposed_db = false;
    for line in ports_sec.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        listening_ports.push(trimmed.to_string());
        if (trimmed.contains(":3306|") || trimmed.contains(":6379|") || trimmed.contains(":5432|"))
            && (trimmed.contains("0.0.0.0:") || trimmed.contains("*:") || trimmed.contains("[::]:"))
        {
            exposed_db = true;
        }
    }

    if exposed_db {
        checks.push(AuditCheckItem {
            id: "db-bind".into(),
            category: "firewall".into(),
            title: "Database / Cache Bound Publicly".into(),
            status: "fail".into(),
            detail: "MySQL, PostgreSQL, or Redis appears bound to all interfaces (`0.0.0.0` / `::`).".into(),
            remediation: Some("Bind database/Redis services to `127.0.0.1` and block external port access in UFW.".into()),
        });
        score -= 15;
    } else {
        checks.push(AuditCheckItem {
            id: "db-bind".into(),
            category: "firewall".into(),
            title: "Internal Data Stores Isolated".into(),
            status: "pass".into(),
            detail: "No MySQL, PostgreSQL, or Redis sockets exposed on wildcard interfaces.".into(),
            remediation: None,
        });
    }

    // 5. Per-Domain Security Checks
    let mut domain_probe_map: std::collections::HashMap<String, (bool, bool)> =
        std::collections::HashMap::new();
    for line in dom_sec.lines() {
        if let Some(rest) = line.strip_prefix("DOMCHECK|") {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() == 3 {
                domain_probe_map.insert(
                    parts[0].trim().to_string(),
                    (parts[1].trim() == "yes", parts[2].trim() == "yes"),
                );
            }
        }
    }

    let mut domain_audits: Vec<DomainAuditResult> = Vec::new();
    for site in domains {
        let (hsts_enabled, dotenv_exposed) = domain_probe_map
            .get(&site.primary_domain)
            .copied()
            .unwrap_or((false, false));

        let mut notes: Vec<String> = Vec::new();
        let mut grade = "A";

        if dotenv_exposed {
            notes.push("CRITICAL: `/.env` returned HTTP 200! Block dotfile access in Nginx immediately.".into());
            grade = "F";
            score -= 15;
        }
        if !site.has_https || site.ssl_status == "expired" {
            notes.push("Missing valid HTTPS certificate.".into());
            if grade != "F" {
                grade = "C";
            }
            score -= 10;
        } else if site.ssl_status == "expiring" {
            notes.push("SSL certificate expires within 21 days.".into());
            if grade == "A" {
                grade = "B";
            }
        }
        if site.has_https && !site.redirects_to_https {
            notes.push("Port 80 does not explicitly redirect (301/308) to HTTPS.".into());
            if grade == "A" {
                grade = "B";
            }
        }
        if site.has_https && !hsts_enabled {
            notes.push("Strict-Transport-Security (HSTS) header not detected.".into());
            if grade == "A" {
                grade = "B";
            }
        }
        if notes.is_empty() {
            notes.push("HTTPS, redirect, HSTS, and dotfile protection all look healthy.".into());
        }

        domain_audits.push(DomainAuditResult {
            domain: site.primary_domain.clone(),
            has_https: site.has_https,
            redirects_to_https: site.redirects_to_https,
            ssl_status: site.ssl_status.clone(),
            ssl_days_remaining: site.ssl_days_remaining,
            hsts_enabled,
            dotenv_exposed,
            overall_grade: grade.to_string(),
            notes,
        });
    }

    ServerAuditReport {
        security_score: score.clamp(0, 100) as u8,
        hostname,
        uptime,
        load_average,
        memory_summary,
        disk_summary,
        ufw_active,
        fail2ban_active,
        fail2ban_jails,
        listening_ports,
        checks,
        domain_audits,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

fn get_kv<'a>(section: &'a str, key: &str) -> Option<&'a str> {
    for line in section.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix(key) {
            if rest.starts_with(' ') {
                return Some(rest.trim());
            }
        }
    }
    None
}
