import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';

export interface ProvisionLog {
  step: string;
  line: string;
  is_error: boolean;
}

export interface ServerProfile {
  id: string;
  label: string;
  host: string;
  port: number;
  username: string;
  key_id: string;
  public_key: string;
}

export async function verifyAndConnect(host: string, username: string): Promise<string> {
  return invoke<string>('verify_and_connect', { host, username });
}

export async function runSshScript(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  script: string;
}): Promise<string> {
  return invoke<string>('run_ssh_script', {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    script: params.script,
  });
}


export async function connectWithVaultKey(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>('connect_with_vault_key', {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function listProfiles(): Promise<ServerProfile[]> {
  return invoke<ServerProfile[]>('list_profiles');
}

export async function createProfileWithKey(params: {
  label: string;
  host: string;
  port: number;
  username: string;
}): Promise<ServerProfile> {
  return invoke<ServerProfile>('create_profile_with_key', params);
}

export async function deleteProfile(id: string): Promise<void> {
  return invoke<void>('delete_profile', { id });
}

export interface DomainSite {
  primary_domain: string;
  aliases: string[];
  listen_ports: string[];
  owner_user: string;
  has_https: boolean;
  redirects_to_https: boolean;
  upstream_or_root: string;
  config_source: string;
  ssl_cert_path: string | null;
  ssl_expires_at: string | null;
  ssl_days_remaining: number | null;
  ssl_status: "valid" | "expiring" | "expired" | "none";
}

export interface DomainInventoryReport {
  nginx_running: boolean;
  nginx_config_valid: boolean;
  raw_error: string | null;
  sites: DomainSite[];
  certbot_timer_active: boolean;
}

export async function scanServerDomains(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<DomainInventoryReport> {
  return invoke<DomainInventoryReport>('scan_server_domains', {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function onProvisionLog(
  callback: (log: ProvisionLog) => void
): Promise<UnlistenFn> {
  return listen<ProvisionLog>('provision-log', (event) => {
    callback(event.payload);
  });
}

export interface AuditCheckItem {
  id: string;
  category: string;
  title: string;
  status: "pass" | "warn" | "fail" | "info";
  detail: string;
  remediation: string | null;
}

export interface DomainAuditResult {
  domain: string;
  has_https: boolean;
  redirects_to_https: boolean;
  ssl_status: string;
  ssl_days_remaining: number | null;
  hsts_enabled: boolean;
  dotenv_exposed: boolean;
  overall_grade: "A" | "B" | "C" | "F";
  notes: string[];
}

export interface ServerAuditReport {
  security_score: number;
  hostname: string;
  uptime: string;
  load_average: string;
  memory_summary: string;
  disk_summary: string;
  ufw_active: boolean;
  fail2ban_active: boolean;
  fail2ban_jails: string[];
  listening_ports: string[];
  checks: AuditCheckItem[];
  domain_audits: DomainAuditResult[];
}

export async function runSecurityAudit(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domains: DomainSite[];
}): Promise<ServerAuditReport> {
  return invoke<ServerAuditReport>("run_security_audit", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domains: params.domains,
  });
}

export interface ServerUserAccount {
  username: string;
  uid: number;
  gid: number;
  home_dir: string;
  shell: string;
  has_sudo: boolean;
  ssh_keys_count: number;
  is_locked: boolean;
  owned_domains: string[];
  role_label: string;
}

export interface UserInventoryReport {
  users: ServerUserAccount[];
}

export async function scanServerUsers(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domains: DomainSite[];
}): Promise<UserInventoryReport> {
  return invoke<UserInventoryReport>("scan_server_users", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domains: params.domains,
  });
}

export async function createServerSiteUser(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  new_username: string;
  grant_sudo: boolean;
  ssh_public_key?: string;
  assigned_domain?: string;
  isolation_mode?: "sftp_chroot" | "scoped_shell" | "sudo_admin";
}): Promise<string> {
  return invoke<string>("create_server_site_user", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    newUsername: params.new_username,
    grantSudo: params.grant_sudo,
    sshPublicKey: params.ssh_public_key || null,
    assignedDomain: params.assigned_domain || null,
    isolationMode: params.isolation_mode || null,
  });
}

export interface DatabaseEntry {
  engine: "postgresql" | "mariadb";
  name: string;
  owner: string;
  size: string;
}

export interface DatabaseUserEntry {
  engine: "postgresql" | "mariadb";
  username: string;
  host_or_attrs: string;
}

export interface EngineStatus {
  installed: boolean;
  running: boolean;
  version: string;
  bind_scope: "localhost" | "public" | "unknown";
}

export interface DatabaseInventoryReport {
  postgres: EngineStatus;
  mariadb: EngineStatus;
  databases: DatabaseEntry[];
  db_users: DatabaseUserEntry[];
}

export async function scanServerDatabases(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<DatabaseInventoryReport> {
  return invoke<DatabaseInventoryReport>("scan_server_databases", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installDatabaseEngine(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  engine: "postgresql" | "mariadb";
}): Promise<string> {
  return invoke<string>("install_database_engine", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    engine: params.engine,
  });
}

export async function createDatabaseAndUser(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  engine: "postgresql" | "mariadb";
  db_name: string;
  db_user: string;
  db_password: string;
}): Promise<string> {
  return invoke<string>("create_database_and_user", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    engine: params.engine,
    dbName: params.db_name,
    dbUser: params.db_user,
    dbPassword: params.db_password,
  });
}

export async function updateServerUserPassword(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  target_user: string;
  new_password: string;
}): Promise<string> {
  return invoke<string>("update_server_user_password", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    targetUser: params.target_user,
    newPassword: params.new_password,
  });
}

export async function toggleServerUserSudo(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  target_user: string;
  grant_sudo: boolean;
}): Promise<string> {
  return invoke<string>("toggle_server_user_sudo", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    targetUser: params.target_user,
    grantSudo: params.grant_sudo,
  });
}

export async function updateDatabaseUserPassword(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  engine: "postgresql" | "mariadb";
  db_user: string;
  new_password: string;
}): Promise<string> {
  return invoke<string>("update_database_user_password", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    engine: params.engine,
    dbUser: params.db_user,
    newPassword: params.new_password,
  });
}

export interface OllamaStatus {
  reachable: boolean;
  endpoint: string;
  models: string[];
}

export interface AiChatRequest {
  provider: "ollama" | "openai" | "anthropic" | "gemini";
  model: string;
  endpoint?: string;
  api_key?: string;
  user_prompt: string;
  server_context?: string;
  /** Ollama two-stage "double-chain" pipeline (Stage 1 triage → VRAM clear → Stage 2 planner). */
  double_chain?: boolean;
  /** Stage 1 triage model for double-chain mode (default "qwen2.5:3b"). */
  triage_model?: string;
  /** camelCase aliases accepted by the Rust command via serde alias. */
  doubleChain?: boolean;
  triageModel?: string;
}

