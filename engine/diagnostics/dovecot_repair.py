import re
from pydantic import BaseModel, Field


class DovecotAuthRepairConfig(BaseModel):
    users_file: str = "/etc/dovecot/users"
    mail_home: str = "/var/mail/vhosts/%d/%n"
    vmail_user: str = "vmail"
    vmail_group: str = "vmail"
    restart_dovecot: bool = True


def _clean_path(raw: str, default: str, allow_percent: bool = False) -> str:
    path = (raw or default).strip() or default
    pattern = r"[A-Za-z0-9._/%-]+" if allow_percent else r"[A-Za-z0-9._/-]+"
    if not path.startswith("/") or ".." in path or not re.fullmatch(pattern, path):
        raise ValueError(f"Invalid path: {path}")
    return path


def _clean_account(raw: str, label: str) -> str:
    val = (raw or "vmail").strip() or "vmail"
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", val):
        raise ValueError(f"Invalid {label} name.")
    return val


def build_dovecot_auth_repair_plan(cfg: DovecotAuthRepairConfig) -> dict:
    """
    Generates a safe Plan-Diff-Approve shell script that repairs Dovecot virtual
    passwd-file authentication (fixes "No passdbs specified in configuration
    file" — NEVER by adding driver = pam):
      1. backs up /etc/dovecot/conf.d/10-auth.conf + auth-passwdfile.conf.ext
      2. ensures the virtual users file (/etc/dovecot/users) exists
      3. writes auth-passwdfile.conf.ext with passdb passwd-file (SHA512-CRYPT)
         + userdb static (uid/gid vmail, home /var/mail/vhosts/%d/%n)
      4. patches 10-auth.conf: comments out `!include auth-system.conf.ext`
         and appends `!include auth-passwdfile.conf.ext`
      5. validates `doveconf -n` (rolls back backups on failure) and restarts dovecot
    """
    users_file = _clean_path(cfg.users_file, "/etc/dovecot/users")
    mail_home = _clean_path(cfg.mail_home, "/var/mail/vhosts/%d/%n", allow_percent=True)
    vmail_user = _clean_account(cfg.vmail_user, "vmail user")
    vmail_group = _clean_account(cfg.vmail_group, "vmail group")

    auth_conf = "/etc/dovecot/conf.d/10-auth.conf"
    passwdfile_ext = "/etc/dovecot/conf.d/auth-passwdfile.conf.ext"

    restart_step = (
        'echo "===STEP_6_RESTART==="\n'
        "sudo systemctl restart dovecot\n"
        "systemctl is-active dovecot || true"
        if cfg.restart_dovecot
        else 'echo "===STEP_6_RESTART==="\n'
        'echo "Dovecot restart skipped (config validated only)"'
    )

    script = r"""
set -e

AUTH_CONF="@@AUTH_CONF@@"
PASSWD_EXT="@@PASSWD_EXT@@"
USERS_FILE="@@USERS_FILE@@"

echo "===STEP_1_BACKUP==="
if [ -f "$AUTH_CONF" ]; then
    sudo cp -a "$AUTH_CONF" "$AUTH_CONF.scc.bak"
    echo "Backed up $AUTH_CONF -> $AUTH_CONF.scc.bak"
else
    echo "10-auth.conf missing — creating a minimal auth config"
    printf 'disable_plaintext_auth = yes\nauth_mechanisms = plain login\n' | sudo tee "$AUTH_CONF" >/dev/null
fi
if [ -f "$PASSWD_EXT" ]; then
    sudo cp -a "$PASSWD_EXT" "$PASSWD_EXT.scc.bak"
fi

echo "===STEP_2_ENSURE_USERS_FILE==="
if [ ! -f "$USERS_FILE" ]; then
    sudo touch "$USERS_FILE"
fi
sudo chmod 640 "$USERS_FILE"
sudo chown root:dovecot "$USERS_FILE" 2>/dev/null || sudo chown root:root "$USERS_FILE"

echo "===STEP_3_WRITE_PASSWDFILE_EXT==="
cat <<'SCC_DOVECOT_EOF' | sudo tee "$PASSWD_EXT" >/dev/null
# Managed by Server Command Center — virtual passwd-file auth (@@USERS_FILE@@)
passdb {
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u @@USERS_FILE@@
}

userdb {
  driver = static
  args = uid=@@VMAIL_USER@@ gid=@@VMAIL_GROUP@@ home=@@MAIL_HOME@@
}
SCC_DOVECOT_EOF
sudo chmod 644 "$PASSWD_EXT"

echo "===STEP_4_PATCH_10_AUTH_CONF==="
sudo sed -i -E 's|^[[:space:]]*!include[[:space:]]+auth-system\.conf\.ext|#!include auth-system.conf.ext|' "$AUTH_CONF"
sudo sed -i -E '/^[[:space:]]*#?[[:space:]]*!include[[:space:]]+auth-passwdfile\.conf\.ext/d' "$AUTH_CONF"
echo '!include auth-passwdfile.conf.ext' | sudo tee -a "$AUTH_CONF" >/dev/null

echo "===STEP_5_VERIFY==="
if ! DOVECONF_OUT=$(sudo doveconf -n 2>&1); then
    echo "ERR_DOVECONF_FAILED_ROLLING_BACK"
    echo "$DOVECONF_OUT"
    if [ -f "$AUTH_CONF.scc.bak" ]; then sudo cp -a "$AUTH_CONF.scc.bak" "$AUTH_CONF"; fi
    if [ -f "$PASSWD_EXT.scc.bak" ]; then sudo cp -a "$PASSWD_EXT.scc.bak" "$PASSWD_EXT"; fi
    exit 1
fi
if echo "$DOVECONF_OUT" | grep -qi "No passdbs specified"; then
    echo "ERR_NO_PASSDB_AFTER_PATCH_ROLLING_BACK"
    if [ -f "$AUTH_CONF.scc.bak" ]; then sudo cp -a "$AUTH_CONF.scc.bak" "$AUTH_CONF"; fi
    if [ -f "$PASSWD_EXT.scc.bak" ]; then sudo cp -a "$PASSWD_EXT.scc.bak" "$PASSWD_EXT"; fi
    exit 1
fi
if ! echo "$DOVECONF_OUT" | grep -q "driver = passwd-file"; then
    echo "ERR_VIRTUAL_PASSDB_MISSING_ROLLING_BACK"
    if [ -f "$AUTH_CONF.scc.bak" ]; then sudo cp -a "$AUTH_CONF.scc.bak" "$AUTH_CONF"; fi
    if [ -f "$PASSWD_EXT.scc.bak" ]; then sudo cp -a "$PASSWD_EXT.scc.bak" "$PASSWD_EXT"; fi
    exit 1
fi
if echo "$DOVECONF_OUT" | grep -q "driver = pam"; then
    echo "WARN_PAM_PASSDB_STILL_PRESENT — check other active includes in 10-auth.conf"
fi
echo "DOVECONF_OK: passwd-file passdb active for $USERS_FILE"
@@RESTART_STEP@@
echo "DOVECOT_AUTH_REPAIRED"
"""

    revert_script = r"""
set -e
AUTH_CONF="@@AUTH_CONF@@"
PASSWD_EXT="@@PASSWD_EXT@@"
if [ -f "$AUTH_CONF.scc.bak" ]; then sudo cp -a "$AUTH_CONF.scc.bak" "$AUTH_CONF"; fi
if [ -f "$PASSWD_EXT.scc.bak" ]; then sudo cp -a "$PASSWD_EXT.scc.bak" "$PASSWD_EXT"; fi
sudo doveconf -n >/dev/null
sudo systemctl restart dovecot
echo "DOVECOT_AUTH_RESTORED"
"""

    replacements = {
        "@@AUTH_CONF@@": auth_conf,
        "@@PASSWD_EXT@@": passwdfile_ext,
        "@@USERS_FILE@@": users_file,
        "@@VMAIL_USER@@": vmail_user,
        "@@VMAIL_GROUP@@": vmail_group,
        "@@MAIL_HOME@@": mail_home,
        "@@RESTART_STEP@@": restart_step.strip(),
    }
    for token, value in replacements.items():
        script = script.replace(token, value)
        revert_script = revert_script.replace(token, value)

    preview_cmds = [
        f"Back up {auth_conf} → {auth_conf}.scc.bak (and {passwdfile_ext} → .scc.bak)",
        f"Ensure virtual users file {users_file} exists (root:dovecot, mode 0640)",
        (
            f"Write {passwdfile_ext}: passdb passwd-file scheme=SHA512-CRYPT → {users_file}; "
            f"userdb static uid={vmail_user} gid={vmail_group} home={mail_home}"
        ),
        (
            f"Patch {auth_conf}: comment out `!include auth-system.conf.ext`, "
            "append `!include auth-passwdfile.conf.ext`"
        ),
        "Validate with `doveconf -n` (rolls back backups on failure or 'No passdbs specified')",
        (
            "Restart dovecot and verify active state"
            if cfg.restart_dovecot
            else "Skip Dovecot restart (config validated only)"
        ),
    ]

    return {
        "summary": (
            "Repair Dovecot virtual passwd-file auth: enable `!include auth-passwdfile.conf.ext` "
            f"(passdb → {users_file}), disable auth-system (never driver = pam), verify doveconf -n"
        ),
        "users_file": users_file,
        "mail_home": mail_home,
        "vmail_user": vmail_user,
        "vmail_group": vmail_group,
        "auth_conf": auth_conf,
        "passwdfile_conf": passwdfile_ext,
        "preview_commands": preview_cmds,
        "wrapped_execution_script": script.strip() + "\n",
        "revert_commands": [
            f"Restore {auth_conf}.scc.bak → {auth_conf}",
            f"Restore {passwdfile_ext}.scc.bak → {passwdfile_ext}",
            "Validate with doveconf -n and restart dovecot",
        ],
        "wrapped_revert_script": revert_script.strip() + "\n",
    }
