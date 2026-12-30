import re
from pydantic import BaseModel, Field


MC_ENGINES = ("paper", "vanilla", "fabric")
MC_GAMEMODES = ("survival", "creative", "adventure", "spectator")
MC_DIFFICULTIES = ("peaceful", "easy", "normal", "hard")
MC_CONTROL_ACTIONS = (
    "start",
    "stop",
    "restart",
    "status",
    "backup",
    "whitelist_add",
    "op_add",
)


class MinecraftInstallConfig(BaseModel):
    server_name: str = Field(..., min_length=1, max_length=32)
    engine: str = "paper"  # "paper" | "vanilla" | "fabric"
    mc_version: str = Field("1.21.4", min_length=1, max_length=32)
    ram_gb: int = Field(4, ge=1, le=64)
    port: int = Field(25565, ge=1024, le=65535)
    motd: str = "Server Command Center Minecraft Server"
    gamemode: str = "survival"
    difficulty: str = "normal"
    max_players: int = Field(20, ge=1, le=500)
    whitelist: bool = False
    accept_eula: bool = False
    open_firewall: bool = True


class MinecraftControlConfig(BaseModel):
    server_name: str = Field(..., min_length=1, max_length=32)
    action: str
    player: str | None = None


def _safe_name(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9_-]+", "-", raw.strip().lower()).strip("-")
    if not slug:
        raise ValueError(
            "Invalid server name. Use lowercase letters, numbers, hyphens or underscores."
        )
    return slug[:32]


def _clean_version(raw: str) -> str:
    version = raw.strip()
    if version.lower() == "latest":
        return "latest"
    if not re.fullmatch(r"[0-9][0-9A-Za-z._-]*", version):
        raise ValueError("Invalid Minecraft version (e.g. 1.21.4 or latest).")
    return version


def _clean_motd(raw: str) -> str:
    motd = " ".join(raw.replace("\r", " ").replace("\n", " ").split()).strip()
    return (motd or "Server Command Center Minecraft Server")[:120]