export interface AiChatResponse {
  provider: string;
  model: string;
  reply: string;
}

export async function probeLocalOllama(endpoint?: string): Promise<OllamaStatus> {
  return invoke<OllamaStatus>("probe_local_ollama", {
    endpoint: endpoint || null,
  });
}

export async function askAiCopilot(
  request: AiChatRequest
): Promise<AiChatResponse> {
  return invoke<AiChatResponse>("ask_ai_copilot", { request });
}

export interface AdminProfileConfig {
  experience_level: "novice" | "advanced";
  default_ai_provider: "ollama" | "openai" | "anthropic" | "gemini";
  default_ollama_endpoint: string;
  default_ollama_model: string;
  sysadmin_notes: string[];
  optional_postgres_dsn: string | null;
}

export interface ServerStateSnapshot {
  profile_id: string;
  last_seen_at: string;
  os_summary: string;
  uptime: string;
  load_average: string;
  memory_summary: string;
  disk_summary: string;
  security_score: number | null;
  domain_count: number;
  last_ai_summary: string | null;
}

export async function getAdminProfile(): Promise<AdminProfileConfig> {
  return invoke<AdminProfileConfig>("get_admin_profile");
}

export async function setAdminProfile(
  config: AdminProfileConfig
): Promise<void> {
  return invoke<void>("set_admin_profile", { config });
}

export async function getServerSnapshots(): Promise<
  Record<string, ServerStateSnapshot>
> {
  return invoke<Record<string, ServerStateSnapshot>>("get_server_snapshots");
}

export async function saveServerSnapshot(
  snapshot: ServerStateSnapshot
): Promise<void> {
  return invoke<void>("save_server_snapshot", { snapshot });
}

export interface ProvisionDomainRequest {
  domain: string;
  include_www: boolean;
  owner_user: string;
  site_type: "static" | "proxy" | "drupal" | "nextjs" | "django";
  proxy_port?: number;
  create_dns_zone: boolean;
  target_ip?: string;
  enable_ssl: boolean;
  certbot_email?: string;
  // Unified Create Website / Subdomain wizard extensions (optional for backward compat)
  bind_ip?: string;
  site_root?: string;
  create_user?: boolean;
  starter?: "index-html" | "index-php" | "app-dir" | "none";
}

export async function provisionServerDomain(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  request: ProvisionDomainRequest;
}): Promise<string> {
  return invoke<string>("provision_server_domain", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    request: params.request,
  });
}

export interface FirewallRuleInput {
  port?: number;
  protocol: "tcp" | "udp" | "any";
  source_ip?: string;
  action: "allow" | "deny" | "reject";
  zone?: string;
  comment?: string;
}

export interface FirewallExecutionPlan {
  transaction_id: string;
  backend: "ufw" | "firewalld";
  summary: string;
  preview_commands: string[];
  rollback_commands: string[];
  wrapped_execution_script: string;
  confirm_command: string;
}

export async function getFirewallExecutionPlan(
  backend: "ufw" | "firewalld",
  rule: FirewallRuleInput,
  operation: "add" | "remove" = "add"
): Promise<FirewallExecutionPlan> {
  return await invoke<FirewallExecutionPlan>("run_engine_action", {
    payload: {
      action: "firewall.execution_plan",
      backend,
      operation,
      rule,
    },
  });
}


export async function removeServerNetplanIp(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  cidr_ip: string;
  primary_ip: string;
}): Promise<string> {
  return invoke<string>("remove_server_netplan_ip", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    cidrIp: params.cidr_ip,
    primaryIp: params.primary_ip,
  });
}

export async function assignDomainToIp(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  target_ip: string;
  update_dns: boolean;
}): Promise<string> {
  return invoke<string>("assign_domain_to_ip", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    targetIp: params.target_ip,
    updateDns: params.update_dns,
  });
}

export interface NetworkInterfaceInfo {
  iface: string;
  ipv4_addresses: string[];
  ipv6_addresses: string[];
}

export interface DnsZoneSummary {
  domain: string;
  zone_file: string;
  record_count: number;
}

export interface NetworkDnsReport {
  primary_public_ip: string;
  interfaces: NetworkInterfaceInfo[];
  netplan_files: string[];
  netplan_preview: string;
  bind_installed: boolean;
  bind_running: boolean;
  dns_zones: DnsZoneSummary[];
}

export async function scanServerNetworkDns(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<NetworkDnsReport> {
  return invoke<NetworkDnsReport>("scan_server_network_dns", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export interface ServerIpList {
  primary_ipv4: string;
  ipv4: string[];
  ipv6: string[];
}

/** Lightweight global IPv4/IPv6 inventory for the Create Website/Subdomain Bind IP dropdown. */
export async function listServerIps(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<ServerIpList> {
  return invoke<ServerIpList>("list_server_ips", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function addServerNetplanIp(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  iface: string;
  cidr_ip: string;
}): Promise<string> {
  return invoke<string>("add_server_netplan_ip", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    iface: params.iface,
    cidrIp: params.cidr_ip,
  });
}

export async function createServerDnsZone(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  target_ip: string;
  enable_mail_mx: boolean;
}): Promise<string> {
  return invoke<string>("create_server_dns_zone", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    targetIp: params.target_ip,
    enableMailMx: params.enable_mail_mx,
  });
}

// --- Safe Delete / Remove Helpers ---

export async function deleteServerSiteUser(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  target_user: string;
  remove_home: boolean;
}): Promise<string> {
  return invoke<string>("delete_server_site_user", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    targetUser: params.target_user,
    removeHome: params.remove_home,
  });
}

export async function deleteServerDomain(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  remove_dns_zone: boolean;
}): Promise<string> {
  return invoke<string>("delete_server_domain", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    removeDnsZone: params.remove_dns_zone,
  });
}

export async function deleteServerDatabase(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  engine: "postgresql" | "mariadb";
  db_name: string;
}): Promise<string> {
  return invoke<string>("delete_server_database", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    engine: params.engine,
    dbName: params.db_name,
  });
}

export async function fetchServerLogTail(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  log_target: "nginx-error" | "fail2ban" | "auth" | "ufw" | "systemd-errors";
}): Promise<string> {
  return invoke<string>("fetch_server_log_tail", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    logTarget: params.log_target,
  });
}

export interface UfwRuleItem {
  rule_number: number;
  to: string;
  action: string;
  from: string;
  raw_line: string;
}

export interface Fail2banJailStatus {
  name: string;
  currently_failed: number;
  total_failed: number;
  currently_banned: number;
  total_banned: number;
  banned_ips: string[];
}

export interface FirewallSecurityReport {
  ufw_installed: boolean;
  ufw_active: boolean;
  default_incoming: string;
  rules: UfwRuleItem[];
  fail2ban_installed: boolean;
  fail2ban_running: boolean;
  jails: Fail2banJailStatus[];
}

