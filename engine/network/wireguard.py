from pydantic import BaseModel, Field

class WireGuardServerInitConfig(BaseModel):
    listen_port: int = Field(51820, ge=1024, le=65535)
    vpn_subnet: str = "10.66.66.0/24"
    server_vpn_ip: str = "10.66.66.1/24"
    dns_servers: str = "1.1.1.1, 8.8.8.8"

class WireGuardPeerConfig(BaseModel):
    peer_name: str = Field(..., min_length=1, max_length=32)
    client_ip: str = "10.66.66.2/32"
    server_public_host: str
    listen_port: int = Field(51820, ge=1024, le=65535)
    dns_servers: str = "1.1.1.1, 8.8.8.8"
    full_tunnel: bool = True  # True = route all traffic (0.0.0.0/0); False = split-tunnel (10.66.66.0/24 only)

def build_wireguard_init_plan(cfg: WireGuardServerInitConfig) -> dict:
    """
    Generates a Plan-Diff-Approve command sequence to install WireGuard,
    enable IPv4 NAT forwarding on the primary WAN interface, open UDP 51820,
    and start wg0.
    """
    cmds = [
        "DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq wireguard wireguard-tools qrencode",
        "mkdir -p /etc/wireguard/peers && chmod 700 /etc/wireguard /etc/wireguard/peers",
        "if [ ! -f /etc/wireguard/server_private.key ]; then wg genkey | tee /etc/wireguard/server_private.key | wg pubkey > /etc/wireguard/server_public.key && chmod 600 /etc/wireguard/server_private.key; fi",
        "grep -q '^net.ipv4.ip_forward=1' /etc/sysctl.conf || echo 'net.ipv4.ip_forward=1' >> /etc/sysctl.conf",
        "sysctl -w net.ipv4.ip_forward=1 >/dev/null",
        (
            "WAN_IF=$(ip -4 route show default | awk '{print $5; exit}'); "
            "SRV_PRIV=$(cat /etc/wireguard/server_private.key); "
            "if [ ! -f /etc/wireguard/wg0.conf ]; then "
            f"cat <<EOF > /etc/wireguard/wg0.conf\n"
            "[Interface]\n"
            f"Address = {cfg.server_vpn_ip}\n"
            f"ListenPort = {cfg.listen_port}\n"
            "PrivateKey = $SRV_PRIV\n"
            f"PostUp = iptables -t nat -A POSTROUTING -s {cfg.vpn_subnet} -o $WAN_IF -j MASQUERADE; iptables -A FORWARD -i wg0 -j ACCEPT; iptables -A FORWARD -o wg0 -j ACCEPT\n"
            f"PostDown = iptables -t nat -D POSTROUTING -s {cfg.vpn_subnet} -o $WAN_IF -j MASQUERADE; iptables -D FORWARD -i wg0 -j ACCEPT; iptables -D FORWARD -o wg0 -j ACCEPT\n"
            "EOF\n"
            "chmod 600 /etc/wireguard/wg0.conf; "
            "fi"
        ),
        f"if command -v ufw >/dev/null 2>&1; then ufw allow {cfg.listen_port}/udp comment 'SCC-WireGuard'; fi",
        f"if systemctl is-active firewalld >/dev/null 2>&1; then firewall-cmd --permanent --add-port={cfg.listen_port}/udp && firewall-cmd --reload; fi",
        "systemctl enable --now wg-quick@wg0",
        "echo WG_SERVER_PUBLIC_KEY=$(cat /etc/wireguard/server_public.key)",
    ]

    return {
        "summary": f"Initialize WireGuard Private VPN Server on UDP {cfg.listen_port} ({cfg.vpn_subnet})",
        "preview_commands": [
            "apt-get install -y wireguard wireguard-tools qrencode",
            "wg genkey > /etc/wireguard/server_private.key",
            "sysctl -w net.ipv4.ip_forward=1",
            f"Write /etc/wireguard/wg0.conf ({cfg.server_vpn_ip}, NAT on default WAN interface)",
            f"Open firewall port {cfg.listen_port}/udp",
            "systemctl enable --now wg-quick@wg0",
        ],
        "wrapped_execution_script": " && ".join(cmds),
    }

def build_wireguard_peer_plan(cfg: WireGuardPeerConfig) -> dict:
    """
    Generates a new WireGuard client keypair + PresharedKey on the server,
    registers the peer in wg0.conf without dropping active connections,
    and outputs the downloadable client .conf + ASCII QR code.
    """
    safe_name = "".join(c for c in cfg.peer_name if c.isalnum() or c in ("-", "_")) or "client"
    allowed_ips = "0.0.0.0/0, ::/0" if cfg.full_tunnel else "10.66.66.0/24"
    endpoint = f"{cfg.server_public_host.strip()}:{cfg.listen_port}"

    script = (
        f"mkdir -p /etc/wireguard/peers && "
        f"CLI_PRIV=$(wg genkey) && "
        f"CLI_PUB=$(echo \"$CLI_PRIV\" | wg pubkey) && "
        f"CLI_PSK=$(wg genpsk) && "
        f"SRV_PUB=$(cat /etc/wireguard/server_public.key) && "
        f"sed -i '/# SCC-PEER-START {safe_name}$/,/# SCC-PEER-END {safe_name}$/d' /etc/wireguard/wg0.conf && "
        f"cat <<EOF >> /etc/wireguard/wg0.conf\n\n"
        f"# SCC-PEER-START {safe_name}\n"
        f"[Peer]\n"
        f"PublicKey = $CLI_PUB\n"
        f"PresharedKey = $CLI_PSK\n"
        f"AllowedIPs = {cfg.client_ip}\n"
        f"# SCC-PEER-END {safe_name}\n"
        f"EOF\n"
        f"wg syncconf wg0 <(wg-quick strip wg0) && "
        f"cat <<EOF > /etc/wireguard/peers/{safe_name}.conf\n"
        f"[Interface]\n"
        f"PrivateKey = $CLI_PRIV\n"
        f"Address = {cfg.client_ip}\n"
        f"DNS = {cfg.dns_servers}\n\n"
        f"[Peer]\n"
        f"PublicKey = $SRV_PUB\n"
        f"PresharedKey = $CLI_PSK\n"
        f"Endpoint = {endpoint}\n"
        f"AllowedIPs = {allowed_ips}\n"
        f"PersistentKeepalive = 25\n"
        f"EOF\n"
        f"chmod 600 /etc/wireguard/peers/{safe_name}.conf && "
        f"cat /etc/wireguard/peers/{safe_name}.conf"
    )

    return {
        "summary": f"Create WireGuard Peer '{safe_name}' ({cfg.client_ip}) -> {endpoint}",
        "peer_name": safe_name,
        "client_ip": cfg.client_ip,
        "tunnel_mode": "Full Tunnel (All Traffic)" if cfg.full_tunnel else "Split Tunnel (Server Fleet Only)",
        "preview_commands": [
            f"Generate Curve25519 keypair + PSK for '{safe_name}'",
            f"Append [Peer] ({cfg.client_ip}) to /etc/wireguard/wg0.conf",
            "Hot-reload wg0 via `wg syncconf wg0` (zero downtime)",
            f"Save & return /etc/wireguard/peers/{safe_name}.conf",
        ],
        "wrapped_execution_script": script,
    }