def build_minecraft_install_plan(cfg: MinecraftInstallConfig) -> dict:
    """
    Generates a Plan-Diff-Approve shell script that installs a Java 21 Minecraft
    server (PaperMC, Vanilla or Fabric) under an isolated `minecraft` system user
    at /opt/minecraft/<server_name>, writes eula.txt + server.properties, creates
    a hardened systemd unit (minecraft-<name>.service) with configurable RAM,
    opens the game port in UFW/firewalld, and starts the server.
    """
    if not cfg.accept_eula:
        raise ValueError(
            "Minecraft EULA must be accepted (https://aka.ms/MinecraftEULA) before installing."
        )

    safe = _safe_name(cfg.server_name)
    engine = cfg.engine.strip().lower()
    if engine not in MC_ENGINES:
        raise ValueError("engine must be 'paper', 'vanilla' or 'fabric'.")
    version = _clean_version(cfg.mc_version)
    gamemode = cfg.gamemode.strip().lower()
    if gamemode not in MC_GAMEMODES:
        raise ValueError("gamemode must be survival, creative, adventure or spectator.")
    difficulty = cfg.difficulty.strip().lower()
    if difficulty not in MC_DIFFICULTIES:
        raise ValueError("difficulty must be peaceful, easy, normal or hard.")
    motd = _clean_motd(cfg.motd)

    service = f"minecraft-{safe}.service"
    server_dir = f"/opt/minecraft/{safe}"

    if cfg.open_firewall:
        firewall_step = r"""
echo "===STEP_6_FIREWALL==="
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw allow @@PORT@@/tcp comment 'SCC-Minecraft-@@SAFE_NAME@@' >/dev/null
    ufw allow @@PORT@@/udp comment 'SCC-Minecraft-@@SAFE_NAME@@' >/dev/null
    echo "ufw: opened @@PORT@@/tcp + @@PORT@@/udp"
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --add-port=@@PORT@@/tcp >/dev/null
    firewall-cmd --permanent --add-port=@@PORT@@/udp >/dev/null
    firewall-cmd --reload >/dev/null
    echo "firewalld: opened @@PORT@@/tcp + @@PORT@@/udp"
else
    echo "No active ufw/firewalld detected — remember to open @@PORT@@/tcp + @@PORT@@/udp"
fi
"""
    else:
        firewall_step = r"""
echo "===STEP_6_FIREWALL==="
echo "Firewall step skipped by user"
"""

    script = r"""
set -e
export DEBIAN_FRONTEND=noninteractive
SERVER_DIR="@@SERVER_DIR@@"
SERVICE="@@SERVICE@@"

echo "===STEP_1_JAVA==="
apt-get update -qq
apt-get install -y -qq openjdk-21-jre-headless curl unzip screen >/dev/null
java -version 2>&1 | head -n 1

echo "===STEP_2_USER_AND_DIR==="
if ! id -u minecraft >/dev/null 2>&1; then
    useradd -r -m -d /opt/minecraft -s /usr/sbin/nologin minecraft
fi
mkdir -p "$SERVER_DIR"
chown -R minecraft:minecraft /opt/minecraft

echo "===STEP_3_SERVER_JAR==="
MC_VERSION="@@MC_VERSION@@"
if [ "$MC_VERSION" = "latest" ]; then
    MC_VERSION=$(curl -fsSL https://launchermeta.mojang.com/mc/game/version_manifest_v2.json | grep -oE '"id"[[:space:]]*:[[:space:]]*"[^"]*"[[:space:]]*,[[:space:]]*"type"[[:space:]]*:[[:space:]]*"release"' | head -n 1 | sed -E 's/.*"id"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/')
fi
ENGINE="@@ENGINE@@"
if [ "$ENGINE" = "paper" ]; then
    BUILD=$(curl -fsSL "https://api.papermc.io/v2/projects/paper/versions/${MC_VERSION}/builds" | grep -oE '"build"[[:space:]]*:[[:space:]]*[0-9]+' | tail -n 1 | grep -o '[0-9]*$')
    if [ -n "$BUILD" ]; then
        SERVER_URL="https://api.papermc.io/v2/projects/paper/versions/${MC_VERSION}/builds/${BUILD}/downloads/paper-${MC_VERSION}-${BUILD}.jar"
    else
        SERVER_URL=$(curl -fsSL "https://fill.papermc.io/v3/projects/paper/versions/${MC_VERSION}/builds/latest" | grep -o 'https://[^"]*\.jar' | head -n 1)
    fi
elif [ "$ENGINE" = "fabric" ]; then
    FABRIC_LOADER=$(curl -fsSL https://meta.fabricmc.net/v2/versions/loader | grep -oE '"version"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed -E 's/.*"([^"]*)"$/\1/')
    FABRIC_INSTALLER=$(curl -fsSL https://meta.fabricmc.net/v2/versions/installer | grep -oE '"version"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed -E 's/.*"([^"]*)"$/\1/')
    SERVER_URL="https://meta.fabricmc.net/v2/versions/loader/${MC_VERSION}/${FABRIC_LOADER}/${FABRIC_INSTALLER}/server/jar"
else
    VER_META=$(curl -fsSL https://launchermeta.mojang.com/mc/game/version_manifest_v2.json | grep -o 'https://[^"]*/'"${MC_VERSION}"'\.json' | head -n 1)
    SERVER_URL=$(curl -fsSL "$VER_META" | grep -o 'https://[^"]*/server\.jar' | head -n 1)
fi
[ -n "$SERVER_URL" ] || { echo "ERR_MINECRAFT_DOWNLOAD_URL_NOT_FOUND"; exit 1; }
echo "Downloading: $SERVER_URL"
curl -fsSL --retry 2 "$SERVER_URL" -o "$SERVER_DIR/server.jar"
chown minecraft:minecraft "$SERVER_DIR/server.jar"

echo "===STEP_4_CONFIG==="
cat > "$SERVER_DIR/eula.txt" <<'EOF'
eula=true
EOF
cat > "$SERVER_DIR/server.properties" <<'EOF'
server-port=@@PORT@@
motd=@@MOTD@@
gamemode=@@GAMEMODE@@
difficulty=@@DIFFICULTY@@
max-players=@@MAX_PLAYERS@@
white-list=@@WHITELIST@@
enforce-whitelist=@@WHITELIST@@
online-mode=true
level-name=world
enable-command-block=false
view-distance=10
spawn-protection=0
EOF
chown minecraft:minecraft "$SERVER_DIR/eula.txt" "$SERVER_DIR/server.properties"

echo "===STEP_5_SYSTEMD==="
cat > "/etc/systemd/system/@@SERVICE@@" <<'EOF'
[Unit]
Description=SCC Managed Minecraft Server (@@SAFE_NAME@@ / @@ENGINE@@)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=minecraft
Group=minecraft
WorkingDirectory=@@SERVER_DIR@@
ExecStart=/usr/bin/screen -DmS mc-@@SAFE_NAME@@ /usr/bin/java -Xms@@RAM@@G -Xmx@@RAM@@G -XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:+AlwaysPreTouch -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20 -jar @@SERVER_DIR@@/server.jar nogui
Restart=on-failure
RestartSec=15
SuccessExitStatus=143
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=@@SERVER_DIR@@

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "@@SERVICE@@" >/dev/null
@@FIREWALL_STEP@@

echo "===STEP_7_START==="
systemctl restart "$SERVICE"
sleep 3
systemctl is-active "$SERVICE" || true
echo "MINECRAFT_INSTALLED:@@SAFE_NAME@@"
"""

    firewall_step = (
        firewall_step.replace("@@PORT@@", str(cfg.port))
        .replace("@@SAFE_NAME@@", safe)
    )

    script = (
        script.replace("@@SAFE_NAME@@", safe)
        .replace("@@SERVICE@@", service)
        .replace("@@SERVER_DIR@@", server_dir)
        .replace("@@ENGINE@@", engine)
        .replace("@@MC_VERSION@@", version)
        .replace("@@PORT@@", str(cfg.port))
        .replace("@@RAM@@", str(cfg.ram_gb))
        .replace("@@MOTD@@", motd)
        .replace("@@GAMEMODE@@", gamemode)
        .replace("@@DIFFICULTY@@", difficulty)
        .replace("@@MAX_PLAYERS@@", str(cfg.max_players))
        .replace("@@WHITELIST@@", "true" if cfg.whitelist else "false")
        .replace("@@FIREWALL_STEP@@", firewall_step.strip())
    )

    engine_label = {"paper": "PaperMC", "vanilla": "Vanilla", "fabric": "Fabric"}[engine]
    version_label = "latest release" if version == "latest" else version

    preview_cmds = [
        "Install Java 21 (openjdk-21-jre-headless), curl, unzip & screen",
        f"Create isolated system user 'minecraft' + {server_dir}",
        f"Download {engine_label} {version_label} server jar → {server_dir}/server.jar",
        f"Write eula.txt (accepted) & server.properties (port {cfg.port}, MOTD, {gamemode}/{difficulty}, max {cfg.max_players})",
        f"Create hardened systemd unit {service} ({cfg.ram_gb} GB RAM, G1GC flags, ProtectSystem/NoNewPrivileges)",
        (
            f"Open {cfg.port}/tcp + {cfg.port}/udp in active ufw/firewalld"
            if cfg.open_firewall
            else "Firewall step skipped"
        ),
        f"Enable & start {service}",
    ]

    return {
        "summary": (
            f"Install {engine_label} {version_label} Minecraft server '{safe}' on port "
            f"{cfg.port} (Java 21, {cfg.ram_gb} GB RAM, service {service})"
        ),
        "server_name": safe,
        "service_name": service,
        "server_dir": server_dir,
        "engine": engine,
        "mc_version": version,
        "port": cfg.port,
        "ram_gb": cfg.ram_gb,
        "accept_eula": True,
        "preview_commands": preview_cmds,
        "wrapped_execution_script": script.strip() + "\n",
    }


