from pydantic import BaseModel, Field

class SmarthostConfig(BaseModel):
    relay_host: str = Field(..., min_length=3)   # e.g., "smtp.mailgun.org" or "amazonaws.com"
    relay_port: int = Field(587, ge=1, le=65535)
    username: str = Field(..., min_length=1)
    password: str = Field(..., min_length=1)
    test_recipient: str | None = None

def build_smarthost_plan(cfg: SmarthostConfig) -> dict:
    """
    Generates a Plan-Diff-Approve command sequence to route outbound Postfix mail
    through an external SMTP Smarthost (Mailgun, SES, SendGrid, Postmark, etc.).
    """
    host_port = f"[{cfg.relay_host.strip()}]:{cfg.relay_port}"
    safe_user = cfg.username.strip().replace("'", "'\\''")
    safe_pass = cfg.password.strip().replace("'", "'\\''")

    preview_cmds = [
        "cp /etc/postfix/main.cf /etc/postfix/main.cf.scc.bak",
        f"postconf -e 'relayhost = {host_port}'",
        "postconf -e 'smtp_sasl_auth_enable = yes'",
        "postconf -e 'smtp_sasl_security_options = noanonymous'",
        "postconf -e 'smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd'",
        "postconf -e 'smtp_tls_security_level = encrypt'",
        "postconf -e 'smtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt'",
        f"printf '%s %s:%s\\n' '{host_port}' '{safe_user}' '<REDACTED>' > /etc/postfix/sasl_passwd",
        "chmod 600 /etc/postfix/sasl_passwd && postmap /etc/postfix/sasl_passwd",
        "systemctl reload postfix",
    ]

    exec_cmds = [
        "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libsasl2-modules >/dev/null 2>&1 || true",
        "cp /etc/postfix/main.cf /etc/postfix/main.cf.scc.bak",
        f"postconf -e 'relayhost = {host_port}'",
        "postconf -e 'smtp_sasl_auth_enable = yes'",
        "postconf -e 'smtp_sasl_security_options = noanonymous'",
        "postconf -e 'smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd'",
        "postconf -e 'smtp_tls_security_level = encrypt'",
        "postconf -e 'smtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt'",
        f"printf '%s %s:%s\\n' '{host_port}' '{safe_user}' '{safe_pass}' > /etc/postfix/sasl_passwd",
        "chmod 600 /etc/postfix/sasl_passwd",
        "postmap /etc/postfix/sasl_passwd",
        "systemctl reload postfix",
    ]

    if cfg.test_recipient and cfg.test_recipient.strip():
        rcpt = cfg.test_recipient.strip().replace("'", "'\\''")
        test_cmd = f"echo 'Server Command Center SMTP Smarthost verification test.' | mail -s 'SCC Smarthost Test ({cfg.relay_host})' '{rcpt}'"
        preview_cmds.append(test_cmd)
        exec_cmds.append(test_cmd)

    revert_cmds = [
        "postconf -e 'relayhost ='",
        "postconf -e 'smtp_sasl_auth_enable = no'",
        "rm -f /etc/postfix/sasl_passwd /etc/postfix/sasl_passwd.db",
        "systemctl reload postfix",
    ]

    return {
        "summary": f"Route outbound Postfix mail via {host_port} ({cfg.username})",
        "relay_target": host_port,
        "preview_commands": preview_cmds,
        "revert_commands": revert_cmds,
        "wrapped_execution_script": " && ".join(exec_cmds),
        "wrapped_revert_script": " && ".join(revert_cmds),
    }
