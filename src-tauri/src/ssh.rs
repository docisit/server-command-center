use crate::vault::load_private_key_from_vault;
use russh::client::{self, Config, Handle, Handler};
use russh::keys::{decode_secret_key, PrivateKeyWithHashAlg, PublicKey};
use russh::ChannelMsg;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use crate::domains::{build_domain_probe_command, parse_domain_probe_output, build_provision_domain_command, build_delete_domain_command, ProvisionDomainRequest, DomainInventoryReport, DomainSite};
use crate::audit::{build_security_audit_command, parse_security_audit_output, ServerAuditReport};
use crate::users::{
    build_create_site_user_command, build_toggle_user_sudo_command,
    build_update_user_password_command, build_user_probe_command, parse_user_probe_output,
    build_delete_site_user_command, UserInventoryReport,
};
use crate::databases::{
    build_create_db_and_user_command, build_database_probe_command,
    build_install_db_engine_command, build_update_db_user_password_command,
    parse_database_probe_output, build_delete_database_command, DatabaseInventoryReport,
};
use crate::network::{
    build_add_netplan_ip_command, build_assign_domain_ip_command, build_create_dns_zone_command,
    build_network_dns_probe_command, build_remove_netplan_ip_command, build_server_ip_probe_command,
    parse_network_dns_output, parse_server_ip_list, NetworkDnsReport, ServerIpList,
};
use crate::firewall::{build_fail2ban_action_command, build_firewall_probe_command, build_ufw_add_rule_command, build_ufw_delete_rule_command, parse_firewall_probe_output, FirewallSecurityReport};
use crate::files::{
    build_chown_path_command, build_create_dir_command, build_delete_path_command,
    build_download_base64_file_command, build_list_directory_command, build_read_file_command,
    build_transfer_download_base64_command, build_transfer_finalize_base64_command,
    build_transfer_stage_base64_command, build_upload_base64_file_command, build_write_file_command,
    decode_file_base64, decode_transfer_base64, encode_transfer_base64,
    parse_directory_listing_output, sanitize_download_base64, sanitize_transfer_download_base64,
    DirectoryListingReport,
};
use crate::terminal::{build_terminal_shell_command, parse_terminal_shell_output, TerminalExecResult};
#[derive(Serialize, Clone)]
pub struct ProvisionLog {
    pub step: String,
    pub line: String,
    pub is_error: bool,
}
use crate::pm2::{
    build_install_pm2_command, build_pm2_action_command, build_pm2_probe_command,
    parse_pm2_probe_output, Pm2InventoryReport,
};
use crate::env_vars::{
    build_read_domain_env_command, build_write_domain_env_command, parse_domain_env_output,
    DomainEnvReport, EnvVarEntry,
};
use crate::docker_ops::{
    build_docker_container_action_command, build_docker_probe_command,
    build_install_docker_command, parse_docker_probe_output, DockerInventoryReport,
};
use crate::swarm::{
    build_init_swarm_command, build_join_swarm_command, build_leave_swarm_command,
    build_swarm_probe_command, parse_swarm_probe_output, SwarmClusterReport,
};
use crate::mail_stack::{
    build_create_mailbox_command, build_delete_mailbox_command, build_install_mail_stack_command,
    build_mail_probe_command, build_setup_domain_dkim_dns_command, parse_dkim_dns_output,
    parse_mail_probe_output, build_restart_mail_service_command, DomainMailDnsRecords, MailStackReport,
};

use crate::cron::{
    build_add_cron_job_command, build_cron_backup_probe_command, build_delete_cron_job_command,
    build_site_db_backup_command, parse_cron_backup_output, CronBackupReport,
};

use crate::ubuntu_stack::{
    build_install_dev_package_command, build_ubuntu_health_probe_command,
    build_ubuntu_upgrade_command, parse_ubuntu_health_output, build_provision_scc_sudoers_command, UbuntuHealthReport,
};

 
pub(crate) fn emit_log(app: &AppHandle, step: &str, line: impl Into<String>, is_error: bool) {
    let _ = app.emit(
        "provision-log",
        ProvisionLog {
            step: step.to_string(),
            line: line.into(),
            is_error,
        },
    );
}

/// Stores trusted server host fingerprints (Strict Trust-On-First-Use)
fn known_hosts_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Dir create error: {e}"))?;
    }
    Ok(dir.join("known_hosts.json"))
}

pub(crate) struct SshClientHandler {
    app: AppHandle,
    host_port: String,
}

impl Handler for SshClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        let fingerprint = server_public_key.fingerprint(Default::default()).to_string();
        let path = match known_hosts_path(&self.app) {
            Ok(p) => p,
            Err(_) => return Ok(false),
        };

        let mut hosts: std::collections::HashMap<String, String> = if path.exists() {
            fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        } else {
            Default::default()
        };

        if let Some(saved_fp) = hosts.get(&self.host_port) {
            if saved_fp != &fingerprint {
                emit_log(
                    &self.app,
                    "security-alert",
                    format!(
                        "HOST KEY MISMATCH for {}! Expected {}, got {}. Blocking connection.",
                        self.host_port, saved_fp, fingerprint
                    ),
                    true,
                );
                return Ok(false);
            }
            emit_log(
                &self.app,
                "tofu-verify",
                format!("Host fingerprint verified: {}", fingerprint),
                false,
            );
        } else {
            hosts.insert(self.host_port.clone(), fingerprint.clone());
            if let Ok(json) = serde_json::to_string_pretty(&hosts) {
                let _ = fs::write(&path, json);
            }
            emit_log(
                &self.app,
                "tofu-trust",
                format!("First connection: pinned host fingerprint {}", fingerprint),
                false,
            );
        }

        Ok(true)
    }
}

/// Runs a single command over an active russh session and streams stdout/stderr
pub(crate) async fn run_remote_command(
    session: &mut Handle<SshClientHandler>,
    app: &AppHandle,
    step: &str,
    command: &str,
) -> Result<(u32, String), String> {
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, command)
        .await
        .map_err(|e| format!("Failed to execute remote command: {e}"))?;

    let mut output = String::new();
    let mut exit_code = 0;

    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { ref data } => {
                let text = String::from_utf8_lossy(data);
                for line in text.lines() {
                    if !line.trim().is_empty() {
                        emit_log(app, step, line.trim(), false);
                        output.push_str(line.trim());
                        output.push('\n');
                    }
                }
            }
            ChannelMsg::ExtendedData { ref data, .. } => {
                let text = String::from_utf8_lossy(data);
                for line in text.lines() {
                    if !line.trim().is_empty() {
                        emit_log(app, step, line.trim(), true);
                    }
                }
            }
            ChannelMsg::ExitStatus { exit_status } => {
                exit_code = exit_status;
            }
            _ => {}
        }
    }

    Ok((exit_code, output))
}

