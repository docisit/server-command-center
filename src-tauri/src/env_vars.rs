use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvVarEntry {
    pub key: String,
    pub value: String,
    pub is_secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainEnvReport {
    pub env_path: String,
    pub exists: bool,
    pub owner: String,
    pub entries: Vec<EnvVarEntry>,
}

fn validate_env_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err("Environment file path must start with `/`.".into());
    }
    if trimmed.contains('\'')
        || trimmed.contains('"')
        || trimmed.contains('`')
        || trimmed.contains('$')
        || trimmed.contains('\n')
        || trimmed.contains("..")
    {
        return Err("Invalid characters in environment file path.".into());
    }
    let filename = trimmed.rsplit('/').next().unwrap_or("");
    if !filename.starts_with(".env") {
        return Err("Safety lock: Only `.env*` files can be edited in the Environment Variable Manager.".into());
    }
    Ok(trimmed.to_string())
}

pub fn build_read_domain_env_command(env_path: &str) -> Result<String, String> {
    let clean = validate_env_path(env_path)?;
    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        if [ -f "$TARGET" ] || sudo -n test -f "$TARGET" 2>/dev/null; then
            OWNER=$(sudo -n stat -c '%U:%G' "$TARGET" 2>/dev/null || stat -c '%U:%G' "$TARGET" 2>/dev/null || echo "unknown")
            echo "ENV_EXISTS|yes|$OWNER"
            echo "===ENV_B64==="
            sudo -n base64 -w 0 "$TARGET" 2>/dev/null || base64 -w 0 "$TARGET"
            echo ""
            echo "===END_ENV_B64==="
        else
            echo "ENV_EXISTS|no|none"
        fi
        "#
    ))
}

pub fn parse_domain_env_output(stdout: &str, env_path: &str) -> Result<DomainEnvReport, String> {
    let mut exists = false;
    let mut owner = String::from("unknown");

    for line in stdout.lines() {
        if let Some(rest) = line.trim().strip_prefix("ENV_EXISTS|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                exists = p[0] == "yes";
                owner = p[1].to_string();
            }
        }
    }

    if !exists {
        return Ok(DomainEnvReport {
            env_path: env_path.to_string(),
            exists: false,
            owner,
            entries: vec![],
        });
    }

    let s_idx = stdout
        .find("===ENV_B64===")
        .map(|i| i + "===ENV_B64===".len())
        .unwrap_or(0);
    let e_idx = stdout[s_idx..]
        .find("===END_ENV_B64===")
        .map(|i| s_idx + i)
        .unwrap_or(stdout.len());
    let b64_clean: String = stdout[s_idx..e_idx]
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();

    let raw_bytes = BASE64
        .decode(&b64_clean)
        .map_err(|e| format!("Failed to decode .env file: {e}"))?;
    let text = String::from_utf8(raw_bytes)
        .map_err(|_| ".env file contains non-UTF8 characters.".to_string())?;

    let mut entries: Vec<EnvVarEntry> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cleaned = trimmed.strip_prefix("export ").unwrap_or(trimmed);
        if let Some((k, v)) = cleaned.split_once('=') {
            let key = k.trim().to_string();
            let mut val = v.trim().to_string();
            if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
                || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
            {
                val = val[1..val.len() - 1].to_string();
            }
            let upper = key.to_uppercase();
            let is_secret = upper.contains("SECRET")
                || upper.contains("PASSWORD")
                || upper.contains("PASS")
                || upper.contains("KEY")
                || upper.contains("TOKEN")
                || upper.contains("DATABASE_URL")
                || upper.contains("URI");

            if !key.is_empty() {
                entries.push(EnvVarEntry {
                    key,
                    value: val,
                    is_secret,
                });
            }
        }
    }

    Ok(DomainEnvReport {
        env_path: env_path.to_string(),
        exists: true,
        owner,
        entries,
    })
}

pub fn build_write_domain_env_command(
    env_path: &str,
    entries: &[EnvVarEntry],
    owner_user: Option<&str>,
) -> Result<String, String> {
    let clean = validate_env_path(env_path)?;

    let mut lines: Vec<String> = Vec::with_capacity(entries.len() + 1);
    lines.push("# Managed by Server Command Center".to_string());

    for item in entries {
        let key = item.key.trim();
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        {
            return Err(format!(
                "Invalid environment variable key `{key}`. Use UPPERCASE_SNAKE_CASE."
            ));
        }
        if item.value.contains('\n') || item.value.contains('\r') {
            return Err(format!("Value for `{key}` cannot contain newlines."));
        }
        let needs_quotes = item.value.contains(' ')
            || item.value.contains('#')
            || item.value.contains('$')
            || item.value.contains('&');
        if needs_quotes {
            let escaped = item.value.replace('\\', "\\\\").replace('"', "\\\"");
            lines.push(format!("{key}=\"{escaped}\""));
        } else {
            lines.push(format!("{key}={}", item.value));
        }
    }

    let rendered = format!("{}\n", lines.join("\n"));
    let encoded = BASE64.encode(rendered.as_bytes());

    let chown_step = if let Some(u) = owner_user {
        let trimmed_u = u.trim();
        if !trimmed_u.is_empty()
            && trimmed_u
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        {
            format!("sudo -n chown '{trimmed_u}:{trimmed_u}' \"$TARGET\"")
        } else {
            String::from("true")
        }
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        TARGET='{clean}'
        PARENT_DIR=$(dirname "$TARGET")
        sudo -n mkdir -p "$PARENT_DIR" /tmp/scc-file-backups
        if [ -f "$TARGET" ] || sudo -n test -f "$TARGET" 2>/dev/null; then
            STAMP=$(date +%Y%m%d_%H%M%S)
            sudo -n cp -p "$TARGET" "/tmp/scc-file-backups/$(basename "$TARGET").$STAMP.bak"
        fi
        echo '{encoded}' | base64 -d | sudo -n tee "$TARGET" >/dev/null
        sudo -n chmod 600 "$TARGET"
        {chown_step}
        echo "ENV_SAVED:$TARGET"
        "#
    ))
}
