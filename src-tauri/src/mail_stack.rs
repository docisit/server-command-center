use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailboxEntry {
    pub email: String,
    pub domain: String,
    pub maildir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailStackReport {
    pub postfix_installed: bool,
    pub postfix_running: bool,
    pub dovecot_installed: bool,
    pub dovecot_running: bool,
    pub opendkim_installed: bool,
    pub opendkim_running: bool,
    pub primary_ip: String,
    pub ptr_hostname: String,
    pub mailboxes: Vec<MailboxEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainMailDnsRecords {
    pub domain: String,
    pub mail_host: String,
    pub server_ip: String,
    pub mx_record: String,
    pub spf_record: String,
    pub dkim_selector: String,
    pub dkim_txt_record: String,
    pub dmarc_record: String,
    pub injected_into_bind9: bool,
}

/// Non-destructive probe for Postfix, Dovecot, OpenDKIM, PTR rDNS, and virtual mailboxes.
pub fn build_mail_probe_command() -> &'static str {
    r#"
    echo "===MAIL_DAEMONS==="
    for svc in postfix dovecot opendkim; do
        if command -v "$svc" >/dev/null 2>&1 || dpkg -l "$svc" 2>/dev/null | grep -q '^ii' || rpm -q "$svc" >/dev/null 2>&1; then
            if systemctl is-active --quiet "$svc" 2>/dev/null; then
                echo "SVC|$svc|yes|ACTIVE"
            else
                echo "SVC|$svc|yes|INACTIVE"
            fi
        else
            echo "SVC|$svc|no|INACTIVE"
        fi
    done

    echo "===MAIL_NET==="
    PUB_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -n 1)
    echo "IP|$PUB_IP"
    if [ -n "$PUB_IP" ]; then
        PTR=$(getent hosts "$PUB_IP" 2>/dev/null | awk '{print $2}' | head -n 1)
        echo "PTR|${PTR:-none}"
    else
        echo "PTR|none"
    fi

    echo "===MAILBOXES==="
    if [ -f /etc/postfix/vmailbox ]; then
        awk '!/^[[:space:]]*(#|$)/ {print "MBOX|" $1 "|" $2}' /etc/postfix/vmailbox 2>/dev/null || true
    fi
    echo "===END_MAIL_PROBE==="
    "#
}

pub fn parse_mail_probe_output(stdout: &str) -> MailStackReport {
    let svc_sec = extract_between(stdout, "===MAIL_DAEMONS===", "===MAIL_NET===");
    let net_sec = extract_between(stdout, "===MAIL_NET===", "===MAILBOXES===");
    let mbox_sec = extract_between(stdout, "===MAILBOXES===", "===END_MAIL_PROBE===");

    let mut postfix_installed = false;
    let mut postfix_running = false;
    let mut dovecot_installed = false;
    let mut dovecot_running = false;
    let mut opendkim_installed = false;
    let mut opendkim_running = false;

    for line in svc_sec.lines() {
        if let Some(rest) = line.trim().strip_prefix("SVC|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 3 {
                let inst = p[1] == "yes";
                let run = p[2] == "ACTIVE";
                match p[0] {
                    "postfix" => {
                        postfix_installed = inst;
                        postfix_running = run;
                    }
                    "dovecot" => {
                        dovecot_installed = inst;
                        dovecot_running = run;
                    }
                    "opendkim" => {
                        opendkim_installed = inst;
                        opendkim_running = run;
                    }
                    _ => {}
                }
            }
        }
    }

    let mut primary_ip = String::new();
    let mut ptr_hostname = String::from("none");
    for line in net_sec.lines() {
        let trimmed = line.trim();
        if let Some(ip) = trimmed.strip_prefix("IP|") {
            primary_ip = ip.trim().to_string();
        } else if let Some(ptr) = trimmed.strip_prefix("PTR|") {
            ptr_hostname = ptr.trim().to_string();
        }
    }

    let mut mailboxes: Vec<MailboxEntry> = Vec::new();
    for line in mbox_sec.lines() {
        if let Some(rest) = line.trim().strip_prefix("MBOX|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                let email = p[0].trim().to_string();
                let domain = email.split('@').nth(1).unwrap_or("").to_string();
                mailboxes.push(MailboxEntry {
                    email,
                    domain,
                    maildir: p[1].trim().to_string(),
                });
            }
        }
    }

    MailStackReport {
        postfix_installed,
        postfix_running,
        dovecot_installed,
        dovecot_running,
        opendkim_installed,
        opendkim_running,
        primary_ip,
        ptr_hostname,
        mailboxes,
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

/// Dovecot virtual passwd-file auth extension (managed by SCC).
/// `passdb` authenticates against /etc/dovecot/users; `userdb` maps every virtual
/// user to the `vmail` system user + /var/mail/vhosts/<domain>/<user> Maildir.
pub const DOVECOT_AUTH_PASSWDFILE_EXT: &str = r#"# Managed by Server Command Center — virtual passwd-file auth (/etc/dovecot/users)
passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users
}