export async function scanFirewallFail2ban(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<FirewallSecurityReport> {
  return invoke<FirewallSecurityReport>("scan_firewall_fail2ban", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function addUfwPortRule(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  target_port: number;
  protocol: "tcp" | "udp" | "any";
  action: "allow" | "deny";
  source_ip?: string;
}): Promise<string> {
  return invoke<string>("add_ufw_port_rule", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    targetPort: params.target_port,
    protocol: params.protocol,
    action: params.action,
    sourceIp: params.source_ip || null,
  });
}

export async function deleteUfwPortRule(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  rule_number: number;
  rule_target: string;
}): Promise<string> {
  return invoke<string>("delete_ufw_port_rule", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    ruleNumber: params.rule_number,
    ruleTarget: params.rule_target,
  });
}

export async function controlFail2ban(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  action: "reload" | "unban" | "ban" | "sync_threat_blocklist";
  jail?: string;
  ip?: string;
}): Promise<string> {
  return invoke<string>("control_fail2ban", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    action: params.action,
    jail: params.jail || null,
    ip: params.ip || null,
  });
}

export interface RemoteFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  permissions: string;
  owner: string;
  group: string;
  modified: string;
}

export interface DirectoryListingReport {
  current_path: string;
  parent_path: string;
  entries: RemoteFileEntry[];
}

export async function listRemoteDirectory(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
}): Promise<DirectoryListingReport> {
  return invoke<DirectoryListingReport>("list_remote_directory", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
  });
}

export async function readRemoteFile(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
}): Promise<string> {
  return invoke<string>("read_remote_file", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
  });
}

export async function writeRemoteFile(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
  content: string;
}): Promise<string> {
  return invoke<string>("write_remote_file", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
    content: params.content,
  });
}

export async function createRemoteDirectory(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
}): Promise<string> {
  return invoke<string>("create_remote_directory", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
  });
}

export async function deleteRemotePath(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
}): Promise<string> {
  return invoke<string>("delete_remote_path", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
  });
}

export async function chownRemotePath(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
  owner: string;
}): Promise<string> {
  return invoke<string>("chown_remote_path", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
    owner: params.owner,
  });
}

export interface TerminalExecResult {
  command: string;
  cwd: string;
  stdout: string;
  exit_code: number;
  duration_ms: number;
}

export async function execSshTerminalCommand(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  command: string;
  current_dir: string;
  use_sudo: boolean;
}): Promise<TerminalExecResult> {
  return invoke<TerminalExecResult>("exec_ssh_terminal_command", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    command: params.command,
    currentDir: params.current_dir,
    useSudo: params.use_sudo,
  });
}

export interface Pm2ProcessInfo {
  pm_id: number;
  name: string;
  status: string;
  cpu: number;
  memory_mb: number;
  restarts: number;
  uptime_ms: number;
  script_path: string;
  exec_user: string;
}

export interface Pm2InventoryReport {
  node_installed: boolean;
  node_version: string;
  pm2_installed: boolean;
  pm2_version: string;
  processes: Pm2ProcessInfo[];
}

export async function scanPm2Processes(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<Pm2InventoryReport> {
  return invoke<Pm2InventoryReport>("scan_pm2_processes", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installPm2Runtime(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("install_pm2_runtime", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function controlPm2Process(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  action: "start" | "restart" | "stop" | "delete" | "save" | "logs";
  target?: string;
}): Promise<string> {
  return invoke<string>("control_pm2_process", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    action: params.action,
    target: params.target || null,
  });
}
export interface EnvVarEntry {
  key: string;
  value: string;
  is_secret: boolean;
}

export interface DomainEnvReport {
  env_path: string;
  exists: boolean;
  owner: string;
  entries: EnvVarEntry[];
}

export async function readDomainEnvFile(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  env_path: string;
}): Promise<DomainEnvReport> {
  return invoke<DomainEnvReport>("read_domain_env_file", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    envPath: params.env_path,
  });
}

export async function writeDomainEnvFile(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  env_path: string;
  entries: EnvVarEntry[];
  owner_user?: string;
}): Promise<string> {
  return invoke<string>("write_domain_env_file", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    envPath: params.env_path,
    entries: params.entries,
    ownerUser: params.owner_user || null,
  });
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  status: string;
  state: string;
  ports: string;
  cpu_percent: string;
  memory_usage: string;
}

export interface DockerInventoryReport {
  docker_installed: boolean;
  daemon_running: boolean;
  docker_version: string;
  compose_version: string;
  swarm_active: boolean;
  containers: DockerContainerInfo[];
}

export async function scanDockerContainers(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<DockerInventoryReport> {
  return invoke<DockerInventoryReport>("scan_docker_containers", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installDockerEngine(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("install_docker_engine", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function controlDockerContainer(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  action: "start" | "stop" | "restart" | "remove" | "logs";
  container_name: string;
}): Promise<string> {
  return invoke<string>("control_docker_container", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    action: params.action,
    containerName: params.container_name,
  });
}
export interface SwarmNodeInfo {
  id: string;
  hostname: string;
  status: string;
  availability: string;
  manager_status: string;
  engine_version: string;
}

export interface SwarmClusterReport {
  local_state: string;
  is_manager: boolean;
  advertise_addr: string;
  worker_join_token: string;
  manager_join_token: string;
  nodes: SwarmNodeInfo[];
}

export async function scanDockerSwarm(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<SwarmClusterReport> {
  return invoke<SwarmClusterReport>("scan_docker_swarm", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function initDockerSwarm(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  advertise_ip: string;
  open_ufw_ports: boolean;
}): Promise<string> {
  return invoke<string>("init_docker_swarm", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    advertiseIp: params.advertise_ip,
    openUfwPorts: params.open_ufw_ports,
  });
}

export async function joinNodeToSwarm(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  manager_addr: string;
  join_token: string;
}): Promise<string> {
  return invoke<string>("join_node_to_swarm", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    managerAddr: params.manager_addr,
    joinToken: params.join_token,
  });
}

export async function leaveDockerSwarm(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  force: boolean;
}): Promise<string> {
  return invoke<string>("leave_docker_swarm", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    force: params.force,
  });
}
export interface MailboxEntry {
  email: string;
  domain: string;
  maildir: string;
}

export interface MailStackReport {
  postfix_installed: boolean;
  postfix_running: boolean;
  dovecot_installed: boolean;
  dovecot_running: boolean;
  opendkim_installed: boolean;
  opendkim_running: boolean;
  primary_ip: string;
  ptr_hostname: string;
  mailboxes: MailboxEntry[];
}

