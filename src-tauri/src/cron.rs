use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CronJobItem {
    pub id: usize,
    pub owner: String, // "root" | "user"
    pub schedule: String,
    pub command: String,
    pub raw_line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupArchiveItem {
    pub filename: String,
    pub full_path: String,
    pub size_human: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CronBackupReport {
    pub cron_jobs: Vec<CronJobItem>,
    pub backups: Vec<BackupArchiveItem>,
}

/// Probes root & current-user crontabs plus existing archives in /var/backups/scc.
pub fn build_cron_backup_probe_command() -> &'static str {
    r#"
    echo "===USER_CRON==="
    crontab -l 2>/dev/null || true

    echo "===ROOT_CRON==="
    sudo -n crontab -l 2>/dev/null || true

    echo "===SCC_BACKUPS==="
    if [ -d /var/backups/scc ] || sudo -n test -d /var/backups/scc 2>/dev/null; then
        sudo -n find /var/backups/scc -maxdepth 1 -type f -printf '%f|%p|%s|%TY-%Tm-%Td %TH:%TM\n' 2>/dev/null | sort -r || true
    fi
    echo "===END_CRON_PROBE==="
    "#
}

pub fn parse_cron_backup_output(stdout: &str) -> CronBackupReport {
    let user_sec = extract_between(stdout, "===USER_CRON===", "===ROOT_CRON===");
    let root_sec = extract_between(stdout, "===ROOT_CRON===", "===SCC_BACKUPS===");
    let bak_sec = extract_between(stdout, "===SCC_BACKUPS===", "===END_CRON_PROBE===");

    let mut cron_jobs: Vec<CronJobItem> = Vec::new();
    let mut next_id = 1;

    for (owner, section) in [("user", user_sec), ("root", root_sec)] {
        for line in section.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty()
                || trimmed.starts_with('#')
                || trimmed.starts_with("MAILTO=")
                || trimmed.starts_with("PATH=")
                || trimmed.starts_with("SHELL=")
            {
                continue;
            }
            if trimmed.starts_with('@') {
                if let Some((sched, cmd)) = trimmed.split_once(char::is_whitespace) {
                    cron_jobs.push(CronJobItem {
                        id: next_id,
                        owner: owner.to_string(),
                        schedule: sched.trim().to_string(),
                        command: cmd.trim().to_string(),
                        raw_line: trimmed.to_string(),
                    });
                    next_id += 1;
                }
            } else {
                let parts: Vec<&str> = trimmed.splitn(6, char::is_whitespace).collect();
                if parts.len() == 6 {
                    let schedule = parts[0..5].join(" ");
                    let command = parts[5].trim().to_string();
                    cron_jobs.push(CronJobItem {
                        id: next_id,
                        owner: owner.to_string(),
                        schedule,
                        command,
                        raw_line: trimmed.to_string(),
                    });
                    next_id += 1;
                }
            }
        }
    }

    let mut backups: Vec<BackupArchiveItem> = Vec::new();
    for line in bak_sec.lines() {
        let p: Vec<&str> = line.trim().split('|').collect();
        if p.len() == 4 {
            let bytes = p[2].trim().parse::<u64>().unwrap_or(0);
            let size_human = if bytes < 1024 * 1024 {
                format!("{:.1} KB", bytes as f64 / 1024.0)
            } else {
                format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
            };
            backups.push(BackupArchiveItem {
                filename: p[0].trim().to_string(),
                full_path: p[1].trim().to_string(),
                size_human,
                created_at: p[3].trim().chars().take(16).collect(),
            });
        }
    }

    CronBackupReport { cron_jobs, backups }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

/// Adds a cron job safely to either `root` or `user` crontab without duplicates.
pub fn build_add_cron_job_command(
    owner: &str,
    schedule: &str,
    command: &str,
) -> Result<String, String> {
    let sched = schedule.trim();
    let cmd = command.trim();
    if sched.is_empty() || cmd.is_empty() || sched.contains('\n') || cmd.contains('\n') {
        return Err("Schedule and command cannot be empty or multiline.".into());
    }
    if sched.contains('\'') || cmd.contains('\'') {
        return Err("Avoid single quotes `'` inside cron schedule or command.".into());
    }
    if !sched.starts_with('@') && sched.split_whitespace().count() != 5 {
        return Err("Cron schedule must have 5 fields (e.g. `0 2 * * *`) or start with `@`.".into());
    }

    let entry = format!("{sched} {cmd}");
    if owner == "root" {
        Ok(format!(
            r#"
            set -e
            (sudo -n crontab -l 2>/dev/null | grep -Fv '{entry}'; echo '{entry}') | sudo -n crontab -
            echo "CRON_ADDED_ROOT"
            "#
        ))
    } else {
        Ok(format!(
            r#"
            set -e
            (crontab -l 2>/dev/null | grep -Fv '{entry}'; echo '{entry}') | crontab -
            echo "CRON_ADDED_USER"
            "#
        ))
    }
}

/// Removes an exact cron line from `root` or `user` crontab.
pub fn build_delete_cron_job_command(owner: &str, raw_line: &str) -> Result<String, String> {
    let clean = raw_line.trim();
    if clean.is_empty() || clean.contains('\'') || clean.contains('\n') {
        return Err("Invalid cron line to remove.".into());
    }
    if owner == "root" {
        Ok(format!(
            r#"
            set -e
            (sudo -n crontab -l 2>/dev/null | grep -Fv '{clean}' || true) | sudo -n crontab -
            echo "CRON_REMOVED_ROOT"
            "#
        ))
    } else {
        Ok(format!(
            r#"
            set -e
            (crontab -l 2>/dev/null | grep -Fv '{clean}' || true) | crontab -
            echo "CRON_REMOVED_USER"
            "#
        ))
    }
}

/// Generates a reusable Ubuntu backup script under /usr/local/sbin/scc-backup-<label>.sh,
/// optionally schedules it in root's crontab, and optionally runs it immediately.
pub fn build_site_db_backup_command(
    label: &str,
    source_dir: &str,
    db_engine: &str, // "none" | "postgresql" | "mariadb"
    db_name: &str,
    retention_days: u32,
    cron_schedule: Option<&str>,
    run_now: bool,
) -> Result<String, String> {
    let clean_label: String = label
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' })
        .collect();
    if clean_label.is_empty() {
        return Err("Backup label cannot be empty.".into());
    }

    let dir = source_dir.trim();
    if !dir.is_empty()
        && (!dir.starts_with('/') || dir.contains('\'') || dir.contains("..") || dir.contains('$'))
    {
        return Err("Source directory must be a valid absolute path.".into());
    }

    let db_dump_snippet = match db_engine {
        "postgresql" => {
            if db_name.is_empty()
                || !db_name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                return Err("Invalid PostgreSQL database name.".into());
            }
            format!(
                r#"sudo -u postgres pg_dump "{db_name}" | gzip > "$WORK_DIR/{db_name}.sql.gz""#
            )
        }
        "mariadb" => {
            if db_name.is_empty()
                || !db_name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                return Err("Invalid MariaDB database name.".into());
            }
            format!(
                r#"mysqldump --single-transaction "{db_name}" | gzip > "$WORK_DIR/{db_name}.sql.gz""#
            )
        }
        _ => String::from("true"),
    };

    let files_tar_snippet = if !dir.is_empty() {
        format!(r#"tar -czf "$WORK_DIR/site_files.tar.gz" -C "$(dirname "{dir}")" "$(basename "{dir}")""#)
    } else {
        String::from("true")
    };

    let script_path = format!("/usr/local/sbin/scc-backup-{clean_label}.sh");

    let schedule_step = if let Some(sched) = cron_schedule {
        let s = sched.trim();
        if !s.is_empty() {
            let line = format!("{s} {script_path} >/var/log/scc-backup-{clean_label}.log 2>&1");
            format!(
                r#"(sudo -n crontab -l 2>/dev/null | grep -Fv '{script_path}'; echo '{line}') | sudo -n crontab -"#
            )
        } else {
            String::from("true")
        }
    } else {
        String::from("true")
    };

    let exec_now_step = if run_now {
        format!("sudo -n {script_path}")
    } else {
        String::from("true")
    };

    Ok(format!(
        r#"
        set -e
        sudo -n mkdir -p /var/backups/scc /usr/local/sbin
        cat <<'EOF' | sudo -n tee "{script_path}" >/dev/null
#!/usr/bin/env bash
set -euo pipefail
STAMP=$(date +%Y%m%d_%H%M%S)
WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

{files_tar_snippet}
{db_dump_snippet}

ARCHIVE="/var/backups/scc/{clean_label}_${{STAMP}}.tar.gz"
tar -czf "$ARCHIVE" -C "$WORK_DIR" .
chmod 600 "$ARCHIVE"
find /var/backups/scc -name "{clean_label}_*.tar.gz" -type f -mtime +{retention_days} -delete || true
echo "BACKUP_DONE:$ARCHIVE"
EOF
        sudo -n chmod 750 "{script_path}"
        {schedule_step}
        {exec_now_step}
        echo "BACKUP_JOB_READY:{script_path}"
        "#
    ))
}