#[tauri::command]
pub async fn run_ssh_script(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    script: String,
) -> Result<String, String> {
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    let (exit_code, output) = run_remote_command(&mut session, &app, "migrator", &script).await?;
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "en")
        .await;

    if exit_code != 0 {
        return Err(format!("Script exited with code {}: {}", exit_code, output.trim()));
    }
    Ok(output.trim().to_string())
}


async fn fetch_domain_inventory(
    session: &mut Handle<SshClientHandler>,
    app: &AppHandle,
) -> Result<DomainInventoryReport, String> {
    let (_exit_code, output) = run_remote_command(
        session,
        app,
        "domains",
        build_domain_probe_command(),
    )
    .await?;

    Ok(parse_domain_probe_output(&output))
}

pub(crate) async fn open_vault_ssh_session(
    app: &AppHandle,
    host: &str,
    port: u16,
    username: &str,
    key_id: &str,
) -> Result<Handle<SshClientHandler>, String> {
    emit_log(
        app,
        "vault",
        format!("Loading private key [{}] from OS Keychain...", key_id),
        false,
    );

    let private_pem = load_private_key_from_vault(key_id)?;
    let key_pair = decode_secret_key(&private_pem, None)
        .map_err(|e| format!("Failed to decode Ed25519 key: {e}"))?;

    let addr = format!("{}:{}", host, port);
    emit_log(
        app,
        "ssh-dial",
        format!("Opening encrypted SSH socket to {}@{}...", username, addr),
        false,
    );

    let config = Arc::new(Config::default());
    let handler = SshClientHandler {
        app: app.clone(),
        host_port: addr.clone(),
    };

    let mut session = client::connect(config, &addr, handler)
        .await
        .map_err(|e| format!("TCP/SSH connection failed: {e}"))?;

    let auth_res = session
        .authenticate_publickey(
            username,
            PrivateKeyWithHashAlg::new(Arc::new(key_pair), None),
        )
        .await
        .map_err(|e| format!("Public key auth error: {e}"))?;

    if !auth_res.success() {
        return Err(
            "Server rejected Ed25519 public key. Ensure the public key is in ~/.ssh/authorized_keys."
                .into(),
        );
    }

    emit_log(
        app,
        "ssh-auth",
        "Ed25519 key authentication accepted!",
        false,
    );

    Ok(session)
}

#[tauri::command]
pub async fn connect_with_vault_key(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;

    let (_, os_info) = run_remote_command(
        &mut session,
        &app,
        "os-probe",
        "grep PRETTY_NAME /etc/os-release | cut -d'\"' -f2 && (sudo -n true 2>/dev/null && echo 'SCC_SUDO:OK' || echo 'SCC_SUDO:REQUIRED')",
    )
    .await?;

    let mut lines = os_info.lines();
    let pretty = lines
        .next()
        .unwrap_or("Linux Server Verified")
        .trim()
        .to_string();
    let sudo_flag = lines.find(|l| l.starts_with("SCC_SUDO:")).unwrap_or("SCC_SUDO:OK");

    if sudo_flag == "SCC_SUDO:REQUIRED" {
        emit_log(
            &app,
            "sudoers-warn",
            format!(
                "Connected as `{}` without passwordless sudo. Use 'Install /etc/sudoers.d/scc-admin' in Node Uplink to unlock full telemetry.",
                username
            ),
            true,
        );
        return Ok(format!("{} [SUDO_REQUIRED]", pretty));
    }

    Ok(pretty)
}

#[tauri::command]
pub async fn scan_server_domains(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<DomainInventoryReport, String> {
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    fetch_domain_inventory(&mut session, &app).await
}

#[tauri::command]
pub async fn run_security_audit(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domains: Vec<DomainSite>,
) -> Result<ServerAuditReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;

    emit_log(
        &app,
        "audit",
        format!(
            "Running live security & health audit across host + {} domain(s)...",
            domains.len()
        ),
        false,
    );

    let cmd = build_security_audit_command(&domains);
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to execute security audit probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_security_audit_output(&output, &domains);

    emit_log(
        &app,
        "audit",
        format!(
            "Security audit complete — Score: {}/100 ({} checks, {} domains audited).",
            report.security_score,
            report.checks.len(),
            report.domain_audits.len()
        ),
        false,
    );

    Ok(report)
}

#[tauri::command]
pub async fn scan_server_users(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domains: Vec<DomainSite>,
) -> Result<UserInventoryReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "users", "Probing Linux users, sudo roles & SSH keys...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_user_probe_command())
        .await
        .map_err(|e| format!("Failed to execute user probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_user_probe_output(&output, &domains);
    emit_log(
        &app,
        "users",
        format!(
            "User scan complete: {} account(s) found (raw len: {}).",
            report.users.len(),
            output.len()
        ),
        false,
    );
    Ok(report)
}

#[tauri::command]
pub async fn create_server_site_user(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    new_username: String,
    grant_sudo: bool,
    ssh_public_key: Option<String>,
    assigned_domain: Option<String>,
    isolation_mode: Option<String>,
) -> Result<String, String> {
    let cmd = build_create_site_user_command(
        &new_username,
        grant_sudo,
        ssh_public_key.as_deref(),
        assigned_domain.as_deref(),
        isolation_mode.as_deref(),
    )?;

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "users",
        format!(
            "Provisioning isolated site user `{}`{}...",
            new_username,
            assigned_domain
                .as_deref()
                .map(|d| format!(" (scoped to {})", d))
                .unwrap_or_default()
        ),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "users", &cmd).await?;

    if exit_code != 0 || output.contains("ERR_USER_EXISTS") {
        return Err(format!(
            "Failed to create user `{}` (may already exist or require sudo password).",
            new_username
        ));
    }

    let scope_msg = match assigned_domain.as_deref().filter(|d| !d.is_empty()) {
        Some(dom) => format!("/home/{}/domains/{}/public_html", new_username, dom),
        None => format!("/home/{}/public_html", new_username),
    };

    Ok(format!("User `{}` created with {}.", new_username, scope_msg))
}

