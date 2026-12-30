use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub permissions: String,
    pub owner: String,
    pub group: String,
    pub modified: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectoryListingReport {
    pub current_path: String,
    pub parent_path: String,
    pub entries: Vec<RemoteFileEntry>,
}

fn validate_remote_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err("Path must be an absolute path starting with `/`.".into());
    }
    if trimmed.contains('\'')
        || trimmed.contains('"')
        || trimmed.contains('`')
        || trimmed.contains('$')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains("..")
    {
        return Err("Path contains disallowed characters or `..` traversal.".into());
    }
    Ok(trimmed.to_string())
}

pub fn build_list_directory_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        if [ ! -d "$TARGET" ] && ! sudo -n test -d "$TARGET" 2>/dev/null; then
            echo "ERR_NOT_DIR"
            exit 1
        fi
        REAL_PATH=$(realpath "$TARGET" 2>/dev/null || echo "$TARGET")
        PARENT_PATH=$(dirname "$REAL_PATH")
        echo "CUR_PATH|$REAL_PATH"
        echo "PAR_PATH|$PARENT_PATH"
        echo "===ENTRIES==="
        sudo -n find "$REAL_PATH" -maxdepth 1 -mindepth 1 -printf '%y|%f|%p|%s|%m|%u|%g|%TY-%Tm-%Td %TH:%TM\n' 2>/dev/null \
            || find "$REAL_PATH" -maxdepth 1 -mindepth 1 -printf '%y|%f|%p|%s|%m|%u|%g|%TY-%Tm-%Td %TH:%TM\n' 2>/dev/null
        echo "===END_ENTRIES==="
        "#
    ))
}

pub fn parse_directory_listing_output(stdout: &str, fallback_path: &str) -> DirectoryListingReport {
    let mut current_path = fallback_path.to_string();
    let mut parent_path = String::from("/");
    let mut entries: Vec<RemoteFileEntry> = Vec::new();
    let mut in_entries = false;

    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(p) = trimmed.strip_prefix("CUR_PATH|") {
            current_path = p.trim().to_string();
        } else if let Some(p) = trimmed.strip_prefix("PAR_PATH|") {
            parent_path = p.trim().to_string();
        } else if trimmed == "===ENTRIES===" {
            in_entries = true;
        } else if trimmed == "===END_ENTRIES===" {
            in_entries = false;
        } else if in_entries && !trimmed.is_empty() {
            let cols: Vec<&str> = trimmed.split('|').collect();
            if cols.len() == 8 {
                entries.push(RemoteFileEntry {
                    is_dir: cols[0] == "d",
                    name: cols[1].to_string(),
                    path: cols[2].to_string(),
                    size_bytes: cols[3].parse::<u64>().unwrap_or(0),
                    permissions: cols[4].to_string(),
                    owner: cols[5].to_string(),
                    group: cols[6].to_string(),
                    modified: cols[7].chars().take(16).collect(),
                });
            }
        }
    }

    // Sort folders first, then alphabetically
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    DirectoryListingReport {
        current_path,
        parent_path,
        entries,
    }
}

pub fn build_read_file_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        SIZE=$(sudo -n stat -c '%s' "$TARGET" 2>/dev/null || stat -c '%s' "$TARGET" 2>/dev/null || echo 0)
        if [ "$SIZE" -gt 524288 ]; then
            echo "ERR_FILE_TOO_LARGE"
            exit 1
        fi
        sudo -n base64 -w 0 "$TARGET" 2>/dev/null || base64 -w 0 "$TARGET"
        "#
    ))
}

pub fn decode_file_base64(b64_output: &str) -> Result<String, String> {
    if b64_output.contains("ERR_FILE_TOO_LARGE") {
        return Err("File exceeds 512 KB editor limit. Use SSH terminal for large logs or binaries.".into());
    }
    let clean: String = b64_output.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = BASE64
        .decode(&clean)
        .map_err(|e| format!("Failed to decode file content: {e}"))?;
    String::from_utf8(bytes)
        .map_err(|_| "File appears to be binary (non-UTF8) and cannot be opened in the text editor.".into())
}