export interface DomainMailDnsRecords {
  domain: string;
  mail_host: string;
  server_ip: string;
  mx_record: string;
  spf_record: string;
  dkim_selector: string;
  dkim_txt_record: string;
  dmarc_record: string;
  injected_into_bind9: boolean;
}

export async function scanServerMailStack(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<MailStackReport> {
  return invoke<MailStackReport>("scan_server_mail_stack", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installServerMailStack(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  mail_hostname: string;
}): Promise<string> {
  return invoke<string>("install_server_mail_stack", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    mailHostname: params.mail_hostname,
  });
}

export async function createServerMailbox(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  email: string;
  password: string;
}): Promise<string> {
  return invoke<string>("create_server_mailbox", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    email: params.email,
    password: params.password,
  });
}

export async function deleteServerMailbox(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  email: string;
  purge_files: boolean;
}): Promise<string> {
  return invoke<string>("delete_server_mailbox", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    email: params.email,
    purgeFiles: params.purge_files,
  });
}

export async function generateDomainDkimAndDns(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  server_ip: string;
  inject_bind9: boolean;
}): Promise<DomainMailDnsRecords> {
  return invoke<DomainMailDnsRecords>("generate_domain_dkim_and_dns", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    serverIp: params.server_ip,
    injectBind9: params.inject_bind9,
  });
}

export async function saveAiApiKey(
  provider: "openai" | "anthropic" | "gemini",
  apiKey: string
): Promise<void> {
  return invoke<void>("save_ai_api_key", { provider, apiKey });
}

export async function getAiApiKey(
  provider: "openai" | "anthropic" | "gemini"
): Promise<string | null> {
  return invoke<string | null>("get_ai_api_key", { provider });
}

export async function deleteAiApiKey(
  provider: "openai" | "anthropic" | "gemini"
): Promise<void> {
  return invoke<void>("delete_ai_api_key", { provider });
}

export async function uploadRemoteFileBase64(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  dest_path: string;
  base64_data: string;
}): Promise<string> {
  return invoke<string>("upload_remote_file_base64", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    destPath: params.dest_path,
    base64Data: params.base64_data,
  });
}

export async function downloadRemoteFileBase64(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
}): Promise<string> {
  return invoke<string>("download_remote_file_base64", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
  });
}
export interface CronJobItem {
  id: number;
  owner: string;
  schedule: string;
  command: string;
  raw_line: string;
}

export interface BackupArchiveItem {
  filename: string;
  full_path: string;
  size_human: string;
  created_at: string;
}

export interface CronBackupReport {
  cron_jobs: CronJobItem[];
  backups: BackupArchiveItem[];
}

export async function scanCronAndBackups(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<CronBackupReport> {
  return invoke<CronBackupReport>("scan_cron_and_backups", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function addServerCronJob(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  owner: "user" | "root";
  schedule: string;
  command: string;
}): Promise<string> {
  return invoke<string>("add_server_cron_job", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    owner: params.owner,
    schedule: params.schedule,
    command: params.command,
  });
}

export async function deleteServerCronJob(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  owner: string;
  raw_line: string;
}): Promise<string> {
  return invoke<string>("delete_server_cron_job", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    owner: params.owner,
    rawLine: params.raw_line,
  });
}

export async function configureSiteDbBackup(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  label: string;
  source_dir: string;
  db_engine: "none" | "postgresql" | "mariadb";
  db_name: string;
  retention_days: number;
  cron_schedule?: string;
  run_now: boolean;
}): Promise<string> {
  return invoke<string>("configure_site_db_backup", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    label: params.label,
    sourceDir: params.source_dir,
    dbEngine: params.db_engine,
    dbName: params.db_name,
    retentionDays: params.retention_days,
    cronSchedule: params.cron_schedule || null,
    runNow: params.run_now,
  });
}

export interface DevPackageStatus {
  id: string;
  label: string;
  description: string;
  installed: boolean;
  version: string;
}

export interface UbuntuHealthReport {
  is_ubuntu: boolean;
  pretty_name: string;
  version_id: string;
  codename: string;
  is_lts: boolean;
  is_latest_lts: boolean;
  kernel: string;
  upgradable_packages: number;
  security_updates: number;
  reboot_required: boolean;
  packages: DevPackageStatus[];
}

export async function scanUbuntuHealthAndStack(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<UbuntuHealthReport> {
  return invoke<UbuntuHealthReport>("scan_ubuntu_health_and_stack", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function runUbuntuOsUpgrade(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("run_ubuntu_os_upgrade", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installUbuntuDevPackage(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  package_id: string;
}): Promise<string> {
  return invoke<string>("install_ubuntu_dev_package", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    packageId: params.package_id,
  });
}

export async function provisionSccSudoers(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("provision_scc_sudoers", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function restartMailService(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  service: "postfix" | "dovecot" | "opendkim";
}): Promise<string> {
  return invoke<string>("restart_mail_service", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    service: params.service,
  });
}

/** Renders the Thunderbird/Android autoconfig XML (config-v1.1.xml) for preview. */
export async function renderMailAutoconfigXml(params: {
  domain: string;
  mail_hostname?: string;
}): Promise<string> {
  return invoke<string>("render_mail_autoconfig_xml", {
    domain: params.domain,
    mailHostname: params.mail_hostname ?? null,
  });
}

/** Publishes /.well-known/autoconfig/mail/config-v1.1.xml on the domain's Nginx vhost. */
export async function publishMailAutoconfig(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  mail_hostname?: string;
}): Promise<string> {
  return invoke<string>("publish_mail_autoconfig", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    mailHostname: params.mail_hostname ?? null,
  });
}


export interface VirtualMailbox {
  email: string;
  domain: string;
  user: string;
  quota: string;
  usedBytes: number;
  forwardTo: string[];
  hasLocalInbox: boolean;
}

export interface VirtualDomain {
  domain: string;
  catchAllForward: string | null;
  mailboxes: VirtualMailbox[];
}

export interface MailInventory {
  domains: VirtualDomain[];
  defaultQuota: string;
}

export async function getMailInventory(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<MailInventory> {
  return invoke<MailInventory>("get_mail_inventory", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function saveVirtualDomain(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  catchAllForward?: string | null;
}): Promise<string> {
  return invoke<string>("save_virtual_domain", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    req: {
      domain: params.domain,
      catchAllForward: params.catchAllForward || null,
    },
  });
}

export async function deleteVirtualDomain(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  deleteMailData: boolean;
}): Promise<string> {
  return invoke<string>("delete_virtual_domain", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    deleteMailData: params.deleteMailData,
  });
}

export async function saveVirtualMailbox(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  email: string;
  password?: string;
  quota: string;
  forwardTo: string[];
  keepLocalCopy: boolean;
}): Promise<string> {
  return invoke<string>("save_virtual_mailbox", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    req: {
      email: params.email,
      password: params.password || null,
      quota: params.quota,
      forwardTo: params.forwardTo,
      keepLocalCopy: params.keepLocalCopy,
    },
  });
}

