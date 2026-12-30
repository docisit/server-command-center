use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkInterfaceInfo {
    pub iface: String,
    pub ipv4_addresses: Vec<String>,
    pub ipv6_addresses: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsZoneSummary {
    pub domain: String,
    pub zone_file: String,
    pub record_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkDnsReport {
    pub primary_public_ip: String,
    pub interfaces: Vec<NetworkInterfaceInfo>,
    pub netplan_files: Vec<String>,
    pub netplan_preview: String,
    pub bind_installed: bool,
    pub bind_running: bool,
    pub dns_zones: Vec<DnsZoneSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerIpList {
    pub primary_ipv4: String,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
}

/// Lightweight probe listing every global IPv4/IPv6 address on the server.
/// Used by the Create Website/Subdomain wizard's Bind IP dropdown.
pub fn build_server_ip_probe_command() -> &'static str {
    r#"
    echo "===PRIMARY_IP==="
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n 1
    echo "===IPV4_LIST==="
    ip -4 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}'
    echo "===IPV6_LIST==="
    ip -6 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}'
    echo "===END_IP_PROBE==="
    "#
}

pub fn parse_server_ip_list(stdout: &str) -> ServerIpList {
    let primary_ipv4 = extract_between(stdout, "===PRIMARY_IP===", "===IPV4_LIST===")
        .trim()
        .to_string();
    let v4_section = extract_between(stdout, "===IPV4_LIST===", "===IPV6_LIST===");
    let v6_section = extract_between(stdout, "===IPV6_LIST===", "===END_IP_PROBE===");

    let mut seen = std::collections::HashSet::new();
    let mut ipv4: Vec<String> = Vec::new();
    if !primary_ipv4.is_empty() {
        seen.insert(primary_ipv4.clone());
        ipv4.push(primary_ipv4.clone());
    }
    for line in v4_section.lines() {
        let ip = line.trim();
        if !ip.is_empty() && seen.insert(ip.to_string()) {
            ipv4.push(ip.to_string());
        }
    }
    let ipv6: Vec<String> = v6_section
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|ip| {
            !ip.is_empty() && !ip.to_lowercase().starts_with("fe80") && seen.insert(ip.clone())
        })
        .collect();

    ServerIpList {
        primary_ipv4,
        ipv4,
        ipv6,
    }
}