userdb {
  driver = static
  args = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n
}
"#;

/// Idempotent shell snippet that makes Dovecot use virtual passwd-file auth:
/// - comments out `!include auth-system.conf.ext` in /etc/dovecot/conf.d/10-auth.conf
/// - ensures `!include auth-passwdfile.conf.ext` is active (dedup + append)
/// - guarantees auth-passwdfile.conf.ext exists with the virtual passdb/userdb block
/// - validates the result with `doveconf -n` (fails fast — never falls back to driver = pam)
pub fn build_dovecot_auth_fix_snippet() -> String {
    format!(
        r#"
        AUTH_CONF=/etc/dovecot/conf.d/10-auth.conf
        PASSWD_EXT=/etc/dovecot/conf.d/auth-passwdfile.conf.ext
        if [ -f "$AUTH_CONF" ]; then
            sudo sed -i -E 's|^[[:space:]]*!include[[:space:]]+auth-system\.conf\.ext|#!include auth-system.conf.ext|' "$AUTH_CONF"
        fi
        sudo sed -i -E '/^[[:space:]]*#?[[:space:]]*!include[[:space:]]+auth-passwdfile\.conf\.ext/d' "$AUTH_CONF" 2>/dev/null || true
        if [ -f "$AUTH_CONF" ]; then
            echo '!include auth-passwdfile.conf.ext' | sudo tee -a "$AUTH_CONF" >/dev/null
        fi
        cat <<'SCC_DOVECOT_EOF' | sudo tee "$PASSWD_EXT" >/dev/null
{ext}SCC_DOVECOT_EOF
        sudo chmod 644 "$PASSWD_EXT"
        sudo doveconf -n >/dev/null
        "#,
        ext = DOVECOT_AUTH_PASSWDFILE_EXT
    )
}

