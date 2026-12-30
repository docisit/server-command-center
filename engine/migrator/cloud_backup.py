import re
from pydantic import BaseModel, Field


REMOTE_NAME = "scc_offsite"

# S3-compatible provider presets (rclone `provider` value + endpoint format + default region).
PROVIDER_PRESETS = {
    "cloudflare": {
        "rclone_provider": "Cloudflare",
        "label": "Cloudflare R2",
        "endpoint": "https://<ACCOUNT_ID>.r2.cloudflarestorage.com",
        "region": "auto",
    },
    "backblaze": {
        "rclone_provider": "Backblaze",
        "label": "Backblaze B2",
        "endpoint": "https://s3.us-west-004.backblazeb2.com",
        "region": "us-west-004",
    },
    "aws": {
        "rclone_provider": "AWS",
        "label": "AWS S3",
        "endpoint": "https://s3.us-east-1.amazonaws.com",
        "region": "us-east-1",
    },
    "wasabi": {
        "rclone_provider": "Wasabi",
        "label": "Wasabi",
        "endpoint": "https://s3.us-east-1.wasabisys.com",
        "region": "us-east-1",
    },
    "other": {
        "rclone_provider": "Other",
        "label": "Other S3-Compatible",
        "endpoint": "",
        "region": "auto",
    },
}


class CloudBackupSetupConfig(BaseModel):
    provider: str = "cloudflare"  # cloudflare | backblaze | aws | wasabi | other
    endpoint: str = ""
    access_key_id: str = Field(..., min_length=3)
    secret_access_key: str = Field(..., min_length=1)
    region: str = ""
    bucket: str = Field(..., min_length=2)
    remote_prefix: str = ""
    retention_days: int | None = Field(None, ge=1, le=3650)
    enable_daily_cron: bool = False
    local_dir: str = "/tmp/scc_backups"


class CloudBackupSyncConfig(BaseModel):
    bucket: str = Field(..., min_length=2)
    remote_prefix: str = ""
    direction: str = "push"  # "push" | "pull"
    local_dir: str = "/tmp/scc_backups"
    mode: str = "copy"  # "copy" | "sync"


def _clean_provider(raw: str) -> str:
    key = raw.strip().lower()
    if key not in PROVIDER_PRESETS:
        raise ValueError(
            "provider must be one of: cloudflare, backblaze, aws, wasabi, other."
        )
    return key


def _clean_bucket(raw: str) -> str:
    bucket = raw.strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{2,63}", bucket):
        raise ValueError(
            "Invalid bucket name. Use 2-63 letters, numbers, dots, hyphens or underscores."
        )
    return bucket


def _clean_prefix(raw: str) -> str:
    prefix = raw.strip().strip("/")
    if not prefix:
        return ""
    if ".." in prefix or not re.fullmatch(r"[A-Za-z0-9._/-]+", prefix):
        raise ValueError(
            "Invalid remote prefix. Use letters, numbers, dots, hyphens, underscores or /."
        )
    return prefix


def _clean_local_dir(raw: str) -> str:
    local_dir = raw.strip() or "/tmp/scc_backups"
    if (
        not local_dir.startswith("/")
        or ".." in local_dir
        or not re.fullmatch(r"[A-Za-z0-9._/-]+", local_dir)
    ):
        raise ValueError("Invalid local directory. Use an absolute path like /tmp/scc_backups.")
    return local_dir.rstrip("/") or "/"


def _clean_endpoint(raw: str, provider_key: str, region: str) -> str:
    endpoint = raw.strip().rstrip("/")
    if not endpoint:
        if provider_key == "aws":
            # AWS provider works with rclone's built-in endpoint for the region.
            return f"https://s3.{region}.amazonaws.com"
        preset = PROVIDER_PRESETS[provider_key]["endpoint"]
        if provider_key == "other" or not preset:
            raise ValueError("endpoint is required for this provider (e.g. https://s3.example.com).")
        return preset
    if not endpoint.startswith(("http://", "https://")) or not re.fullmatch(
        r"https?://[A-Za-z0-9._:/-]+", endpoint
    ):
        raise ValueError("Invalid endpoint URL. Use https://<host> (e.g. https://<ACCOUNT_ID>.r2.cloudflarestorage.com).")
    return endpoint