export async function deleteVirtualMailbox(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  email: string;
  deleteMailData: boolean;
}): Promise<string> {
  return invoke<string>("delete_virtual_mailbox", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    email: params.email,
    deleteMailData: params.deleteMailData,
  });
}

export interface DnsCheckItem {
  recordType: string;
  status: "pass" | "warn" | "fail";
  foundValue: string;
  expectedHint: string;
  aiAdvice: string;
}

export interface DomainDnsHealthReport {
  domain: string;
  serverIp: string;
  hostname: string;
  checks: DnsCheckItem[];
  score: number;
}

export async function checkMailDnsHealth(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
}): Promise<DomainDnsHealthReport> {
  return invoke<DomainDnsHealthReport>("check_mail_dns_health", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
  });
}

export interface EcosystemAppEntry {
  name: string;
  script: string;
  args: string;
  cwd: string;
  execMode: "fork" | "cluster" | string;
  instances: string;
  autorestart: boolean;
  env: Record<string, string>;
}

export interface EcosystemFile {
  path: string;
  apps: EcosystemAppEntry[];
}

export async function scanPm2Ecosystems(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  extraPaths?: string[];
}): Promise<EcosystemFile[]> {
  return invoke<EcosystemFile[]>("scan_pm2_ecosystems", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    extraPaths: params.extraPaths || [],
  });
}

export async function discoverProjectEnvFiles(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain?: string;
  extraPaths?: string[];
}): Promise<string[]> {
  return invoke<string[]>("discover_project_env_files", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain || null,
    extraPaths: params.extraPaths || [],
  });
}

export async function savePm2Ecosystem(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
  apps: EcosystemAppEntry[];
  startOrReload: boolean;
}): Promise<string> {
  return invoke<string>("save_pm2_ecosystem", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    req: {
      path: params.path,
      apps: params.apps,
      startOrReload: params.startOrReload,
    },
  });
}

export async function controlPm2Ecosystem(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  path: string;
  action: "startOrReload" | "restart" | "stop";
}): Promise<string> {
  return invoke<string>("control_pm2_ecosystem", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    path: params.path,
    action: params.action,
  });
}

export async function editUfwPortRule(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  old_rule_number: number;
  old_rule_target: string;
  target_port: number;
  protocol: "tcp" | "udp" | "any";
  action: "allow" | "deny";
  source_ip?: string;
}): Promise<string> {
  return invoke<string>("edit_ufw_port_rule", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    oldRuleNumber: params.old_rule_number,
    oldRuleTarget: params.old_rule_target,
    targetPort: params.target_port,
    protocol: params.protocol,
    action: params.action,
    sourceIp: params.source_ip || null,
  });
}

export interface AuditMemoryEntry {
  profileId: string;
  recordedAt: string;
  category: string;
  summary: string;
  detailsJson: string;
}

export async function loadAuditMemory(profileId: string): Promise<AuditMemoryEntry[]> {
  return invoke<AuditMemoryEntry[]>("load_audit_memory", { profileId });
}

export async function appendAuditMemory(entry: AuditMemoryEntry): Promise<void> {
  return invoke<void>("append_audit_memory", { entry });
}

export interface SelfCheckItem {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail";
  detail: string;
  remediation: string;
}

export interface SccSelfHealthReport {
  checkedAt: string;
  appDataPath: string;
  overallScore: number;
  items: SelfCheckItem[];
  jsonFiles: string[];
}

export async function runSccSelfHealthAudit(
  autoHarden = true
): Promise<SccSelfHealthReport> {
  return invoke<SccSelfHealthReport>("run_scc_self_health_audit", {
    autoHarden,
  });
}

export async function exportEncryptedSccBackup(params: {
  passphrase: string;
  includePrivateKeys: boolean;
}): Promise<string> {
  return invoke<string>("export_encrypted_scc_backup", {
    passphrase: params.passphrase,
    includePrivateKeys: params.includePrivateKeys,
  });
}

export async function importEncryptedSccBackup(params: {
  passphrase: string;
  backupJson: string;
}): Promise<string> {
  return invoke<string>("import_encrypted_scc_backup", {
    passphrase: params.passphrase,
    backupJson: params.backupJson,
  });
}

export interface SystemdUnitItem {
  unit: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabledState: string;
  description: string;
}

export interface DomainDiskUsageItem {
  domain: string;
  path: string;
  ownerUser: string;
  webUsedMb: number;
  mailUsedMb: number;
  fsQuotaLimitMb: number | null;
  fsQuotaUsedMb: number | null;
}

export interface SystemdAndQuotaReport {
  services: SystemdUnitItem[];
  fsQuotaSupported: boolean;
  rootDiskSummary: string;
  domainUsage: DomainDiskUsageItem[];
}

export async function scanSystemdAndQuotas(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<SystemdAndQuotaReport> {
  return invoke<SystemdAndQuotaReport>("scan_systemd_and_quotas", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function controlSystemdUnit(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  unit: string;
  action: "start" | "stop" | "restart" | "enable" | "disable";
}): Promise<string> {
  return invoke<string>("control_systemd_unit", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    unit: params.unit,
    action: params.action,
  });
}

export async function fetchSystemdUnitLogs(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  unit: string;
}): Promise<string> {
  return invoke<string>("fetch_systemd_unit_logs", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    unit: params.unit,
  });
}

export async function setLinuxUserDiskQuota(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  linuxUser: string;
  limitMb: number;
}): Promise<string> {
  return invoke<string>("set_linux_user_disk_quota", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    linuxUser: params.linuxUser,
    limitMb: params.limitMb,
  });
}

export interface ExtensionStatusItem {
  id: string;
  name: string;
  category: "dns" | "access" | "security" | "devops" | string;
  installed: boolean;
  versionOrDetail: string;
  ramImpact: string;
  description: string;
}

export interface CloudflareDnsRecord {
  id: string;
  recordType: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
}

export async function scanServerExtensions(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<ExtensionStatusItem[]> {
  return invoke<ExtensionStatusItem[]>("scan_server_extensions", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function installServerExtension(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  extensionId: string;
}): Promise<string> {
  return invoke<string>("install_server_extension", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    extensionId: params.extensionId,
  });
}

export async function runExtensionScan(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  scannerId: string;
  target: string;
}): Promise<string> {
  return invoke<string>("run_extension_scan", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    scannerId: params.scannerId,
    target: params.target,
  });
}

export async function saveCloudflareToken(token: string): Promise<string> {
  return invoke<string>("save_cloudflare_token", { token });
}

export async function listCloudflareZoneRecords(
  zoneId: string
): Promise<CloudflareDnsRecord[]> {
  return invoke<CloudflareDnsRecord[]>("list_cloudflare_zone_records", { zoneId });
}