/// Installs & configures Postfix + Dovecot + OpenDKIM with virtual Maildir support and opens ports 25, 587, 993 in UFW.
pub fn build_install_mail_stack_command(mail_hostname: &str) -> Result<String, String> {
    let host = mail_hostname.trim().trim_end_matches('.').to_lowercase();
    if host.is_empty()
        || !host.contains('.')
        || !host
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Enter a valid mail hostname (e.g. yourdomain.com).".into());
    }

    let dovecot_auth_fix = build_dovecot_auth_fix_snippet();

    Ok(format!(
        r#"
        set -e
        export DEBIAN_FRONTEND=noninteractive
        echo "postfix postfix/mailname string {host}" | sudo debconf-set-selections
        echo "postfix postfix/main_mailer_type string 'Internet Site'" | sudo debconf-set-selections

        sudo apt-get update -y
        sudo apt-get install -y postfix postfix-pcre dovecot-core dovecot-imapd dovecot-lmtpd opendkim opendkim-tools

        # Create dedicated vmail user (UID/GID 5000) for isolated Maildirs
        if ! id -u vmail >/dev/null 2>&1; then
            sudo groupadd -g 5000 vmail
            sudo useradd -g vmail -u 5000 vmail -d /var/mail/vhosts -m -s /usr/sbin/nologin
        fi
        sudo mkdir -p /var/mail/vhosts /etc/opendkim/keys
        sudo chown -R vmail:vmail /var/mail/vhosts
        sudo chown -R opendkim:opendkim /etc/opendkim

        sudo touch /etc/postfix/vhosts /etc/postfix/vmailbox /etc/postfix/virtual /etc/dovecot/users
        sudo chmod 640 /etc/dovecot/users
        sudo chown root:dovecot /etc/dovecot/users
        sudo postmap /etc/postfix/vmailbox
        sudo postmap /etc/postfix/virtual

        # Configure Postfix virtual domains, Dovecot SASL & OpenDKIM milter
        sudo postconf -e "myhostname = {host}"
        sudo postconf -e "virtual_mailbox_domains = /etc/postfix/vhosts"
        sudo postconf -e "virtual_mailbox_base = /var/mail/vhosts"
        sudo postconf -e "virtual_mailbox_maps = hash:/etc/postfix/vmailbox"
        sudo postconf -e "virtual_alias_maps = hash:/etc/postfix/virtual"
        sudo postconf -e "virtual_minimum_uid = 100"
        sudo postconf -e "virtual_uid_maps = static:5000"
        sudo postconf -e "virtual_gid_maps = static:5000"
        sudo postconf -e "smtpd_sasl_type = dovecot"
        sudo postconf -e "smtpd_sasl_path = private/auth"
        sudo postconf -e "smtpd_sasl_auth_enable = yes"
        sudo postconf -e "smtpd_tls_security_level = may"
        sudo postconf -e "smtp_tls_security_level = may"
        sudo postconf -e "milter_protocol = 6"
        sudo postconf -e "milter_default_action = accept"
        sudo postconf -e "smtpd_milters = local:opendkim/opendkim.sock"
        sudo postconf -e "non_smtpd_milters = local:opendkim/opendkim.sock"

        # Enable Submission (587) in master.cf if commented
        sudo sed -i 's/^#submission inet/submission inet/' /etc/postfix/master.cf

        # Configure Dovecot passwd-file auth & Postfix auth socket
        cat <<'EOF' | sudo tee /etc/dovecot/conf.d/99-scc-mail.conf >/dev/null
mail_location = maildir:/var/mail/vhosts/%d/%n
auth_mechanisms = plain login
passdb {{
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users
}}
userdb {{
  driver = static
  args = uid=vmail gid=vmail home=/var/mail/vhosts/%d/%n
}}
service auth {{
  unix_listener /var/spool/postfix/private/auth {{
    mode = 0660
    user = postfix
    group = postfix
  }}
}}
EOF

        # Ensure Dovecot uses virtual passwd-file auth (never system/PAM passdb)
        {dovecot_auth_fix}

        # Configure OpenDKIM socket inside Postfix chroot
        sudo mkdir -p /var/spool/postfix/opendkim
        sudo chown opendkim:postfix /var/spool/postfix/opendkim
        sudo usermod -aG opendkim postfix || true

        cat <<'EOF' | sudo tee /etc/opendkim.conf >/dev/null
Syslog                  yes
UMask                   002
Canonicalization        relaxed/simple
Mode                    sv
SubDomains              no
AutoRestart             yes
Socket                  local:/var/spool/postfix/opendkim/opendkim.sock
PidFile                 /run/opendkim/opendkim.pid
SignatureAlgorithm      rsa-sha256
UserID                  opendkim:opendkim
KeyTable                refile:/etc/opendkim/KeyTable
SigningTable            refile:/etc/opendkim/SigningTable
ExternalIgnoreList      /etc/opendkim/TrustedHosts
InternalHosts           /etc/opendkim/TrustedHosts
EOF

        sudo touch /etc/opendkim/KeyTable /etc/opendkim/SigningTable
        printf "127.0.0.1\nlocalhost\n{host}\n" | sudo tee /etc/opendkim/TrustedHosts >/dev/null

        if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -qi "Status: active"; then
            sudo ufw allow 25/tcp
            sudo ufw allow 587/tcp
            sudo ufw allow 993/tcp
        fi

        sudo systemctl enable --now opendkim dovecot postfix
        sudo systemctl restart opendkim dovecot postfix
        echo "MAIL_STACK_INSTALLED:{host}"
        "#
    ))
}

