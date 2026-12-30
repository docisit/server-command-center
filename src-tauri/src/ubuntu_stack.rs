use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevPackageStatus {
    pub id: String,
    pub label: String,
    pub description: String,
    pub installed: bool,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UbuntuHealthReport {
    pub is_ubuntu: bool,
    pub pretty_name: String,
    pub version_id: String,
    pub codename: String,
    pub is_lts: bool,
    pub is_latest_lts: bool,
    pub kernel: String,
    pub upgradable_packages: u32,
    pub security_updates: u32,
    pub reboot_required: bool,
    pub packages: Vec<DevPackageStatus>,
}

/// Non-destructive Ubuntu LTS health & developer stack probe.
pub fn build_ubuntu_health_probe_command() -> &'static str {
    r#"
    echo "===OS_META==="
    if [ -f /etc/os-release ]; then
        . /etc/os-release
        echo "ID|${ID:-unknown}"
        echo "PRETTY|${PRETTY_NAME:-Unknown Linux}"
        echo "VER|${VERSION_ID:-0}"
        echo "CODE|${VERSION_CODENAME:-unknown}"
    else
        echo "ID|unknown"
        echo "PRETTY|Unknown Linux"
        echo "VER|0"
        echo "CODE|unknown"
    fi
    echo "KERNEL|$(uname -r)"
    if [ -f /var/run/reboot-required ]; then
        echo "REBOOT|yes"
    else
        echo "REBOOT|no"
    fi

    echo "===APT_UPDATES==="
    UPG_COUNT=$(apt-get -s upgrade 2>/dev/null | grep -c '^Inst ' || echo 0)
    SEC_COUNT=$(apt-get -s upgrade 2>/dev/null | grep '^Inst ' | grep -ci 'security' || echo 0)
    echo "COUNTS|${UPG_COUNT}|${SEC_COUNT}"

    echo "===DEV_TOOLS==="
    if command -v node >/dev/null 2>&1; then
        echo "PKG|nodejs|yes|$(node -v 2>/dev/null)"
    else
        echo "PKG|nodejs|no|Not Installed"
    fi

    if command -v ffmpeg >/dev/null 2>&1; then
        FF_V=$(ffmpeg -version 2>/dev/null | head -n 1 | awk '{print $3}')
        echo "PKG|ffmpeg|yes|${FF_V:-installed}"
    else
        echo "PKG|ffmpeg|no|Not Installed"
    fi

    if command -v python3 >/dev/null 2>&1 && python3 -m pip --version >/dev/null 2>&1; then
        PY_V=$(python3 --version 2>/dev/null | awk '{print $2}')
        echo "PKG|python3|yes|Python ${PY_V}"
    else
        echo "PKG|python3|no|Not Installed"
    fi

    if command -v redis-server >/dev/null 2>&1; then
        RD_V=$(redis-server --version 2>/dev/null | awk '{print $3}' | sed 's/v=//')
        echo "PKG|redis|yes|v${RD_V:-installed}"
    else
        echo "PKG|redis|no|Not Installed"
    fi

    if command -v certbot >/dev/null 2>&1; then
        CB_V=$(certbot --version 2>&1 | awk '{print $2}')
        echo "PKG|certbot|yes|v${CB_V:-installed}"
    else
        echo "PKG|certbot|no|Not Installed"
    fi

    if command -v gcc >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
        GIT_V=$(git --version 2>/dev/null | awk '{print $3}')
        echo "PKG|build-tools|yes|gcc + git ${GIT_V}"
    else
        echo "PKG|build-tools|no|Not Installed"
    fi
    echo "===END_UBUNTU_PROBE==="
    "#
}