def _clean_credentials(access_key_id: str, secret_access_key: str) -> tuple[str, str]:
    access = access_key_id.strip()
    secret = secret_access_key.strip()
    if not re.fullmatch(r"[A-Za-z0-9+/=_.-]{3,128}", access):
        raise ValueError("Invalid access_key_id (letters, numbers, + / = _ . - only).")
    if len(secret) < 8 or any(c in secret for c in "\r\n"):
        raise ValueError("Invalid secret_access_key (min 8 chars, single line).")
    return access, secret


def build_rclone_setup_plan(cfg: CloudBackupSetupConfig) -> dict:
    """
    Generates a Plan-Diff-Approve shell script that installs rclone (if missing),
    writes a masked-config S3-compatible remote [scc_offsite] (Cloudflare R2,
    Backblaze B2, AWS S3, Wasabi, or custom), verifies connectivity with
    `rclone lsd scc_offsite:<bucket>`, optionally applies a retention cleanup,
    and optionally installs a daily 03:00 cron job syncing the local backup dir
    to scc_offsite:<bucket>/<prefix>.
    """
    provider_key = _clean_provider(cfg.provider)
    preset = PROVIDER_PRESETS[provider_key]
    rclone_provider = preset["rclone_provider"]
    label = preset["label"]

    bucket = _clean_bucket(cfg.bucket)
    prefix = _clean_prefix(cfg.remote_prefix)
    local_dir = _clean_local_dir(cfg.local_dir)
    region = (cfg.region or preset["region"] or "auto").strip().lower()
    if not re.fullmatch(r"[a-z0-9-]+", region):
        raise ValueError("Invalid region (e.g. auto, us-east-1, us-west-004).")
    endpoint = _clean_endpoint(cfg.endpoint, provider_key, region)
    access_key_id, secret_access_key = _clean_credentials(
        cfg.access_key_id, cfg.secret_access_key
    )
    retention_days = cfg.retention_days

    remote_target = f"{REMOTE_NAME}:{bucket}" + (f"/{prefix}" if prefix else "")
    bucket_target = f"{REMOTE_NAME}:{bucket}"

    if prefix:
        mkdir_step = (
            f'"$RCLONE_BIN" mkdir "{remote_target}"\n'
            f'echo "Remote folder ready: {remote_target}"'
        )
    else:
        mkdir_step = f'echo "Using bucket root: {bucket_target}"'

    if retention_days:
        retention_step = (
            'echo "===STEP_4_RETENTION==="\n'
            f'"$RCLONE_BIN" delete --min-age {retention_days}d "{remote_target}" || true\n'
            f'echo "Retention applied: removed off-site archives older than {retention_days} days"'
        )
        retention_cron_suffix = (
            f" && $RCLONE_BIN delete --min-age {retention_days}d {remote_target}"
        )
    else:
        retention_step = 'echo "===STEP_4_RETENTION==="\necho "Retention cleanup skipped"'
        retention_cron_suffix = ""

    if cfg.enable_daily_cron:
        cron_step = (
            'echo "===STEP_5_CRON==="\n'
            f'CRON_CMD="0 3 * * * $RCLONE_BIN copy {local_dir} {remote_target} '
            '--log-file /tmp/scc_rclone_sync.log --log-level INFO'
            f'{retention_cron_suffix} # SCC-RCLONE-SYNC"\n'
            "(crontab -l 2>/dev/null | grep -v 'SCC-RCLONE-SYNC' || true; echo \"$CRON_CMD\") | crontab -\n"
            'echo "Installed daily cron (03:00): $CRON_CMD"'
        )
    else:
        cron_step = (
            'echo "===STEP_5_CRON==="\n'
            'echo "Daily cron skipped (manual sync only)"'
        )

    endpoint_line = f"endpoint = {endpoint}\n"

    script = r"""
set -e
export DEBIAN_FRONTEND=noninteractive

echo "===STEP_1_RCLONE==="
if ! command -v rclone >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1; then
        curl -fsSL https://rclone.org/install.sh | bash >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq rclone >/dev/null; }
    else
        curl -fsSL https://rclone.org/install.sh | bash >/dev/null
    fi
fi
command -v rclone >/dev/null 2>&1 || { echo "ERR_RCLONE_INSTALL_FAILED"; exit 1; }
RCLONE_BIN=$(command -v rclone)
"$RCLONE_BIN" version | head -n 1

echo "===STEP_2_REMOTE_CONFIG==="
RCLONE_CONF="$HOME/.config/rclone/rclone.conf"
mkdir -p "$(dirname "$RCLONE_CONF")"
touch "$RCLONE_CONF"
chmod 600 "$RCLONE_CONF"
awk 'BEGIN{skip=0} /^\[/{skip=($0=="[scc_offsite]")} !skip{print}' "$RCLONE_CONF" > "$RCLONE_CONF.tmp"
mv "$RCLONE_CONF.tmp" "$RCLONE_CONF"
cat >> "$RCLONE_CONF" <<'EOF'
[scc_offsite]
type = s3
provider = @@RCLONE_PROVIDER@@
env_auth = false
access_key_id = @@ACCESS_KEY_ID@@
secret_access_key = @@SECRET_ACCESS_KEY@@
region = @@REGION@@
@@ENDPOINT_LINE@@acl = private
EOF
chmod 600 "$RCLONE_CONF"
echo "Wrote remote [scc_offsite] (provider: @@RCLONE_PROVIDER@@, region: @@REGION@@)"

echo "===STEP_3_VERIFY==="
"$RCLONE_BIN" lsd "@@BUCKET_TARGET@@" >/dev/null
echo "RCLONE_REMOTE_OK"
@@MKDIR_STEP@@

@@RETENTION_STEP@@
@@CRON_STEP@@
echo "CLOUD_BACKUP_CONFIGURED:@@BUCKET@@/@@PREFIX@@"
"""

    revert_script = r"""
set -e
RCLONE_CONF="$HOME/.config/rclone/rclone.conf"
if [ -f "$RCLONE_CONF" ]; then
    awk 'BEGIN{skip=0} /^\[/{skip=($0=="[scc_offsite]")} !skip{print}' "$RCLONE_CONF" > "$RCLONE_CONF.tmp"
    mv "$RCLONE_CONF.tmp" "$RCLONE_CONF"
fi
crontab -l 2>/dev/null | grep -v 'SCC-RCLONE-SYNC' | crontab - || true
echo "RCLONE_REMOTE_REMOVED:scc_offsite"
"""

    script = (
        script.replace("@@RCLONE_PROVIDER@@", rclone_provider)
        .replace("@@ACCESS_KEY_ID@@", access_key_id)
        .replace("@@SECRET_ACCESS_KEY@@", secret_access_key)
        .replace("@@REGION@@", region)
        .replace("@@ENDPOINT_LINE@@", endpoint_line)
        .replace("@@BUCKET_TARGET@@", bucket_target)
        .replace("@@BUCKET@@", bucket)
        .replace("@@PREFIX@@", prefix)
        .replace("@@MKDIR_STEP@@", mkdir_step)
        .replace("@@RETENTION_STEP@@", retention_step)
        .replace("@@CRON_STEP@@", cron_step)
    )

    endpoint_display = endpoint if endpoint else "(AWS default endpoint)"
    prefix_suffix = f"/{prefix}" if prefix else ""

    preview_cmds = [
        "Install rclone if missing (curl -fsSL https://rclone.org/install.sh | bash; apt fallback)",
        (
            f"Write S3 remote [scc_offsite]: provider {rclone_provider} ({label}), "
            f"endpoint {endpoint_display}, region {region}, access_key_id {access_key_id}, "
            f"secret_access_key <REDACTED>"
        ),
        f"Verify connectivity: rclone lsd {bucket_target}",
        (
            f"Create remote folder {remote_target}"
            if prefix
            else f"Use bucket root {bucket_target}"
        ),
        (
            f"Apply retention: delete off-site archives older than {retention_days} days"
            if retention_days
            else "Retention cleanup skipped"
        ),
        (
            f"Install daily cron (0 3 * * *): rclone copy {local_dir} → {remote_target}"
            + (f" + retention delete >{retention_days}d" if retention_days else "")
            if cfg.enable_daily_cron
            else "Automated daily cron skipped (manual sync only)"
        ),
    ]

    cron_label = " + daily 03:00 cron" if cfg.enable_daily_cron else ""
    return {
        "summary": (
            f"Configure rclone remote [scc_offsite] → {label} {bucket_target}{prefix_suffix} "
            f"({region}){cron_label}"
        ),
        "remote_name": REMOTE_NAME,
        "remote_target": remote_target,
        "provider": provider_key,
        "provider_label": label,
        "rclone_provider": rclone_provider,
        "endpoint": endpoint,
        "region": region,
        "bucket": bucket,
        "remote_prefix": prefix,
        "retention_days": retention_days,
        "daily_cron": cfg.enable_daily_cron,
        "local_dir": local_dir,
        "preview_commands": preview_cmds,
        "wrapped_execution_script": script.strip() + "\n",
        "revert_commands": [
            "Remove [scc_offsite] section from ~/.config/rclone/rclone.conf",
            "Remove SCC-RCLONE-SYNC cron entry (if present)",
        ],
        "wrapped_revert_script": revert_script.strip() + "\n",
    }