pub fn build_write_file_command(path: &str, content: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    let encoded = BASE64.encode(content.as_bytes());
    let is_nginx = clean.starts_with("/etc/nginx/");

    let nginx_guard = if is_nginx {
        r#"
        if ! sudo -n nginx -t 2>/dev/null; then
            sudo -n cp "$BAK_FILE" "$TARGET"
            echo "ERR_NGINX_SYNTAX_ROLLBACK"
            exit 1
        fi
        sudo -n systemctl reload nginx 2>/dev/null || true
        "#
    } else {
        ""
    };

    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        sudo -n mkdir -p /tmp/scc-file-backups
        STAMP=$(date +%Y%m%d_%H%M%S)
        BAK_FILE="/tmp/scc-file-backups/$(basename "$TARGET").$STAMP.bak"
        if [ -f "$TARGET" ] || sudo -n test -f "$TARGET" 2>/dev/null; then
            sudo -n cp -p "$TARGET" "$BAK_FILE"
        fi
        echo '{encoded}' | base64 -d | sudo -n tee "$TARGET" >/dev/null
        {nginx_guard}
        echo "FILE_SAVED:$TARGET"
        "#
    ))
}

pub fn build_create_dir_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    Ok(format!(
        "set -e && sudo -n mkdir -p '{clean}' && echo 'DIR_CREATED:{clean}'"
    ))
}

pub fn build_delete_path_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    // Hard safety block on critical OS root directories
    if matches!(
        clean.as_str(),
        "/" | "/etc" | "/home" | "/var" | "/usr" | "/bin" | "/sbin" | "/boot" | "/root"
    ) {
        return Err("Safety lock: Refusing to delete a protected system directory.".into());
    }
    Ok(format!(
        "set -e && sudo -n rm -rf '{clean}' && echo 'PATH_DELETED:{clean}'"
    ))
}

pub fn build_chown_path_command(path: &str, owner: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    if owner.is_empty()
        || !owner
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    {
        return Err("Invalid Linux owner username.".into());
    }
    Ok(format!(
        "set -e && sudo -n chown -R '{owner}:{owner}' '{clean}' && echo 'CHOWN_OK:{clean}:{owner}'"
    ))
}

pub fn build_upload_base64_file_command(
    dest_path: &str,
    base64_data: &str,
) -> Result<String, String> {
    let clean = validate_remote_path(dest_path)?;
    let clean_b64: String = base64_data.chars().filter(|c| !c.is_whitespace()).collect();
    if clean_b64.is_empty() {
        return Err("Uploaded file payload cannot be empty.".into());
    }
    if !clean_b64
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '/' || c == '=')
    {
        return Err("Invalid base64 payload.".into());
    }

    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        sudo -n mkdir -p "$(dirname "$TARGET")" /tmp/scc-file-backups
        if [ -f "$TARGET" ] || sudo -n test -f "$TARGET" 2>/dev/null; then
            STAMP=$(date +%Y%m%d_%H%M%S)
            sudo -n cp -p "$TARGET" "/tmp/scc-file-backups/$(basename "$TARGET").$STAMP.bak"
        fi
        printf '%s' '{clean_b64}' | base64 -d | sudo -n tee "$TARGET" >/dev/null
        echo "FILE_UPLOADED:$TARGET"
        "#
    ))
}

pub fn build_download_base64_file_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        if [ ! -f "$TARGET" ] && ! sudo -n test -f "$TARGET" 2>/dev/null; then
            echo "ERR_FILE_MISSING"
            exit 1
        fi
        SIZE=$(sudo -n stat -c '%s' "$TARGET" 2>/dev/null || stat -c '%s' "$TARGET" 2>/dev/null || echo 0)
        if [ "$SIZE" -gt 15728640 ]; then
            echo "ERR_DOWNLOAD_TOO_LARGE"
            exit 1
        fi
        sudo -n base64 -w 0 "$TARGET" 2>/dev/null || base64 -w 0 "$TARGET"
        "#
    ))
}