pub fn parse_ubuntu_health_output(stdout: &str) -> UbuntuHealthReport {
    let os_sec = extract_between(stdout, "===OS_META===", "===APT_UPDATES===");
    let apt_sec = extract_between(stdout, "===APT_UPDATES===", "===DEV_TOOLS===");
    let pkg_sec = extract_between(stdout, "===DEV_TOOLS===", "===END_UBUNTU_PROBE===");

    let mut os_id = String::new();
    let mut pretty_name = String::from("Ubuntu Server");
    let mut version_id = String::new();
    let mut codename = String::new();
    let mut kernel = String::new();
    let mut reboot_required = false;

    for line in os_sec.lines() {
        let trimmed = line.trim();
        if let Some(v) = trimmed.strip_prefix("ID|") {
            os_id = v.trim().to_lowercase();
        } else if let Some(v) = trimmed.strip_prefix("PRETTY|") {
            pretty_name = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("VER|") {
            version_id = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("CODE|") {
            codename = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("KERNEL|") {
            kernel = v.trim().to_string();
        } else if let Some(v) = trimmed.strip_prefix("REBOOT|") {
            reboot_required = v.trim() == "yes";
        }
    }

    let is_ubuntu = os_id == "ubuntu";
    let is_lts = pretty_name.to_uppercase().contains("LTS")
        || matches!(version_id.as_str(), "22.04" | "24.04" | "26.04");
    let is_latest_lts = matches!(version_id.as_str(), "24.04" | "26.04");

    let mut upgradable_packages = 0;
    let mut security_updates = 0;
    for line in apt_sec.lines() {
        if let Some(rest) = line.trim().strip_prefix("COUNTS|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                upgradable_packages = p[0].trim().parse().unwrap_or(0);
                security_updates = p[1].trim().parse().unwrap_or(0);
            }
        }
    }

    let catalog: [(&str, &str, &str); 6] = [
        ("nodejs", "Node.js LTS & npm", "JavaScript/TypeScript runtime for Next.js, APIs & PM2"),
        ("ffmpeg", "FFmpeg Media Engine", "Video/audio transcoding, HLS streaming & frame processing"),
        ("python3", "Python 3 + pip + venv", "Python runtime, virtual environments & automation tools"),
        ("redis", "Redis In-Memory Store", "Fast caching, session storage & background job queues"),
        ("certbot", "Certbot + Nginx TLS", "Automated Let's Encrypt HTTPS certificate issuance & renewal"),
        ("build-tools", "Build-Essential + Git + CLI", "GCC compiler, make, git, curl, unzip & htop utilities"),
    ];

    let mut detected_map: std::collections::HashMap<String, (bool, String)> =
        std::collections::HashMap::new();
    for line in pkg_sec.lines() {
        if let Some(rest) = line.trim().strip_prefix("PKG|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 3 {
                detected_map.insert(
                    p[0].trim().to_string(),
                    (p[1].trim() == "yes", p[2].trim().to_string()),
                );
            }
        }
    }

    let packages = catalog
        .iter()
        .map(|(id, label, desc)| {
            let (installed, version) = detected_map
                .get(*id)
                .cloned()
                .unwrap_or((false, "Not Installed".into()));
            DevPackageStatus {
                id: (*id).to_string(),
                label: (*label).to_string(),
                description: (*desc).to_string(),
                installed,
                version,
            }
        })
        .collect();

    UbuntuHealthReport {
        is_ubuntu,
        pretty_name,
        version_id,
        codename,
        is_lts,
        is_latest_lts,
        kernel,
        upgradable_packages,
        security_updates,
        reboot_required,
        packages,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

/// Runs non-interactive `apt update && apt upgrade` keeping existing config files safely.
pub fn build_ubuntu_upgrade_command() -> &'static str {
    r#"
    set -e
    export DEBIAN_FRONTEND=noninteractive
    sudo apt-get update -y
    sudo apt-get -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" upgrade -y
    sudo apt-get autoremove -y
    echo "UBUNTU_UPGRADE_DONE"
    "#
}

/// Installs a selected developer/admin package bundle on Ubuntu LTS.
pub fn build_install_dev_package_command(package_id: &str) -> Result<String, String> {
    match package_id {
        "nodejs" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y ca-certificates curl gnupg
            curl -fsSL https://nodesource.com | sudo -E bash -
            sudo apt-get install -y nodejs
            echo "INSTALLED_PKG:nodejs"
        "#
        .into()),
        "ffmpeg" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y ffmpeg
            echo "INSTALLED_PKG:ffmpeg"
        "#
        .into()),
        "python3" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y python3 python3-pip python3-venv
            echo "INSTALLED_PKG:python3"
        "#
        .into()),
        "redis" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y redis-server
            sudo sed -i 's/^supervised .*/supervised systemd/' /etc/redis/redis.conf || true
            sudo systemctl enable --now redis-server
            echo "INSTALLED_PKG:redis"
        "#
        .into()),
        "certbot" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y certbot python3-certbot-nginx
            echo "INSTALLED_PKG:certbot"
        "#
        .into()),
        "build-tools" => Ok(r#"
            set -e
            export DEBIAN_FRONTEND=noninteractive
            sudo apt-get update -y
            sudo apt-get install -y build-essential git curl unzip zip htop jq
            echo "INSTALLED_PKG:build-tools"
        "#
        .into()),
        _ => Err("Unknown developer package bundle.".into()),
    }
}