def build_rclone_sync_plan(cfg: CloudBackupSyncConfig) -> dict:
    """
    Generates a one-click rclone copy/sync plan to push local archives
    (/tmp/scc_backups) off-site to scc_offsite:<bucket>/<prefix>, or pull
    off-site archives back down to the server for restoration/migration.
    """
    bucket = _clean_bucket(cfg.bucket)
    prefix = _clean_prefix(cfg.remote_prefix)
    local_dir = _clean_local_dir(cfg.local_dir)
    direction = cfg.direction.strip().lower()
    if direction not in ("push", "pull"):
        raise ValueError("direction must be 'push' or 'pull'.")
    mode = cfg.mode.strip().lower()
    if mode not in ("copy", "sync"):
        raise ValueError("mode must be 'copy' or 'sync'.")

    remote_target = f"{REMOTE_NAME}:{bucket}" + (f"/{prefix}" if prefix else "")
    prefix_suffix = f"/{prefix}" if prefix else ""

    if direction == "push":
        effective_mode = mode
        script = f"""
set -e
LOCAL_DIR="{local_dir}"
REMOTE="{remote_target}"

if ! command -v rclone >/dev/null 2>&1; then
    echo "ERR_RCLONE_NOT_INSTALLED — run the Cloud Backup Setup plan first"
    exit 1
fi
RCLONE_BIN=$(command -v rclone)
mkdir -p "$LOCAL_DIR"
echo "Pushing $LOCAL_DIR → $REMOTE (rclone {effective_mode})..."
"$RCLONE_BIN" {effective_mode} "$LOCAL_DIR" "$REMOTE" --fast-list --transfers 4 --checkers 8 --log-level INFO --stats-one-line
echo "--- Remote archive listing (latest 20) ---"
"$RCLONE_BIN" lsl "$REMOTE" --max-depth 1 | tail -n 20 || true
echo "CLOUD_SYNC_PUSHED:{bucket}{prefix_suffix}"
"""
        preview = [
            "Guard: fail fast if rclone is not installed",
            f"rclone {effective_mode} {local_dir} {remote_target} --fast-list --transfers 4 --checkers 8",
            f"List remote archives: rclone lsl {remote_target} | tail -n 20",
        ]
        summary = f"Push {local_dir} → {remote_target} (rclone {effective_mode})"
        result_mode = effective_mode
    else:
        script = f"""
set -e
LOCAL_DIR="{local_dir}"
REMOTE="{remote_target}"

if ! command -v rclone >/dev/null 2>&1; then
    echo "ERR_RCLONE_NOT_INSTALLED — run the Cloud Backup Setup plan first"
    exit 1
fi
RCLONE_BIN=$(command -v rclone)
mkdir -p "$LOCAL_DIR"
echo "Pulling $REMOTE → $LOCAL_DIR (rclone copy)..."
"$RCLONE_BIN" copy "$REMOTE" "$LOCAL_DIR" --fast-list --transfers 4 --checkers 8 --log-level INFO --stats-one-line
echo "--- Local backup directory (latest 25) ---"
ls -lh "$LOCAL_DIR" | tail -n 25 || true
echo "CLOUD_SYNC_PULLED:{bucket}{prefix_suffix}"
"""
        preview = [
            "Guard: fail fast if rclone is not installed",
            f"rclone copy {remote_target} {local_dir} --fast-list --transfers 4 --checkers 8",
            f"Inspect restored archives: ls -lh {local_dir}",
        ]
        summary = f"Pull {remote_target} → {local_dir} (rclone copy — restore archives for migration/import)"
        result_mode = "copy"

    return {
        "summary": summary,
        "direction": direction,
        "bucket": bucket,
        "remote_prefix": prefix,
        "remote_target": remote_target,
        "local_dir": local_dir,
        "mode": result_mode,
        "preview_commands": preview,
        "wrapped_execution_script": script.strip() + "\n",
    }