#[tauri::command]
pub async fn scan_server_databases(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<DatabaseInventoryReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "databases", "Probing PostgreSQL & MariaDB engines, databases, and roles...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_database_probe_command())
        .await
        .map_err(|e| format!("Failed to execute database probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_database_probe_output(&output);

    emit_log(
        &app,
        "databases",
        format!(
            "Database scan complete: {} database(s), {} user(s).",
            report.databases.len(),
            report.db_users.len()
        ),
        false,
    );

    Ok(report)
}

#[tauri::command]
pub async fn install_database_engine(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    engine: String,
) -> Result<String, String> {
    let cmd = build_install_db_engine_command(&engine)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "databases", format!("Installing {} service...", engine), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "databases", cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to install {}. Check sudo permissions or terminal output.", engine));
    }
    Ok(format!("{} installed and started successfully.", engine))
}

#[tauri::command]
pub async fn create_database_and_user(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    engine: String,
    db_name: String,
    db_user: String,
    db_password: String,
) -> Result<String, String> {
    let cmd = build_create_db_and_user_command(&engine, &db_name, &db_user, &db_password)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "databases",
        format!("Provisioning {} database `{}` and user `{}`...", engine, db_name, db_user),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "databases", &cmd).await?;
    if exit_code != 0 {
        return Err("Database provisioning failed. Verify sudo permissions on the server.".into());
    }
    Ok(format!("Provisioned `{}` and user `{}` on {}.", db_name, db_user, engine))
}

#[tauri::command]
pub async fn update_server_user_password(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    target_user: String,
    new_password: String,
) -> Result<String, String> {
    let cmd = build_update_user_password_command(&target_user, &new_password)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "users", format!("Updating password for Linux user `{}`...", target_user), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "users", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to update password for `{}`.", target_user));
    }
    Ok(format!("Password updated for `{}`.", target_user))
}

#[tauri::command]
pub async fn toggle_server_user_sudo(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    target_user: String,
    grant_sudo: bool,
) -> Result<String, String> {
    let cmd = build_toggle_user_sudo_command(&target_user, grant_sudo)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "users",
        format!(
            "{} sudo privileges for `{}`...",
            if grant_sudo { "Granting" } else { "Revoking" },
            target_user
        ),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "users", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to update sudo group for `{}`.", target_user));
    }
    Ok(format!(
        "{} admin sudo access for `{}`.",
        if grant_sudo { "Granted" } else { "Revoked" },
        target_user
    ))
}

#[tauri::command]
pub async fn update_database_user_password(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    engine: String,
    db_user: String,
    new_password: String,
) -> Result<String, String> {
    let cmd = build_update_db_user_password_command(&engine, &db_user, &new_password)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "databases",
        format!("Updating {} password for DB user `{}`...", engine, db_user),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "databases", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to update password for DB user `{}`.", db_user));
    }
    Ok(format!("Updated {} password for `{}`.", engine, db_user))
}

#[tauri::command]
pub async fn provision_server_domain(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    request: ProvisionDomainRequest,
) -> Result<String, String> {
    let cmd = build_provision_domain_command(&request)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "provision",
        format!("Provisioning domain {} (owner: {})...", request.domain, request.owner_user),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "provision", &cmd).await?;
    if exit_code != 0 || output.contains("ERR_NGINX_TEST_FAILED") {
        return Err(format!(
            "Provisioning failed for {} (Nginx rolled back safely). Check terminal stream for details.",
            request.domain
        ));
    }

    Ok(format!("Domain {} is live and verified!", request.domain))
}

#[tauri::command]
pub async fn scan_server_network_dns(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<NetworkDnsReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "network", "Inspecting server IPs, Gateway, Netplan & DNS zones...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_network_dns_probe_command())
        .await
        .map_err(|e| format!("Failed to execute network probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_network_dns_output(&output);
    emit_log(
        &app,
        "network",
        format!(
            "Network scan complete: Primary IP {}, {} DNS zone(s).",
            report.primary_public_ip,
            report.dns_zones.len()
        ),
        false,
    );
    Ok(report)
}

/// Lightweight IP inventory for the Create Website/Subdomain wizard Bind IP dropdown.
#[tauri::command]
pub async fn list_server_ips(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<ServerIpList, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_server_ip_probe_command())
        .await
        .map_err(|e| format!("Failed to execute IP probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "en")
        .await;

    let output = String::from_utf8_lossy(&stdout);
    let ips = parse_server_ip_list(&output);
    if ips.ipv4.is_empty() && ips.ipv6.is_empty() && ips.primary_ipv4.is_empty() {
        return Err("Could not detect any global IP addresses on the server.".into());
    }
    Ok(ips)
}

#[tauri::command]
pub async fn add_server_netplan_ip(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    iface: String,
    cidr_ip: String,
) -> Result<String, String> {
    let cmd = build_add_netplan_ip_command(&iface, &cidr_ip)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "network", format!("Applying Netplan IP {} on {}...", cidr_ip, iface), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err("Netplan validation/apply failed. Existing config was preserved.".into());
    }
    Ok(format!("Added {} to {} via Netplan.", cidr_ip, iface))
}

#[tauri::command]
pub async fn remove_server_netplan_ip(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    cidr_ip: String,
    primary_ip: String,
) -> Result<String, String> {
    let cmd = build_remove_netplan_ip_command(&cidr_ip, &primary_ip)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "network", format!("Removing secondary Netplan IP {}...", cidr_ip), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to remove Netplan IP {}.", cidr_ip));
    }
    Ok(format!("Removed {} from Netplan.", cidr_ip))
}

#[tauri::command]
pub async fn create_server_dns_zone(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    target_ip: String,
    enable_mail_mx: bool,
) -> Result<String, String> {
    let cmd = build_create_dns_zone_command(&domain, &target_ip, enable_mail_mx)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "dns",
        format!("Creating authoritative DNS zone for {} -> {}...", domain, target_ip),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "dns", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("DNS zone creation failed for {}.", domain));
    }
    Ok(format!("DNS zone for {} active -> {}.", domain, target_ip))
}