pub fn sanitize_download_base64(stdout: &str) -> Result<String, String> {
    if stdout.contains("ERR_FILE_MISSING") {
        return Err("Remote file does not exist.".into());
    }
    if stdout.contains("ERR_DOWNLOAD_TOO_LARGE") {
        return Err("File exceeds 15 MB direct download limit. Use scp/rsync for massive archives.".into());
    }
    let clean: String = stdout.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.is_empty() {
        return Err("Downloaded file was empty.".into());
    }
    Ok(clean)
}

// ---------------------------------------------------------------------------
// One-Click Fleet Transfer helpers (Hub-Relayed archive move between servers)
// ---------------------------------------------------------------------------

/// Hub transfer ceiling: 256 MB per archive (briefly buffered in the hub temp dir, then deleted).
pub const TRANSFER_MAX_ARCHIVE_BYTES: u64 = 268_435_456;

/// Pulls a remote archive for hub relay as one continuous base64 stream (with a 256 MB guard).
pub fn build_transfer_download_base64_command(path: &str) -> Result<String, String> {
    let clean = validate_remote_path(path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        if [ ! -f "$TARGET" ] && ! sudo -n test -f "$TARGET" 2>/dev/null; then
            echo "ERR_FILE_MISSING"
            exit 1
        fi
        SIZE=$(sudo -n stat -c '%s' "$TARGET" 2>/dev/null || stat -c '%s' "$TARGET" 2>/dev/null || echo 0)
        if [ "$SIZE" -gt {max_bytes} ]; then
            echo "ERR_TRANSFER_TOO_LARGE"
            exit 1
        fi
        sudo -n base64 -w 0 "$TARGET" 2>/dev/null || base64 -w 0 "$TARGET"
        "#,
        clean = clean,
        max_bytes = TRANSFER_MAX_ARCHIVE_BYTES
    ))
}

pub fn sanitize_transfer_download_base64(stdout: &str) -> Result<String, String> {
    if stdout.contains("ERR_FILE_MISSING") {
        return Err("Source archive does not exist on the source server.".into());
    }
    if stdout.contains("ERR_TRANSFER_TOO_LARGE") {
        return Err("Archive exceeds the 256 MB hub-relay ceiling. Use scp/rsync directly for massive archives.".into());
    }
    let clean: String = stdout.chars().filter(|c| !c.is_whitespace()).collect();
    if clean.is_empty() {
        return Err("Source archive was empty.".into());
    }
    Ok(clean)
}

pub fn decode_transfer_base64(payload: &str) -> Result<Vec<u8>, String> {
    let clean: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    BASE64
        .decode(&clean)
        .map_err(|e| format!("Failed to decode transferred archive: {e}"))
}

pub fn encode_transfer_base64(bytes: &[u8]) -> String {
    BASE64.encode(bytes)
}

/// Prepares the target server to receive a base64 stream via stdin into `<dest>.sccb64`
/// (backs up an existing destination first and ensures the parent directory exists).
pub fn build_transfer_stage_base64_command(dest_path: &str) -> Result<String, String> {
    let clean = validate_remote_path(dest_path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        sudo -n mkdir -p "$(dirname "$TARGET")" /tmp/scc-file-backups
        if [ -f "$TARGET" ] || sudo -n test -f "$TARGET" 2>/dev/null; then
            STAMP=$(date +%Y%m%d_%H%M%S)
            sudo -n cp -p "$TARGET" "/tmp/scc-file-backups/$(basename "$TARGET").$STAMP.bak"
        fi
        sudo -n tee "${{TARGET}}.sccb64" >/dev/null
        "#,
        clean = clean
    ))
}

/// Decodes the streamed `.sccb64` staging file into the final destination and cleans up.
pub fn build_transfer_finalize_base64_command(dest_path: &str) -> Result<String, String> {
    let clean = validate_remote_path(dest_path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        PART="${{TARGET}}.sccb64"
        DECODED=$(mktemp /tmp/scc_transfer_upload.XXXXXX)
        base64 -d "$PART" > "$DECODED"
        sudo -n mv "$DECODED" "$TARGET"
        sudo -n chmod 600 "$TARGET" 2>/dev/null || true
        sudo -n rm -f "$PART"
        echo "FILE_UPLOADED:$TARGET"
        "#,
        clean = clean
    ))
}
