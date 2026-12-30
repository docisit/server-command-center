use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainSite {
    pub primary_domain: String,
    pub aliases: Vec<String>,
    pub owner_user: String,
    pub listen_ports: Vec<String>,
    pub has_https: bool,
    pub redirects_to_https: bool,
    pub upstream_or_root: String,
    pub config_source: String,
    pub ssl_cert_path: Option<String>,
    pub ssl_expires_at: Option<String>,
    pub ssl_days_remaining: Option<i64>,
    pub ssl_status: String, // "valid" | "expiring" | "expired" | "none"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainInventoryReport {
    pub nginx_running: bool,
    pub nginx_config_valid: bool,
    pub certbot_timer_active: bool,
    pub raw_error: Option<String>,
    pub sites: Vec<DomainSite>,
}

pub fn build_domain_probe_command() -> &'static str {
    r#"
    echo "===NGINX_STATUS==="
    if systemctl is-active --quiet nginx 2>/dev/null || pgrep -x nginx >/dev/null 2>&1; then
        echo "ACTIVE"
    else
        echo "INACTIVE"
    fi

    echo "===CERTBOT_TIMER==="
    if systemctl is-active --quiet certbot.timer 2>/dev/null; then
        echo "ACTIVE"
    else
        echo "INACTIVE"
    fi

    echo "===NGINX_DUMP==="
    DUMP_OUT=""
    if DUMP_OUT=$(nginx -T 2>/tmp/scc_nginx_err); then
        printf "%s\n" "$DUMP_OUT"
    elif DUMP_OUT=$(sudo -n nginx -T 2>/tmp/scc_nginx_err); then
        printf "%s\n" "$DUMP_OUT"
    else
        echo "ERR_DUMP_FAILED"
        cat /tmp/scc_nginx_err 2>/dev/null || true
    fi
    rm -f /tmp/scc_nginx_err

    echo "===SSL_CERTS==="
    CERT_PATHS=$(printf "%s\n" "$DUMP_OUT" | awk '/^[[:space:]]*ssl_certificate[[:space:]]+/ {gsub(/;/, "", $2); print $2}' | sort -u)
    for cert in $CERT_PATHS /etc/letsencrypt/live/*/fullchain.pem; do
        [ -e "$cert" ] || sudo -n test -e "$cert" 2>/dev/null || continue
        end_date=$(openssl x509 -enddate -noout -in "$cert" 2>/dev/null | cut -d= -f2)
        if [ -z "$end_date" ]; then
            end_date=$(sudo -n openssl x509 -enddate -noout -in "$cert" 2>/dev/null | cut -d= -f2)
        fi
        if [ -n "$end_date" ]; then
            echo "CERT|$cert|$end_date"
        fi
    done | sort -u
    echo "===END_PROBE==="
    "#
}

pub fn parse_domain_probe_output(stdout: &str) -> DomainInventoryReport {
    let nginx_running = extract_between(stdout, "===NGINX_STATUS===", "===CERTBOT_TIMER===")
        .trim()
        == "ACTIVE";
    let certbot_timer_active = extract_between(stdout, "===CERTBOT_TIMER===", "===NGINX_DUMP===")
        .trim()
        == "ACTIVE";

    let dump_section = extract_between(stdout, "===NGINX_DUMP===", "===SSL_CERTS===");
    let ssl_section = extract_between(stdout, "===SSL_CERTS===", "===END_PROBE===");

    if dump_section.contains("ERR_DUMP_FAILED") {
        return DomainInventoryReport {
            nginx_running,
            nginx_config_valid: false,
            certbot_timer_active,
            raw_error: Some(dump_section.replace("ERR_DUMP_FAILED", "").trim().to_string()),
            sites: vec![],
        };
    }

    let mut cert_expiries: HashMap<String, String> = HashMap::new();
    for line in ssl_section.lines() {
        if let Some(rest) = line.strip_prefix("CERT|") {
            let parts: Vec<&str> = rest.splitn(2, '|').collect();
            if parts.len() == 2 {
                cert_expiries.insert(parts[0].trim().to_string(), parts[1].trim().to_string());
            }
        }
    }

    let sites = parse_nginx_server_blocks(&dump_section, &cert_expiries);

    DomainInventoryReport {
        nginx_running,
        nginx_config_valid: true,
        certbot_timer_active,
        raw_error: None,
        sites,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

fn infer_owner_user(upstream_or_root: &str, source_file: &str) -> String {
    // Check paths like /home/sammy/public_html or /var/www/sammy
    for candidate in [upstream_or_root, source_file] {
        if let Some(after_home) = candidate.split("/home/").nth(1) {
            if let Some(user) = after_home.split('/').next() {
                if !user.is_empty() {
                    return user.to_string();
                }
            }
        }
    }
    "root / system".to_string()
}

fn parse_nginx_server_blocks(
    dump: &str,
    cert_expiries: &HashMap<String, String>,
) -> Vec<DomainSite> {
    let mut current_file = String::from("unknown");
    let mut in_server = false;
    let mut brace_depth: i32 = 0;
    let mut block_lines: Vec<String> = Vec::new();
    let mut results: Vec<DomainSite> = Vec::new();

    for raw_line in dump.lines() {
        let line = raw_line.trim();

        if let Some(file_path) = line.strip_prefix("# configuration file ") {
            current_file = file_path.trim_end_matches(':').to_string();
            continue;
        }

        if line.starts_with('#') || line.is_empty() {
            continue;
        }

        if !in_server && (line.starts_with("server ") || line.starts_with("server{")) && line.contains('{') {
            in_server = true;
            brace_depth = line.matches('{').count() as i32 - line.matches('}').count() as i32;
            block_lines.clear();
            block_lines.push(line.to_string());
            continue;
        }

        if in_server {
            brace_depth += line.matches('{').count() as i32;
            brace_depth -= line.matches('}').count() as i32;
            block_lines.push(line.to_string());

            if brace_depth <= 0 {
                in_server = false;
                if let Some(site) = build_site_from_block(&block_lines, &current_file, cert_expiries) {
                    results.push(site);
                }
            }
        }
    }

    merge_http_and_https_blocks(results)
}

fn build_site_from_block(
    lines: &[String],
    source_file: &str,
    cert_expiries: &HashMap<String, String>,
) -> Option<DomainSite> {
    let mut server_names: Vec<String> = Vec::new();
    let mut listen_ports: Vec<String> = Vec::new();
    let mut has_https = false;
    let mut redirects_to_https = false;
    let mut upstream_or_root = String::from("static/unconfigured");
    let mut ssl_cert_path: Option<String> = None;

    for line in lines {
        let clean = line.trim_end_matches(';').trim();

        if let Some(rest) = clean.strip_prefix("server_name ") {
            for name in rest.split_whitespace() {
                if name != "_" && !name.is_empty() {
                    server_names.push(name.to_string());
                }
            }
        } else if let Some(rest) = clean.strip_prefix("listen ") {
            listen_ports.push(rest.to_string());
            if rest.contains("443") || rest.contains("ssl") {
                has_https = true;
            }
        } else if let Some(rest) = clean.strip_prefix("ssl_certificate ") {
            ssl_cert_path = Some(rest.trim().to_string());
            has_https = true;
        } else if let Some(rest) = clean.strip_prefix("proxy_pass ") {
            upstream_or_root = format!("proxy -> {}", rest.trim());
        } else if let Some(rest) = clean.strip_prefix("root ") {
            if !upstream_or_root.starts_with("proxy ->") {
                upstream_or_root = format!("root -> {}", rest.trim());
            }
        } else if clean.starts_with("return 301 https://") || clean.starts_with("return 308 https://") {
            redirects_to_https = true;
        }
    }

    if server_names.is_empty() {
        return None;
    }

    let primary_domain = server_names[0].clone();
    let aliases = server_names[1..].to_vec();
    let owner_user = infer_owner_user(&upstream_or_root, source_file);

    let (ssl_expires_at, ssl_days_remaining, ssl_status) = match &ssl_cert_path {
        Some(path) => evaluate_cert_expiry(path, cert_expiries),
        None => (None, None, "none".to_string()),
    };

    Some(DomainSite {
        primary_domain,
        aliases,
        owner_user,
        listen_ports,
        has_https,
        redirects_to_https,
        upstream_or_root,
        config_source: source_file.to_string(),
        ssl_cert_path,
        ssl_expires_at,
        ssl_days_remaining,
        ssl_status,
    })
}

fn evaluate_cert_expiry(
    cert_path: &str,
    cert_expiries: &HashMap<String, String>,
) -> (Option<String>, Option<i64>, String) {
    if let Some(raw_date) = cert_expiries.get(cert_path) {
        let trimmed = raw_date.trim_end_matches(" GMT").trim();
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, "%b %e %H:%M:%S %Y") {
            let expiry_utc: DateTime<Utc> = DateTime::from_naive_utc_and_offset(naive, Utc);
            let days = (expiry_utc - Utc::now()).num_days();
            let status = if days < 0 {
                "expired"
            } else if days <= 21 {
                "expiring"
            } else {
                "valid"
            };
            return (
                Some(expiry_utc.format("%Y-%m-%d").to_string()),
                Some(days),
                status.to_string(),
            );
        }
        return (Some(raw_date.clone()), None, "valid".to_string());
    }
    (None, None, "valid".to_string())
}

fn merge_http_and_https_blocks(blocks: Vec<DomainSite>) -> Vec<DomainSite> {
    let mut merged: HashMap<String, DomainSite> = HashMap::new();

    for block in blocks {
        merged
            .entry(block.primary_domain.clone())
            .and_modify(|existing| {
                for port in &block.listen_ports {
                    if !existing.listen_ports.contains(port) {
                        existing.listen_ports.push(port.clone());
                    }
                }
                for alias in &block.aliases {
                    if !existing.aliases.contains(alias) {
                        existing.aliases.push(alias.clone());
                    }
                }
                if existing.owner_user == "root / system" && block.owner_user != "root / system" {
                    existing.owner_user = block.owner_user.clone();
                }
                existing.has_https |= block.has_https;
                existing.redirects_to_https |= block.redirects_to_https;
                if block.has_https {
                    existing.upstream_or_root = block.upstream_or_root.clone();
                    existing.ssl_cert_path = block.ssl_cert_path.clone();
                    existing.ssl_expires_at = block.ssl_expires_at.clone();
                    existing.ssl_days_remaining = block.ssl_days_remaining;
                    existing.ssl_status = block.ssl_status.clone();
                    existing.config_source = block.config_source.clone();
                }
            })
            .or_insert(block);
    }

    let mut list: Vec<DomainSite> = merged.into_values().collect();
    list.sort_by(|a, b| a.primary_domain.cmp(&b.primary_domain));
    list
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProvisionDomainRequest {
    pub domain: String,
    pub include_www: bool,
    pub owner_user: String,
    pub site_type: String, // "static" | "proxy" | "drupal" | "nextjs" | "django"
    pub proxy_port: Option<u16>,
    pub create_dns_zone: bool,
    pub target_ip: Option<String>,
    pub enable_ssl: bool,
    pub certbot_email: Option<String>,
    // ── Unified Create Website / Subdomain wizard extensions (all optional for backward compat) ──
    /// Bind Nginx `listen` to a specific server IP ("192.0.2.10" / "2604:...").
    /// None / empty / "*" keeps `listen 80; listen [::]:80;` (all interfaces).
    pub bind_ip: Option<String>,
    /// Explicit web root (e.g. /var/www/<fqdn>/public_html or /var/www/<parent>/subdomains/<prefix>/public_html).
    pub site_root: Option<String>,
    /// Create a dedicated Linux user for the site when true (isolated ownership mode).
    pub create_user: Option<bool>,
    /// Starter scaffold: "index-html" | "index-php" | "app-dir" | "none".
    pub starter: Option<String>,
}

pub fn build_provision_domain_command(req: &ProvisionDomainRequest) -> Result<String, String> {
    let dom = req.domain.trim().trim_end_matches('.').to_lowercase();
    if dom.is_empty()
        || !dom.contains('.')
        || !dom
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Invalid domain name. Use lowercase letters, numbers, dots, and hyphens.".into());
    }

    let owner = req.owner_user.trim();
    if owner.is_empty()
        || !owner
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid owning Linux username.".into());
    }

    let server_names = if req.include_www && !dom.starts_with("www.") {
        format!("{dom} www.{dom}")
    } else {
        dom.clone()
    };

    // Explicit web root from the unified wizard (validated), else legacy default.
    let explicit_site_root = req
        .site_root
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let web_root = match explicit_site_root {
        Some(root) => {
            if !root.starts_with('/')
                || root.contains("..")
                || !root.chars().all(|c| {
                    c.is_ascii_alphanumeric() || c == '/' || c == '.' || c == '_' || c == '-'
                })
            {
                return Err(
                    "Invalid site root path. Use an absolute path with letters, numbers, . _ - /."
                        .into(),
                );
            }
            root.trim_end_matches('/').to_string()
        }
        None => format!("/home/{owner}/public_html/{dom}"),
    };

    // Nginx `listen` directives bound to the chosen server IP (or all interfaces by default).
    let bind_ip = req.bind_ip.as_deref().map(str::trim).unwrap_or("");
    let listen_directives = if bind_ip.is_empty() || bind_ip == "*" {
        String::from("    listen 80;\n    listen [::]:80;")
    } else {
        if !bind_ip
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '.' || c == ':')
        {
            return Err("Invalid bind IP address.".into());
        }
        if bind_ip.contains(':') {
            format!("    listen [{}]:80;", bind_ip)
        } else {
            format!("    listen {}:80;", bind_ip)
        }
    };

    // Optional dedicated Linux site user (isolated ownership mode).
    let create_user_step = if req.create_user.unwrap_or(false) {
        format!(
            r#"
        if ! id -u "{owner}" >/dev/null 2>&1; then
            sudo useradd -m -s /bin/bash "{owner}"
        fi
        sudo usermod -aG www-data "{owner}" 2>/dev/null || true
            "#
        )
    } else {
        String::from("true")
    };

    // Starter scaffold for the web root.
    let starter = req.starter.as_deref().unwrap_or("index-html");
    let starter_step = match starter {
        "index-php" => format!(
            r#"
        if [ ! -f "{web_root}/index.php" ]; then
            cat <<'EOF' | sudo tee "{web_root}/index.php" >/dev/null
<?php
header('Content-Type: text/html; charset=utf-8');
echo '<!doctype html><html><head><title>{dom}</title></head><body style="font-family:sans-serif;background:#060913;color:#22d3ee;padding:3rem;">';
echo '<h1>{dom} is live</h1><p>PHP starter provisioned via Server Command Center (Owner: {owner})</p>';
echo '</body></html>';
EOF
        fi
            "#
        ),
        "app-dir" | "none" => String::from("true"),
        _ => format!(
            r#"
        if [ ! -f "{web_root}/index.html" ]; then
            cat <<EOF | sudo tee "{web_root}/index.html" >/dev/null
<!doctype html>
<html><head><title>{dom}</title></head>
<body style="font-family:sans-serif;background:#060913;color:#22d3ee;padding:3rem;">
<h1>{dom} is live</h1>
<p>Provisioned via Server Command Center (Owner: {owner})</p>
</body></html>
EOF
        fi
            "#
        ),
    };

    // Legacy /home/<owner> lockdown only applies when no explicit /var/www-style root was given.
    let legacy_home_chmod = if explicit_site_root.is_none() {
        format!("sudo chmod 750 \"/home/{owner}\"")
    } else {
        String::from("true")
    };

    // 1. Build app bootstrap & Nginx location block FIRST
    let (_effective_root, app_bootstrap, location_block) = match req.site_type.as_str() {
        "drupal" => {
            let drupal_web = format!("{web_root}/web");
            let bootstrap = format!(
                r#"
                export DEBIAN_FRONTEND=noninteractive
                sudo apt-get update -y
                sudo apt-get install -y php-fpm php-cli php-common php-mysql php-pgsql php-gd php-xml php-mbstring php-curl php-zip unzip composer
                PHP_VER=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;')
                sudo systemctl enable --now "php${{PHP_VER}}-fpm"
                if [ ! -f "{drupal_web}/index.php" ]; then
                    sudo rm -rf "{web_root}"
                    sudo -u "{owner}" composer create-project drupal/recommended-project "{web_root}" --no-interaction
                fi
                sudo mkdir -p "{drupal_web}/sites/default/files"
                sudo chown -R "{owner}:www-data" "{web_root}"
                sudo chmod -R 775 "{drupal_web}/sites/default/files"
                "#
            );
            let loc = format!(
                r#"    root {drupal_web};
    index index.php index.html;

    location / {{
        try_files $uri /index.php?$query_string;
    }}

    location ~ \.php$ {{
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:/run/php/php-fpm.sock;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        include fastcgi_params;
    }}"#
            );
            (drupal_web, bootstrap, loc)
        }
        "django" => {
            let port = req.proxy_port.unwrap_or(8000);
            if port < 1024 {
                return Err("Django Gunicorn port must be >= 1024.".into());
            }
            let slug = dom.replace('.', "_");
            let bootstrap = format!(
                r#"
                export DEBIAN_FRONTEND=noninteractive
                sudo apt-get update -y
                sudo apt-get install -y python3 python3-pip python3-venv
                sudo -u "{owner}" mkdir -p "{web_root}/static"
                if [ ! -d "{web_root}/venv" ]; then
                    sudo -u "{owner}" python3 -m venv "{web_root}/venv"
                    sudo -u "{owner}" "{web_root}/venv/bin/pip" install --upgrade pip django gunicorn
                fi
                cat <<EOF | sudo tee "/etc/systemd/system/scc-django-{slug}.service" >/dev/null
[Unit]
Description=Gunicorn daemon for {dom}
After=network.target

[Service]
User={owner}
Group=www-data
WorkingDirectory={web_root}
ExecStart={web_root}/venv/bin/gunicorn --workers 3 --bind 127.0.0.1:{port} config.wsgi:application

[Install]
WantedBy=multi-user.target
EOF
                sudo systemctl daemon-reload
                "#
            );
            let loc = format!(
                r#"    location /static/ {{
        alias {web_root}/static/;
    }}

    location / {{
        proxy_pass http://127.0.0.1:{port};
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}"#
            );
            (web_root.clone(), bootstrap, loc)
        }
        "proxy" | "nextjs" => {
            let port = req.proxy_port.unwrap_or(3000);
            if port < 1024 {
                return Err("Reverse proxy port must be >= 1024.".into());
            }
            let bootstrap = if req.site_type == "nextjs" {
                format!(
                    r#"
                    if ! command -v pm2 >/dev/null 2>&1; then
                        curl -fsSL https://nodesource.com | sudo -E bash -
                        sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
                        sudo npm install -g pm2
                    fi
                    sudo -u "{owner}" mkdir -p "{web_root}"
                    "#
                )
            } else {
                String::from("true")
            };
            let loc = format!(
                r#"    location / {{
        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}"#
            );
            (web_root.clone(), bootstrap, loc)
        }
        _ => {
            let loc = format!(
                r#"    root {web_root};
    index index.html index.htm index.php;

    location / {{
        try_files $uri $uri/ =404;
    }}"#
            );
            (web_root.clone(), String::from("true"), loc)
        }
    };

    // 2. Optional DNS Zone step
    let dns_step = if req.create_dns_zone {
        let ip = req.target_ip.as_deref().unwrap_or("").trim();
        if ip.split('.').count() != 4 || !ip.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return Err("Valid target IPv4 is required when Auto-DNS is enabled.".into());
        }
        crate::network::build_create_dns_zone_command(&dom, ip, false)?
    } else {
        String::from("echo 'DNS_SKIPPED'")
    };

    // 3. Optional Certbot SSL step
    let ssl_step = if req.enable_ssl {
        let email = req.certbot_email.as_deref().unwrap_or("").trim();
        if !email.contains('@') || email.contains('\'') || email.contains(' ') {
            return Err("Valid email address is required for Let's Encrypt SSL.".into());
        }
        let domain_flags = if req.include_www && !dom.starts_with("www.") {
            format!("-d {dom} -d www.{dom}")
        } else {
            format!("-d {dom}")
        };
        format!(
            r#"
            if ! command -v certbot >/dev/null 2>&1; then
                sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
                sudo DEBIAN_FRONTEND=noninteractive apt-get install -y certbot python3-certbot-nginx
            fi
            sudo certbot --nginx --non-interactive --agree-tos --redirect -m '{email}' {domain_flags}
            "#
        )
    } else {
        String::from("echo 'SSL_SKIPPED'")
    };

    // 4. Assemble full rollout script in order: DNS -> Webroot -> App Bootstrap -> Nginx -> SSL
    Ok(format!(
        r#"
        set -e
        echo "===STEP_0_USER==="
        {create_user_step}

        echo "===STEP_1_DNS==="
        {dns_step}

        echo "===STEP_2_WEBROOT==="
        sudo mkdir -p "{web_root}"
        {starter_step}
        sudo chown -R "{owner}:{owner}" "{web_root}"
        sudo chmod 750 "{web_root}"
        {legacy_home_chmod}

        echo "===STEP_2B_APP_BOOTSTRAP==="
        {app_bootstrap}

        echo "===STEP_3_NGINX==="
        if [ -d /etc/nginx/sites-available ]; then
            CONF_PATH="/etc/nginx/sites-available/{dom}.conf"
            LINK_CMD="sudo ln -sf /etc/nginx/sites-available/{dom}.conf /etc/nginx/sites-enabled/{dom}.conf"
            CLEAN_CMD="sudo rm -f /etc/nginx/sites-available/{dom}.conf /etc/nginx/sites-enabled/{dom}.conf"
        else
            CONF_PATH="/etc/nginx/conf.d/{dom}.conf"
            LINK_CMD="true"
            CLEAN_CMD="sudo rm -f /etc/nginx/conf.d/{dom}.conf"
        fi

        cat <<'EOF' | sudo tee "$CONF_PATH" >/dev/null
server {{
{listen_directives}
    server_name {server_names};

    # Block dotfiles (.env, .git) while allowing Let's Encrypt ACME challenges
    location ~ /\.(?!well-known) {{
        deny all;
        access_log off;
        log_not_found off;
    }}

{location_block}
}}
EOF
        eval "$LINK_CMD"

        if ! sudo nginx -t; then
            echo "ERR_NGINX_TEST_FAILED — rolling back config"
            eval "$CLEAN_CMD"
            exit 1
        fi
        sudo systemctl reload nginx

        echo "===STEP_4_SSL==="
        {ssl_step}
        echo "DOMAIN_PROVISIONED:{dom}"
        "#
    ))
}


pub fn build_delete_domain_command(
    domain: &str,
    remove_dns_zone: bool,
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

    let dns_cleanup = if remove_dns_zone {
        format!(
            r#"
            sudo rm -f "/etc/bind/zones/db.{clean_dom}"
            if [ -f /etc/bind/named.conf.local ]; then
                sudo sed -i '/zone "{clean_dom}"/,/}};/d' /etc/bind/named.conf.local
                sudo systemctl reload named 2>/dev/null || sudo systemctl reload bind9 2>/dev/null || true
            fi
            "#
        )
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        sudo rm -f "/etc/nginx/sites-enabled/{clean_dom}.conf" "/etc/nginx/sites-enabled/{clean_dom}"
        sudo rm -f "/etc/nginx/sites-available/{clean_dom}.conf" "/etc/nginx/sites-available/{clean_dom}"
        sudo rm -f "/etc/nginx/conf.d/{clean_dom}.conf"
        sudo nginx -t
        sudo systemctl reload nginx
        {dns_cleanup}
        echo "DOMAIN_REMOVED:{clean_dom}"
        "#
    ))
}
