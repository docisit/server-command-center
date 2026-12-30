import re
from pydantic import BaseModel, Field


class WebmailInstallConfig(BaseModel):
    domain: str = Field(..., min_length=3)
    client: str = "snappymail"  # "snappymail" | "roundcube"
    enable_ssl: bool = True
    certbot_email: str | None = None
    imap_host: str = "127.0.0.1"
    imap_port: int = Field(993, ge=1, le=65535)
    smtp_host: str = "127.0.0.1"
    smtp_port: int = Field(587, ge=1, le=65535)


def _clean_domain(raw: str) -> str:
    dom = raw.strip().rstrip(".").lower()
    if not dom or "." not in dom or not re.fullmatch(r"[a-z0-9.-]+", dom):
        raise ValueError(
            "Invalid domain name. Use lowercase letters, numbers, dots, and hyphens."
        )
    return dom


def _clean_host(raw: str) -> str:
    host = raw.strip()
    if not host or not re.fullmatch(r"[a-zA-Z0-9.:_-]+", host):
        raise ValueError("Invalid mail server host.")
    return host


def build_webmail_plan(cfg: WebmailInstallConfig) -> dict:
    """
    Generates a Plan-Diff-Approve shell script to deploy a modern webmail client
    (SnappyMail — no DB required, or Roundcube on SQLite) at
    /var/www/webmail.<domain>/public_html with Nginx + PHP-FPM, pre-configured
    IMAP (127.0.0.1:993 SSL) and SMTP (127.0.0.1:587 STARTTLS), and optional
    Let's Encrypt SSL via certbot.
    """
    dom = _clean_domain(cfg.domain)
    client = cfg.client.strip().lower()
    if client not in ("snappymail", "roundcube"):
        raise ValueError("client must be 'snappymail' or 'roundcube'.")

    imap_host = _clean_host(cfg.imap_host)
    smtp_host = _clean_host(cfg.smtp_host)

    certbot_email = (cfg.certbot_email or "").strip()
    if cfg.enable_ssl:
        if not certbot_email or "@" not in certbot_email or "'" in certbot_email or " " in certbot_email:
            raise ValueError("A valid certbot_email is required when enable_ssl is enabled.")

    webmail_domain = f"webmail.{dom}"
    web_root = f"/var/www/{webmail_domain}/public_html"
    client_label = "SnappyMail" if client == "snappymail" else "Roundcube"

    # ------------------------------------------------------------------ #
    # Client-specific install step
    # ------------------------------------------------------------------ #
    if client == "snappymail":
        snappy_step = r"""
echo "===STEP_2A_SNAPPYMAIL==="
rm -rf /tmp/scc_snappymail && mkdir -p /tmp/scc_snappymail
if curl -fsSL --retry 2 https://snappymail.eu/repository/latest.tar.gz -o /tmp/scc_snappymail/snappymail.tar.gz; then
    tar -xzf /tmp/scc_snappymail/snappymail.tar.gz -C /tmp/scc_snappymail
else
    SNAP_ZIP=$(curl -fsSL https://api.github.com/repos/the-djmaze/snappymail/releases/latest | grep -o 'https://[^"]*\.zip' | head -n 1)
    [ -n "$SNAP_ZIP" ] || { echo "ERR_SNAPPYMAIL_DOWNLOAD_FAILED"; exit 1; }
    curl -fsSL "$SNAP_ZIP" -o /tmp/scc_snappymail/snappymail.zip
    unzip -q /tmp/scc_snappymail/snappymail.zip -d /tmp/scc_snappymail
fi
SRC_DIR=$(find /tmp/scc_snappymail -maxdepth 2 -type d -name snappymail | head -n 1)
[ -z "$SRC_DIR" ] && SRC_DIR="/tmp/scc_snappymail"
find "$WEB_ROOT" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -a "$SRC_DIR/." "$WEB_ROOT/"
rm -rf "$WEB_ROOT/data" 2>/dev/null || true
mkdir -p "$WEB_ROOT/data"

echo "===STEP_2B_SNAPPYMAIL_DOMAIN_CONFIG==="
DOMAINS_DIR="$WEB_ROOT/data/_data_/_default_/domains"
mkdir -p "$DOMAINS_DIR"
cat > "$DOMAINS_DIR/@@DOMAIN@@.json" <<'EOF'
{
  "IMAP": { "host": "@@IMAP_HOST@@", "port": @@IMAP_PORT@@, "secure": "SSL", "shortLogin": false },
  "SMTP": { "host": "@@SMTP_HOST@@", "port": @@SMTP_PORT@@, "secure": "STARTTLS", "auth": true },
  "whiteList": ""
}
EOF
cp "$DOMAINS_DIR/@@DOMAIN@@.json" "$DOMAINS_DIR/default.json"
chown -R www-data:www-data "$WEB_ROOT"
chmod -R u+rwX,g+rwX "$WEB_ROOT/data"
"""
    else:
        snappy_step = r"""
echo "===STEP_2A_ROUNDCUBE==="
echo "roundcube-core roundcube/dbconfig-install boolean true" | debconf-set-selections
echo "roundcube-core roundcube/database-type select sqlite3" | debconf-set-selections
echo "roundcube-core roundcube/dbconfig-reinstall boolean false" | debconf-set-selections
apt-get install -y -qq roundcube-core roundcube-sqlite3 >/dev/null
find "$WEB_ROOT" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -a /usr/share/roundcube/. "$WEB_ROOT/"
rm -rf "$WEB_ROOT/installer"

echo "===STEP_2B_ROUNDCUBE_CONFIG==="
mkdir -p /var/lib/roundcube/temp /var/lib/roundcube/logs /var/lib/roundcube/uploads /var/log/roundcube
DES_KEY=$(openssl rand -hex 16)
cat > "$WEB_ROOT/config/config.inc.php" <<'EOF'
<?php
$config = [];
if (file_exists('/etc/roundcube/debian-db-roundcube.php')) {
    include '/etc/roundcube/debian-db-roundcube.php';
}
$config['imap_host'] = 'ssl://@@IMAP_HOST@@:@@IMAP_PORT@@';
$config['smtp_host'] = 'tls://@@SMTP_HOST@@:@@SMTP_PORT@@';
$config['smtp_user'] = '%u';
$config['smtp_pass'] = '%p';
$config['des_key'] = 'SCC_DES_KEY_PLACEHOLDER';
$config['product_name'] = 'Server Command Center Webmail';
$config['temp_dir'] = '/var/lib/roundcube/temp';
$config['log_dir'] = '/var/lib/roundcube/logs';
$config['upload_dir'] = '/var/lib/roundcube/uploads';
$config['enable_installer'] = false;
EOF
sed -i "s/SCC_DES_KEY_PLACEHOLDER/${DES_KEY}/" "$WEB_ROOT/config/config.inc.php"
chown -R www-data:www-data "$WEB_ROOT" /var/lib/roundcube /var/log/roundcube
"""

    roundcube_deny = ""
    if client == "roundcube":
        roundcube_deny = (
            "    location ~ ^/(config|temp|logs|SQL|bin)/ {\n"
            "        deny all;\n"
            "    }\n"
        )

    ssl_step = (
        r"""
echo "===STEP_4_SSL==="
if ! command -v certbot >/dev/null 2>&1; then
    apt-get update -qq
    apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
fi
certbot --nginx --non-interactive --agree-tos --redirect -m '@@CERTBOT_EMAIL@@' -d @@WEBMAIL_DOMAIN@@
"""
        if cfg.enable_ssl
        else r"""
echo "===STEP_4_SSL==="
echo "SSL_SKIPPED"
"""
    )

    script = r"""
set -e
export DEBIAN_FRONTEND=noninteractive
WEB_ROOT="@@WEB_ROOT@@"

echo "===STEP_1_PHP==="
apt-get update -qq
apt-get install -y -qq php-fpm php-curl php-xml php-mbstring php-zip php-intl php-gd php-sqlite3 curl unzip ca-certificates >/dev/null
PHP_VER=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;')
systemctl enable --now "php${PHP_VER}-fpm" >/dev/null 2>&1 || true
FPM_SOCK=$(ls /run/php/php*-fpm.sock 2>/dev/null | head -n 1)
[ -z "$FPM_SOCK" ] && FPM_SOCK="/run/php/php${PHP_VER}-fpm.sock"

echo "===STEP_2_WEBROOT==="
mkdir -p "$WEB_ROOT"
@@SNAPPY_STEP@@

echo "===STEP_3_NGINX==="
if [ -d /etc/nginx/sites-available ]; then
    CONF_PATH="/etc/nginx/sites-available/@@WEBMAIL_DOMAIN@@.conf"
    ln -sf "$CONF_PATH" "/etc/nginx/sites-enabled/@@WEBMAIL_DOMAIN@@.conf"
    CLEAN_CMD="rm -f /etc/nginx/sites-available/@@WEBMAIL_DOMAIN@@.conf /etc/nginx/sites-enabled/@@WEBMAIL_DOMAIN@@.conf"
else
    CONF_PATH="/etc/nginx/conf.d/@@WEBMAIL_DOMAIN@@.conf"
    CLEAN_CMD="rm -f /etc/nginx/conf.d/@@WEBMAIL_DOMAIN@@.conf"
fi

cat > "$CONF_PATH" <<'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name @@WEBMAIL_DOMAIN@@;

    root @@WEB_ROOT@@;
    index index.php index.html;
    client_max_body_size 32m;

    # Allow Let's Encrypt ACME challenges, block other dotfiles
    location ~ /\.(?!well-known) {
        deny all;
        access_log off;
        log_not_found off;
    }

    location ^~ /data/ {
        deny all;
    }

@@ROUNDCUBE_DENY@@
    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

    location ~ \.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:SCC_FPM_SOCK;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        include fastcgi_params;
    }
}
EOF
sed -i "s|SCC_FPM_SOCK|${FPM_SOCK}|g" "$CONF_PATH"

if ! nginx -t; then
    echo "ERR_NGINX_TEST_FAILED — rolling back webmail config"
    eval "$CLEAN_CMD"
    exit 1
fi
systemctl reload nginx

@@SSL_STEP@@
echo "WEBMAIL_DEPLOYED:@@WEBMAIL_DOMAIN@@ (client: @@CLIENT@@)"
"""

    # Pre-substitute placeholders inside the injected sub-templates first (they are
    # inserted into the main script only after the main chain has already run).
    snappy_step = (
        snappy_step.replace("@@DOMAIN@@", dom)
        .replace("@@IMAP_HOST@@", imap_host)
        .replace("@@IMAP_PORT@@", str(cfg.imap_port))
        .replace("@@SMTP_HOST@@", smtp_host)
        .replace("@@SMTP_PORT@@", str(cfg.smtp_port))
    )
    ssl_step = ssl_step.replace("@@CERTBOT_EMAIL@@", certbot_email).replace(
        "@@WEBMAIL_DOMAIN@@", webmail_domain
    )

    script = (
        script.replace("@@WEB_ROOT@@", web_root)
        .replace("@@WEBMAIL_DOMAIN@@", webmail_domain)
        .replace("@@DOMAIN@@", dom)
        .replace("@@IMAP_HOST@@", imap_host)
        .replace("@@IMAP_PORT@@", str(cfg.imap_port))
        .replace("@@SMTP_HOST@@", smtp_host)
        .replace("@@SMTP_PORT@@", str(cfg.smtp_port))
        .replace("@@SNAPPY_STEP@@", snappy_step.strip())
        .replace("@@ROUNDCUBE_DENY@@", roundcube_deny)
        .replace("@@SSL_STEP@@", ssl_step.strip())
        .replace("@@CERTBOT_EMAIL@@", certbot_email)
        .replace("@@CLIENT@@", client)
    )

    scheme = "https" if cfg.enable_ssl else "http"
    webmail_url = f"{scheme}://{webmail_domain}"

    if client == "snappymail":
        install_bullet = (
            f"Download latest SnappyMail release → {web_root} (no database required)"
        )
    else:
        install_bullet = (
            f"Install roundcube-core + roundcube-sqlite3 (SQLite DB) → {web_root}"
        )

    preview_cmds = [
        "Install PHP-FPM + extensions (php-curl, php-xml, php-mbstring, php-zip, php-intl, php-gd, php-sqlite3)",
        install_bullet,
        f"Pre-configure IMAP {imap_host}:{cfg.imap_port} (SSL) & SMTP {smtp_host}:{cfg.smtp_port} (STARTTLS)",
        f"Write Nginx vhost for {webmail_domain} bound to PHP-FPM (nginx -t guarded with rollback)",
        (
            f"Issue Let's Encrypt HTTPS certificate for {webmail_domain} (certbot --nginx --redirect)"
            if cfg.enable_ssl
            else "HTTP only — SSL issuance skipped"
        ),
    ]

    return {
        "summary": (
            f"Deploy {client_label} webmail at {webmail_url} "
            f"(IMAP {imap_host}:{cfg.imap_port} SSL / SMTP {smtp_host}:{cfg.smtp_port} STARTTLS)"
        ),
        "webmail_domain": webmail_domain,
        "webmail_url": webmail_url,
        "client": client,
        "web_root": web_root,
        "preview_commands": preview_cmds,
        "wrapped_execution_script": script.strip() + "\n",
    }