#[tauri::command]
pub async fn assign_domain_to_ip(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    target_ip: String,
    update_dns: bool,
) -> Result<String, String> {
    let cmd = build_assign_domain_ip_command(&domain, &target_ip, update_dns)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "network",
        format!("Binding {} to dedicated IP {}...", domain, target_ip),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "network", &cmd).await?;
    if exit_code != 0 || output.contains("ERR_NGINX_ROLLBACK") {
        return Err(format!(
            "Failed to bind {} to {} (Nginx rolled back safely).",
            domain, target_ip
        ));
    }
    Ok(format!("Bound {} -> {} (Nginx & DNS updated).", domain, target_ip))
}

#[tauri::command]
pub async fn delete_server_site_user(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    target_user: String,
    remove_home: bool,
) -> Result<String, String> {
    let cmd = build_delete_site_user_command(&target_user, &username, remove_home)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "users", format!("Removing Linux user `{}`...", target_user), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "users", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to delete user `{}` (check if processes are running as this user).", target_user));
    }
    Ok(format!("Deleted user `{}`.", target_user))
}

#[tauri::command]
pub async fn delete_server_domain(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    remove_dns_zone: bool,
) -> Result<String, String> {
    let cmd = build_delete_domain_command(&domain, remove_dns_zone)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "domains", format!("Removing Nginx virtual host for {}...", domain), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "domains", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to remove domain {}.", domain));
    }
    Ok(format!("Removed Nginx configuration for {}.", domain))
}

#[tauri::command]
pub async fn delete_server_database(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    engine: String,
    db_name: String,
) -> Result<String, String> {
    let cmd = build_delete_database_command(&engine, &db_name)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "databases", format!("Dropping {} database `{}`...", engine, db_name), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "databases", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to drop database `{}`.", db_name));
    }
    Ok(format!("Dropped {} database `{}`.", engine, db_name))
}

#[tauri::command]
pub async fn fetch_server_log_tail(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    log_target: String, // "nginx-error" | "fail2ban" | "auth" | "ufw" | "systemd-errors"
) -> Result<String, String> {
    let cmd = match log_target.as_str() {
        "nginx-error" => {
            "sudo -n tail -n 80 /var/log/nginx/error.log 2>/dev/null || tail -n 80 /var/log/nginx/error.log 2>/dev/null || echo 'Log not found or unreadable.'"
        }
        "fail2ban" => {
            "sudo -n tail -n 80 /var/log/fail2ban.log 2>/dev/null || echo 'Fail2ban log not readable (check sudoers).'"
        }
        "auth" => {
            "sudo -n tail -n 80 /var/log/auth.log 2>/dev/null || sudo -n tail -n 80 /var/log/secure 2>/dev/null || echo 'Auth log not readable.'"
        }
        "ufw" => {
            "sudo -n tail -n 80 /var/log/ufw.log 2>/dev/null || sudo -n dmesg | grep -i 'UFW' | tail -n 50 2>/dev/null || echo 'No UFW log entries found.'"
        }
        "systemd-errors" => {
            "sudo -n journalctl -p 3 -n 60 --no-pager 2>/dev/null || journalctl -p 3 -n 60 --no-pager 2>/dev/null || echo 'No critical journal entries.'"
        }
        _ => return Err("Unsupported log target.".into()),
    };

    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "ai-logs", format!("Reading last lines of [{}] for AI analysis...", log_target), false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to read remote log: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    Ok(String::from_utf8_lossy(&stdout).trim().to_string())
}

#[tauri::command]
pub async fn scan_firewall_fail2ban(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<FirewallSecurityReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "firewall", "Inspecting UFW rules & Fail2ban jails...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_firewall_probe_command())
        .await
        .map_err(|e| format!("Failed to execute firewall probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_firewall_probe_output(&output);
    emit_log(
        &app,
        "firewall",
        format!(
            "Firewall scan complete: {} UFW rule(s), {} Fail2ban jail(s).",
            report.rules.len(),
            report.jails.len()
        ),
        false,
    );
    Ok(report)
}

#[tauri::command]
pub async fn add_ufw_port_rule(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    target_port: u16,
    protocol: String,
    action: String,
    source_ip: Option<String>,
) -> Result<String, String> {
    let cmd = build_ufw_add_rule_command(
        target_port,
        &protocol,
        &action,
        source_ip.as_deref(),
        port,
    )?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "firewall",
        format!("Applying UFW {} rule for port {}...", action, target_port),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "firewall", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to apply UFW rule.".into());
    }
    Ok(format!("UFW {} rule applied for port {}.", action, target_port))
}

#[tauri::command]
pub async fn delete_ufw_port_rule(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    rule_number: u32,
    rule_target: String,
) -> Result<String, String> {
    let cmd = build_ufw_delete_rule_command(rule_number, &rule_target, port)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "firewall",
        format!("Deleting UFW rule #{} ({})...", rule_number, rule_target),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "firewall", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to delete UFW rule #{}.", rule_number));
    }
    Ok(format!("Deleted UFW rule #{} ({}).", rule_number, rule_target))
}

#[tauri::command]
pub async fn control_fail2ban(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    action: String,
    jail: Option<String>,
    ip: Option<String>,
) -> Result<String, String> {
    let cmd = build_fail2ban_action_command(&action, jail.as_deref(), ip.as_deref())?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "fail2ban", format!("Running Fail2ban action: {}...", action), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "fail2ban", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Fail2ban {} action failed.", action));
    }
    Ok(match action.as_str() {
        "reload" => "Fail2ban configuration reloaded.".into(),
        "unban" => format!("Unbanned IP {} from jail {}.", ip.unwrap_or_default(), jail.unwrap_or_default()),
        _ => "Fail2ban action completed.".into(),
    })
}
#[tauri::command]
pub async fn list_remote_directory(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
) -> Result<DirectoryListingReport, String> {
    let cmd = build_list_directory_command(&path)?;
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to list directory: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    if output.contains("ERR_NOT_DIR") {
        return Err(format!("Directory not found or unreadable: {}", path));
    }
    Ok(parse_directory_listing_output(&output, &path))
}

#[tauri::command]
pub async fn read_remote_file(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
) -> Result<String, String> {
    let cmd = build_read_file_command(&path)?;
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "files", format!("Opening remote file {}...", path), false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to read file: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    decode_file_base64(&output)
}