export async function upsertCloudflareDnsRecord(params: {
  zoneId: string;
  recordId?: string | null;
  recordType: string;
  name: string;
  content: string;
  ttl?: number;
  proxied?: boolean;
  priority?: number;
}): Promise<string> {
  return invoke<string>("upsert_cloudflare_dns_record", {
    req: {
      zoneId: params.zoneId,
      recordId: params.recordId || null,
      recordType: params.recordType,
      name: params.name,
      content: params.content,
      ttl: params.ttl ?? 1,
      proxied: params.proxied ?? false,
      priority: params.priority ?? null,
    },
  });
}

export async function deleteCloudflareDnsRecord(
  zoneId: string,
  recordId: string
): Promise<string> {
  return invoke<string>("delete_cloudflare_dns_record", {
    zoneId,
    recordId,
  });
}


export interface SslCertItem {
  certName: string;
  domains: string[];
  expiryDate: string;
  daysRemaining: number;
  status: "healthy" | "expiring_soon" | "expired" | string;
  certPath: string;
}

export interface SslInventoryReport {
  certbotInstalled: boolean;
  autoRenewTimerActive: boolean;
  nextTimerRun: string;
  certificates: SslCertItem[];
}

export async function scanSslCertificates(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<SslInventoryReport> {
  return invoke<SslInventoryReport>("scan_ssl_certificates", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function renewSslCertificate(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  certName?: string | null;
}): Promise<string> {
  return invoke<string>("renew_ssl_certificate", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    certName: params.certName || null,
  });
}

export async function enableCertbotAutoRenew(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("enable_certbot_auto_renew", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export interface BindZoneRecord {
  id: number;
  name: string;
  ttl: string;
  recordType: string;
  priority: number | null;
  value: string;
  rawLine: string;
}

export async function getBindZoneRecords(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  zoneFile: string;
}): Promise<BindZoneRecord[]> {
  return invoke<BindZoneRecord[]>("get_bind_zone_records", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    zoneFile: params.zoneFile,
  });
}

export async function saveBindZoneRecord(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  zoneFile: string;
  recordId?: number | null;
  name: string;
  ttl?: string;
  recordType: string;
  priority?: number | null;
  value: string;
}): Promise<string> {
  return invoke<string>("save_bind_zone_record", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    req: {
      domain: params.domain,
      zoneFile: params.zoneFile,
      recordId: params.recordId ?? null,
      name: params.name,
      ttl: params.ttl ?? "3600",
      recordType: params.recordType,
      priority: params.priority ?? null,
      value: params.value,
    },
  });
}

export async function deleteBindZoneRecord(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  zoneFile: string;
  recordId: number;
}): Promise<string> {
  return invoke<string>("delete_bind_zone_record", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    zoneFile: params.zoneFile,
    recordId: params.recordId,
  });
}

export async function addServerNetplanCidrBlock(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  iface: string;
  cidrBlock: string;
  expandSubnetHosts: boolean;
}): Promise<string> {
  return invoke<string>("add_server_netplan_cidr_block", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    iface: params.iface,
    cidrBlock: params.cidrBlock,
    expandSubnetHosts: params.expandSubnetHosts,
  });
}

export interface Ipv6StackStatus {
  ipv6Enabled: boolean;
  globalIpv6Addresses: string[];
  defaultIpv6Gateway: string;
  postfixInetProtocols: string;
}

export async function getIpv6StackStatus(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<Ipv6StackStatus> {
  return invoke<Ipv6StackStatus>("get_ipv6_stack_status", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function setIpv6StackEnabled(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  enabled: boolean;
  keepPostfixIpv4Only: boolean;
}): Promise<string> {
  return invoke<string>("set_ipv6_stack_enabled", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    enabled: params.enabled,
    keepPostfixIpv4Only: params.keepPostfixIpv4Only,
  });
}

export async function addServerNetplanIpv6(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  iface: string;
  ipv6Cidr: string;
}): Promise<string> {
  return invoke<string>("add_server_netplan_ipv6", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    iface: params.iface,
    ipv6Cidr: params.ipv6Cidr,
  });
}

export async function getServerHostname(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<string> {
  return invoke<string>("get_server_hostname", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
  });
}

export async function setServerHostname(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  newHostname: string;
  syncPostfixMyhostname: boolean;
}): Promise<string> {
  return invoke<string>("set_server_hostname", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    newHostname: params.newHostname,
    syncPostfixMyhostname: params.syncPostfixMyhostname,
  });
}

export async function deploySiteTemplate(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
  domain: string;
  siteRoot: string;
  ownerUser: string;
  templateId: "static-holder" | "wordpress" | "drupal" | "vite-spa";
  phpVersion?: string;
}): Promise<string> {
  return invoke<string>("deploy_site_template", {
    host: params.host,
    port: params.port,
    username: params.username,
    keyId: params.key_id,
    domain: params.domain,
    siteRoot: params.siteRoot,
    ownerUser: params.ownerUser,
    templateId: params.templateId,
    phpVersion: params.phpVersion || "8.3",
  });
}

export interface SccSiteManifest {
  domain: string;
  is_subdomain: boolean;
  parent_domain?: string | null;
  source_panel: "scc" | "cpanel" | "plesk" | "virtualmin" | "unknown";
  runtime: "static" | "php" | "node" | "python" | "docker";
  runtime_version: string;
  web_root_relpath: string;
  db_engine?: string | null;
  db_name?: string | null;
  db_dump_relpath?: string | null;
  nginx_conf_relpath: string;
  ssl_enabled: boolean;
  http3_enabled: boolean;
}

export interface ArchiveInspectionResult {
  detected_panel: "scc" | "cpanel" | "plesk" | "virtualmin" | "unknown";
  total_files: number;
  detected_web_root: string;
  detected_sql_dumps: string[];
  normalized_manifest: SccSiteManifest;
}

export interface SitePackPlan {
  domain: string;
  archive_path: string;
  execution_script: string;
}

