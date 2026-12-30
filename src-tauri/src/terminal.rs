use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalExecResult {
    pub command: String,
    pub cwd: String,
    pub stdout: String,
    pub exit_code: u32,
    pub duration_ms: u128,
}

/// Wraps a user shell command so it runs inside `current_dir`, captures stdout + stderr,
/// and emits the updated working directory (`===SCC_CWD===`) at the end.
pub fn build_terminal_shell_command(
    command: &str,
    current_dir: &str,
    use_sudo: bool,
) -> Result<String, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Command cannot be empty.".into());
    }
    if trimmed.contains('\0') {
        return Err("Invalid null byte in command.".into());
    }

    let safe_dir = if current_dir.trim().is_empty() || !current_dir.starts_with('/') {
        "$HOME".to_string()
    } else if current_dir.contains('\'') || current_dir.contains('\n') {
        "$HOME".to_string()
    } else {
        format!("'{}'", current_dir.trim())
    };

    let exec_line = if use_sudo {
        format!("sudo -n {trimmed}")
    } else {
        trimmed.to_string()
    };

    Ok(format!(
        r#"
        cd {safe_dir} 2>/dev/null || cd "$HOME"
        {exec_line} 2>&1
        CMD_EXIT=$?
        printf "\n===SCC_CWD===%s===SCC_EXIT===%d\n" "$(pwd)" "$CMD_EXIT"
        "#
    ))
}

pub fn parse_terminal_shell_output(
    raw_output: &str,
    original_command: &str,
    fallback_cwd: &str,
    duration_ms: u128,
) -> TerminalExecResult {
    if let Some((body, meta)) = raw_output.rsplit_once("===SCC_CWD===") {
        let (cwd_part, exit_part) = meta.split_once("===SCC_EXIT===").unwrap_or((fallback_cwd, "0"));
        let exit_code = exit_part.trim().parse::<u32>().unwrap_or(0);
        TerminalExecResult {
            command: original_command.to_string(),
            cwd: cwd_part.trim().to_string(),
            stdout: body.trim_end_matches('\n').to_string(),
            exit_code,
            duration_ms,
        }
    } else {
        TerminalExecResult {
            command: original_command.to_string(),
            cwd: fallback_cwd.to_string(),
            stdout: raw_output.trim_end_matches('\n').to_string(),
            exit_code: 0,
            duration_ms,
        }
    }
}