#[tauri::command]
pub async fn write_remote_file(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
    content: String,
) -> Result<String, String> {
    let cmd = build_write_file_command(&path, &content)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "files", format!("Saving {} (auto-backup enabled)...", path), false);

    let (exit_code, output) = run_remote_command(&mut session, &app, "files", &cmd).await?;
    if output.contains("ERR_NGINX_SYNTAX_ROLLBACK") {
        return Err("Nginx syntax check (`nginx -t`) failed! Automatically restored previous backup.".into());
    }
    if exit_code != 0 {
        return Err(format!("Failed to save file {}.", path));
    }
    Ok(format!("Saved {} safely.", path))
}

#[tauri::command]
pub async fn create_remote_directory(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
) -> Result<String, String> {
    let cmd = build_create_dir_command(&path)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    let (exit_code, _) = run_remote_command(&mut session, &app, "files", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to create directory {}.", path));
    }
    Ok(format!("Created folder {}.", path))
}

#[tauri::command]
pub async fn delete_remote_path(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
) -> Result<String, String> {
    let cmd = build_delete_path_command(&path)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "files", format!("Deleting {}...", path), false);
    let (exit_code, _) = run_remote_command(&mut session, &app, "files", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to delete {}.", path));
    }
    Ok(format!("Deleted {}.", path))
}

#[tauri::command]
pub async fn chown_remote_path(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
    owner: String,
) -> Result<String, String> {
    let cmd = build_chown_path_command(&path, &owner)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    let (exit_code, _) = run_remote_command(&mut session, &app, "files", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to update ownership on {}.", path));
    }
    Ok(format!("Ownership set to {}:{} on {}.", owner, owner, path))
}

#[tauri::command]
pub async fn exec_ssh_terminal_command(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    command: String,
    current_dir: String,
    use_sudo: bool,
) -> Result<TerminalExecResult, String> {
    let wrapped_cmd = build_terminal_shell_command(&command, &current_dir, use_sudo)?;
    let start = std::time::Instant::now();

    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "terminal",
        format!("$ {}{}", if use_sudo { "sudo " } else { "" }, command.trim()),
        false,
    );

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, wrapped_cmd)
        .await
        .map_err(|e| format!("Failed to execute terminal command: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let duration_ms = start.elapsed().as_millis();
    let raw = String::from_utf8_lossy(&stdout);
    Ok(parse_terminal_shell_output(
        &raw,
        command.trim(),
        &current_dir,
        duration_ms,
    ))
}

#[tauri::command]
pub async fn scan_pm2_processes(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<Pm2InventoryReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "pm2", "Probing Node.js runtime & PM2 process list...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_pm2_probe_command())
        .await
        .map_err(|e| format!("Failed to execute PM2 probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_pm2_probe_output(&output);
    emit_log(
        &app,
        "pm2",
        format!(
            "PM2 scan complete: {} process(es) detected.",
            report.processes.len()
        ),
        false,
    );
    Ok(report)
}

#[tauri::command]
pub async fn install_pm2_runtime(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "pm2", "Installing Node.js & global PM2 process manager...", false);

    let (exit_code, _) =
        run_remote_command(&mut session, &app, "pm2", build_install_pm2_command()).await?;
    if exit_code != 0 {
        return Err("PM2 installation failed. Check sudoers or terminal output.".into());
    }
    Ok("Node.js and PM2 installed successfully.".into())
}

#[tauri::command]
pub async fn control_pm2_process(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    action: String,
    target: Option<String>,
) -> Result<String, String> {
    let cmd = build_pm2_action_command(&action, target.as_deref())?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "pm2",
        format!("Running PM2 `{}` on {}...", action, target.as_deref().unwrap_or("daemon")),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "pm2", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("PM2 `{}` command failed.", action));
    }
    Ok(output)
}

#[tauri::command]
pub async fn read_domain_env_file(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    env_path: String,
) -> Result<DomainEnvReport, String> {
    let cmd = build_read_domain_env_command(&env_path)?;
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "env", format!("Loading environment variables from {}...", env_path), false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to read .env file: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    parse_domain_env_output(&output, &env_path)
}

#[tauri::command]
pub async fn write_domain_env_file(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    env_path: String,
    entries: Vec<EnvVarEntry>,
    owner_user: Option<String>,
) -> Result<String, String> {
    let cmd = build_write_domain_env_command(&env_path, &entries, owner_user.as_deref())?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "env",
        format!("Saving {} variable(s) to {} (chmod 600 + backup)...", entries.len(), env_path),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "env", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to write .env file at {}.", env_path));
    }
    Ok(format!("Saved {} safely (permissions locked to 600).", env_path))
}
#[tauri::command]
pub async fn scan_docker_containers(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<DockerInventoryReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "docker", "Inspecting Docker Engine, Compose & containers...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_docker_probe_command())
        .await
        .map_err(|e| format!("Failed to execute Docker probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    let report = parse_docker_probe_output(&output);
    emit_log(
        &app,
        "docker",
        format!("Docker scan complete: {} container(s).", report.containers.len()),
        false,
    );
    Ok(report)
}

#[tauri::command]
pub async fn install_docker_engine(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let cmd = build_install_docker_command(&username)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "docker", "Installing Docker Engine & Compose...", false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "docker", &cmd).await?;
    if exit_code != 0 {
        return Err("Docker installation failed. Check sudo permissions or terminal output.".into());
    }
    Ok("Docker Engine installed and started successfully.".into())
}

#[tauri::command]
pub async fn control_docker_container(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    action: String,
    container_name: String,
) -> Result<String, String> {
    let cmd = build_docker_container_action_command(&action, &container_name)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "docker",
        format!("Running `docker {}` on {}...", action, container_name),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "docker", &cmd).await?;
    if exit_code != 0 {
        return Err(format!(
            "Docker `{}` failed on `{}` (stop container before removing).",
            action, container_name
        ));
    }
    Ok(output)
}