/// Safely generates and validates `/etc/sudoers.d/scc-admin` for the connected SSH admin user.
pub fn build_provision_scc_sudoers_command(ssh_user: &str) -> Result<String, String> {
    let user = ssh_user.trim();
    if user.is_empty()
        || !user
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid SSH username for sudoers rule.".into());
    }

    if user == "root" {
        return Ok("echo 'ROOT_USER_ALREADY_PRIVILEGED'".into());
    }

    let allowed_cmds = [
        "/usr/sbin/nginx *",
        "/usr/bin/openssl x509 *",
        "/usr/sbin/ufw *",
        "/usr/bin/fail2ban-client *",
        "/usr/sbin/sshd -T",
        "/usr/sbin/useradd *",
        "/usr/sbin/usermod *",
        "/usr/sbin/userdel *",
        "/usr/bin/gpasswd *",
        "/usr/sbin/chpasswd",
        "/usr/bin/mkdir *",
        "/usr/bin/chown *",
        "/usr/bin/chmod *",
        "/usr/bin/tee *",
        "/usr/bin/cp *",
        "/usr/bin/mv *",
        "/usr/bin/sed *",
        "/usr/bin/cat *",
        "/usr/bin/grep *",
        "/usr/bin/test *",
        "/usr/bin/ln *",
        "/usr/bin/rm *",
        "/usr/bin/tail *",
        "/usr/bin/find *",
        "/usr/bin/stat *",
        "/usr/bin/base64 *",
        "/usr/bin/journalctl *",
        "/usr/bin/apt-get *",
        "/usr/bin/systemctl *",
        "/usr/bin/certbot *",
        "/usr/bin/npm *",
        "/usr/bin/docker *",
        "/usr/bin/crontab *",
        "/usr/bin/pg_dump *",
        "/usr/bin/mysqldump *",
        "/usr/bin/mysql *",
        "/usr/bin/psql *",
        "/usr/bin/createdb *",
        "/usr/bin/dropdb *",
        "/usr/sbin/netplan *",
        "/usr/sbin/sysctl *",
        "/usr/bin/hostnamectl *",
        "/usr/bin/named-checkzone *",
        "/usr/sbin/postconf *",
        "/usr/sbin/postmap *",
        "/usr/bin/doveadm *",
        "/usr/sbin/opendkim-genkey *",
        "/usr/bin/debconf-set-selections",
        "/usr/sbin/groupadd *",
    ]
    .join(", ");

    Ok(format!(
        r#"
        set -e
        TMP_SUDO="/tmp/scc-admin-sudoers.$$"
        printf "%s ALL=(root) NOPASSWD: %s\n" "{user}" "{allowed_cmds}" > "$TMP_SUDO"
        chmod 0440 "$TMP_SUDO"
        if ! sudo visudo -cf "$TMP_SUDO"; then
            rm -f "$TMP_SUDO"
            echo "ERR_VISUDO_INVALID"
            exit 1
        fi
        sudo mv "$TMP_SUDO" /etc/sudoers.d/scc-admin
        sudo chown root:root /etc/sudoers.d/scc-admin
        sudo chmod 0440 /etc/sudoers.d/scc-admin
        echo "SUDOERS_PROVISIONED:{user}"
        "#
    ))
}