pub fn build_network_dns_probe_command() -> &'static str {
    r#"
    echo "===PUBLIC_IP==="
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n 1
    
    echo "===GATEWAY_DNS==="
    echo "GW|$(ip -4 route show default 2>/dev/null | awk '{print $3}' | head -n 1)"
    awk '/^nameserver / {print "NS|" $2}' /etc/resolv.conf 2>/dev/null || true

    echo "===INTERFACES==="
    ip -o addr show scope global 2>/dev/null | awk '{print $2 "|" $3 "|" $4}'

    echo "===NETPLAN_FILES==="
    ls -1 /etc/netplan/*.yaml /etc/netplan/*.yml 2>/dev/null || true

    echo "===NETPLAN_DUMP==="
    for f in /etc/netplan/*.yaml /etc/netplan/*.yml; do
        if [ -r "$f" ]; then
            echo "--- $f ---"
            cat "$f"
        elif sudo -n test -r "$f" 2>/dev/null; then
            echo "--- $f ---"
            sudo -n cat "$f"
        fi
    done

    echo "===BIND_STATUS==="
    if command -v named >/dev/null 2>&1; then
        if systemctl is-active --quiet named 2>/dev/null || systemctl is-active --quiet bind9 2>/dev/null; then
            echo "INSTALLED|yes|ACTIVE"
        else
            echo "INSTALLED|yes|INACTIVE"
        fi
    else
        echo "INSTALLED|no|INACTIVE"
    fi

    echo "===DNS_ZONES==="
    for zf in /etc/bind/zones/db.* /var/named/*.zone; do
        if [ -r "$zf" ] || sudo -n test -r "$zf" 2>/dev/null; then
            dom=$(basename "$zf" | sed 's/^db\.//; s/\.zone$//')
            cnt=$(sudo -n grep -cvE '^[[:space:]]*(;|$)' "$zf" 2>/dev/null || grep -cvE '^[[:space:]]*(;|$)' "$zf" 2>/dev/null || echo 0)
            echo "ZONE|${dom}|${zf}|${cnt}"
        fi
    done
    echo "===END_NET_PROBE==="
    "#
}

pub fn parse_network_dns_output(stdout: &str) -> NetworkDnsReport {
    let pub_ip = extract_between(stdout, "===PUBLIC_IP===", "===GATEWAY_DNS===")
        .trim()
        .to_string();
    let iface_sec = extract_between(stdout, "===INTERFACES===", "===NETPLAN_FILES===");
    let np_files_sec = extract_between(stdout, "===NETPLAN_FILES===", "===NETPLAN_DUMP===");
    let np_dump = extract_between(stdout, "===NETPLAN_DUMP===", "===BIND_STATUS===")
        .trim()
        .to_string();
    let bind_sec = extract_between(stdout, "===BIND_STATUS===", "===DNS_ZONES===");
    let zones_sec = extract_between(stdout, "===DNS_ZONES===", "===END_NET_PROBE===");

    let mut iface_map: std::collections::HashMap<String, NetworkInterfaceInfo> =
        std::collections::HashMap::new();

    for line in iface_sec.lines() {
        let p: Vec<&str> = line.split('|').collect();
        if p.len() == 3 {
            let name = p[0].trim().to_string();
            let fam = p[1].trim();
            let addr = p[2].trim().to_string();
            let entry = iface_map
                .entry(name.clone())
                .or_insert_with(|| NetworkInterfaceInfo {
                    iface: name,
                    ipv4_addresses: vec![],
                    ipv6_addresses: vec![],
                });
            if fam == "inet" {
                entry.ipv4_addresses.push(addr);
            } else if fam == "inet6" {
                entry.ipv6_addresses.push(addr);
            }
        }
    }

    let mut interfaces: Vec<NetworkInterfaceInfo> = iface_map.into_values().collect();
    interfaces.sort_by(|a, b| a.iface.cmp(&b.iface));

    let netplan_files: Vec<String> = np_files_sec
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let mut bind_installed = false;
    let mut bind_running = false;
    for line in bind_sec.lines() {
        if let Some(rest) = line.strip_prefix("INSTALLED|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                bind_installed = p[0].trim() == "yes";
                bind_running = p[1].trim() == "ACTIVE";
            }
        }
    }

    let mut dns_zones: Vec<DnsZoneSummary> = Vec::new();
    for line in zones_sec.lines() {
        if let Some(rest) = line.strip_prefix("ZONE|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 3 {
                dns_zones.push(DnsZoneSummary {
                    domain: p[0].trim().to_string(),
                    zone_file: p[1].trim().to_string(),
                    record_count: p[2].trim().parse::<usize>().unwrap_or(0),
                });
            }
        }
    }

    NetworkDnsReport {
        primary_public_ip: pub_ip,
        interfaces,
        netplan_files,
        netplan_preview: np_dump,
        bind_installed,
        bind_running,
        dns_zones,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

pub fn build_add_netplan_ip_command(iface: &str, cidr_ip: &str) -> Result<String, String> {
    if iface.is_empty()
        || !iface
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("Invalid network interface name.".into());
    }
    if !cidr_ip.contains('/')
        || !cidr_ip
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == '/')
    {
        return Err("Enter IPv4 with CIDR prefix, e.g. 74.91.31.43/32 or 74.91.31.43/29.".into());
    }

    let safe_slug = cidr_ip.replace(['.', '/'], "_");
    Ok(format!(
        r#"
        set -e
        sudo mkdir -p /etc/netplan/scc-backup
        sudo cp -n /etc/netplan/*.yaml /etc/netplan/scc-backup/ 2>/dev/null || true
        cat <<EOF | sudo tee /etc/netplan/90-scc-ip-{safe_slug}.yaml >/dev/null
network:
  version: 2
  ethernets:
    {iface}:
      addresses:
        - {cidr_ip}
EOF
        sudo chmod 600 /etc/netplan/90-scc-ip-{safe_slug}.yaml
        sudo netplan generate
        sudo netplan apply
        echo "NETPLAN_IP_APPLIED:{cidr_ip}"
        "#
    ))
}

pub fn build_create_dns_zone_command(
    domain: &str,
    target_ip: &str,
    enable_mail_mx: bool,
) -> Result<String, String> {
    let clean_dom = domain.trim().trim_end_matches('.').to_lowercase();
    if clean_dom.is_empty()
        || !clean_dom.contains('.')
        || !clean_dom
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Invalid domain name.".into());
    }
    if !target_ip
        .chars()
        .all(|c| c.is_ascii_digit() || c == '.')
        || target_ip.split('.').count() != 4
    {
        return Err("Invalid IPv4 target address.".into());
    }

    let mx_block = if enable_mail_mx {
        format!(
            "@       IN  MX  10 mail.{clean_dom}.\nmail    IN  A   {target_ip}\n@       IN  TXT \"v=spf1 mx a ip4:{target_ip} ~all\""
        )
    } else {
        String::from("; Mail MX disabled for this zone")
    };

    Ok(format!(
        r#"
        set -e
        if ! command -v named >/dev/null 2>&1; then
            sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
            sudo DEBIAN_FRONTEND=noninteractive apt-get install -y bind9 bind9utils
            sudo systemctl enable --now named || sudo systemctl enable --now bind9
        fi

        sudo mkdir -p /etc/bind/zones
        SERIAL=$(date +%Y%m%d01)
        cat <<EOF | sudo tee /etc/bind/zones/db.{clean_dom} >/dev/null
\$TTL    3600
@       IN      SOA     ns1.{clean_dom}. admin.{clean_dom}. (
                        \$SERIAL         ; Serial
                        3600            ; Refresh
                        900             ; Retry
                        604800          ; Expire
                        300 )           ; Negative Cache TTL
;
@       IN      NS      ns1.{clean_dom}.
@       IN      NS      ns2.{clean_dom}.
ns1     IN      A       {target_ip}
ns2     IN      A       {target_ip}
@       IN      A       {target_ip}
www     IN      A       {target_ip}
{mx_block}
EOF

        if ! grep -q 'zone "{clean_dom}"' /etc/bind/named.conf.local 2>/dev/null; then
            cat <<EOF | sudo tee -a /etc/bind/named.conf.local >/dev/null

zone "{clean_dom}" {{
    type master;
    file "/etc/bind/zones/db.{clean_dom}";
}};
EOF
        fi

        sudo named-checkzone "{clean_dom}" "/etc/bind/zones/db.{clean_dom}"
        sudo systemctl reload named 2>/dev/null || sudo systemctl reload bind9
        echo "DNS_ZONE_READY:{clean_dom}"
        "#
    ))
}

/// Safely removes a secondary SCC-managed Netplan IP file (refuses to remove the primary SSH IP).
pub fn build_remove_netplan_ip_command(
    cidr_ip: &str,
    primary_ip: &str,
) -> Result<String, String> {
    let bare_ip = cidr_ip.split('/').next().unwrap_or("").trim();
    if bare_ip.is_empty() || bare_ip == primary_ip.trim() {
        return Err(
            "Safety lock: Cannot remove the server's primary management IP address.".into(),
        );
    }
    if !cidr_ip
        .chars()
        .all(|c| c.is_ascii_digit() || c == '.' || c == '/')
    {
        return Err("Invalid CIDR IP format.".into());
    }

    let safe_slug = cidr_ip.replace(['.', '/'], "_");
    Ok(format!(
        r#"
        set -e
        sudo mkdir -p /etc/netplan/scc-backup
        sudo cp -n /etc/netplan/*.yaml /etc/netplan/scc-backup/ 2>/dev/null || true
        sudo rm -f "/etc/netplan/90-scc-ip-{safe_slug}.yaml"
        sudo netplan generate
        sudo netplan apply
        echo "NETPLAN_IP_REMOVED:{cidr_ip}"
        "#
    ))
}

/// Binds an existing Nginx domain to a dedicated IPv4 and updates its BIND9 DNS zone A-records if present.
pub fn build_assign_domain_ip_command(
    domain: &str,
    target_ip: &str,
    update_dns: bool,
) -> Result<String, String> {
    let clean_dom = domain.trim().trim_end_matches('.').to_lowercase();
    if clean_dom.is_empty()
        || !clean_dom
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Invalid domain name.".into());
    }
    if target_ip.split('.').count() != 4
        || !target_ip
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.')
    {
        return Err("Invalid target IPv4 address.".into());
    }

    let dns_update = if update_dns {
        format!(
            r#"
            if [ -f "/etc/bind/zones/db.{clean_dom}" ]; then
                sudo sed -i -E "s/^(@|www|mail)([[:space:]]+IN[[:space:]]+A[[:space:]]+)[0-9.]+/\1\2{target_ip}/" "/etc/bind/zones/db.{clean_dom}"
                sudo named-checkzone "{clean_dom}" "/etc/bind/zones/db.{clean_dom}"
                sudo systemctl reload named 2>/dev/null || sudo systemctl reload bind9
            fi
            "#
        )
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        CONF=""
        if [ -f "/etc/nginx/sites-available/{clean_dom}.conf" ]; then
            CONF="/etc/nginx/sites-available/{clean_dom}.conf"
        elif [ -f "/etc/nginx/sites-available/{clean_dom}" ]; then
            CONF="/etc/nginx/sites-available/{clean_dom}"
        elif [ -f "/etc/nginx/conf.d/{clean_dom}.conf" ]; then
            CONF="/etc/nginx/conf.d/{clean_dom}.conf"
        fi

        if [ -n "$CONF" ]; then
            sudo cp "$CONF" "${{CONF}}.bak"
            sudo sed -i -E "s/listen[[:space:]]+([0-9.]+:)?80;/listen {target_ip}:80;/g" "$CONF"
            sudo sed -i -E "s/listen[[:space:]]+([0-9.]+:)?443([[:space:]]+ssl[^;]*);/listen {target_ip}:443\2;/g" "$CONF"
            if ! sudo nginx -t; then
                sudo mv "${{CONF}}.bak" "$CONF"
                echo "ERR_NGINX_ROLLBACK"
                exit 1
            fi
            sudo rm -f "${{CONF}}.bak"
            sudo systemctl reload nginx
        fi

        {dns_update}
        echo "DOMAIN_IP_BOUND:{clean_dom}:{target_ip}"
        "#
    ))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindZoneRecord {
    pub id: usize,
    pub name: String,
    pub ttl: String,
    pub record_type: String,
    pub priority: Option<u16>,
    pub value: String,
    pub raw_line: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBindRecordRequest {
    pub domain: String,
    pub zone_file: String,
    pub record_id: Option<usize>,
    pub name: String,
    pub ttl: String,
    pub record_type: String,
    pub priority: Option<u16>,
    pub value: String,
}

fn is_safe_zone_path(p: &str) -> bool {
    let p = p.trim();
    (p.starts_with("/etc/bind/zones/") || p.starts_with("/var/named/"))
        && !p.contains("..")
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
}

fn net_b64_encode(input: &[u8]) -> String {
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

async fn capture_net_stdout(
    app: &tauri::AppHandle,
    host: &str,
    port: u16,
    username: &str,
    key_id: &str,
    cmd: &str,
) -> Result<String, String> {
    let session = crate::ssh::open_vault_ssh_session(app, host, port, username, key_id).await?;
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to execute network command: {e}"))?;

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_code: Option<u32> = None;

    while let Some(msg) = channel.wait().await {
        match msg {
            russh::ChannelMsg::Data { ref data } => stdout.extend_from_slice(data),
            russh::ChannelMsg::ExtendedData { ref data, ext: 1 } => stderr.extend_from_slice(data),
            russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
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

#[tauri::command]
pub async fn get_bind_zone_records(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    zone_file: String,
) -> Result<Vec<BindZoneRecord>, String> {
    if !is_safe_zone_path(&zone_file) {
        return Err("Invalid BIND9 zone file path.".into());
    }

    let py = format!(
        r###"
import json, re, subprocess

zf = {zone_file:?}
p = subprocess.run(["sudo", "-n", "cat", zf], capture_output=True, text=True, check=True)
lines = p.stdout.splitlines()

records = []
in_soa_parens = False
for idx, raw in enumerate(lines):
    s = raw.strip()
    if not s or s.startswith(";") or s.startswith("$"):
        continue
    if "(" in s and "SOA" in s:
        in_soa_parens = True
        continue
    if in_soa_parens:
        if ")" in s:
            in_soa_parens = False
        continue
    if " IN SOA " in f" {{s}} ":
        continue

    m = re.match(r"^(\S+)\s+(?:(\d+[smhdwSMHDW]?)\s+)?IN\s+([A-Z0-9]+)\s+(.*)$", s)
    if not m:
        continue
    name, ttl, rtype, rest = m.group(1), m.group(2) or "", m.group(3), m.group(4).strip()
    prio = None
    val = rest
    if rtype == "MX":
        mp = re.match(r"^(\d+)\s+(.*)$", rest)
        if mp:
            prio = int(mp.group(1))
            val = mp.group(2).strip()
    records.append({{
        "id": idx,
        "name": name,
        "ttl": ttl,
        "recordType": rtype,
        "priority": prio,
        "value": val,
        "rawLine": raw,
    }})

print(json.dumps(records))
"###,
        zone_file = zone_file.trim()
    );

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let raw = capture_net_stdout(&app, &host, port, &username, &key_id, &cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse BIND9 records: {e}"))
}

#[tauri::command]
pub async fn save_bind_zone_record(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    req: SaveBindRecordRequest,
) -> Result<String, String> {
    if !is_safe_zone_path(&req.zone_file) {
        return Err("Invalid BIND9 zone file path.".into());
    }
    let rtype = req.record_type.trim().to_uppercase();
    if !matches!(rtype.as_str(), "A" | "AAAA" | "CNAME" | "MX" | "TXT" | "NS" | "SRV" | "CAA") {
        return Err(format!("Unsupported DNS record type: {}", rtype));
    }

    let formatted_line = if rtype == "MX" {
        format!(
            "{:<18} {} IN MX {} {}",
            req.name.trim(),
            req.ttl.trim(),
            req.priority.unwrap_or(10),
            req.value.trim()
        )
    } else if rtype == "TXT" {
        let v = req.value.trim();
        let quoted = if v.starts_with('"') && v.ends_with('"') {
            v.to_string()
        } else {
            format!("\"{}\"", v.replace('"', "\\\""))
        };
        format!("{:<18} {} IN TXT {}", req.name.trim(), req.ttl.trim(), quoted)
    } else {
        format!(
            "{:<18} {} IN {} {}",
            req.name.trim(),
            req.ttl.trim(),
            rtype,
            req.value.trim()
        )
    };

    let rec_id_json = serde_json::to_string(&req.record_id).unwrap_or_else(|_| "null".into());

    let py = format!(
        r###"
import json, re, subprocess
from datetime import datetime

dom = {domain:?}
zf = {zone_file:?}
rec_id = json.loads({rec_id_json:?})
new_line = {formatted_line:?}

p = subprocess.run(["sudo", "-n", "cat", zf], capture_output=True, text=True, check=True)
lines = p.stdout.splitlines()

if rec_id is not None and 0 <= rec_id < len(lines):
    lines[rec_id] = new_line
else:
    lines.append(new_line)

today_prefix = datetime.utcnow().strftime("%Y%m%d")
updated = []
bumped = False
for l in lines:
    if not bumped and re.search(r"\b20\d{{8}}\b", l):
        m = re.search(r"\b(20\d{{8}})\b", l)
        old_ser = int(m.group(1))
        base_ser = int(today_prefix + "01")
        next_ser = max(old_ser + 1, base_ser)
        l = l.replace(str(old_ser), str(next_ser), 1)
        bumped = True
    updated.append(l)

body = "\n".join(updated) + "\n"
subprocess.run(["sudo", "-n", "tee", zf], input=body, stdout=subprocess.DEVNULL, text=True, check=True)
subprocess.run(["sudo", "-n", "named-checkzone", dom, zf], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "bind9"], check=True)
"###,
        domain = req.domain.trim(),
        zone_file = req.zone_file.trim(),
        rec_id_json = rec_id_json,
        formatted_line = formatted_line
    );

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(
        &app,
        "network",
        format!("Updating BIND9 {} record in {} & reloading bind9...", rtype, req.domain),
        false,
    );

    let (exit_code, _) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("BIND9 named-checkzone validation or reload failed.".into());
    }
    Ok(format!("Saved {} record for {} and reloaded BIND9.", rtype, req.domain))
}

#[tauri::command]
pub async fn delete_bind_zone_record(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    zone_file: String,
    record_id: usize,
) -> Result<String, String> {
    if !is_safe_zone_path(&zone_file) {
        return Err("Invalid BIND9 zone file path.".into());
    }

    let py = format!(
        r###"
import re, subprocess
from datetime import datetime

dom = {domain:?}
zf = {zone_file:?}
rec_id = {record_id}

p = subprocess.run(["sudo", "-n", "cat", zf], capture_output=True, text=True, check=True)
lines = p.stdout.splitlines()
if 0 <= rec_id < len(lines):
    lines.pop(rec_id)

today_prefix = datetime.utcnow().strftime("%Y%m%d")
updated = []
bumped = False
for l in lines:
    if not bumped and re.search(r"\b20\d{{8}}\b", l):
        m = re.search(r"\b(20\d{{8}})\b", l)
        old_ser = int(m.group(1))
        next_ser = max(old_ser + 1, int(today_prefix + "01"))
        l = l.replace(str(old_ser), str(next_ser), 1)
        bumped = True
    updated.append(l)

body = "\n".join(updated) + "\n"
subprocess.run(["sudo", "-n", "tee", zf], input=body, stdout=subprocess.DEVNULL, text=True, check=True)
subprocess.run(["sudo", "-n", "named-checkzone", dom, zf], check=True)
subprocess.run(["sudo", "-n", "systemctl", "reload", "bind9"], check=True)
"###,
        domain = domain.trim(),
        zone_file = zone_file.trim(),
        record_id = record_id
    );

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(&app, "network", format!("Deleting record from {}...", domain), false);

    let (exit_code, _) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to delete BIND9 record or reload bind9.".into());
    }
    Ok(format!("Deleted DNS record from {} and reloaded BIND9.", domain))
}

#[tauri::command]
pub async fn add_server_netplan_cidr_block(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    iface: String,
    cidr_block: String,
    expand_subnet_hosts: bool,
) -> Result<String, String> {
    let iface = iface.trim();
    let cidr = cidr_block.trim();
    if iface.is_empty()
        || !iface
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    {
        return Err("Invalid network interface name.".into());
    }
    if !cidr.contains('/')
        || !cidr
            .chars()
            .all(|c| c.is_ascii_digit() || "./".contains(c))
    {
        return Err("Invalid IPv4 CIDR block (e.g. 74.91.31.48/29).".into());
    }

    let py = format!(
        r###"
import glob, ipaddress, subprocess

iface = {iface:?}
cidr_in = {cidr:?}
expand_all = {expand_all}

net = ipaddress.IPv4Network(cidr_in, strict=False)
prefix = net.prefixlen
if expand_all:
    if net.num_addresses > 256:
        raise RuntimeError("Refusing to expand blocks larger than /24 (256 IPs) in one step.")
    to_add = [f"{{h}}/{{prefix}}" for h in net.hosts()] if prefix < 31 else [f"{{h}}/{{prefix}}" for h in net]
else:
    to_add = [cidr_in]

yaml_files = sorted(glob.glob("/etc/netplan/*.yaml") + glob.glob("/etc/netplan/*.yml"))
if not yaml_files:
    raise RuntimeError("No Netplan YAML file found in /etc/netplan/.")
target_yaml = yaml_files[0]

raw = subprocess.run(["sudo", "-n", "cat", target_yaml], capture_output=True, text=True, check=True).stdout
lines = raw.splitlines()

existing_ips = set()
for l in lines:
    s = l.strip().lstrip("-").strip().strip('"').strip("'")
    if "/" in s:
        existing_ips.add(s.split("/")[0])

new_entries = [ip_c for ip_c in to_add if ip_c.split("/")[0] not in existing_ips]
if not new_entries:
    print("NO_NEW_IPS")
else:
    out_lines = []
    inserted = False
    for idx, l in enumerate(lines):
        out_lines.append(l)
        if not inserted and l.strip() == "addresses:":
            indent = "        "
            if idx + 1 < len(lines) and "-" in lines[idx + 1]:
                indent = lines[idx + 1].split("-")[0]
            for item in new_entries:
                out_lines.append(f"{{indent}}- {{item}}")
            inserted = True

    if not inserted:
        raise RuntimeError("Could not locate 'addresses:' block in Netplan YAML.")

    body = "\n".join(out_lines) + "\n"
    subprocess.run(["sudo", "-n", "tee", target_yaml], input=body, stdout=subprocess.DEVNULL, text=True, check=True)
    subprocess.run(["sudo", "-n", "netplan", "apply"], check=True)
    print(f"ADDED:{{len(new_entries)}}")
"###,
        iface = iface,
        cidr = cidr,
        expand_all = if expand_subnet_hosts { "True" } else { "False" }
    );

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(
        &app,
        "network",
        format!("Applying Netplan IP/CIDR block {} on {}...", cidr, iface),
        false,
    );

    let (exit_code, out) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to update Netplan YAML or run `netplan apply`.".into());
    }
    if out.contains("NO_NEW_IPS") {
        Ok("All IP addresses in that block are already configured in Netplan.".into())
    } else {
        Ok(format!("Added IP/CIDR block {} to Netplan and applied live.", cidr))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ipv6StackStatus {
    pub ipv6_enabled: bool,
    pub global_ipv6_addresses: Vec<String>,
    pub default_ipv6_gateway: String,
    pub postfix_inet_protocols: String,
}

#[tauri::command]
pub async fn get_ipv6_stack_status(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<Ipv6StackStatus, String> {
    let py = r###"
import json, subprocess

dis = subprocess.run(["cat", "/proc/sys/net/ipv6/conf/all/disable_ipv6"], capture_output=True, text=True).stdout.strip()
enabled = (dis == "0")

addrs = []
out = subprocess.run(["ip", "-6", "-o", "addr", "show", "scope", "global"], capture_output=True, text=True).stdout
for l in out.splitlines():
    parts = l.split()
    if len(parts) >= 4:
        addrs.append(f"{parts[1]}: {parts[3]}")

gw = ""
r6 = subprocess.run(["ip", "-6", "route", "show", "default"], capture_output=True, text=True).stdout.strip()
if r6:
    gw = r6.splitlines()[0]

pf = subprocess.run(["postconf", "-h", "inet_protocols"], capture_output=True, text=True).stdout.strip() or "N/A"

print(json.dumps({
    "ipv6Enabled": enabled,
    "globalIpv6Addresses": addrs,
    "defaultIpv6Gateway": gw or "None",
    "postfixInetProtocols": pf,
}))
"###;

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let raw = capture_net_stdout(&app, &host, port, &username, &key_id, &cmd).await?;
    serde_json::from_str(raw.trim())
        .map_err(|e| format!("Failed to parse IPv6 status: {e}"))
}

#[tauri::command]
pub async fn set_ipv6_stack_enabled(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    enabled: bool,
    keep_postfix_ipv4_only: bool,
) -> Result<String, String> {
    let flag = if enabled { "0" } else { "1" };
    let conf_body = format!(
        "# Managed by Server Command Center\nnet.ipv6.conf.all.disable_ipv6 = {flag}\nnet.ipv6.conf.default.disable_ipv6 = {flag}\nnet.ipv6.conf.lo.disable_ipv6 = {flag}\n",
        flag = flag
    );

    let mut cmd = format!(
        "printf '{}' | sudo -n tee /etc/sysctl.d/99-scc-ipv6.conf >/dev/null && (sudo -n sysctl -p /etc/sysctl.d/99-scc-ipv6.conf || sudo -n /usr/sbin/sysctl -p /etc/sysctl.d/99-scc-ipv6.conf)",
        conf_body.replace('\n', "\\n")
    );

    if keep_postfix_ipv4_only {
        cmd.push_str(" && (command -v postconf >/dev/null 2>&1 && sudo -n postconf -e 'inet_protocols = ipv4' && sudo -n systemctl reload postfix || true)");
    }

    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(
        &app,
        "network",
        format!("Setting kernel IPv6 stack to {}...", if enabled { "ENABLED" } else { "DISABLED" }),
        false,
    );

    let (exit_code, _) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to apply persistent IPv6 sysctl setting.".into());
    }
    Ok(if enabled {
        "IPv6 stack enabled persistently (/etc/sysctl.d/99-scc-ipv6.conf).".into()
    } else {
        "IPv6 stack disabled persistently (prevents WebRTC/mail IPv6 leaks).".into()
    })
}

#[tauri::command]
pub async fn add_server_netplan_ipv6(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    iface: String,
    ipv6_cidr: String,
) -> Result<String, String> {
    let iface = iface.trim();
    let cidr = ipv6_cidr.trim();
    if iface.is_empty()
        || !iface
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    {
        return Err("Invalid network interface name.".into());
    }
    if !cidr.contains(':')
        || !cidr.contains('/')
        || !cidr
            .chars()
            .all(|c| c.is_ascii_hexdigit() || ":/".contains(c))
    {
        return Err("Enter a valid IPv6 address with prefix, e.g. 2604:a880:4:1d0::1234/64.".into());
    }

    let py = format!(
        r###"
import glob, ipaddress, subprocess

cidr_in = {cidr:?}
net = ipaddress.IPv6Interface(cidr_in)
norm_cidr = str(net)

yaml_files = sorted(glob.glob("/etc/netplan/*.yaml") + glob.glob("/etc/netplan/*.yml"))
if not yaml_files:
    raise RuntimeError("No Netplan YAML file found in /etc/netplan/.")
target_yaml = yaml_files[0]

raw = subprocess.run(["sudo", "-n", "cat", target_yaml], capture_output=True, text=True, check=True).stdout
lines = raw.splitlines()

for l in lines:
    if norm_cidr.split("/")[0].lower() in l.lower():
        print("ALREADY_EXISTS")
        raise SystemExit(0)

out_lines = []
inserted = False
for idx, l in enumerate(lines):
    out_lines.append(l)
    if not inserted and l.strip() == "addresses:":
        indent = "        "
        if idx + 1 < len(lines) and "-" in lines[idx + 1]:
            indent = lines[idx + 1].split("-")[0]
        out_lines.append(f"{{indent}}- {{norm_cidr}}")
        inserted = True

if not inserted:
    raise RuntimeError("Could not locate 'addresses:' block in Netplan YAML.")

body = "\n".join(out_lines) + "\n"
subprocess.run(["sudo", "-n", "tee", target_yaml], input=body, stdout=subprocess.DEVNULL, text=True, check=True)
subprocess.run(["sudo", "-n", "netplan", "apply"], check=True)
print("ADDED_V6")
"###,
        cidr = cidr
    );

    let cmd = format!("echo '{}' | base64 -d | python3 -", net_b64_encode(py.as_bytes()));
    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(
        &app,
        "network",
        format!("Adding IPv6 {} to Netplan on {} without altering gateways...", cidr, iface),
        false,
    );

    let (exit_code, out) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to add IPv6 address to Netplan.".into());
    }
    if out.contains("ALREADY_EXISTS") {
        Ok("That IPv6 address is already present in Netplan.".into())
    } else {
        Ok(format!("Added IPv6 {} to Netplan and applied live.", cidr))
    }
}

#[tauri::command]
pub async fn get_server_hostname(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let cmd = "hostnamectl --static 2>/dev/null || hostname -f 2>/dev/null || hostname";
    let raw = capture_net_stdout(&app, &host, port, &username, &key_id, cmd).await?;
    Ok(raw.trim().to_string())
}

#[tauri::command]
pub async fn set_server_hostname(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    new_hostname: String,
    sync_postfix_myhostname: bool,
) -> Result<String, String> {
    let hn = new_hostname.trim().to_lowercase();
    if hn.is_empty()
        || hn.len() > 253
        || !hn
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
        || hn.starts_with('.')
        || hn.ends_with('.')
        || hn.starts_with('-')
    {
        return Err("Invalid FQDN hostname (e.g. mail.example.com).".into());
    }

    let mut cmd = format!("sudo -n hostnamectl set-hostname '{}'", hn);
    if sync_postfix_myhostname {
        cmd.push_str(&format!(
            " && (command -v postconf >/dev/null 2>&1 && sudo -n postconf -e 'myhostname = {}' && sudo -n systemctl reload postfix || true)",
            hn
        ));
    }

    let mut session = crate::ssh::open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    crate::ssh::emit_log(
        &app,
        "network",
        format!("Updating server FQDN hostname to `{}`...", hn),
        false,
    );

    let (exit_code, _) = crate::ssh::run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to set server hostname via hostnamectl.".into());
    }
    Ok(format!("Server hostname updated to `{}`.", hn))
}