#[tauri::command]
pub async fn scan_docker_swarm(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<SwarmClusterReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "swarm", "Inspecting Docker Swarm cluster state & nodes...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_swarm_probe_command())
        .await
        .map_err(|e| format!("Failed to execute Swarm probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    Ok(parse_swarm_probe_output(&output))
}

#[tauri::command]
pub async fn init_docker_swarm(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    advertise_ip: String,
    open_ufw_ports: bool,
) -> Result<String, String> {
    let cmd = build_init_swarm_command(&advertise_ip, open_ufw_ports)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "swarm",
        format!("Initializing Docker Swarm manager on {}...", advertise_ip),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "swarm", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to initialize Docker Swarm.".into());
    }
    Ok(format!("Docker Swarm initialized (Manager: {}).", advertise_ip))
}

#[tauri::command]
pub async fn join_node_to_swarm(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    manager_addr: String,
    join_token: String,
) -> Result<String, String> {
    let cmd = build_join_swarm_command(&manager_addr, &join_token)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "swarm",
        format!("Enrolling {} into Swarm manager {}...", host, manager_addr),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "swarm", &cmd).await?;
    if exit_code != 0 {
        return Err(format!(
            "Failed to join {} to Swarm at {}. Verify port 2377 reachability.",
            host, manager_addr
        ));
    }
    Ok(format!("Node {} joined Swarm cluster!", host))
}

#[tauri::command]
pub async fn leave_docker_swarm(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    force: bool,
) -> Result<String, String> {
    let cmd = build_leave_swarm_command(force);
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "swarm", "Leaving Docker Swarm on node...", false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "swarm", cmd).await?;
    if exit_code != 0 {
        return Err("Failed to leave Docker Swarm.".into());
    }
    Ok("Node left Docker Swarm.".into())
}

#[tauri::command]
pub async fn scan_server_mail_stack(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<MailStackReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", "Probing Postfix, Dovecot, OpenDKIM & virtual mailboxes...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_mail_probe_command())
        .await
        .map_err(|e| format!("Failed to execute mail probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    Ok(parse_mail_probe_output(&output))
}

#[tauri::command]
pub async fn install_server_mail_stack(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    mail_hostname: String,
) -> Result<String, String> {
    let cmd = build_install_mail_stack_command(&mail_hostname)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "mail",
        format!("Installing Postfix + Dovecot + OpenDKIM ({})...", mail_hostname),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err("Mail stack installation failed. Check sudoers or terminal output.".into());
    }
    Ok(format!("Postfix, Dovecot & OpenDKIM active for {}.", mail_hostname))
}

#[tauri::command]
pub async fn create_server_mailbox(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    email: String,
    password: String,
) -> Result<String, String> {
    let cmd = build_create_mailbox_command(&email, &password)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Creating mailbox {}...", email), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to create mailbox {}.", email));
    }
    Ok(format!("Mailbox {} created and active.", email))
}

#[tauri::command]
pub async fn delete_server_mailbox(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    email: String,
    purge_files: bool,
) -> Result<String, String> {
    let cmd = build_delete_mailbox_command(&email, purge_files)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Removing mailbox {}...", email), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to remove mailbox {}.", email));
    }
    Ok(format!("Mailbox {} removed.", email))
}

#[tauri::command]
pub async fn generate_domain_dkim_and_dns(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    domain: String,
    server_ip: String,
    inject_bind9: bool,
) -> Result<DomainMailDnsRecords, String> {
    let cmd = build_setup_domain_dkim_dns_command(&domain, &server_ip, inject_bind9)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "mail",
        format!("Generating 2048-bit DKIM key & SPF/DMARC records for {}...", domain),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to generate DKIM/DNS records for {}.", domain));
    }
    Ok(parse_dkim_dns_output(&output, &domain, &server_ip))
}

#[tauri::command]
pub async fn upload_remote_file_base64(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    dest_path: String,
    base64_data: String,
) -> Result<String, String> {
    let cmd = build_upload_base64_file_command(&dest_path, &base64_data)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "files", format!("Uploading file to {}...", dest_path), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "files", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to upload file to {}.", dest_path));
    }
    Ok(format!("Uploaded file to {} successfully.", dest_path))
}

#[tauri::command]
pub async fn download_remote_file_base64(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    path: String,
) -> Result<String, String> {
    let cmd = build_download_base64_file_command(&path)?;
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "files", format!("Downloading {}...", path), false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Failed to download file: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    sanitize_download_base64(&output)
}

/// Runs a remote command while streaming `stdin_payload` into its stdin (hub-relayed uploads).
/// russh's channel writer applies SSH window backpressure while the session task handles flow control.
async fn run_remote_command_with_stdin(
    session: &mut Handle<SshClientHandler>,
    app: &AppHandle,
    step: &str,
    command: &str,
    stdin_payload: &[u8],
) -> Result<(u32, String), String> {
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, command)
        .await
        .map_err(|e| format!("Failed to execute remote command: {e}"))?;

    // Stream the base64 payload into the remote process's stdin in SSH-friendly chunks.
    for chunk in stdin_payload.chunks(32 * 1024) {
        channel
            .data(chunk)
            .await
            .map_err(|e| format!("Failed to stream upload chunk: {e}"))?;
    }
    channel
        .eof()
        .await
        .map_err(|e| format!("Failed to close remote stdin: {e}"))?;

    let mut output = String::new();
    let mut exit_code = 0;
    while let Some(msg) = channel.wait().await {
        match msg {
            ChannelMsg::Data { ref data } => {
                let text = String::from_utf8_lossy(data);
                for line in text.lines() {
                    if !line.trim().is_empty() {
                        emit_log(app, step, line.trim(), false);
                        output.push_str(line.trim());
                        output.push('\n');
                    }
                }
            }
            ChannelMsg::ExtendedData { ref data, .. } => {
                let text = String::from_utf8_lossy(data);
                for line in text.lines() {
                    if !line.trim().is_empty() {
                        emit_log(app, step, line.trim(), true);
                    }
                }
            }
            ChannelMsg::ExitStatus { exit_status } => {
                exit_code = exit_status;
            }
            _ => {}
        }
    }

    Ok((exit_code, output))
}