export interface StagingClonePlan {
  summary: string;
  staging_domain: string;
  staging_dir: string;
  staging_db?: string | null;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function inspectMigrationArchive(
  archivePath: string,
  targetDomain: string
): Promise<ArchiveInspectionResult> {
  return await invoke<ArchiveInspectionResult>("run_engine_action", {
    payload: {
      action: "migrator.inspect_archive",
      archive_path: archivePath,
      target_domain: targetDomain,
    },
  });
}

export async function buildSitePackPlan(
  manifest: SccSiteManifest,
  siteDir: string,
  nginxConfPath: string,
  outputDir = "/tmp/scc_backups"
): Promise<SitePackPlan> {
  return await invoke<SitePackPlan>("run_engine_action", {
    payload: {
      action: "migrator.pack_site",
      manifest,
      site_dir: siteDir,
      nginx_conf_path: nginxConfPath,
      output_dir: outputDir,
    },
  });
}

export async function buildStagingClonePlan(params: {
  source_domain: string;
  source_dir: string;
  staging_domain: string;
  staging_dir: string;
  db_name?: string;
}): Promise<StagingClonePlan> {
  return await invoke<StagingClonePlan>("run_engine_action", {
    payload: {
      action: "migrator.staging_plan",
      ...params,
    },
  });
}

export interface SiteRestorePlan {
  domain: string;
  summary: string;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildSiteRestorePlan(params: {
  archive_path: string;
  domain: string;
  target_site_dir: string;
  target_nginx_path: string;
  db_name?: string;
  db_engine?: string;
}): Promise<SiteRestorePlan> {
  return await invoke<SiteRestorePlan>("run_engine_action", {
    payload: {
      action: "migrator.restore_site",
      archive_path: params.archive_path,
      domain: params.domain,
      target_site_dir: params.target_site_dir,
      target_nginx_path: params.target_nginx_path,
      db_name: params.db_name ?? null,
      db_engine: params.db_engine ?? null,
    },
  });
}

export interface FleetTransferEndpoint {
  host: string;
  port: number;
  username: string;
  key_id: string;
  remote_path: string;
}

export interface FleetTransferParams {
  source: FleetTransferEndpoint;
  target: FleetTransferEndpoint;
}

/** One-Click Fleet Transfer (hub relay): pulls `source.remote_path` into a local temp file in the
 *  hub's temp dir, streams it over SSH to `target.remote_path` (base64 + stdin), emits live
 *  "fleet-transfer" progress logs, and always deletes the local temp file afterward. */
export async function transferFileBetweenServers(
  params: FleetTransferParams
): Promise<string> {
  return invoke<string>("transfer_file_between_servers", {
    sourceHost: params.source.host,
    sourcePort: params.source.port,
    sourceUsername: params.source.username,
    sourceKeyId: params.source.key_id,
    sourcePath: params.source.remote_path,
    targetHost: params.target.host,
    targetPort: params.target.port,
    targetUsername: params.target.username,
    targetKeyId: params.target.key_id,
    targetPath: params.target.remote_path,
  });
}

export interface DnsMailAuditReport {
  domain: string;
  server_ip: string;
  expected_mail_hostname: string;
  healthy: boolean;
  records: {
    a: string[];
    mx: string[];
    spf: string[];
    dkim: string[];
    dmarc: string[];
    ptr: string[];
  };
  ptr_status: {
    has_ptr: boolean;
    matches_expected_hostname: boolean;
    forward_confirmed: boolean;
    arpa_name: string;
  };
  issues: string[];
  ptr_remediation: {
    subject: string;
    body: string;
    self_managed_dns_record: {
      type: string;
      name: string;
      value: string;
      ttl: number;
    };
  } | null;
}

export async function runDnsMailAudit(params: {
  domain: string;
  server_ip: string;
  mail_hostname?: string;
  dkim_selector?: string;
}): Promise<DnsMailAuditReport> {
  return await invoke<DnsMailAuditReport>("run_engine_action", {
    payload: {
      action: "diagnostics.dns_mail",
      ...params,
    },
  });
}

export interface FirewallBackendStatus {
  installed: ("ufw" | "firewalld")[];
  active: "ufw" | "firewalld" | "none";
  ufw_installed: boolean;
  ufw_active: boolean;
  firewalld_installed: boolean;
  firewalld_active: boolean;
  probe_script: string;
}

export async function detectServerFirewallBackend(params: {
  host: string;
  port: number;
  username: string;
  key_id: string;
}): Promise<FirewallBackendStatus> {
  // 1. Get the exact one-liner probe script from Python
  const init = await invoke<FirewallBackendStatus>("run_engine_action", {
    payload: { action: "firewall.parse_detection", raw_output: "" },
  });

  // 2. Execute it over your existing Rust SSH script runner
  const rawOutput = await runSshScript({
    ...params,
    script: init.probe_script,
  });

  // 3. Parse the output back through Python
  return await invoke<FirewallBackendStatus>("run_engine_action", {
    payload: { action: "firewall.parse_detection", raw_output: rawOutput },
  });
}

export async function getFirewallInstallPlan(
  target: "ufw" | "firewalld",
  osFamily: "debian" | "rhel" = "debian",
  sshPort = 22
): Promise<{ commands: string[] }> {
  return await invoke<{ commands: string[] }>("run_engine_action", {
    payload: {
      action: "firewall.install_plan",
      target,
      os_family: osFamily,
      ssh_port: sshPort,
    },
  });
}

export interface SmarthostPlan {
  summary: string;
  relay_target: string;
  preview_commands: string[];
  revert_commands: string[];
  wrapped_execution_script: string;
  wrapped_revert_script: string;
}

export async function buildSmarthostPlan(config: {
  relay_host: string;
  relay_port: number;
  username: string;
  password: string;
  test_recipient?: string;
}): Promise<SmarthostPlan> {
  return await invoke<SmarthostPlan>("run_engine_action", {
    payload: {
      action: "diagnostics.smarthost_plan",
      config,
    },
  });
}

export interface WireGuardInitPlan {
  summary: string;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export interface WireGuardPeerPlan {
  summary: string;
  peer_name: string;
  client_ip: string;
  tunnel_mode: string;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildWireGuardInitPlan(config?: {
  listen_port?: number;
  vpn_subnet?: string;
  server_vpn_ip?: string;
  dns_servers?: string;
}): Promise<WireGuardInitPlan> {
  return await invoke<WireGuardInitPlan>("run_engine_action", {
    payload: {
      action: "network.wg_init_plan",
      config: config || {},
    },
  });
}

export async function buildWireGuardPeerPlan(config: {
  peer_name: string;
  client_ip: string;
  server_public_host: string;
  listen_port?: number;
  dns_servers?: string;
  full_tunnel?: boolean;
}): Promise<WireGuardPeerPlan> {
  return await invoke<WireGuardPeerPlan>("run_engine_action", {
    payload: {
      action: "network.wg_peer_plan",
      config,
    },
  });
}

// ---------------------------------------------------------------------------
// One-Click Modern Webmail Installer (diagnostics.webmail_plan)
// ---------------------------------------------------------------------------

export interface WebmailPlan {
  summary: string;
  webmail_domain: string;
  webmail_url: string;
  client: "snappymail" | "roundcube";
  web_root: string;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildWebmailPlan(config: {
  domain: string;
  client: "snappymail" | "roundcube";
  enable_ssl: boolean;
  certbot_email?: string;
  imap_host?: string;
  imap_port?: number;
  smtp_host?: string;
  smtp_port?: number;
}): Promise<WebmailPlan> {
  return await invoke<WebmailPlan>("run_engine_action", {
    payload: {
      action: "diagnostics.webmail_plan",
      config,
    },
  });
}

// ---------------------------------------------------------------------------
// Dovecot Virtual Auth Repair (diagnostics.dovecot_auth_repair)
// ---------------------------------------------------------------------------

export interface DovecotAuthRepairPlan {
  summary: string;
  users_file: string;
  mail_home: string;
  vmail_user: string;
  vmail_group: string;
  auth_conf: string;
  passwdfile_conf: string;
  preview_commands: string[];
  wrapped_execution_script: string;
  revert_commands: string[];
  wrapped_revert_script: string;
}

export async function buildDovecotAuthRepairPlan(config?: {
  users_file?: string;
  mail_home?: string;
  vmail_user?: string;
  vmail_group?: string;
  restart_dovecot?: boolean;
}): Promise<DovecotAuthRepairPlan> {
  return await invoke<DovecotAuthRepairPlan>("run_engine_action", {
    payload: {
      action: "diagnostics.dovecot_auth_repair",
      config: config || {},
    },
  });
}

// ---------------------------------------------------------------------------
// Minecraft Server Manager (games.mc_install_plan / games.mc_control_plan)
// ---------------------------------------------------------------------------

export interface MinecraftInstallPlan {
  summary: string;
  server_name: string;
  service_name: string;
  server_dir: string;
  engine: "paper" | "vanilla" | "fabric";
  mc_version: string;
  port: number;
  ram_gb: number;
  accept_eula: boolean;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildMinecraftInstallPlan(config: {
  server_name: string;
  engine: "paper" | "vanilla" | "fabric";
  mc_version: string;
  ram_gb: number;
  port: number;
  motd?: string;
  gamemode?: "survival" | "creative" | "adventure" | "spectator";
  difficulty?: "peaceful" | "easy" | "normal" | "hard";
  max_players?: number;
  whitelist?: boolean;
  accept_eula: boolean;
  open_firewall?: boolean;
}): Promise<MinecraftInstallPlan> {
  return await invoke<MinecraftInstallPlan>("run_engine_action", {
    payload: {
      action: "games.mc_install_plan",
      config,
    },
  });
}

export type MinecraftControlAction =
  | "start"
  | "stop"
  | "restart"
  | "status"
  | "backup"
  | "whitelist_add"
  | "op_add";

export interface MinecraftControlPlan {
  summary: string;
  server_name: string;
  action: MinecraftControlAction;
  service_name: string;
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildMinecraftControlPlan(config: {
  server_name: string;
  action: MinecraftControlAction;
  player?: string;
}): Promise<MinecraftControlPlan> {
  return await invoke<MinecraftControlPlan>("run_engine_action", {
    payload: {
      action: "games.mc_control_plan",
      config,
    },
  });
}

// ---------------------------------------------------------------------------
// Off-Site Cloud Backup Sync via rclone (migrator.cloud_backup_setup / _sync)
// ---------------------------------------------------------------------------

export type CloudBackupProvider =
  | "cloudflare"
  | "backblaze"
  | "aws"
  | "wasabi"
  | "other";

export interface CloudBackupSetupPlan {
  summary: string;
  remote_name: string;
  remote_target: string;
  provider: CloudBackupProvider;
  provider_label: string;
  rclone_provider: string;
  endpoint: string;
  region: string;
  bucket: string;
  remote_prefix: string;
  retention_days: number | null;
  daily_cron: boolean;
  local_dir: string;
  preview_commands: string[];
  wrapped_execution_script: string;
  revert_commands: string[];
  wrapped_revert_script: string;
}

export async function buildCloudBackupSetupPlan(config: {
  provider: CloudBackupProvider;
  endpoint?: string;
  access_key_id: string;
  secret_access_key: string;
  region?: string;
  bucket: string;
  remote_prefix?: string;
  retention_days?: number;
  enable_daily_cron?: boolean;
  local_dir?: string;
}): Promise<CloudBackupSetupPlan> {
  return await invoke<CloudBackupSetupPlan>("run_engine_action", {
    payload: {
      action: "migrator.cloud_backup_setup",
      config,
    },
  });
}

export interface CloudBackupSyncPlan {
  summary: string;
  direction: "push" | "pull";
  bucket: string;
  remote_prefix: string;
  remote_target: string;
  local_dir: string;
  mode: "copy" | "sync";
  preview_commands: string[];
  wrapped_execution_script: string;
}

export async function buildCloudBackupSyncPlan(config: {
  bucket: string;
  remote_prefix?: string;
  direction?: "push" | "pull";
  local_dir?: string;
  mode?: "copy" | "sync";
}): Promise<CloudBackupSyncPlan> {
  return await invoke<CloudBackupSyncPlan>("run_engine_action", {
    payload: {
      action: "migrator.cloud_backup_sync",
      config,
    },
  });
}


// ---------------------------------------------------------------------------
// Knowledge lookups for the File Manager (deterministic config knowledge)
// ---------------------------------------------------------------------------

export interface ResolvedKnowledgePath {
  stem: string | null;
}

export interface KnowledgeDocResponse {
  doc: Record<string, unknown> | null;
  note?: string;
}

/**
 * Deterministic lookup: given a remote file path (e.g. /etc/ssh/sshd_config),
 * return the knowledge stem (e.g. "sshd-config") whose detect patterns match.
 * Returns { stem: null } if no config file matches the path.
 */
export async function resolveKnowledgePath(path: string): Promise<ResolvedKnowledgePath> {
  const res = await invoke<{ ok: boolean; data: ResolvedKnowledgePath }>("run_engine_action", {
    payload: { action: "memory.resolve_path", path },
  });
  return res.data ?? { stem: null };
}

/**
 * Fetch the full knowledge document for a stem (config, app, os, concept, or playbook).
 * Returns { doc: null } if the stem is unknown or the file is unreadable.
 */
export async function getKnowledge(stem: string): Promise<KnowledgeDocResponse> {
  const res = await invoke<{ ok: boolean; data: KnowledgeDocResponse }>("run_engine_action", {
    payload: { action: "memory.get_knowledge", stem },
  });
  return res.data ?? { doc: null };
}

/**
 * Fetch active environment facts for a host (global + per-host, deduped).
 * Used by the file panel to include the server's layout/SSH facts in AI audits.
 */
export async function getActiveFacts(hostKey: string | number | null): Promise<unknown[]> {
  const payload: Record<string, unknown> = { action: "memory.active_facts" };
  if (typeof hostKey === "number") {
    payload.host_id = hostKey;
  } else if (typeof hostKey === "string" && /^\d+$/.test(hostKey)) {
    payload.host_id = Number(hostKey);
  } else if (typeof hostKey === "string") {
    payload.host_name = hostKey;
  }
  const res = await invoke<{ ok: boolean; data: { facts: unknown[] } }>("run_engine_action", { payload });
  return res.data?.facts ?? [];
}