/// Creates a new virtual mailbox (e.g. info@example.com) and hashes password via doveadm.
pub fn build_create_mailbox_command(email: &str, password: &str) -> Result<String, String> {
    let clean_email = email.trim().to_lowercase();
    let (local_part, domain) = clean_email
        .split_once('@')
        .ok_or_else(|| "Enter a valid email address (user@domain.com).".to_string())?;

    if local_part.is_empty()
        || !local_part
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '_' || c == '-')
    {
        return Err("Invalid email username before `@`.".into());
    }
    if domain.is_empty()
        || !domain.contains('.')
        || !domain
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Invalid email domain after `@`.".into());
    }
    if password.len() < 8 || password.contains('\'') || password.contains('\n') {
        return Err("Mailbox password must be at least 8 characters without single quotes or newlines.".into());
    }

    let dovecot_auth_fix = build_dovecot_auth_fix_snippet();

    Ok(format!(
        r#"
        set -e
        if ! grep -qx "{domain}" /etc/postfix/vhosts 2>/dev/null; then
            echo "{domain}" | sudo tee -a /etc/postfix/vhosts >/dev/null
        fi
        sudo mkdir -p "/var/mail/vhosts/{domain}"
        sudo chown -R vmail:vmail "/var/mail/vhosts/{domain}"

        if ! grep -q "^{clean_email}[[:space:]]" /etc/postfix/vmailbox 2>/dev/null; then
            echo "{clean_email}    {domain}/{local_part}/" | sudo tee -a /etc/postfix/vmailbox >/dev/null
        fi
        sudo postmap /etc/postfix/vmailbox

        HASH=$(doveadm pw -s SHA512-CRYPT -p '{password}')
        sudo sed -i "\|^{clean_email}:|d" /etc/dovecot/users
        echo "{clean_email}:$HASH" | sudo tee -a /etc/dovecot/users >/dev/null
        sudo chmod 640 /etc/dovecot/users
        sudo chown root:dovecot /etc/dovecot/users

        # Ensure Dovecot virtual passwd-file auth stays enabled (never system/PAM passdb)
        {dovecot_auth_fix}
        sudo systemctl reload postfix dovecot
        echo "MAILBOX_CREATED:{clean_email}"
        "#
    ))
}

/// Deletes a virtual mailbox entry from Postfix & Dovecot (optionally purging Maildir).
pub fn build_delete_mailbox_command(email: &str, purge_files: bool) -> Result<String, String> {
    let clean_email = email.trim().to_lowercase();
    let (local_part, domain) = clean_email
        .split_once('@')
        .ok_or_else(|| "Invalid email address.".to_string())?;

    if !clean_email
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '@' | '.' | '_' | '-'))
    {
        return Err("Invalid characters in email address.".into());
    }

    let rm_step = if purge_files {
        format!("sudo rm -rf '/var/mail/vhosts/{domain}/{local_part}'")
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        sudo sed -i "\|^{clean_email}[[:space:]]|d" /etc/postfix/vmailbox
        sudo postmap /etc/postfix/vmailbox
        sudo sed -i "\|^{clean_email}:|d" /etc/dovecot/users
        {rm_step}
        sudo systemctl reload postfix dovecot
        echo "MAILBOX_DELETED:{clean_email}"
        "#
    ))
}

pub fn build_restart_mail_service_command(service: &str) -> Result<String, String> {
    if !matches!(service, "postfix" | "dovecot" | "opendkim") {
        return Err("Service must be postfix, dovecot, or opendkim.".into());
    }
    Ok(format!(
        "set -e && sudo systemctl enable --now {service} && sudo systemctl restart {service} && echo 'MAIL_SVC_RESTARTED:{service}'"
    ))
}