/// Streams a base64-encoded archive into the target server's `remote_path` (stage → decode → verify).
async fn upload_archive_to_target(
    app: &AppHandle,
    step: &str,
    upload_base64: &str,
    target_host: &str,
    target_port: u16,
    target_username: &str,
    target_key_id: &str,
    target_path: &str,
) -> Result<String, String> {
    let stage_cmd = build_transfer_stage_base64_command(target_path)?;
    let finalize_cmd = build_transfer_finalize_base64_command(target_path)?;

    emit_log(
        app,
        step,
        format!(
            "Uploading archive stream to {}@{}:{}...",
            target_username, target_host, target_path
        ),
        false,
    );
    let mut session =
        open_vault_ssh_session(app, target_host, target_port, target_username, target_key_id)
            .await?;

    let (stage_exit, _) = run_remote_command_with_stdin(
        &mut session,
        app,
        step,
        &stage_cmd,
        upload_base64.as_bytes(),
    )
    .await?;
    if stage_exit != 0 {
        let _ = session
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        return Err(format!(
            "Target upload stream failed (exit code {}).",
            stage_exit
        ));
    }

    let (fin_exit, fin_output) = run_remote_command(&mut session, app, step, &finalize_cmd).await?;
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "en")
        .await;
    if fin_exit != 0 {
        return Err(format!(
            "Target archive finalize failed (exit code {}): {}",
            fin_exit,
            fin_output.trim()
        ));
    }

    Ok(format!("Archive installed at {}", target_path))
}

/// One-Click Fleet Transfer: pulls an archive from the source server into a temporary local file in
/// `std::env::temp_dir()`, streams it to the target server's `remote_path`, emits live
/// "fleet-transfer" progress logs, and always deletes the local temp file afterward.
#[tauri::command]
pub async fn transfer_file_between_servers(
    app: AppHandle,
    source_host: String,
    source_port: u16,
    source_username: String,
    source_key_id: String,
    source_path: String,
    target_host: String,
    target_port: u16,
    target_username: String,
    target_key_id: String,
    target_path: String,
) -> Result<String, String> {
    let step = "fleet-transfer";
    emit_log(
        &app,
        step,
        format!(
            "Hub relay start: {}@{}:{} -> {}@{}:{}",
            source_username, source_host, source_port, target_username, target_host, target_port
        ),
        false,
    );

    // ── Step 1: Pull the archive from the source server as a base64 stream ──
    let download_cmd = build_transfer_download_base64_command(&source_path)?;
    emit_log(
        &app,
        step,
        format!(
            "Pulling {} from {}@{}...",
            source_path, source_username, source_host
        ),
        false,
    );

    let source_session =
        open_vault_ssh_session(&app, &source_host, source_port, &source_username, &source_key_id)
            .await?;

    let mut src_channel = source_session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open source SSH channel: {e}"))?;
    src_channel
        .exec(true, download_cmd.as_str())
        .await
        .map_err(|e| format!("Failed to start source download: {e}"))?;

    let mut raw_b64: Vec<u8> = Vec::new();
    let mut src_exit: u32 = 0;
    while let Some(msg) = src_channel.wait().await {
        match msg {
            ChannelMsg::Data { ref data } => raw_b64.extend_from_slice(data),
            ChannelMsg::ExitStatus { exit_status } => src_exit = exit_status,
            _ => {}
        }
    }
    let _ = source_session
        .disconnect(russh::Disconnect::ByApplication, "", "en")
        .await;

    let raw_text = String::from_utf8_lossy(&raw_b64);
    let clean_b64 = sanitize_transfer_download_base64(&raw_text)?;
    if src_exit != 0 {
        return Err(format!(
            "Source archive download failed (exit code {}).",
            src_exit
        ));
    }
    let archive_bytes = decode_transfer_base64(&clean_b64)?;
    let archive_len = archive_bytes.len();
    emit_log(
        &app,
        step,
        format!(
            "Pulled {} bytes from {} ({} base64 chars).",
            archive_len,
            source_host,
            clean_b64.len()
        ),
        false,
    );

    // ── Step 2: Buffer the archive in a temporary local file inside the hub's temp dir ──
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file_name = std::path::Path::new(&source_path)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("scc-fleet-archive.scc.tar.gz");
    let temp_path = std::env::temp_dir().join(format!("scc-transfer-{}-{}", stamp, file_name));

    std::fs::write(&temp_path, &archive_bytes)
        .map_err(|e| format!("Failed to write hub temp file {}: {e}", temp_path.display()))?;
    drop(archive_bytes);
    emit_log(
        &app,
        step,
        format!(
            "Cached archive at hub temp file {} ({} bytes).",
            temp_path.display(),
            archive_len
        ),
        false,
    );

    // ── Step 3: Read the temp file back and stream it to the target server ──
    let upload_result = async {
        let temp_bytes = std::fs::read(&temp_path)
            .map_err(|e| format!("Failed to read hub temp file: {e}"))?;
        let upload_b64 = encode_transfer_base64(&temp_bytes);
        upload_archive_to_target(
            &app,
            step,
            &upload_b64,
            &target_host,
            target_port,
            &target_username,
            &target_key_id,
            &target_path,
        )
        .await
    }
    .await;

    // ── Step 4: Always remove the local temp file (success or failure) ──
    match std::fs::remove_file(&temp_path) {
        Ok(_) => emit_log(
            &app,
            step,
            format!("Deleted hub temp file {}.", temp_path.display()),
            false,
        ),
        Err(e) => emit_log(
            &app,
            step,
            format!("Temp cleanup warning for {}: {}", temp_path.display(), e),
            true,
        ),
    }

    let installed = upload_result?;
    let summary = format!(
        "Fleet transfer complete: {} bytes moved {}@{}:{} -> {}@{}:{} ({})",
        archive_len,
        source_username,
        source_host,
        source_port,
        target_username,
        target_host,
        target_port,
        installed
    );
    emit_log(&app, step, summary.clone(), false);
    Ok(summary)
}

#[tauri::command]
pub async fn scan_cron_and_backups(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<CronBackupReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "cron", "Inspecting crontabs & /var/backups/scc archives...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_cron_backup_probe_command())
        .await
        .map_err(|e| format!("Failed to execute cron probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    Ok(parse_cron_backup_output(&output))
}

#[tauri::command]
pub async fn add_server_cron_job(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    owner: String,
    schedule: String,
    command: String,
) -> Result<String, String> {
    let cmd = build_add_cron_job_command(&owner, &schedule, &command)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "cron", format!("Adding {} cron job ({})...", owner, schedule), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "cron", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to add cron job.".into());
    }
    Ok(format!("Scheduled {} cron job: {}", owner, schedule))
}

#[tauri::command]
pub async fn delete_server_cron_job(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    owner: String,
    raw_line: String,
) -> Result<String, String> {
    let cmd = build_delete_cron_job_command(&owner, &raw_line)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "cron", format!("Removing {} cron job...", owner), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "cron", &cmd).await?;
    if exit_code != 0 {
        return Err("Failed to remove cron job.".into());
    }
    Ok("Cron job removed.".into())
}

