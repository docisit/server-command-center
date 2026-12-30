use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DockerContainerInfo {
    pub id: String,
    pub name: String,
    pub image: String,
    pub status: String,
    pub state: String, // "running" | "exited" | "paused" | etc.
    pub ports: String,
    pub cpu_percent: String,
    pub memory_usage: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DockerInventoryReport {
    pub docker_installed: bool,
    pub daemon_running: bool,
    pub docker_version: String,
    pub compose_version: String,
    pub swarm_active: bool,
    pub containers: Vec<DockerContainerInfo>,
}

/// Non-destructive probe for Docker Engine, Compose, Swarm state, containers & live stats.
pub fn build_docker_probe_command() -> &'static str {
    r#"
    echo "===DOCKER_STATUS==="
    if command -v docker >/dev/null 2>&1; then
        D_VER=$(docker --version 2>/dev/null | head -n 1)
        C_VER=$(docker compose version --short 2>/dev/null || docker-compose --version 2>/dev/null | head -n 1 || echo "Not Installed")
        if sudo -n docker info >/dev/null 2>&1 || docker info >/dev/null 2>&1; then
            SWARM=$(sudo -n docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || echo "inactive")
            echo "INSTALLED|yes|ACTIVE|$D_VER|$C_VER|$SWARM"
        else
            echo "INSTALLED|yes|INACTIVE|$D_VER|$C_VER|inactive"
        fi
    else
        echo "INSTALLED|no|INACTIVE|Not Installed|Not Installed|inactive"
    fi

    echo "===DOCKER_PS==="
    if command -v docker >/dev/null 2>&1 && (sudo -n docker info >/dev/null 2>&1 || docker info >/dev/null 2>&1); then
        sudo -n docker ps -a --no-trunc --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}|{{.Ports}}' 2>/dev/null \
            || docker ps -a --no-trunc --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}|{{.Ports}}' 2>/dev/null || true
    fi

    echo "===DOCKER_STATS==="
    if command -v docker >/dev/null 2>&1 && (sudo -n docker info >/dev/null 2>&1 || docker info >/dev/null 2>&1); then
        sudo -n docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null \
            || docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null || true
    fi
    echo "===END_DOCKER_PROBE==="
    "#
}

pub fn parse_docker_probe_output(stdout: &str) -> DockerInventoryReport {
    let status_sec = extract_between(stdout, "===DOCKER_STATUS===", "===DOCKER_PS===");
    let ps_sec = extract_between(stdout, "===DOCKER_PS===", "===DOCKER_STATS===");
    let stats_sec = extract_between(stdout, "===DOCKER_STATS===", "===END_DOCKER_PROBE===");

    let mut docker_installed = false;
    let mut daemon_running = false;
    let mut docker_version = String::from("Not Installed");
    let mut compose_version = String::from("Not Installed");
    let mut swarm_active = false;

    for line in status_sec.lines() {
        if let Some(rest) = line.trim().strip_prefix("INSTALLED|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 5 {
                docker_installed = p[0] == "yes";
                daemon_running = p[1] == "ACTIVE";
                docker_version = p[2].to_string();
                compose_version = p[3].to_string();
                swarm_active = p[4].trim() == "active";
            }
        }
    }

    let mut stats_map: HashMap<String, (String, String)> = HashMap::new();
    for line in stats_sec.lines() {
        let p: Vec<&str> = line.trim().split('|').collect();
        if p.len() == 3 {
            stats_map.insert(
                p[0].trim().to_string(),
                (p[1].trim().to_string(), p[2].trim().to_string()),
            );
        }
    }

    let mut containers: Vec<DockerContainerInfo> = Vec::new();
    for line in ps_sec.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p: Vec<&str> = trimmed.split('|').collect();
        if p.len() >= 6 {
            let full_id = p[0].trim();
            let short_id: String = full_id.chars().take(12).collect();
            let name = p[1].trim().to_string();
            let (cpu_percent, memory_usage) = stats_map
                .get(&name)
                .cloned()
                .unwrap_or_else(|| ("0.00%".into(), "0B / 0B".into()));

            containers.push(DockerContainerInfo {
                id: short_id,
                name,
                image: p[2].trim().to_string(),
                state: p[3].trim().to_lowercase(),
                status: p[4].trim().to_string(),
                ports: p[5].trim().to_string(),
                cpu_percent,
                memory_usage,
            });
        }
    }

    DockerInventoryReport {
        docker_installed,
        daemon_running,
        docker_version,
        compose_version,
        swarm_active,
        containers,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

/// Installs Docker Engine & Compose plugin cleanly on Ubuntu/Debian or RHEL/Rocky.
pub fn build_install_docker_command(ssh_user: &str) -> Result<String, String> {
    if ssh_user.is_empty()
        || !ssh_user
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid SSH username.".into());
    }

    Ok(format!(
        r#"
        set -e
        if command -v apt-get >/dev/null 2>&1; then
            sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
            sudo DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 || sudo DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose
            sudo systemctl enable --now docker
        elif command -v dnf >/dev/null 2>&1; then
            sudo dnf install -y docker
            sudo systemctl enable --now docker
        else
            echo "Unsupported package manager" && exit 1
        fi
        sudo usermod -aG docker '{ssh_user}' || true
        echo "DOCKER_INSTALLED_OK"
        "#
    ))
}

/// Controls a Docker container ("start" | "stop" | "restart" | "remove" | "logs").
pub fn build_docker_container_action_command(
    action: &str,
    container_name: &str,
) -> Result<String, String> {
    let clean = container_name.trim();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("Invalid container name or ID.".into());
    }

    match action {
        "start" | "stop" | "restart" => Ok(format!(
            "set -e && sudo -n docker {action} '{clean}' && echo 'DOCKER_{action}:{clean}'"
        )),
        "remove" => Ok(format!(
            "set -e && sudo -n docker rm '{clean}' && echo 'DOCKER_REMOVED:{clean}'"
        )),
        "logs" => Ok(format!(
            "sudo -n docker logs --tail 60 '{clean}' 2>&1 || true"
        )),
        _ => Err("Unsupported Docker container action.".into()),
    }
}
