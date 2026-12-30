mod audit;
mod domains;
mod network;
mod ssh;
mod mail;
mod vault;
mod firewall;
mod users;
mod databases;
mod files;
mod ai;
mod terminal;
mod pm2;
mod self_health;
mod systemd_quota;
mod extensions;
mod ssl_monitor;
mod state_store;
mod env_vars;
mod docker_ops;
mod mail_stack;
mod swarm;
mod cron;
mod ubuntu_stack;
mod engine;
use tauri::{AppHandle, Emitter};

#[derive(serde::Serialize, Clone)]
struct ProvisionLog {
    step: String,
    line: String,
    is_error: bool,
}

#[tauri::command]
async fn verify_and_connect(
    app: AppHandle,
    host: String,
    username: String,
) -> Result<String, String> {
    let _ = app.emit(
        "provision-log",
        ProvisionLog {
            step: "ssh-handshake".into(),
            line: format!("Connecting to {}@{}...", username, host),
            is_error: false,
        },
    );

    Ok("Ubuntu 24.04 LTS verified".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]

#[tauri::command]
async fn probe_local_ollama(endpoint: Option<String>) -> ai::OllamaStatus {
    ai::check_local_ollama(endpoint).await
}

#[tauri::command]
async fn ask_ai_copilot(
    app: AppHandle,
    request: ai::AiChatRequest,
) -> Result<ai::AiChatResponse, String> {
    ai::run_ai_prompt(Some(&app), request).await
}

#[tauri::command]
fn get_admin_profile(app: AppHandle) -> Result<state_store::AdminProfileConfig, String> {
    state_store::load_admin_profile(&app)
}

#[tauri::command]
fn set_admin_profile(
    app: AppHandle,
    config: state_store::AdminProfileConfig,
) -> Result<(), String> {
    state_store::save_admin_profile(&app, &config)
}

#[tauri::command]
fn get_server_snapshots(
    app: AppHandle,
) -> Result<std::collections::HashMap<String, state_store::ServerStateSnapshot>, String> {
    state_store::load_server_snapshots(&app)
}

#[tauri::command]
fn save_server_snapshot(
    app: AppHandle,
    snapshot: state_store::ServerStateSnapshot,
) -> Result<(), String> {
    state_store::upsert_server_snapshot(&app, snapshot)
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            verify_and_connect,
            engine::run_engine_action,
            mail::get_mail_inventory,
            mail::save_virtual_domain,
            mail::delete_virtual_domain,
            mail::save_virtual_mailbox,
            mail::delete_virtual_mailbox,
            mail::check_mail_dns_health,
            mail::render_mail_autoconfig_xml,
            mail::publish_mail_autoconfig,
            pm2::scan_pm2_ecosystems,
            pm2::save_pm2_ecosystem,
            pm2::control_pm2_ecosystem,
            pm2::discover_project_env_files,
            self_health::run_scc_self_health_audit,
            self_health::export_encrypted_scc_backup,
            self_health::import_encrypted_scc_backup,
            systemd_quota::scan_systemd_and_quotas,
            systemd_quota::control_systemd_unit,
            systemd_quota::fetch_systemd_unit_logs,
            systemd_quota::set_linux_user_disk_quota,
            extensions::scan_server_extensions,
            extensions::install_server_extension,
            extensions::run_extension_scan,
            extensions::save_cloudflare_token,
            extensions::list_cloudflare_zone_records,
            extensions::upsert_cloudflare_dns_record,
            extensions::delete_cloudflare_dns_record,
            ssl_monitor::scan_ssl_certificates,
            ssl_monitor::renew_ssl_certificate,
            ssl_monitor::enable_certbot_auto_renew,
			ssh::connect_with_vault_key,
            ssh::scan_server_domains,
            ssh::run_security_audit,
            ssh::scan_server_users,
            ssh::create_server_site_user,
            ssh::scan_server_databases,
            ssh::install_database_engine, 
            ssh::create_database_and_user,
            ssh::update_server_user_password,
            ssh::toggle_server_user_sudo,
            ssh::update_database_user_password,
            ssh::provision_server_domain,
            ssh::remove_server_netplan_ip,
            ssh::assign_domain_to_ip,
            ssh::scan_server_network_dns,
            ssh::add_server_netplan_ip,
            ssh::remove_server_netplan_ip,
            ssh::create_server_dns_zone,
            network::add_server_netplan_cidr_block,
            network::get_ipv6_stack_status,
            network::set_ipv6_stack_enabled,
            network::add_server_netplan_ipv6,
            network::get_server_hostname,
            network::set_server_hostname,
            network::delete_bind_zone_record,
            network::save_bind_zone_record,
            network::get_bind_zone_records,
            ssh::run_ssh_script,
            ssh::list_server_ips,
            ssh::assign_domain_to_ip,
            ssh::scan_server_network_dns,
            ssh::add_server_netplan_ip,
            ssh::remove_server_netplan_ip,
            ssh::create_server_dns_zone,
            ssh::assign_domain_to_ip,
            ssh::delete_server_site_user,
            ssh::delete_server_domain,
            ssh::delete_server_database,
            ssh::fetch_server_log_tail,
            ssh::scan_firewall_fail2ban,
            ssh::add_ufw_port_rule,
            ssh::delete_ufw_port_rule,
            ssh::edit_ufw_port_rule,
            ssh::control_fail2ban,
            ssh::list_remote_directory,
            ssh::read_remote_file,
            ssh::write_remote_file,
            ssh::create_remote_directory,
            ssh::delete_remote_path,
            ssh::chown_remote_path,
            ssh::exec_ssh_terminal_command,
            ssh::scan_pm2_processes,
            ssh::install_pm2_runtime,
            ssh::control_pm2_process,
            ssh::read_domain_env_file,
            ssh::write_domain_env_file,
            ssh::scan_docker_containers,
            ssh::install_docker_engine,
            ssh::control_docker_container,
            ssh::scan_docker_swarm,
            ssh::init_docker_swarm,
            ssh::join_node_to_swarm,
            ssh::leave_docker_swarm,
            ssh::scan_server_mail_stack,
            ssh::install_server_mail_stack,
            ssh::create_server_mailbox,
            ssh::delete_server_mailbox,
            ssh::generate_domain_dkim_and_dns,
            ssh::upload_remote_file_base64,
            ssh::download_remote_file_base64,
            ssh::transfer_file_between_servers,
            ssh::scan_cron_and_backups,
            ssh::add_server_cron_job,
            ssh::delete_server_cron_job,
            ssh::configure_site_db_backup,
            ssh::scan_ubuntu_health_and_stack,
            ssh::run_ubuntu_os_upgrade,
            ssh::install_ubuntu_dev_package,
            ssh::provision_scc_sudoers,
            ssh::restart_mail_service,
            vault::list_profiles,
            vault::create_profile_with_key,
            vault::delete_profile,
            vault::save_ai_api_key,
            vault::get_ai_api_key,
            vault::delete_ai_api_key,
            probe_local_ollama,
            ask_ai_copilot,
            get_admin_profile,
            set_admin_profile,
            get_server_snapshots,
            save_server_snapshot,
            state_store::load_audit_memory,
            state_store::append_audit_memory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