#[tauri::command]
pub async fn configure_site_db_backup(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    label: String,
    source_dir: String,
    db_engine: String,
    db_name: String,
    retention_days: u32,
    cron_schedule: Option<String>,
    run_now: bool,
) -> Result<String, String> {
    let cmd = build_site_db_backup_command(
        &label,
        &source_dir,
        &db_engine,
        &db_name,
        retention_days,
        cron_schedule.as_deref(),
        run_now,
    )?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "backup",
        format!(
            "{} backup job `{}`...",
            if run_now { "Running & scheduling" } else { "Scheduling" },
            label
        ),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "backup", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Backup job `{}` failed.", label));
    }
    Ok(if run_now {
        format!("Backup `{}` completed & saved to /var/backups/scc!", label)
    } else {
        format!("Automated backup schedule saved for `{}`.", label)
    })
}

#[tauri::command]
pub async fn scan_ubuntu_health_and_stack(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<UbuntuHealthReport, String> {
    let session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "ubuntu", "Checking Ubuntu LTS version, APT updates & developer stack...", false);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("Failed to open SSH channel: {e}"))?;

    channel
        .exec(true, build_ubuntu_health_probe_command())
        .await
        .map_err(|e| format!("Failed to execute Ubuntu health probe: {e}"))?;

    let mut stdout = Vec::new();
    while let Some(msg) = channel.wait().await {
        if let ChannelMsg::Data { ref data } = msg {
            stdout.extend_from_slice(data);
        }
    }

    let output = String::from_utf8_lossy(&stdout);
    Ok(parse_ubuntu_health_output(&output))
}

#[tauri::command]
pub async fn run_ubuntu_os_upgrade(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "ubuntu", "Running `apt update && apt upgrade -y` on Ubuntu...", false);

    let (exit_code, _) =
        run_remote_command(&mut session, &app, "ubuntu", build_ubuntu_upgrade_command()).await?;
    if exit_code != 0 {
        return Err("Ubuntu APT upgrade failed. Check sudoers or live terminal log.".into());
    }
    Ok("Ubuntu packages updated and upgraded cleanly.".into())
}

#[tauri::command]
pub async fn install_ubuntu_dev_package(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    package_id: String,
) -> Result<String, String> {
    let cmd = build_install_dev_package_command(&package_id)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "ubuntu",
        format!("Installing Ubuntu developer bundle `{}`...", package_id),
        false,
    );

    let (exit_code, _) = run_remote_command(&mut session, &app, "ubuntu", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to install `{}`.", package_id));
    }
    Ok(format!("Installed `{}` successfully.", package_id))
}
#[tauri::command]
pub async fn provision_scc_sudoers(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
) -> Result<String, String> {
    let cmd = build_provision_scc_sudoers_command(&username)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "ubuntu",
        format!("Installing validated /etc/sudoers.d/scc-admin policy for `{}`...", username),
        false,
    );

    let (exit_code, output) = run_remote_command(&mut session, &app, "ubuntu", &cmd).await?;
    if exit_code != 0 || output.contains("ERR_VISUDO_INVALID") {
        return Err("Sudoers validation failed (no changes applied).".into());
    }
    Ok(format!(
        "Installed /etc/sudoers.d/scc-admin for `{}` (validated via visudo).",
        username
    ))
}

#[tauri::command]
pub async fn restart_mail_service(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    service: String,
) -> Result<String, String> {
    let cmd = build_restart_mail_service_command(&service)?;
    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(&app, "mail", format!("Starting / restarting {}...", service), false);

    let (exit_code, _) = run_remote_command(&mut session, &app, "mail", &cmd).await?;
    if exit_code != 0 {
        return Err(format!("Failed to start/restart {}.", service));
    }
    Ok(format!("Service `{}` started and active.", service))
}


#[tauri::command]
pub async fn edit_ufw_port_rule(
    app: AppHandle,
    host: String,
    port: u16,
    username: String,
    key_id: String,
    old_rule_number: u32,
    old_rule_target: String,
    target_port: u16,
    protocol: String,
    action: String,
    source_ip: Option<String>,
) -> Result<String, String> {
    // 1. Apply the replacement rule FIRST so there is zero downtime or SSH lockout
    let add_cmd = build_ufw_add_rule_command(
        target_port,
        &protocol,
        &action,
        source_ip.as_deref(),
        port,
    )?;

    // 2. If the old rule was for the active SSH port, verify the new rule still allows that SSH port
    let old_lower = old_rule_target.to_lowercase();
    let touches_ssh = old_lower.starts_with(&format!("{}/", port))
        || old_lower == port.to_string()
        || old_lower == "openssh";

    if touches_ssh && (target_port != port || action.to_lowercase() != "allow") {
        return Err(format!(
            "Safety block: Editing your active SSH port ({}) rule must keep port {} set to ALLOW.",
            port, port
        ));
    }

    let mut session = open_vault_ssh_session(&app, &host, port, &username, &key_id).await?;
    emit_log(
        &app,
        "firewall",
        format!(
            "Updating UFW rule #{} -> {} port {}/{}...",
            old_rule_number, action, target_port, protocol
        ),
        false,
    );

    let (add_code, _) = run_remote_command(&mut session, &app, "firewall", &add_cmd).await?;
    if add_code != 0 {
        return Err("Failed to apply updated UFW rule; original rule kept intact.".into());
    }

    // 3. Remove the superseded rule number (using ufw --force delete <num>)
    let del_cmd = format!("sudo -n ufw --force delete {}", old_rule_number);
    let (del_code, _) = run_remote_command(&mut session, &app, "firewall", &del_cmd).await?;
    if del_code != 0 {
        return Err(format!(
            "New rule applied, but failed to remove old rule #{}. Refresh rules to inspect.",
            old_rule_number
        ));
    }

    Ok(format!(
        "Updated UFW rule #{} -> {} {}/{} ({}).",
        old_rule_number,
        action.to_uppercase(),
        target_port,
        protocol,
        source_ip.as_deref().unwrap_or("Anywhere")
    ))
}
