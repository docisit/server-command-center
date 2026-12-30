use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmNodeInfo {
    pub id: String,
    pub hostname: String,
    pub status: String,       // "Ready" | "Down"
    pub availability: String, // "Active" | "Drain"
    pub manager_status: String, // "Leader" | "Reachable" | "" (worker)
    pub engine_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwarmClusterReport {
    pub local_state: String, // "inactive" | "active" | "pending"
    pub is_manager: bool,
    pub advertise_addr: String,
    pub worker_join_token: String,
    pub manager_join_token: String,
    pub nodes: Vec<SwarmNodeInfo>,
}

/// Probes Docker Swarm status, manager advertise IP, join tokens, and cluster nodes.
pub fn build_swarm_probe_command() -> &'static str {
    r#"
    echo "===SWARM_META==="
    if ! command -v docker >/dev/null 2>&1; then
        echo "STATE|no_docker|false|"
        echo "===END_SWARM_PROBE==="
        exit 0
    fi

    STATE=$(sudo -n docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || echo "inactive")
    IS_MGR=$(sudo -n docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null || docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null || echo "false")
    ADV_ADDR=$(sudo -n docker info --format '{{range .Swarm.RemoteManagers}}{{.Addr}} {{end}}' 2>/dev/null | awk '{print $1}' | cut -d: -f1)
    if [ -z "$ADV_ADDR" ]; then
        ADV_ADDR=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n 1)
    fi
    echo "STATE|${STATE}|${IS_MGR}|${ADV_ADDR}"

    if [ "$STATE" = "active" ] && [ "$IS_MGR" = "true" ]; then
        W_TOK=$(sudo -n docker swarm join-token -q worker 2>/dev/null || true)
        M_TOK=$(sudo -n docker swarm join-token -q manager 2>/dev/null || true)
        echo "TOKENS|${W_TOK}|${M_TOK}"
        echo "===SWARM_NODES==="
        sudo -n docker node ls --format '{{.ID}}|{{.Hostname}}|{{.Status}}|{{.Availability}}|{{.ManagerStatus}}|{{.EngineVersion}}' 2>/dev/null || true
    fi
    echo "===END_SWARM_PROBE==="
    "#
}

pub fn parse_swarm_probe_output(stdout: &str) -> SwarmClusterReport {
    let meta_sec = extract_between(stdout, "===SWARM_META===", "===SWARM_NODES===");
    let nodes_sec = extract_between(stdout, "===SWARM_NODES===", "===END_SWARM_PROBE===");

    let mut local_state = String::from("inactive");
    let mut is_manager = false;
    let mut advertise_addr = String::new();
    let mut worker_join_token = String::new();
    let mut manager_join_token = String::new();

    for line in meta_sec.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("STATE|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() >= 4 {
                local_state = p[0].trim().to_string();
                is_manager = p[1].trim() == "true";
                advertise_addr = p[2].trim().to_string();
            }
        } else if let Some(rest) = trimmed.strip_prefix("TOKENS|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                worker_join_token = p[0].trim().to_string();
                manager_join_token = p[1].trim().to_string();
            }
        }
    }

    let mut nodes: Vec<SwarmNodeInfo> = Vec::new();
    for line in nodes_sec.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p: Vec<&str> = trimmed.split('|').collect();
        if p.len() >= 6 {
            nodes.push(SwarmNodeInfo {
                id: p[0].trim().to_string(),
                hostname: p[1].trim().to_string(),
                status: p[2].trim().to_string(),
                availability: p[3].trim().to_string(),
                manager_status: p[4].trim().to_string(),
                engine_version: p[5].trim().to_string(),
            });
        }
    }

    SwarmClusterReport {
        local_state,
        is_manager,
        advertise_addr,
        worker_join_token,
        manager_join_token,
        nodes,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

/// Initializes a new Docker Swarm manager on `advertise_ip` and opens Swarm firewall ports if UFW is active.
pub fn build_init_swarm_command(advertise_ip: &str, open_ufw_ports: bool) -> Result<String, String> {
    let ip = advertise_ip.trim();
    if ip.split('.').count() != 4 || !ip.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return Err("Valid IPv4 advertise address is required to initialize Docker Swarm.".into());
    }

    let ufw_step = if open_ufw_ports {
        r#"
        if command -v ufw >/dev/null 2>&1 && sudo -n ufw status | grep -qi "Status: active"; then
            sudo -n ufw allow 2377/tcp
            sudo -n ufw allow 7946/tcp
            sudo -n ufw allow 7946/udp
            sudo -n ufw allow 4789/udp
        fi
        "#
    } else {
        "true"
    };

    Ok(format!(
        r#"
        set -e
        {ufw_step}
        sudo -n docker swarm init --advertise-addr {ip}
        echo "SWARM_INITIALIZED:{ip}"
        "#
    ))
}

/// Joins a remote worker/manager server into an existing Swarm manager.
pub fn build_join_swarm_command(manager_addr: &str, join_token: &str) -> Result<String, String> {
    let addr = manager_addr.trim();
    let tok = join_token.trim();
    if addr.is_empty()
        || !addr
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == ':')
    {
        return Err("Invalid manager IP:port address.".into());
    }
    if !tok.starts_with("SWMTKN-")
        || !tok
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid Swarm join token format.".into());
    }

    let target = if addr.contains(':') {
        addr.to_string()
    } else {
        format!("{addr}:2377")
    };

    Ok(format!(
        r#"
        set -e
        if ! command -v docker >/dev/null 2>&1; then
            sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
            sudo DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io
            sudo systemctl enable --now docker
        fi
        sudo -n docker swarm join --token {tok} {target}
        echo "SWARM_JOINED:{target}"
        "#
    ))
}

/// Leaves Swarm on the target node (requires `force` if node is the sole manager).
pub fn build_leave_swarm_command(force: bool) -> &'static str {
    if force {
        "set -e && sudo -n docker swarm leave --force && echo 'SWARM_LEFT'"
    } else {
        "set -e && sudo -n docker swarm leave && echo 'SWARM_LEFT'"
    }
}