/// Generates a 2048-bit OpenDKIM key for `domain` and optionally injects MX, SPF, DKIM & DMARC into local BIND9.
pub fn build_setup_domain_dkim_dns_command(
    domain: &str,
    server_ip: &str,
    inject_bind9: bool,
) -> Result<String, String> {
    let dom = domain.trim().trim_end_matches('.').to_lowercase();
    if dom.is_empty()
        || !dom.contains('.')
        || !dom
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
    {
        return Err("Invalid domain name.".into());
    }
    if server_ip.split('.').count() != 4
        || !server_ip.chars().all(|c| c.is_ascii_digit() || c == '.')
    {
        return Err("Invalid server IPv4 address.".into());
    }

    let bind_step = if inject_bind9 {
        format!(
            r#"
            if [ -f "/etc/bind/zones/db.{dom}" ]; then
                sudo sed -i '/[[:space:]]MX[[:space:]]/d; /v=spf1/d; /default\._domainkey/d; /_dmarc/d' "/etc/bind/zones/db.{dom}"
                cat <<EOF | sudo tee -a "/etc/bind/zones/db.{dom}" >/dev/null
@               IN  MX  10 mail.{dom}.
mail            IN  A   {server_ip}
@               IN  TXT "v=spf1 mx a ip4:{server_ip} -all"
default._domainkey IN  TXT ( "v=DKIM1; h=sha256; k=rsa; p=$DKIM_CHUNK1"
                             "$DKIM_CHUNK2" )
_dmarc          IN  TXT "v=DMARC1; p=quarantine; rua=mailto:postmaster@{dom}; pct=100"
EOF
                sudo named-checkzone "{dom}" "/etc/bind/zones/db.{dom}"
                sudo systemctl reload named 2>/dev/null || sudo systemctl reload bind9
                echo "BIND9_INJECTED|yes"
            else
                echo "BIND9_INJECTED|no"
            fi
            "#
        )
    } else {
        String::from("echo 'BIND9_INJECTED|no'")
    };

    Ok(format!(
        r#"
        set -e
        sudo mkdir -p "/etc/opendkim/keys/{dom}"
        if [ ! -f "/etc/opendkim/keys/{dom}/default.private" ]; then
            sudo opendkim-genkey -b 2048 -s default -d "{dom}" -D "/etc/opendkim/keys/{dom}"
        fi
        sudo chown -R opendkim:opendkim "/etc/opendkim/keys/{dom}"
        sudo chmod 600 "/etc/opendkim/keys/{dom}/default.private"

        if ! grep -q "default._domainkey.{dom}" /etc/opendkim/KeyTable 2>/dev/null; then
            echo "default._domainkey.{dom} {dom}:default:/etc/opendkim/keys/{dom}/default.private" | sudo tee -a /etc/opendkim/KeyTable >/dev/null
        fi
        if ! grep -q "*@{dom}" /etc/opendkim/SigningTable 2>/dev/null; then
            echo "*@{dom} default._domainkey.{dom}" | sudo tee -a /etc/opendkim/SigningTable >/dev/null
        fi
        if ! grep -qx "{dom}" /etc/opendkim/TrustedHosts 2>/dev/null; then
            echo "{dom}" | sudo tee -a /etc/opendkim/TrustedHosts >/dev/null
        fi

        sudo systemctl restart opendkim 2>/dev/null || true

        # Extract single-line base64 public key from default.txt and split into <=200-char BIND9 TXT chunks
        DKIM_PUB=$(sudo cat "/etc/opendkim/keys/{dom}/default.txt" | tr -d '\n\r\t "' | sed -E 's/.*p=([A-Za-z0-9+/=]+).*/\1/')
        DKIM_CHUNK1=$(printf '%s' "$DKIM_PUB" | cut -c1-200)
        DKIM_CHUNK2=$(printf '%s' "$DKIM_PUB" | cut -c201-)
        echo "DKIM_PUB_KEY|$DKIM_PUB"
        {bind_step}
        "#
    ))
}

pub fn parse_dkim_dns_output(
    stdout: &str,
    domain: &str,
    server_ip: &str,
) -> DomainMailDnsRecords {
    let mut dkim_pub = String::new();
    let mut injected = false;

    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(k) = trimmed.strip_prefix("DKIM_PUB_KEY|") {
            dkim_pub = k.trim().to_string();
        } else if let Some(inj) = trimmed.strip_prefix("BIND9_INJECTED|") {
            injected = inj.trim() == "yes";
        }
    }

    let dom = domain.trim().to_lowercase();
    DomainMailDnsRecords {
        domain: dom.clone(),
        mail_host: format!("mail.{dom}"),
        server_ip: server_ip.trim().to_string(),
        mx_record: format!("@  IN  MX  10  mail.{dom}."),
        spf_record: format!("@  IN  TXT  \"v=spf1 mx a ip4:{} -all\"", server_ip.trim()),
        dkim_selector: "default._domainkey".to_string(),
        dkim_txt_record: format!("default._domainkey  IN  TXT  \"v=DKIM1; h=sha256; k=rsa; p={dkim_pub}\""),
        dmarc_record: format!("_dmarc  IN  TXT  \"v=DMARC1; p=quarantine; rua=mailto:postmaster@{dom}; pct=100\""),
        injected_into_bind9: injected,
    }
}
