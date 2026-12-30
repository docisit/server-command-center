from dataclasses import dataclass
from .schemas import FirewallBackend

@dataclass
class FirewallStatus:
    installed: list[FirewallBackend]
    active: FirewallBackend
    default_policy: str

def get_detection_commands() -> dict[str, str]:
    """Read-only probe commands to run over SSH."""
    return {
        "ufw_installed": "command -v ufw >/dev/null 2>&1 && echo 'yes' || echo 'no'",
        "ufw_active": "ufw status 2>/dev/null | grep -q 'Status: active' && echo 'yes' || echo 'no'",
        "firewalld_installed": "command -v firewall-cmd >/dev/null 2>&1 && echo 'yes' || echo 'no'",
        "firewalld_active": "systemctl is-active firewalld 2>/dev/null || echo 'inactive'",
    }

def build_install_plan(target: FirewallBackend, os_family: str, ssh_port: int = 22) -> list[str]:
    """
    Generates a safe installation & migration command sequence.
    Always whitelists the active SSH port BEFORE enabling the firewall.
    """
    commands = []
    if target == FirewallBackend.UFW:
        commands.extend([
            "systemctl stop firewalld 2>/dev/null || true",
            "systemctl disable firewalld 2>/dev/null || true",
            "apt-get update -qq && apt-get install -y ufw",
            f"ufw allow {ssh_port}/tcp comment 'SCC-Management-SSH'",
            "ufw default deny incoming",
            "ufw default allow outgoing",
            "echo 'y' | ufw enable"
        ])
    elif target == FirewallBackend.FIREWALLD:
        pkg_cmd = "apt-get update -qq && apt-get install -y firewalld" if os_family == "debian" else "dnf install -y firewalld"
        commands.extend([
            "ufw disable 2>/dev/null || true",
            pkg_cmd,
            "systemctl enable --now firewalld",
            f"firewall-cmd --permanent --zone=public --add-port={ssh_port}/tcp",
            "firewall-cmd --reload"
        ])
    return commands

def parse_detection_output(raw_output: str) -> dict:
    """
    Parses the combined output of get_detection_commands() into a clean status object.
    """
    lines = {
        line.split("=", 1)[0].strip(): line.split("=", 1)[1].strip()
        for line in raw_output.splitlines()
        if "=" in line
    }
    ufw_installed = lines.get("ufw_installed") == "yes"
    ufw_active = lines.get("ufw_active") == "yes"
    fwd_installed = lines.get("firewalld_installed") == "yes"
    fwd_active = lines.get("firewalld_active") == "active"

    installed = []
    if ufw_installed:
        installed.append(FirewallBackend.UFW.value)
    if fwd_installed:
        installed.append(FirewallBackend.FIREWALLD.value)

    if ufw_active:
        active = FirewallBackend.UFW.value
    elif fwd_active:
        active = FirewallBackend.FIREWALLD.value
    else:
        active = FirewallBackend.NONE.value

    return {
        "installed": installed,
        "active": active,
        "ufw_installed": ufw_installed,
        "ufw_active": ufw_active,
        "firewalld_installed": fwd_installed,
        "firewalld_active": fwd_active,
        "probe_script": (
            "echo ufw_installed=$(command -v ufw >/dev/null 2>&1 && echo yes || echo no); "
            "echo ufw_active=$(ufw status 2>/dev/null | grep -q 'Status: active' && echo yes || echo no); "
            "echo firewalld_installed=$(command -v firewall-cmd >/dev/null 2>&1 && echo yes || echo no); "
            "echo firewalld_active=$(systemctl is-active firewalld 2>/dev/null || echo inactive)"
        ),
    }