def build_minecraft_control_plan(cfg: MinecraftControlConfig) -> dict:
    """
    Generates Plan-Diff-Approve control scripts for an installed Minecraft server:
    start / stop / restart / status / backup (→ /tmp/scc_backups/mc_<name>.tar.gz)
    plus live console commands via `screen -X stuff` for whitelist_add / op_add.
    """
    safe = _safe_name(cfg.server_name)
    action = cfg.action.strip().lower()
    if action not in MC_CONTROL_ACTIONS:
        raise ValueError(
            "action must be one of: " + ", ".join(MC_CONTROL_ACTIONS)
        )

    service = f"minecraft-{safe}.service"
    server_dir = f"/opt/minecraft/{safe}"
    screen_name = f"mc-{safe}"

    preview: list[str]
    if action == "start":
        script = f"systemctl start {service}\nsleep 2\nsystemctl is-active {service}"
        preview = [f"systemctl start {service}", f"systemctl is-active {service}"]
        summary = f"Start Minecraft server '{safe}' ({service})"
    elif action == "stop":
        script = (
            f"systemctl stop {service}\nsleep 1\n"
            f"systemctl is-active {service} || true"
        )
        preview = [f"systemctl stop {service}", f"systemctl is-active {service}"]
        summary = f"Stop Minecraft server '{safe}' ({service})"
    elif action == "restart":
        script = (
            f"systemctl restart {service}\nsleep 2\nsystemctl is-active {service}"
        )
        preview = [f"systemctl restart {service}", f"systemctl is-active {service}"]
        summary = f"Restart Minecraft server '{safe}' ({service})"
    elif action == "status":
        script = (
            f'echo "SERVICE: {service}"\n'
            f"systemctl is-active {service} || true\n"
            f"systemctl show {service} -p MainPID -p MemoryCurrent -p ActiveEnterTimestamp --no-pager\n"
            f"systemctl status {service} --no-pager -l | head -n 15 || true"
        )
        preview = [
            f"systemctl is-active {service}",
            f"systemctl show {service} -p MainPID -p MemoryCurrent -p ActiveEnterTimestamp",
            f"systemctl status {service} --no-pager -l",
        ]
        summary = f"Query systemd status for '{safe}' ({service})"
    elif action == "backup":
        backup_path = f"/tmp/scc_backups/mc_{safe}.tar.gz"
        script = (
            "mkdir -p /tmp/scc_backups\n"
            f"cd {server_dir} || {{ echo 'ERR_SERVER_DIR_NOT_FOUND'; exit 1; }}\n"
            "WORLD_PATHS=$(ls -d world* 2>/dev/null || true)\n"
            f"tar -czf {backup_path} $WORLD_PATHS server.properties\n"
            f"ls -lh {backup_path}"
        )
        preview = [
            f"cd {server_dir}",
            "WORLD_PATHS=$(ls -d world* 2>/dev/null || true)",
            f"tar -czf {backup_path} $WORLD_PATHS server.properties",
            f"ls -lh {backup_path}",
        ]
        summary = f"Back up world(s) of '{safe}' → {backup_path}"
    else:
        player = (cfg.player or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_]{1,16}", player):
            raise ValueError(
                "Provide a valid Minecraft username ([A-Za-z0-9_], 1-16 chars)."
            )
        console_cmd = (
            f"whitelist add {player}" if action == "whitelist_add" else f"op {player}"
        )
        inner = f'screen -S {screen_name} -p 0 -X stuff "{console_cmd}$(printf "\\r")"'
        script = (
            f"if ! systemctl is-active --quiet {service}; then "
            f"echo 'ERR_SERVER_NOT_RUNNING — start the server first'; exit 1; fi\n"
            f"su -s /bin/sh minecraft -c '{inner}'\n"
            f"echo 'SENT CONSOLE COMMAND: {console_cmd}'"
        )
        preview = [
            f"Check {service} is active",
            f"Send console command to screen session '{screen_name}': {console_cmd}",
        ]
        summary = f"Send console command '{console_cmd}' to '{safe}'"

    return {
        "summary": summary,
        "server_name": safe,
        "action": action,
        "service_name": service,
        "preview_commands": preview,
        "wrapped_execution_script": script.strip() + "\n",
    }

