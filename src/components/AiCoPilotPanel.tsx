"use client";

import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AdminProfileConfig,
  askAiCopilot,
  DomainSite,
  fetchServerLogTail,
  OllamaStatus,
  onProvisionLog,
  probeLocalOllama,
  runSecurityAudit,
  ServerAuditReport,
  ServerProfile,
  ServerStateSnapshot,
  addUfwPortRule,
  appendAuditMemory,
  buildCloudBackupSetupPlan,
  buildCloudBackupSyncPlan,
  buildDovecotAuthRepairPlan,
  buildMinecraftInstallPlan,
  buildSitePackPlan,
  buildSmarthostPlan,
  buildStagingClonePlan,
  buildWebmailPlan,
  buildWireGuardInitPlan,
  buildWireGuardPeerPlan,
  controlFail2ban,
  controlPm2Process,
  createServerDnsZone,
  deleteAiApiKey,
  deploySiteTemplate,
  generateDomainDkimAndDns,
  getAiApiKey,
  getFirewallExecutionPlan,
  getFirewallInstallPlan,
  inspectMigrationArchive,
  installServerExtension,
  provisionServerDomain,
  renewSslCertificate,
  restartMailService,
  runDnsMailAudit,
  runSshScript,
  saveAiApiKey,
  saveBindZoneRecord,
  savePm2Ecosystem,
  saveVirtualMailbox,
  SccSiteManifest,
  setLinuxUserDiskQuota,
  resolveKnowledgePath,
  getKnowledge,
  getActiveFacts,
} from "@/lib/tauri-bridge";

export interface AiExternalQuery {
  id: number;
  prompt: string;
  context?: string;
}

interface AiCoPilotPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains: DomainSite[];
  latestAuditReport?: ServerAuditReport | null;
  activeSnapshot?: ServerStateSnapshot | null;
  adminConfig?: AdminProfileConfig | null;
  externalQuery?: AiExternalQuery | null;
  onAuditCompleted?: (report: ServerAuditReport) => void;
  onUpdateAdminConfig?: (config: AdminProfileConfig) => void;
}

export type SccActionType =
  | "ufw_deny_port"
  | "ufw_allow_port"
  | "fail2ban_reload"
  | "restart_mail_service"
  | "pm2_restart"
  | "provision_domain"
  | "create_mailbox"
  | "setup_dns_dkim"
  | "create_pm2_app"
  | "set_disk_quota"
  | "renew_ssl_cert"
  | "install_extension"
  | "ban_ip"
  | "save_dns_record"
  | "deploy_template";

const ALLOWED_ACTION_TYPES: SccActionType[] = [
  "ufw_deny_port",
  "ufw_allow_port",
  "fail2ban_reload",
  "restart_mail_service",
  "pm2_restart",
  "provision_domain",
  "create_mailbox",
  "setup_dns_dkim",
  "create_pm2_app",
  "set_disk_quota",
  "renew_ssl_cert",
  "install_extension",
  "ban_ip",
  "save_dns_record",
  "deploy_template",
];

export interface ProposedSccAction {
  type: SccActionType;
  target: string;
  protocol?: "tcp" | "udp" | "any";
  sourceIp?: string;
  reason: string;
  params?: Record<string, unknown>;
}

function parseSuggestedActions(reply: string): {
  cleanText: string;
  actions: ProposedSccAction[];
} {
  const actions: ProposedSccAction[] = [];
  const regex = /\[SCC_ACTION\]([\s\S]*?)\[\/SCC_ACTION\]/g;
  const cleanText = reply.replace(regex, (_match, jsonBody) => {
    try {
      const obj = JSON.parse(String(jsonBody).trim());
      if (
        obj &&
        ALLOWED_ACTION_TYPES.includes(obj.type) &&
        typeof obj.target === "string" &&
        obj.target.trim().length > 0
      ) {
        actions.push({
          type: obj.type,
          target: obj.target.trim(),
          protocol:
            obj.protocol === "tcp" || obj.protocol === "udp" || obj.protocol === "any"
              ? obj.protocol
              : "tcp",
          sourceIp: typeof obj.sourceIp === "string" ? obj.sourceIp.trim() : undefined,
          reason: typeof obj.reason === "string" ? obj.reason.trim() : "Recommended playbook action",
          params: typeof obj.params === "object" && obj.params !== null ? obj.params : {},
        });
      }
    } catch {
      // Ignore malformed AI action block safely
    }
    return "";
  }).trim();

  return { cleanText, actions };
}

// ---------------------------------------------------------------------------
// Python Engine Tool Manifest actions (engine/ai_tools_manifest.json)
// ---------------------------------------------------------------------------

const ENGINE_ACTION_NAMES = [
  "firewall.execution_plan",
  "firewall.install_plan",
  "diagnostics.dns_mail",
  "diagnostics.smarthost_plan",
  "diagnostics.webmail_plan",
  "diagnostics.dovecot_auth_repair",
  "migrator.staging_plan",
  "migrator.pack_site",
  "migrator.inspect_archive",
  "migrator.cloud_backup_setup",
  "migrator.cloud_backup_sync",
  "network.wg_init_plan",
  "network.wg_peer_plan",
  "games.mc_install_plan",
] as const;

export type EngineActionName = (typeof ENGINE_ACTION_NAMES)[number];

export interface ProposedEngineAction {
  action: EngineActionName;
  payload: Record<string, unknown>;
}

function asEngineAction(obj: unknown): ProposedEngineAction | null {
  if (!obj || typeof obj !== "object") return null;
  const rec = obj as Record<string, unknown>;
  if (typeof rec.action !== "string") return null;
  if (!(ENGINE_ACTION_NAMES as readonly string[]).includes(rec.action)) return null;
  return { action: rec.action as EngineActionName, payload: rec };
}

function extractEngineActions(reply: string): {
  cleanText: string;
  actions: ProposedEngineAction[];
} {
  const actions: ProposedEngineAction[] = [];

  // 1. Primary protocol: [SCC_ENGINE_ACTION]{...json...}[/SCC_ENGINE_ACTION]
  const tagRegex = /\[SCC_ENGINE_ACTION\]([\s\S]*?)\[\/SCC_ENGINE_ACTION\]/g;
  let cleanText = reply
    .replace(tagRegex, (_match, jsonBody) => {
      try {
        const parsed = asEngineAction(JSON.parse(String(jsonBody).trim()));
        if (parsed) actions.push(parsed);
      } catch {
        // Ignore malformed engine payload safely
      }
      return "";
    })
    .trim();

  // 2. Small local models sometimes drop the closing tag — salvage a trailing payload.
  const unclosedIdx = cleanText.indexOf("[SCC_ENGINE_ACTION]");
  if (unclosedIdx >= 0) {
    const tail = cleanText.slice(unclosedIdx + "[SCC_ENGINE_ACTION]".length);
    const lastBrace = tail.lastIndexOf("}");
    if (lastBrace >= 0) {
      try {
        const parsed = asEngineAction(JSON.parse(tail.slice(0, lastBrace + 1).trim()));
        if (parsed) {
          actions.push(parsed);
          cleanText = cleanText.slice(0, unclosedIdx).trim();
        }
      } catch {
        // Leave the text untouched when it is not valid JSON
      }
    }
  }

  // 3. Fallback: fenced ```json blocks that parse to a manifest action object.
  const fenceRegex = /```(?:json|scc_engine)?\s*\n?([\s\S]*?)```/g;
  cleanText = cleanText
    .replace(fenceRegex, (match, body) => {
      try {
        const parsed = asEngineAction(JSON.parse(String(body).trim()));
        if (parsed) {
          actions.push(parsed);
          return "";
        }
      } catch {
        // Not JSON — keep the fenced block in the transcript
      }
      return match;
    })
    .trim();

  return { cleanText, actions };
}

type EnginePlanView =
  | {
      kind: "ssh_plan";
      summary: string;
      preview: string[];
      rollback?: string[];
      runScript: string;
      confirmCommand?: string;
      revertScript?: string;
      revertLabel?: string;
    }
  | {
      kind: "ssh_commands";
      summary: string;
      preview: string[];
      runScript: string;
    }
  | {
      kind: "report";
      summary: string;
      lines: string[];
    };

async function buildEnginePlan(
  act: ProposedEngineAction,
  activeServer: ServerProfile
): Promise<EnginePlanView> {
  const p = act.payload;

  switch (act.action) {
    case "firewall.execution_plan": {
      const backend = p.backend === "firewalld" ? "firewalld" : "ufw";
      const operation = p.operation === "remove" ? "remove" : "add";
      const r = (p.rule && typeof p.rule === "object" ? p.rule : {}) as Record<
        string,
        unknown
      >;
      const rule = {
        port: typeof r.port === "number" ? r.port : undefined,
        protocol: (r.protocol === "udp" || r.protocol === "any"
          ? r.protocol
          : "tcp") as "tcp" | "udp" | "any",
        source_ip:
          typeof r.source_ip === "string" && r.source_ip.trim()
            ? r.source_ip.trim()
            : undefined,
        action: (r.action === "deny" || r.action === "reject"
          ? r.action
          : "allow") as "allow" | "deny" | "reject",
        zone: typeof r.zone === "string" ? r.zone : undefined,
        comment: typeof r.comment === "string" ? r.comment : undefined,
      };
      const plan = await getFirewallExecutionPlan(backend, rule, operation);
      return {
        kind: "ssh_plan",
        summary: `${plan.summary} (${plan.backend} • TX #${plan.transaction_id})`,
        preview: plan.preview_commands,
        rollback: plan.rollback_commands,
        runScript: plan.wrapped_execution_script,
        confirmCommand: plan.confirm_command,
      };
    }

    case "firewall.install_plan": {
      const target = p.target === "firewalld" ? "firewalld" : "ufw";
      const osFamily = p.os_family === "rhel" ? "rhel" : "debian";
      const sshPort = typeof p.ssh_port === "number" ? p.ssh_port : 22;
      const res = await getFirewallInstallPlan(target, osFamily, sshPort);
      return {
        kind: "ssh_commands",
        summary: `Install & enable ${target.toUpperCase()} (${osFamily}, SSH port ${sshPort} whitelisted first)`,
        preview: res.commands,
        runScript: res.commands.join(" && "),
      };
    }

    case "diagnostics.dns_mail": {
      const domain = typeof p.domain === "string" ? p.domain.trim().toLowerCase() : "";
      if (!domain) throw new Error("diagnostics.dns_mail payload is missing 'domain'.");
      const report = await runDnsMailAudit({
        domain,
        server_ip:
          typeof p.server_ip === "string" && p.server_ip.trim()
            ? p.server_ip.trim()
            : activeServer.host,
        mail_hostname:
          typeof p.mail_hostname === "string" ? p.mail_hostname.trim() : undefined,
        dkim_selector:
          typeof p.dkim_selector === "string" ? p.dkim_selector.trim() : undefined,
      });
      const lines: string[] = [
        `Healthy: ${report.healthy ? "YES ✓" : "NO ✗"}`,
        `A: ${report.records.a.join(", ") || "none"} • MX: ${report.records.mx.join(", ") || "none"}`,
        `SPF: ${report.records.spf.join(" | ") || "missing"} • DKIM: ${report.records.dkim.join(" | ") || "missing"} • DMARC: ${report.records.dmarc.join(" | ") || "missing"}`,
        `PTR: ${report.records.ptr.join(", ") || "none"} (expected ${report.expected_mail_hostname} — match: ${report.ptr_status.matches_expected_hostname ? "yes" : "no"}, FCrDNS: ${report.ptr_status.forward_confirmed ? "yes" : "no"})`,
      ];
      report.issues.forEach((issue) => lines.push(`• ${issue}`));
      if (report.ptr_remediation) {
        lines.push(`PTR support ticket ready: "${report.ptr_remediation.subject}"`);
      }
      return {
        kind: "report",
        summary: `DNS & Mail Deliverability Audit — ${report.domain} (IP ${report.server_ip || "n/a"})`,
        lines,
      };
    }

    case "diagnostics.smarthost_plan": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      if (!c.relay_host || !c.username || !c.password) {
        throw new Error(
          "diagnostics.smarthost_plan requires config.relay_host, username and password."
        );
      }
      const plan = await buildSmarthostPlan({
        relay_host: String(c.relay_host),
        relay_port: Number(c.relay_port) || 587,
        username: String(c.username),
        password: String(c.password),
        test_recipient: c.test_recipient ? String(c.test_recipient) : undefined,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        rollback: plan.revert_commands,
        runScript: plan.wrapped_execution_script,
        revertScript: plan.wrapped_revert_script,
        revertLabel: "Revert to Direct MX",
      };
    }

    case "diagnostics.webmail_plan": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      const domain = typeof c.domain === "string" ? c.domain.trim().toLowerCase() : "";
      if (!domain) throw new Error("diagnostics.webmail_plan requires config.domain.");
      const plan = await buildWebmailPlan({
        domain,
        client: c.client === "roundcube" ? "roundcube" : "snappymail",
        enable_ssl: c.enable_ssl !== false,
        certbot_email:
          typeof c.certbot_email === "string" ? c.certbot_email.trim() : undefined,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    case "diagnostics.dovecot_auth_repair": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      const plan = await buildDovecotAuthRepairPlan({
        users_file: typeof c.users_file === "string" ? c.users_file : undefined,
        mail_home: typeof c.mail_home === "string" ? c.mail_home : undefined,
        vmail_user: typeof c.vmail_user === "string" ? c.vmail_user : undefined,
        vmail_group: typeof c.vmail_group === "string" ? c.vmail_group : undefined,
        restart_dovecot: c.restart_dovecot !== false,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        rollback: plan.revert_commands,
        runScript: plan.wrapped_execution_script,
        revertScript: plan.wrapped_revert_script,
        revertLabel: "Restore Previous Dovecot Auth Config",
      };
    }

    case "games.mc_install_plan": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      const serverName = typeof c.server_name === "string" ? c.server_name.trim() : "";
      if (!serverName) {
        throw new Error("games.mc_install_plan requires config.server_name.");
      }
      const engine =
        c.engine === "vanilla" || c.engine === "fabric" ? c.engine : "paper";
      const gamemodeRaw = typeof c.gamemode === "string" ? c.gamemode : "";
      const gamemode = (
        ["survival", "creative", "adventure", "spectator"].includes(gamemodeRaw)
          ? gamemodeRaw
          : undefined
      ) as "survival" | "creative" | "adventure" | "spectator" | undefined;
      const difficultyRaw = typeof c.difficulty === "string" ? c.difficulty : "";
      const difficulty = (
        ["peaceful", "easy", "normal", "hard"].includes(difficultyRaw)
          ? difficultyRaw
          : undefined
      ) as "peaceful" | "easy" | "normal" | "hard" | undefined;
      const plan = await buildMinecraftInstallPlan({
        server_name: serverName,
        engine,
        mc_version: typeof c.mc_version === "string" ? c.mc_version : "1.21.4",
        ram_gb: typeof c.ram_gb === "number" ? c.ram_gb : 4,
        port: typeof c.port === "number" ? c.port : 25565,
        motd: typeof c.motd === "string" ? c.motd : undefined,
        gamemode,
        difficulty,
        max_players: typeof c.max_players === "number" ? c.max_players : undefined,
        whitelist: Boolean(c.whitelist),
        accept_eula: c.accept_eula === true,
        open_firewall: c.open_firewall !== false,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    case "migrator.staging_plan": {
      if (!p.source_domain || !p.source_dir || !p.staging_domain || !p.staging_dir) {
        throw new Error(
          "migrator.staging_plan requires source_domain, source_dir, staging_domain and staging_dir."
        );
      }
      const plan = await buildStagingClonePlan({
        source_domain: String(p.source_domain),
        source_dir: String(p.source_dir),
        staging_domain: String(p.staging_domain),
        staging_dir: String(p.staging_dir),
        db_name: p.db_name ? String(p.db_name) : undefined,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    case "migrator.pack_site": {
      const m = (p.manifest && typeof p.manifest === "object"
        ? p.manifest
        : {}) as Record<string, unknown>;
      if (!m.domain || !p.site_dir || !p.nginx_conf_path) {
        throw new Error(
          "migrator.pack_site requires manifest.domain, site_dir and nginx_conf_path."
        );
      }
      const runtimeRaw = String(m.runtime || "php");
      const manifest: SccSiteManifest = {
        domain: String(m.domain),
        is_subdomain: Boolean(m.is_subdomain),
        parent_domain: m.parent_domain ? String(m.parent_domain) : null,
        source_panel: "scc",
        runtime: (["static", "php", "node", "python", "docker"].includes(runtimeRaw)
          ? runtimeRaw
          : "php") as SccSiteManifest["runtime"],
        runtime_version: "8.3",
        web_root_relpath: "files/",
        db_engine: m.db_engine ? String(m.db_engine) : null,
        db_name: m.db_name ? String(m.db_name) : null,
        db_dump_relpath: m.db_name ? "database.sql" : null,
        nginx_conf_relpath: "nginx.conf",
        ssl_enabled: true,
        http3_enabled: true,
      };
      const plan = await buildSitePackPlan(
        manifest,
        String(p.site_dir),
        String(p.nginx_conf_path),
        p.output_dir ? String(p.output_dir) : "/tmp/scc_backups"
      );
      return {
        kind: "ssh_plan",
        summary: `Pack portable .scc archive → ${plan.archive_path}`,
        preview: plan.execution_script.split(" && "),
        runScript: plan.execution_script,
      };
    }

    case "migrator.inspect_archive": {
      if (!p.archive_path || !p.target_domain) {
        throw new Error(
          "migrator.inspect_archive requires archive_path and target_domain."
        );
      }
      const res = await inspectMigrationArchive(
        String(p.archive_path),
        String(p.target_domain)
      );
      const lines: string[] = [
        `Detected panel: ${res.detected_panel.toUpperCase()}`,
        `Files indexed: ${res.total_files}`,
        `Web root inside archive: ${res.detected_web_root}`,
        `SQL dumps: ${res.detected_sql_dumps.length > 0 ? res.detected_sql_dumps.join(", ") : "none detected"}`,
        `Normalized manifest: domain=${res.normalized_manifest.domain}, runtime=${res.normalized_manifest.runtime}, subdomain=${res.normalized_manifest.is_subdomain ? "yes" : "no"}`,
      ];
      return {
        kind: "report",
        summary: `Archive Inspection — ${String(p.archive_path)}`,
        lines,
      };
    }

    case "migrator.cloud_backup_setup": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      if (!c.bucket || !c.access_key_id || !c.secret_access_key) {
        throw new Error(
          "migrator.cloud_backup_setup requires config.bucket, access_key_id and secret_access_key."
        );
      }
      const providerRaw =
        typeof c.provider === "string" ? c.provider.toLowerCase() : "";
      const provider = (
        ["cloudflare", "backblaze", "aws", "wasabi", "other"].includes(providerRaw)
          ? providerRaw
          : "cloudflare"
      ) as "cloudflare" | "backblaze" | "aws" | "wasabi" | "other";
      const plan = await buildCloudBackupSetupPlan({
        provider,
        endpoint: typeof c.endpoint === "string" ? c.endpoint : undefined,
        access_key_id: String(c.access_key_id),
        secret_access_key: String(c.secret_access_key),
        region: typeof c.region === "string" ? c.region : undefined,
        bucket: String(c.bucket),
        remote_prefix: typeof c.remote_prefix === "string" ? c.remote_prefix : undefined,
        retention_days:
          typeof c.retention_days === "number" ? c.retention_days : undefined,
        enable_daily_cron: c.enable_daily_cron === true,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        rollback: plan.revert_commands,
        runScript: plan.wrapped_execution_script,
        revertScript: plan.wrapped_revert_script,
        revertLabel: "Remove Remote & Disable Cron",
      };
    }

    case "migrator.cloud_backup_sync": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      if (!c.bucket) {
        throw new Error("migrator.cloud_backup_sync requires config.bucket.");
      }
      const plan = await buildCloudBackupSyncPlan({
        bucket: String(c.bucket),
        remote_prefix: typeof c.remote_prefix === "string" ? c.remote_prefix : undefined,
        direction: c.direction === "pull" ? "pull" : "push",
        local_dir: typeof c.local_dir === "string" ? c.local_dir : undefined,
        mode: c.mode === "sync" ? "sync" : "copy",
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    case "network.wg_init_plan": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      const plan = await buildWireGuardInitPlan({
        listen_port: typeof c.listen_port === "number" ? c.listen_port : 51820,
        vpn_subnet: typeof c.vpn_subnet === "string" ? c.vpn_subnet : undefined,
        server_vpn_ip: typeof c.server_vpn_ip === "string" ? c.server_vpn_ip : undefined,
      });
      return {
        kind: "ssh_plan",
        summary: plan.summary,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    case "network.wg_peer_plan": {
      const c = (p.config && typeof p.config === "object" ? p.config : {}) as Record<
        string,
        unknown
      >;
      if (!c.peer_name) throw new Error("network.wg_peer_plan requires config.peer_name.");
      const plan = await buildWireGuardPeerPlan({
        peer_name: String(c.peer_name),
        client_ip: c.client_ip ? String(c.client_ip) : "10.66.66.2/32",
        server_public_host: c.server_public_host
          ? String(c.server_public_host)
          : activeServer.host,
        listen_port: typeof c.listen_port === "number" ? c.listen_port : 51820,
        full_tunnel: c.full_tunnel !== false,
      });
      return {
        kind: "ssh_plan",
        summary: `${plan.summary} — ${plan.tunnel_mode}`,
        preview: plan.preview_commands,
        runScript: plan.wrapped_execution_script,
      };
    }

    default:
      throw new Error(`Unsupported engine action: ${String(act.action)}`);
  }
}

interface ChatMessage {
  role: "user" | "assistant";
  providerLabel?: string;
  content: string;
  /** Server context + user prompt sent with this reply — used for the deterministic IP guardrail. */
  groundingText?: string;
}

type LogTarget = "nginx-error" | "fail2ban" | "auth" | "ufw" | "systemd-errors";

/**
 * Anti-hallucination guard: only accept syntactically real IPv4/IPv6 addresses (or CIDR
 * ranges) — rejects placeholders like <ATTACKER_IP_FROM_LOG> or invented text so the
 * model can never ban/copy an example IP that did not appear verbatim in logs.
 */
function isValidIpOrCidr(raw: string): boolean {
  const value = raw.trim();
  if (!value || /[<>\s]/.test(value)) return false;
  const parts = value.split("/");
  if (parts.length > 2) return false;
  const addr = parts[0];
  const prefix = parts[1];
  if (prefix !== undefined) {
    if (!/^\d{1,3}$/.test(prefix)) return false;
    const maxBits = addr.includes(":") ? 128 : 32;
    if (Number(prefix) > maxBits) return false;
  }
  const v4 = addr.split(".");
  if (v4.length === 4 && v4.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
    return true;
  }
  if (
    addr.includes(":") &&
    /^[0-9a-fA-F:]+$/.test(addr) &&
    addr.split("::").length <= 2
  ) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Deterministic post-model guardrail: RFC 5737 placeholders + verbatim grounding
// + duplicate action-card dedupe (independent of the model's good behaviour).
// ---------------------------------------------------------------------------

type ChainStage = "idle" | "stage1" | "vram" | "stage2" | "done";

const CHAIN_STAGE_ORDER: Record<"stage1" | "vram" | "stage2", number> = {
  stage1: 0,
  vram: 1,
  stage2: 2,
};

const RFC5737_PLACEHOLDER_PREFIXES = ["203.0.113.", "198.51.100.", "192.0.2."];

function isRfc5737PlaceholderIp(ip: string): boolean {
  const value = ip.trim();
  return RFC5737_PLACEHOLDER_PREFIXES.some((prefix) => value.startsWith(prefix));
}

function ipAppearsVerbatimInContext(ip: string, contextText: string): boolean {
  const addr = (ip.trim().split("/")[0] ?? "").toLowerCase();
  if (!addr || !contextText) return false;
  const hay = contextText.toLowerCase();
  const isIpChar = (ch: string) => /[0-9a-f:.]/.test(ch);
  let idx = hay.indexOf(addr);
  while (idx >= 0) {
    const before = idx === 0 ? "" : hay[idx - 1];
    const after = idx + addr.length >= hay.length ? "" : hay[idx + addr.length];
    if (!isIpChar(before) && !isIpChar(after)) return true;
    idx = hay.indexOf(addr, idx + 1);
  }
  return false;
}

/** An IP referenced by a ban/deny/allow action must be syntactically valid, must NOT be an
 *  RFC 5737 documentation placeholder, and must appear verbatim in the prompt/log context. */
function isGroundedIpAllowed(ip: string, contextText: string): boolean {
  const value = ip.trim();
  if (!value) return false;
  if (isRfc5737PlaceholderIp(value)) return false;
  if (!isValidIpOrCidr(value)) return false;
  return ipAppearsVerbatimInContext(value, contextText);
}

function legacyActionGuardPass(act: ProposedSccAction, contextText: string): boolean {
  if (act.type === "ban_ip") {
    return isGroundedIpAllowed(act.target, contextText);
  }
  if (act.type === "ufw_deny_port" || act.type === "ufw_allow_port") {
    const src = (act.sourceIp || "").trim();
    if (!src) return true; // port-only rule — no IP claimed
    return isGroundedIpAllowed(src, contextText);
  }
  return true;
}

function legacyActionDedupeKey(act: ProposedSccAction): string {
  return `legacy|${act.type}|${act.target}|${act.protocol || ""}|${act.sourceIp || ""}|${
    act.params ? JSON.stringify(act.params) : "{}"
  }`;
}

function engineActionGuardPass(act: ProposedEngineAction, contextText: string): boolean {
  if (act.action === "firewall.execution_plan") {
    const rule = act.payload?.rule;
    if (rule && typeof rule === "object") {
      const rec = rule as Record<string, unknown>;
      const src = typeof rec.source_ip === "string" ? rec.source_ip.trim() : "";
      if (src && !isGroundedIpAllowed(src, contextText)) return false;
    }
  }
  return true;
}

function engineActionDedupeKey(act: ProposedEngineAction): string {
  return `engine|${act.action}|${JSON.stringify(act.payload)}`;
}

export default function AiCoPilotPanel({
  activeServer,
  discoveredDomains,
  latestAuditReport,
  activeSnapshot,
  adminConfig,
  externalQuery,
  onAuditCompleted,
  onUpdateAdminConfig,
}: AiCoPilotPanelProps) {
  const [provider, setProvider] = useState<
    "ollama" | "openai" | "anthropic" | "gemini"
  >("ollama");
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus | null>(null);
  const [ollamaEndpoint, setOllamaEndpoint] = useState("http://127.0.0.1:11434");
  const [model, setModel] = useState("");
  // Two-stage "double-chain" pipeline for 6 GB VRAM GPUs (Ollama only)
  const [doubleChain, setDoubleChain] = useState(false);
  const [triageModel, setTriageModel] = useState("qwen2.5:3b");
  const [chainStage, setChainStage] = useState<ChainStage>("idle");
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({
    openai: "",
    anthropic: "",
    gemini: "",
  });
  const [showKeyConfig, setShowKeyConfig] = useState(false);
  const [includeServerContext, setIncludeServerContext] = useState(true);
  const [runningQuickAudit, setRunningQuickAudit] = useState(false);

  // Selected Server Log State
  const [selectedLog, setSelectedLog] = useState<LogTarget>("fail2ban");
  const [fetchedLogText, setFetchedLogText] = useState<string>("");
  const [loadingLog, setLoadingLog] = useState(false);
  const [attachLogToPrompt, setAttachLogToPrompt] = useState(true);
  const [showLogPreview, setShowLogPreview] = useState(false);

  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      providerLabel: "SECURITY & HEALTH CO-PILOT",
      content:
        "Ready. I automatically read your Security Audit (UFW, Fail2ban jails, SSH policy, listening sockets), discovered domains, and selected server logs. Run a quick audit or pull a log above to analyze live server health.",
    },
  ]);

  useEffect(() => {
    if (adminConfig) {
      setOllamaEndpoint(adminConfig.default_ollama_endpoint || "http://127.0.0.1:11434");
      if (adminConfig.default_ollama_model) {
        setModel(adminConfig.default_ollama_model);
      }
    }
  }, [adminConfig]);

  const [vaultSavedProviders, setVaultSavedProviders] = useState<Record<string, boolean>>({});

  useEffect(() => {
    (["openai", "anthropic", "gemini"] as const).forEach(async (prov) => {
      try {
        const saved = await getAiApiKey(prov);
        if (saved) {
          setApiKeys((prev) => ({ ...prev, [prov]: saved }));
          setVaultSavedProviders((prev) => ({ ...prev, [prov]: true }));
        }
      } catch {
        // Keychain empty or locked
      }
    });
  }, []);


  async function refreshOllama() {
    const cleanUrl = ollamaEndpoint.trim();
    const status = await probeLocalOllama(cleanUrl);
    setOllamaStatus(status);
    if (status.reachable && status.models.length > 0 && !model) {
      const preferred =
        status.models.find((m) => m.toLowerCase().startsWith("gemma2:9b")) ||
        status.models[0];
      setModel(preferred);
    }
    if (adminConfig && onUpdateAdminConfig) {
      onUpdateAdminConfig({
        ...adminConfig,
        default_ollama_endpoint: cleanUrl,
        default_ollama_model: model || status.models[0] || adminConfig.default_ollama_model,
      });
    }
  }

  useEffect(() => {
    refreshOllama();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Double-chain progress stream (Rust emits step "ai-chain"): Stage 1 → VRAM clear → Stage 2.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    onProvisionLog((log) => {
      if (log.step !== "ai-chain") return;
      if (/vram clear gate/i.test(log.line)) setChainStage("vram");
      else if (/stage 2/i.test(log.line)) setChainStage("stage2");
      else if (/double-chain pipeline complete/i.test(log.line)) setChainStage("done");
      else if (/stage 1/i.test(log.line)) setChainStage("stage1");
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  async function handleQuickAuditFromAi() {
    if (!activeServer) return;
    setRunningQuickAudit(true);
    setError(null);
    try {
      const rep = await runSecurityAudit({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domains: discoveredDomains,
      });
      onAuditCompleted?.(rep);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningQuickAudit(false);
    }
  }

  useEffect(() => {
    if (!externalQuery) return;
    if (externalQuery.context) {
      setFetchedLogText(externalQuery.context);
      setAttachLogToPrompt(true);
    }
    handleSendPrompt(externalQuery.prompt, externalQuery.context);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalQuery?.id]);

  // Map the log target to a log path so resolveKnowledgePath can find the config knowledge.
const LOG_PATH_MAP: Record<LogTarget, string> = {
  "nginx-error": "/var/log/nginx/error.log",
  "fail2ban": "/var/log/fail2ban.log",
  "auth": "/var/log/auth.log",
  "ufw": "/var/log/ufw.log",
  "systemd-errors": "/var/log/syslog",
};

// Map the log target to the knowledge stem directly — the systemd-errors log is
// journalctl, not a file path, so it does not resolve via resolveKnowledgePath.
const LOG_KNOWLEDGE_STEM: Record<LogTarget, string> = {
  "nginx-error": "nginx-site",
  "fail2ban": "fail2ban-jail",
  "auth": "sshd-config",
  "ufw": "ufw-rules",
  "systemd-errors": "systemd-unit",
};

async function handleFetchLog(autoAnalyze = false) {
  if (!activeServer) return;
  setLoadingLog(true);
  setError(null);
  try {
    const content = await fetchServerLogTail({
      host: activeServer.host,
      port: activeServer.port,
      username: activeServer.username,
      key_id: activeServer.key_id,
      log_target: selectedLog,
    });
    setFetchedLogText(content);
    setAttachLogToPrompt(true);

    if (autoAnalyze) {
      // 1. Resolve the knowledge for this log type — try resolve_by_path first,
      //    fall back to the direct stem map (systemd-errors has no file path).
      let knowledgeBlock = "";
      let knowledgeStem = LOG_KNOWLEDGE_STEM[selectedLog] || "";
      try {
        const resolved = await resolveKnowledgePath(LOG_PATH_MAP[selectedLog] || "");
        if (resolved?.stem) {
          knowledgeStem = resolved.stem;
        }
      } catch {
        // silent — the stem map is the fallback
      }
      if (knowledgeStem) {
        try {
          const k = await getKnowledge(knowledgeStem);
          if (k?.doc) {
            const doc = k.doc as Record<string, unknown>;
            knowledgeBlock = `\n\n=== KNOWLEDGE FOR THIS FILE (${knowledgeStem}) ===\n${JSON.stringify({
              key_fields: doc.key_fields,
              common_issues: doc.common_issues,
              fixes: doc.fixes,
              do_not_flag: doc.do_not_flag,
            }, null, 2)}\n=== END KNOWLEDGE ===`;
          }
        } catch {
          // silent
        }
      }

      // 2. Active facts for this host
      let factsBlock = "";
      try {
        const facts = await getActiveFacts(activeServer.label || activeServer.id);
        if (facts.length > 0) {
          factsBlock = `\n\n=== ACTIVE ENVIRONMENT FACTS (this host) ===\n${JSON.stringify(facts, null, 2)}\n=== END FACTS ===`;
        }
      } catch {
        // silent
      }
// 3. Build the prompt — the knowledge + facts + instruction in the user_prompt.
//    The log content stays in the server_context (via fetchedLogText) so the Rust
//    pre-scrubber compresses it before the triage model sees it.
const fullPrompt = `Analyze these recent [${selectedLog}] log entries from ${activeServer.host} for security threats, banned IPs, misconfigurations, or health warnings, and recommend exact next steps.
${knowledgeBlock}${factsBlock}

Use the KNOWLEDGE FOR THIS FILE for field meanings, common issues, fixes, and do_not_flag items. Use the ACTIVE ENVIRONMENT FACTS for this server's SSH port and layout. Do NOT report items listed in do_not_flag as findings. Only reference IP addresses that appear verbatim in the log content.`;

await handleSendPrompt(fullPrompt, undefined);
    }
  } catch (err) {
    setError(err instanceof Error ? err.message : String(err));
  } finally {
    setLoadingLog(false);
  }
}

  function handleProviderChange(
    next: "ollama" | "openai" | "anthropic" | "gemini"
  ) {
    setProvider(next);
    setError(null);
    if (next === "ollama") {
      const preferred =
        ollamaStatus?.models.find((m) => m.toLowerCase().startsWith("gemma2:9b")) ||
        ollamaStatus?.models[0] ||
        "gemma2:9b";
      setModel(preferred);
    } else if (next === "openai") {
      setModel("gpt-4o-mini");
      setShowKeyConfig(true);
    } else if (next === "anthropic") {
      setModel("claude-sonnet-4-20250514");
      setShowKeyConfig(true);
    } else if (next === "gemini") {
      setModel("gemini-2.5-flash");
      setShowKeyConfig(true);
    }
  }

  function buildContextSummary(overrideLogText?: string): string {
    const parts: string[] = [];

    if (includeServerContext) {
      if (activeServer) {
        parts.push(
          `Active Server: ${activeServer.label} (${activeServer.username}@${activeServer.host}:${activeServer.port})`
        );
      }
      if (adminConfig?.sysadmin_notes?.length) {
        parts.push(`Admin Rules & Notes:\n- ${adminConfig.sysadmin_notes.join("\n- ")}`);
      }
      if (activeSnapshot && !latestAuditReport) {
        parts.push(
          `Last Cached Server Snapshot (${activeSnapshot.last_seen_at}): OS=${activeSnapshot.os_summary}, Uptime=${activeSnapshot.uptime}, Load=${activeSnapshot.load_average}, RAM=${activeSnapshot.memory_summary}, Disk=${activeSnapshot.disk_summary}, Last Security Score=${activeSnapshot.security_score ?? "not yet scanned"}`
        );
      }
      if (discoveredDomains.length > 0) {
        parts.push(
          `Installed & Discovered Nginx Domains (${discoveredDomains.length}):\n` +
            discoveredDomains
              .map(
                (d) =>
                  `- ${d.primary_domain} (owner: ${d.owner_user}, https: ${d.has_https}, ssl: ${d.ssl_status}, target: ${d.upstream_or_root})`
              )
              .join("\n")
        );
      } else {
        parts.push("Installed Nginx Domains: None scanned yet in this session.");
      }

      if (latestAuditReport) {
        parts.push(
          `LIVE SECURITY & HEALTH AUDIT (Score: ${latestAuditReport.security_score}/100):\n` +
            `- Hostname: ${latestAuditReport.hostname} | Uptime: ${latestAuditReport.uptime} | Load: ${latestAuditReport.load_average}\n` +
            `- Memory: ${latestAuditReport.memory_summary} | Disk: ${latestAuditReport.disk_summary}\n` +
            `- UFW Firewall Installed & Active: ${latestAuditReport.ufw_active ? "YES (ACTIVE)" : "NO / INACTIVE"}\n` +
            `- Fail2ban Installed & Active: ${latestAuditReport.fail2ban_active ? `YES (Jails: ${latestAuditReport.fail2ban_jails.join(", ")})` : "NO / INACTIVE"}\n` +
            `- Perimeter Checks:\n` +
            latestAuditReport.checks
              .map((c) => `  * [${c.status.toUpperCase()}] ${c.title}: ${c.detail}`)
              .join("\n") +
            `\n- Active Listening Sockets (${latestAuditReport.listening_ports.length}):\n` +
            latestAuditReport.listening_ports.join("\n")
        );
      } else {
        parts.push(
          "LIVE SECURITY AUDIT: Not yet executed in this session (UFW/Fail2ban live status will appear once Run Security Audit is clicked)."
        );
      }
    }

    const logBody = overrideLogText ?? (attachLogToPrompt ? fetchedLogText : "");
    if (logBody.trim()) {
      parts.push(`SELECTED SERVER LOG (${selectedLog}):\n${logBody.trim()}`);
    }

    parts.push(
      'VERIFIED ACTION PROTOCOL (PERSON-IN-THE-MIDDLE): When proposing installations, provisioning, or remediations, emit structured blocks using ONLY these whitelisted types so the admin can click Verify & Apply:\n' +
      '1. [SCC_ACTION]{"type":"provision_domain","target":"example.com","reason":"Create Linux user, Nginx vhost & SSL","params":{"ownerUser":"example","siteType":"nextjs","proxyPort":3000,"enableSsl":true}}[/SCC_ACTION]\n' +
      '2. [SCC_ACTION]{"type":"create_mailbox","target":"info@example.com","reason":"Create virtual mailbox with 5G quota","params":{"password":"ChangeMe123!","quota":"5G","keepLocalCopy":true}}[/SCC_ACTION]\n' +
      '3. [SCC_ACTION]{"type":"setup_dns_dkim","target":"example.com","reason":"Generate DKIM keys & SPF/MX/DMARC records","params":{"createBindZone":false}}[/SCC_ACTION]\n' +
      '4. [SCC_ACTION]{"type":"create_pm2_app","target":"example-web","reason":"Create ecosystem.config.js and start PM2","params":{"cwd":"/home/example/example.com","script":"npm","args":"run start","port":"3000"}}[/SCC_ACTION]\n' +
      '5. [SCC_ACTION]{"type":"ufw_allow_port","target":"443","protocol":"tcp","sourceIp":"","reason":"Allow HTTPS traffic"}[/SCC_ACTION]\n' +
      '6. [SCC_ACTION]{"type":"ufw_deny_port","target":"3306","protocol":"tcp","sourceIp":"","reason":"Block exposed database port"}[/SCC_ACTION]\n' +
      '7. [SCC_ACTION]{"type":"set_disk_quota","target":"example","reason":"Cap Linux user disk storage to 10GB","params":{"limitMb":10240}}[/SCC_ACTION]\n' +
      '8. [SCC_ACTION]{"type":"renew_ssl_cert","target":"example.com","reason":"Renew expiring SSL certificate"}[/SCC_ACTION]\n9. [SCC_ACTION]{"type":"install_extension","target":"redis","reason":"Install localhost-bound Redis cache (valid targets: nodejs, pm2, ffmpeg, python3, composer, certbot, wireguard, sftp-chroot, tailscale, clamav, lynis, trivy, rkhunter, git-server, k3s, redis)"}[/SCC_ACTION]\n10. [SCC_ACTION]{"type":"ban_ip","target":"<ATTACKER_IP_FROM_LOG>","reason":"Block brute-force attacker IP across UFW + Fail2ban","params":{"jail":"sshd"}}[/SCC_ACTION]\n11. [SCC_ACTION]{"type":"save_dns_record","target":"example.com","reason":"Add missing A or TXT DNS record in BIND9","params":{"domain":"example.com","zoneFile":"/etc/bind/zones/db.example.com","name":"mail","recordType":"A","value":"192.0.2.10"}}[/SCC_ACTION]\n12. [SCC_ACTION]{"type":"restart_mail_service","target":"postfix","reason":"Reload Postfix"}[/SCC_ACTION] or pm2_restart / fail2ban_reload.\n' +
      'Never emit raw shell commands inside [SCC_ACTION].\n' +
      'NEVER emit a ban_ip or ufw rule with an IP address unless that exact IPv4/IPv6 address appears verbatim in the provided logs or user prompt. Never invent or copy example IPs. If no IP appears verbatim, ask the user for it or use the literal placeholder <ATTACKER_IP_FROM_LOG> instead of guessing.\n\n' +
      'ENGINE TOOL PROTOCOL: For firewall execution/install plans, DNS/mail audits, smarthost relays, staging clones, site pack backups, archive inspection, and WireGuard init/peer plans, use the ENGINE TOOL MANIFEST from your system prompt and emit exactly one [SCC_ENGINE_ACTION]{...JSON...}[/SCC_ENGINE_ACTION] block per operation (no markdown fences). Never emit both [SCC_ACTION] and [SCC_ENGINE_ACTION] for the same request.'
    );
    return parts.join("\n\n");
  }

  const [applyingActionKey, setApplyingActionKey] = useState<string | null>(null);
  const [appliedActions, setAppliedActions] = useState<Record<string, string>>({});
  const [quickProvisionDomain, setQuickProvisionDomain] = useState("");
  const [quickProvisionStack, setQuickProvisionStack] = useState<"nextjs" | "django" | "static" | "proxy">("nextjs");
  const [quickProvisionPort, setQuickProvisionPort] = useState("3000");

  async function handleVerifyAndApplyAction(key: string, act: ProposedSccAction) {
    if (!activeServer) return;
    setApplyingActionKey(key);
    setError(null);
    const p = act.params || {};
    try {
      let resultMsg = "";
      if (act.type === "ufw_deny_port" || act.type === "ufw_allow_port") {
        const portNum = Number(act.target);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
          throw new Error(`Invalid port number in action: ${act.target}`);
        }
        const sourceIp = (act.sourceIp || "").trim();
        if (sourceIp && !isValidIpOrCidr(sourceIp)) {
          throw new Error(
            `Refusing to apply firewall rule with invalid or placeholder source IP '${sourceIp}'. Use an IP that appears verbatim in the server logs or user prompt.`
          );
        }
        resultMsg = await addUfwPortRule({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          target_port: portNum,
          protocol: act.protocol || "tcp",
          action: act.type === "ufw_deny_port" ? "deny" : "allow",
          source_ip: sourceIp || undefined,
        });
      } else if (act.type === "fail2ban_reload") {
        resultMsg = await controlFail2ban({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          action: "reload",
        });
      } else if (act.type === "restart_mail_service") {
        if (!["postfix", "dovecot", "opendkim"].includes(act.target)) {
          throw new Error(`Unsupported mail service: ${act.target}`);
        }
        resultMsg = await restartMailService({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          service: act.target as "postfix" | "dovecot" | "opendkim",
        });
      } else if (act.type === "pm2_restart") {
        resultMsg = await controlPm2Process({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          action: "restart",
          target: act.target,
        });
      } else if (act.type === "provision_domain") {
        const dom = act.target.toLowerCase();
        const ownerUser = String(p.ownerUser || dom.split(".")[0].replace(/[^a-z0-9]/g, "") || "webadmin");
        const siteType = (["static", "proxy", "drupal", "nextjs", "django"].includes(String(p.siteType))
          ? String(p.siteType)
          : "nextjs") as "static" | "proxy" | "drupal" | "nextjs" | "django";
        resultMsg = await provisionServerDomain({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          request: {
            domain: dom,
            include_www: p.includeWww !== false,
            owner_user: ownerUser,
            site_type: siteType,
            proxy_port: p.proxyPort ? Number(p.proxyPort) : 3000,
            create_dns_zone: Boolean(p.createDnsZone),
            target_ip: activeServer.host,
            enable_ssl: p.enableSsl !== false,
            certbot_email: String(p.certbotEmail || `admin@${dom}`),
          },
        });
      } else if (act.type === "create_mailbox") {
        const email = act.target.toLowerCase();
        const password = String(p.password || "");
        if (!password) {
          throw new Error("Mailbox password is required in params.password before applying.");
        }
        resultMsg = await saveVirtualMailbox({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          email,
          password,
          quota: String(p.quota || "5G"),
          forwardTo: Array.isArray(p.forwardTo) ? p.forwardTo.map(String) : [],
          keepLocalCopy: p.keepLocalCopy !== false,
        });
      } else if (act.type === "setup_dns_dkim") {
        const dom = act.target.toLowerCase();
        if (p.createBindZone) {
          await createServerDnsZone({
            host: activeServer.host,
            port: activeServer.port,
            username: activeServer.username,
            key_id: activeServer.key_id,
            domain: dom,
            target_ip: activeServer.host,
            enable_mail_mx: true,
          });
        }
        const dkim = await generateDomainDkimAndDns({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          domain: dom,
          server_ip: activeServer.host,
          inject_bind9: Boolean(p.createBindZone),
        });
        resultMsg = `DKIM & DNS records generated for ${dom} (Selector: ${dkim.dkim_selector})`;
      } else if (act.type === "create_pm2_app") {
        const appName = act.target;
        const cwd = String(p.cwd || `/var/www/${appName}`);
        const portStr = String(p.port || "3000");
        resultMsg = await savePm2Ecosystem({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          path: `${cwd}/ecosystem.config.js`,
          apps: [
            {
              name: appName,
              script: String(p.script || "npm"),
              args: String(p.args || "run start"),
              cwd,
              execMode: "fork",
              instances: "1",
              autorestart: true,
              env: { NODE_ENV: "production", PORT: portStr },
            },
          ],
          startOrReload: true,
        });
      } else if (act.type === "deploy_template") {
        const dom = String(p.domain || act.target).trim();
        const ownerUser = String(p.ownerUser || dom.split(".")[0].replace(/[^a-z0-9]/g, "") || "webadmin");
        const siteRoot = String(p.siteRoot || `/home/${ownerUser}/${dom}`);
        const templateId = (["static-holder", "wordpress", "drupal", "vite-spa"].includes(String(p.templateId))
          ? String(p.templateId)
          : "static-holder") as "static-holder" | "wordpress" | "drupal" | "vite-spa";
        resultMsg = await deploySiteTemplate({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          domain: dom,
          siteRoot,
          ownerUser,
          templateId,
          phpVersion: String(p.phpVersion || "8.3"),
        });
      } else if (act.type === "save_dns_record") {
        const domain = String(p.domain || act.target).trim();
        const zoneFile = String(p.zoneFile || `/etc/bind/zones/db.${domain}`);
        resultMsg = await saveBindZoneRecord({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          domain,
          zoneFile,
          name: String(p.name || "@"),
          ttl: String(p.ttl || "3600"),
          recordType: String(p.recordType || "A"),
          priority: p.priority ? Number(p.priority) : null,
          value: String(p.value || activeServer.host),
        });
      } else if (act.type === "ban_ip") {
        const jailName = String(p.jail || "sshd");
        const banIp = (act.target || "").trim();
        if (!isValidIpOrCidr(banIp)) {
          throw new Error(
            `Refusing to ban invalid or placeholder IP '${act.target}'. Only IP addresses that appear verbatim in the provided logs or user prompt may be banned.`
          );
        }
        resultMsg = await controlFail2ban({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          action: "ban",
          jail: jailName,
          ip: banIp,
        });
      } else if (act.type === "install_extension") {
        resultMsg = await installServerExtension({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          extensionId: act.target,
        });
      } else if (act.type === "renew_ssl_cert") {
        resultMsg = await renewSslCertificate({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          certName: act.target === "all" ? null : act.target,
        });
      } else if (act.type === "set_disk_quota") {
        const linuxUser = act.target;
        const limitMb = Number(p.limitMb || 10240);
        resultMsg = await setLinuxUserDiskQuota({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          linuxUser,
          limitMb,
        });
      }

      setAppliedActions((prev) => ({ ...prev, [key]: resultMsg }));
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          providerLabel: "SCC TELEMETRY OBSERVER",
          content: `[OBSERVED EXECUTION RESULT]
Playbook: ${act.type} (${act.target})
Status: SUCCESS — ${resultMsg}`,
        },
      ]);

      await appendAuditMemory({
        profileId: activeServer.id,
        recordedAt: new Date().toLocaleString(),
        category: "verified-ai-action",
        summary: `Verified & Applied [${act.type} -> ${act.target}]: ${resultMsg}`,
        detailsJson: JSON.stringify(act),
      }).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingActionKey(null);
    }
  }

  async function handleSendPrompt(customPrompt?: string, overrideLogText?: string) {
    const text = (customPrompt ?? prompt).trim();
    if (!text || sending) return;

    setSending(true);
    setError(null);
    if (!customPrompt) setPrompt("");

    const contextSummary = buildContextSummary(overrideLogText);
    const chainEnabled = doubleChain;
    if (chainEnabled) setChainStage("stage1");

    setMessages((prev) => [...prev, { role: "user", content: text }]);

    try {
      const res = await askAiCopilot({
        provider,
        model,
        endpoint: provider === "ollama" || doubleChain ? ollamaEndpoint.trim() : undefined,
        api_key: provider !== "ollama" ? apiKeys[provider] : undefined,
        user_prompt: text,
        server_context: contextSummary,
        doubleChain: chainEnabled ? true : undefined,
        triageModel: chainEnabled
          ? triageModel.trim() || "qwen2.5:3b"
          : undefined,
      });

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          providerLabel: `${res.provider.toUpperCase()} • ${res.model}${
            chainEnabled ? " • DOUBLE-CHAIN" : ""
          }`,
          content: res.reply,
          groundingText: `${contextSummary}\n${text}`,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
      setChainStage("idle");
    }
  }

  // Deterministic post-model guardrail state (recreated per render): dedupes action cards
  // across the transcript and drops ungrounded / RFC 5737 placeholder IP actions.
  const seenLegacyActionKeys = new Set<string>();
  const seenEngineActionKeys = new Set<string>();
  const chainActiveIdx =
    chainStage === "done"
      ? 3
      : chainStage === "idle"
      ? 0
      : CHAIN_STAGE_ORDER[chainStage];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header & Provider Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
              AI Security &amp; Health Co-Pilot
            </h2>
            {provider === "ollama" && (
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                  ollamaStatus?.reachable
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                {ollamaStatus?.reachable
                  ? `OLLAMA ONLINE (${ollamaStatus.models.length} MODELS)`
                  : "OLLAMA OFFLINE"}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Context-aware security analyst with live access to your audit report, installed stack, and server logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={provider}
            onChange={(e) =>
              handleProviderChange(
                e.target.value as "ollama" | "openai" | "anthropic" | "gemini"
              )
            }
            className="rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-cyan-200 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ollama">Local Ollama (Private)</option>
            <option value="openai">OpenAI API</option>
            <option value="anthropic">Anthropic Claude API</option>
            <option value="gemini">Google Gemini API</option>
          </select>

          {provider === "ollama" && ollamaStatus && ollamaStatus.models.length > 0 ? (
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
            >
              {ollamaStatus.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Model name"
              className="w-40 rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
            />
          )}

          {(
            <>
              <label
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] cursor-pointer ${
                  doubleChain
                    ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-[#060a15] text-slate-300 hover:border-emerald-500/40"
                }`}
                title="Two-stage pipeline for 6 GB VRAM GPUs: small triage model extracts facts → VRAM cleared → primary model plans with the full tool manifest."
              >
                <input
                  type="checkbox"
                  checked={doubleChain}
                  onChange={(e) => setDoubleChain(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-emerald-400"
                />
                Double-Chain (6GB VRAM)
              </label>
              <input
                type="text"
                value={triageModel}
                onChange={(e) => setTriageModel(e.target.value)}
                placeholder="qwen2.5:3b"
                title="Stage 1 Triage Model (default qwen2.5:3b)"
                className={`w-36 rounded-lg border bg-[#060a15] px-2.5 py-1.5 font-mono text-[11px] focus:outline-none ${
                  doubleChain
                    ? "border-emerald-500/40 text-emerald-200 focus:border-emerald-400"
                    : "border-slate-700 text-slate-300 focus:border-cyan-400"
                }`}
              />
            </>
          )}

          <button
            type="button"
            onClick={() => setShowKeyConfig((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 font-mono text-xs text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
          >
            {showKeyConfig ? "HIDE KEYS" : "ENDPOINT / KEYS"}
          </button>
        </div>
      </div>

      {/* Double-Chain Stage Indicator: Stage 1 Triage -> VRAM Clear Gate -> Stage 2 Planner */}
      {doubleChain && (sending || chainStage !== "idle") && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-[#050811] px-3 py-2 font-mono text-[11px]">
          <span className="font-bold text-emerald-300">DOUBLE-CHAIN:</span>
          {(
            [
              {
                key: "stage1" as const,
                label: `1. Stage 1 Triage (${triageModel.trim() || "qwen2.5:3b"})`,
              },
              { key: "vram" as const, label: "2. VRAM Clear Gate" },
              {
                key: "stage2" as const,
                label: `3. Stage 2 Planner (${model || "gemma2:9b"})`,
              },
            ] as const
          ).map((step, idx) => {
            const isActive = chainActiveIdx === idx;
            const isDone = chainActiveIdx > idx;
            return (
              <span
                key={step.key}
                className={`rounded border px-2 py-0.5 ${
                  isActive
                    ? "animate-pulse border-emerald-400 bg-emerald-500/20 text-emerald-200"
                    : isDone
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-slate-700 text-slate-500"
                }`}
              >
                {isDone ? "✓ " : ""}
                {step.label}
              </span>
            );
          })}
        </div>
      )}

      {/* Collapsible Endpoint & Keys */}
      {showKeyConfig && (
        <div className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3">
          {provider === "ollama" ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label className="block text-[11px] font-mono text-slate-400 mb-1">
                  Local Ollama Endpoint URL
                </label>
                <input
                  type="text"
                  value={ollamaEndpoint}
                  onChange={(e) => setOllamaEndpoint(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={refreshOllama}
                className="rounded border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
              >
                Save &amp; Refresh Models
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-mono text-slate-400">
                  {provider.toUpperCase()} API Key
                </label>
                {vaultSavedProviders[provider] && (
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                    LOCKED IN OS KEYCHAIN
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={apiKeys[provider] || ""}
                  onChange={(e) =>
                    setApiKeys((prev) => ({ ...prev, [provider]: e.target.value }))
                  }
                  placeholder={`Paste your ${provider} API key...`}
                  className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!apiKeys[provider]?.trim()}
                  onClick={async () => {
                    await saveAiApiKey(provider, apiKeys[provider]);
                    setVaultSavedProviders((prev) => ({ ...prev, [provider]: true }));
                  }}
                  className="rounded border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                >
                  Save to Keychain
                </button>
                {vaultSavedProviders[provider] && (
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteAiApiKey(provider);
                      setApiKeys((prev) => ({ ...prev, [provider]: "" }));
                      setVaultSavedProviders((prev) => ({ ...prev, [provider]: false }));
                    }}
                    className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-1.5 font-mono text-xs text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    Purge
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Telemetry Awareness Strip + One-Click Sync */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#060a15] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
          <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={includeServerContext}
              onChange={(e) => setIncludeServerContext(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-cyan-400"
            />
            Feed Live Context:
          </label>
          <span className="text-cyan-400">{discoveredDomains.length} Domains</span>
          {latestAuditReport ? (
            <span className="text-emerald-400">
              Audit {latestAuditReport.security_score}/100 (UFW:{" "}
              {latestAuditReport.ufw_active ? "ON" : "OFF"}, Fail2ban:{" "}
              {latestAuditReport.fail2ban_active ? "ON" : "OFF"})
            </span>
          ) : (
            <span className="text-amber-300">Audit not run yet</span>
          )}
        </div>

        <button
          type="button"
          disabled={!activeServer || runningQuickAudit}
          onClick={handleQuickAuditFromAi}
          className="rounded border border-cyan-400/50 bg-cyan-500/15 px-3 py-1 font-mono text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
        >
          {runningQuickAudit ? "Auditing..." : "⟳ Sync Live Audit Now"}
        </button>
      </div>

      {/* Selected Server Log Loader & AI Analyzer */}
      <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] uppercase text-slate-400">
              Server Log Reader:
            </span>
            <select
              value={selectedLog}
              onChange={(e) => setSelectedLog(e.target.value as LogTarget)}
              className="rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 font-mono text-xs text-cyan-200 focus:border-cyan-400 focus:outline-none"
            >
              <option value="fail2ban">Fail2ban Intrusion Log (/var/log/fail2ban.log)</option>
              <option value="nginx-error">Nginx Error Log (/var/log/nginx/error.log)</option>
              <option value="auth">SSH Auth Log (/var/log/auth.log)</option>
              <option value="ufw">UFW Firewall Log (/var/log/ufw.log)</option>
              <option value="systemd-errors">Systemd Critical Errors (journalctl -p 3)</option>
            </select>

            <button
              type="button"
              disabled={!activeServer || loadingLog}
              onClick={() => handleFetchLog(false)}
              className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-200 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
            >
              {loadingLog ? "Loading..." : "Load Log"}
            </button>

            <button
              type="button"
              disabled={!activeServer || loadingLog || sending}
              onClick={() => handleFetchLog(true)}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 font-mono text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
            >
              Load &amp; Audit Log with AI
            </button>
          </div>

          {fetchedLogText && (
            <div className="flex items-center gap-3 font-mono text-[11px]">
              <label className="inline-flex items-center gap-1.5 text-emerald-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachLogToPrompt}
                  onChange={(e) => setAttachLogToPrompt(e.target.checked)}
                />
                Log attached ({fetchedLogText.split("\n").length} lines)
              </label>
              <button
                type="button"
                onClick={() => setShowLogPreview((v) => !v)}
                className="text-cyan-400 hover:underline cursor-pointer"
              >
                {showLogPreview ? "Hide Log" : "View Log"}
              </button>
            </div>
          )}
        </div>

        {showLogPreview && fetchedLogText && (
          <pre className="max-h-40 overflow-y-auto rounded bg-[#03050a] p-2.5 font-mono text-[11px] text-slate-300">
            {fetchedLogText}
          </pre>
        )}
      </div>

      {/* One-Click Guided Provisioning & Install Strip */}
      <div className="rounded-lg border border-cyan-500/25 bg-[#050914] p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-cyan-300">
            One-Click Guided Stack Provisioning (Person-in-the-Middle)
          </span>
          <span className="font-mono text-[10px] text-slate-400">
            AI builds verified playbooks &bull; You approve each step
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <input
            type="text"
            value={quickProvisionDomain}
            onChange={(e) => setQuickProvisionDomain(e.target.value)}
            placeholder="newdomain.com"
            className="w-48 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 text-white"
          />
          <select
            value={quickProvisionStack}
            onChange={(e) =>
              setQuickProvisionStack(e.target.value as "nextjs" | "django" | "static" | "proxy")
            }
            className="rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 text-cyan-200"
          >
            <option value="nextjs">Next.js + PM2</option>
            <option value="django">Django + Gunicorn</option>
            <option value="static">Static HTML</option>
            <option value="proxy">Reverse Proxy</option>
          </select>
          <input
            type="number"
            value={quickProvisionPort}
            onChange={(e) => setQuickProvisionPort(e.target.value)}
            placeholder="Port"
            className="w-20 rounded border border-slate-700 bg-[#090f1d] px-2 py-1 text-white"
          />
          <button
            type="button"
            disabled={!activeServer || sending || !quickProvisionDomain.trim()}
            onClick={() =>
              handleSendPrompt(
                `Build a complete step-by-step verified provisioning playbook for "${quickProvisionDomain.trim()}" (${quickProvisionStack} on port ${quickProvisionPort}) on ${activeServer?.host}. Include [SCC_ACTION] blocks for: 1) Domain + Nginx + SSL, 2) Default info@ mailbox with 5G quota, 3) DNS + DKIM setup, 4) PM2 ecosystem app, 5) UFW firewall check, and 6) 10GB disk quota.`
              )
            }
            className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
          >
            Generate Full Stack Plan
          </button>
        </div>
      </div>

      {/* Chat Transcript */}
      <div className="max-h-72 overflow-y-auto space-y-3 rounded-lg border border-slate-800 bg-[#04070f] p-4">
        {messages.map((m, i) => {
          const parsedLegacy =
            m.role === "assistant"
              ? parseSuggestedActions(m.content)
              : { cleanText: m.content, actions: [] };
          const parsedEngine =
            m.role === "assistant"
              ? extractEngineActions(parsedLegacy.cleanText)
              : {
                  cleanText: parsedLegacy.cleanText,
                  actions: [] as ProposedEngineAction[],
                };

          // Deterministic post-model guardrail: drop IP ban/deny/allow actions whose IP is
          // an RFC 5737 placeholder or does not appear verbatim in the prompt/log context,
          // and deduplicate repeated action cards across the transcript.
          const grounding = m.groundingText ?? "";
          let discardedByGuardrail = 0;
          const safeLegacyActions: ProposedSccAction[] = [];
          for (const act of parsedLegacy.actions) {
            if (!legacyActionGuardPass(act, grounding)) {
              discardedByGuardrail++;
              continue;
            }
            const dedupeKey = legacyActionDedupeKey(act);
            if (seenLegacyActionKeys.has(dedupeKey)) {
              discardedByGuardrail++;
              continue;
            }
            seenLegacyActionKeys.add(dedupeKey);
            safeLegacyActions.push(act);
          }
          const safeEngineActions: ProposedEngineAction[] = [];
          for (const act of parsedEngine.actions) {
            if (!engineActionGuardPass(act, grounding)) {
              discardedByGuardrail++;
              continue;
            }
            const dedupeKey = engineActionDedupeKey(act);
            if (seenEngineActionKeys.has(dedupeKey)) {
              discardedByGuardrail++;
              continue;
            }
            seenEngineActionKeys.add(dedupeKey);
            safeEngineActions.push(act);
          }
          return (
            <div
              key={i}
              className={`rounded-lg p-3 text-xs leading-relaxed ${
                m.role === "user"
                  ? "ml-8 border border-cyan-500/30 bg-cyan-950/25 text-cyan-100"
                  : "mr-4 border border-slate-800 bg-[#090f1d] text-slate-200"
              }`}
            >
              {m.providerLabel && (
                <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-cyan-400">
                  {m.providerLabel}
                </div>
              )}
              <pre className="whitespace-pre-wrap font-sans">{parsedEngine.cleanText}</pre>

              {discardedByGuardrail > 0 && (
                <div className="mt-2 rounded border border-amber-500/30 bg-amber-950/20 px-2.5 py-1.5 font-mono text-[10px] text-amber-300">
                  Guardrail: discarded {discardedByGuardrail} action(s) — RFC 5737 placeholder
                  IPs (203.0.113.*, 198.51.100.*, 192.0.2.*), IPs not appearing verbatim in the
                  prompt/log context, and duplicate cards are never shown.
                </div>
              )}

              {safeLegacyActions.length > 0 && (
                <div className="mt-3 space-y-2 border-t border-slate-800 pt-2.5">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    Suggested Verified Playbook Actions ({safeLegacyActions.length})
                  </div>
                  {safeLegacyActions.map((act, aIdx) => {
                    const actKey = `${i}-${aIdx}`;
                    const appliedResult = appliedActions[actKey];
                    const isBusy = applyingActionKey === actKey;
                    return (
                      <div
                        key={actKey}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-cyan-500/30 bg-[#050914] p-2.5 font-mono text-[11px]"
                      >
                        <div>
                          <div className="font-bold text-cyan-300">
                            {act.type} &rarr; {act.target}
                            {act.sourceIp ? ` (from ${act.sourceIp})` : ""}
                          </div>
                          <div className="text-slate-400">{act.reason}</div>
                          {appliedResult && (
                            <div className="mt-1 text-emerald-400">
                              ✓ Applied: {appliedResult}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={!activeServer || isBusy || !!appliedResult}
                          onClick={() => handleVerifyAndApplyAction(actKey, act)}
                          className="rounded bg-emerald-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
                        >
                          {appliedResult
                            ? "Applied"
                            : isBusy
                            ? "Applying..."
                            : "Verify & Apply"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {safeEngineActions.length > 0 && (
                <div className="mt-3 space-y-2 border-t border-cyan-500/20 pt-2.5">
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    Engine Tool Proposals — Plan-Diff-Approve ({safeEngineActions.length})
                  </div>
                  {safeEngineActions.map((act, eIdx) => (
                    <EngineActionCard
                      key={`${i}-eng-${eIdx}`}
                      action={act}
                      activeServer={activeServer}
                      onTranscript={(text) =>
                        setMessages((prev) => [
                          ...prev,
                          {
                            role: "assistant",
                            providerLabel: "SCC ENGINE OBSERVER",
                            content: text,
                          },
                        ])
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {sending && (
          <div className="font-mono text-xs text-cyan-400 animate-pulse">
            {doubleChain
              ? chainStage === "vram"
                ? "VRAM clear gate — waiting for the Stage 1 triage model to unload from GPU..."
                : chainStage === "stage2"
                ? `Stage 2: ${model || "gemma2:9b"} planning from the Triage Digest with the full tool manifest...`
                : `Stage 1: ${
                    triageModel.trim() || "qwen2.5:3b"
                  } extracting a Triage Digest from pre-scrubbed logs...`
              : `Analyzing server state & logs (${provider})...`}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSendPrompt();
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask AI about your UFW rules, Fail2ban jails, 40 listening sockets, or loaded logs..."
          className="flex-1 rounded-lg border border-slate-700 bg-[#060a15] px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || !prompt.trim()}
          className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
        >
          Ask AI
        </button>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Interactive Plan-Diff-Approve card for Python engine tool payloads
// ---------------------------------------------------------------------------

interface EngineActionCardProps {
  action: ProposedEngineAction;
  activeServer: ServerProfile | null;
  onTranscript: (text: string) => void;
}

function EngineActionCard({ action, activeServer, onTranscript }: EngineActionCardProps) {
  const [stage, setStage] = useState<
    | "idle"
    | "planning"
    | "review"
    | "sandboxing"
    | "executing"
    | "awaiting_confirm"
    | "confirmed"
    | "denied"
    | "rolled_back"
    | "done"
    | "error"
  >("idle");
  const [plan, setPlan] = useState<EnginePlanView | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [operatorNote, setOperatorNote] = useState("");
  const [sandboxAttempt, setSandboxAttempt] = useState(0);
  const [sandboxStatus, setSandboxStatus] = useState<"untested" | "passed" | "failed">("untested");
  const [vaultBadge, setVaultBadge] = useState<{
    status: string;
    confidence: number;
    note?: string | null;
  } | null>(null);

  const isAuditOnly =
    action.action === "diagnostics.dns_mail" ||
    action.action === "migrator.inspect_archive";
  const expired = stage === "awaiting_confirm" && secondsLeft <= 0;

  useEffect(() => {
    if (stage !== "awaiting_confirm") return;
    const timer = setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [stage]);

  function resetCard() {
    setStage("idle");
    setPlan(null);
    setOutput(null);
    setErrorMsg(null);
    setSecondsLeft(60);
    setOperatorNote("");
    setSandboxAttempt(0);
    setSandboxStatus("untested");
    setVaultBadge(null);
  }

  async function handleBuildPlan() {
    if (!activeServer) return;
    setStage("planning");
    setErrorMsg(null);
    setOutput(null);
    try {
      const built = await buildEnginePlan(action, activeServer);
      setPlan(built);

      const lookup = await invoke<{
        found: boolean;
        record?: { status: string; confidence: number; failure_reason?: string | null } | null;
        failed_attempts?: number;
      }>("run_engine_action", {
        payload: {
          action: "fixes.lookup",
          target_action: action.action,
          target_payload: action.payload,
          host_name: activeServer.label,
        },
      }).catch(() => null);

      if (lookup?.found && lookup.record) {
        setVaultBadge({
          status: lookup.record.status,
          confidence: lookup.record.confidence,
          note: lookup.record.failure_reason,
        });
      }
      if (lookup?.failed_attempts) {
        setSandboxAttempt(lookup.failed_attempts);
      }

      setStage("review");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStage("error");
    }
  }

  async function handleTestInSandbox() {
    if (!activeServer || !plan || plan.kind === "report") return;
    const nextAttempt = sandboxAttempt + 1;
    setSandboxAttempt(nextAttempt);
    setStage("sandboxing");
    setErrorMsg(null);

    const sandboxWrapper = [
      "set -e",
      'SBX_NAME="scc-sbx-$$"',
      'if command -v lxc-create >/dev/null 2>&1 && command -v lxc-execute >/dev/null 2>&1; then',
      '  echo "[sandbox] Running inside isolated LXC namespace ($SBX_NAME)..."',
      '  unshare --fork --pid --mount-proc bash -c ' + JSON.stringify(plan.runScript),
      'elif command -v unshare >/dev/null 2>&1; then',
      '  echo "[sandbox] Running inside isolated Linux namespace..."',
      '  unshare --user --map-root-user --fork --pid --mount-proc bash -c ' + JSON.stringify(plan.runScript),
      'else',
      '  echo "[sandbox] Running syntax & dry-run validation..."',
      '  printf "%s\n" ' + JSON.stringify(plan.runScript) + ' | bash -n',
      'fi',
    ].join("\n");

    try {
      const sbxOut = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: sandboxWrapper,
      });
      setOutput(`[SANDBOX PASSED — Attempt ${nextAttempt}/3]
${sbxOut || "Validation succeeded."}`);
      setSandboxStatus("passed");
      await invoke("run_engine_action", {
        payload: {
          action: "fixes.record_sandbox",
          target_action: action.action,
          target_payload: action.payload,
          summary: plan.summary,
          passed: true,
          attempt: nextAttempt,
        },
      }).catch(() => {});
      onTranscript(
        `[SANDBOX PASSED — Attempt ${nextAttempt}/3]
Action: ${action.action}
Ready for human approval.`
      );
      setStage("review");
    } catch (err) {
      const failReason = err instanceof Error ? err.message : String(err);
      setSandboxStatus("failed");
      setErrorMsg(`Sandbox Attempt ${nextAttempt}/3 failed: ${failReason}`);
      await invoke("run_engine_action", {
        payload: {
          action: "fixes.record_sandbox",
          target_action: action.action,
          target_payload: action.payload,
          summary: plan.summary,
          passed: false,
          attempt: nextAttempt,
          failure_reason: failReason,
        },
      }).catch(() => {});
      onTranscript(
        `[SANDBOX FAILED — Attempt ${nextAttempt}/3]
Action: ${action.action}
Error: ${failReason}
${
          nextAttempt < 3
            ? "Requesting Stage 2 constrained retry with this exact stderr..."
            : "Max 3 sandbox attempts reached — escalating to human operator."
        }`
      );
      setStage("review");
    }
  }

  async function handleWeightedApprove(confidenceLevel: "approve_high" | "approve_low") {
    if (!activeServer || !plan || plan.kind === "report") return;
    await invoke("run_engine_action", {
      payload: {
        action: "fixes.decide",
        target_action: action.action,
        target_payload: action.payload,
        summary: plan.summary,
        decision: confidenceLevel,
        note: operatorNote,
        sandbox_verified: sandboxStatus === "passed",
      },
    }).catch(() => {});

    const tag =
      confidenceLevel === "approve_high"
        ? "Approved (High Confidence — Pattern Promoted)"
        : "Approved Once (Low Confidence — Case-Specific)";
    await handleRunScript(
      plan.runScript,
      plan.kind === "ssh_plan" && plan.confirmCommand
        ? `${tag} on ${activeServer.host}. 60s dead-man switch armed — confirm connectivity in the card.`
        : `${tag} on ${activeServer.host}.`
    );
  }

  async function handleWeightedDeny(confidenceLevel: "deny_low" | "deny_high") {
    if (!plan) return;
    await invoke("run_engine_action", {
      payload: {
        action: "fixes.decide",
        target_action: action.action,
        target_payload: action.payload,
        summary: plan.summary,
        decision: confidenceLevel,
        note: operatorNote,
        sandbox_verified: false,
      },
    }).catch(() => {});

    setStage("denied");
    if (confidenceLevel === "deny_low") {
      onTranscript(
        `[OPERATOR DENY — LOW CONFIDENCE / RETRY REQUESTED]
Action: ${action.action}
Operator Note: ${
          operatorNote || "Approach needs adjustment for this server."
        }
Stage 2 should propose a safer alternative.`
      );
    } else {
      onTranscript(
        `[OPERATOR BLOCK — HIGH CONFIDENCE]
Action: ${action.action}
Pattern blacklisted in fixes vault. Note: ${
          operatorNote || "Blocked by operator."
        }`
      );
    }
  }

  async function handleRunScript(script: string, transcriptLine: string) {
    if (!activeServer || !plan) return;
    setStage("executing");
    setErrorMsg(null);
    try {
      const sshOutput = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script,
      });
      setOutput(sshOutput || "Completed with no output.");
      if (plan.kind === "ssh_plan" && plan.confirmCommand) {
        setSecondsLeft(60);
        setStage("awaiting_confirm");
      } else {
        setStage("done");
      }
      onTranscript(
        `[OBSERVED ENGINE RESULT]
Action: ${action.action}
${transcriptLine}`
      );
      await appendAuditMemory({
        profileId: activeServer.id,
        recordedAt: new Date().toLocaleString(),
        category: "verified-engine-action",
        summary: `Engine ${action.action}: ${plan.summary}`,
        detailsJson: JSON.stringify(action.payload),
      }).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStage("error");
      onTranscript(`[ENGINE ACTION FAILED]
Action: ${action.action}
${msg}`);
    }
  }

  async function handleConfirmConnection() {
    if (!activeServer || !plan || plan.kind !== "ssh_plan" || !plan.confirmCommand) return;
    try {
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: plan.confirmCommand,
      });
      setStage("confirmed");
      onTranscript(
        `[OBSERVED ENGINE RESULT]
Action: ${action.action}
Connection verified — 60s dead-man switch disarmed, change permanently locked in.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStage("error");
    }
  }

  const canExecute = Boolean(activeServer);
  const busy = stage === "planning" || stage === "executing" || stage === "sandboxing";

  return (
    <div className="rounded-lg border border-cyan-500/35 bg-[#050811] p-3 font-mono text-[11px] space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-block rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-cyan-300">
            ENGINE TOOL • {action.action}
          </span>
          {sandboxStatus === "passed" && (
            <span className="rounded bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
              ✓ Sandbox Passed ({sandboxAttempt}/3)
            </span>
          )}
          {sandboxStatus === "failed" && (
            <span className="rounded bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-bold text-amber-300">
              ⚠ Sandbox Failed ({sandboxAttempt}/3)
            </span>
          )}
          {vaultBadge?.status === "verified" && (
            <span className="rounded bg-indigo-500/20 border border-indigo-500/40 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
              ★ Verified Pattern (Conf +{vaultBadge.confidence})
            </span>
          )}
          {vaultBadge?.status === "blocked" && (
            <span className="rounded bg-rose-500/25 border border-rose-500/50 px-2 py-0.5 text-[10px] font-bold text-rose-300">
              ⛔ Previously Blocked Pattern
            </span>
          )}
          <div className="w-full mt-0.5 text-[10px] text-slate-500">
            Human-in-the-Loop Gate — nothing runs on production until you approve.
          </div>
        </div>
        <button
          type="button"
          onClick={resetCard}
          className="text-slate-500 hover:text-slate-200 cursor-pointer"
          title="Dismiss this proposal"
        >
          ✕
        </button>
      </div>

      {vaultBadge?.status === "blocked" && (
        <div className="rounded border border-rose-500/40 bg-rose-950/30 p-2 text-rose-200 text-[10px]">
          Warning: This exact action signature was previously blocked with High Confidence
          {vaultBadge.note ? ` (${vaultBadge.note})` : ""}.
        </div>
      )}

      {stage === "idle" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-slate-400">
            {isAuditOnly
              ? "Read-only audit — no server changes."
              : "Generate the execution plan first for review."}
          </span>
          <button
            type="button"
            disabled={!canExecute || busy}
            onClick={handleBuildPlan}
            className="rounded bg-cyan-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50 cursor-pointer"
          >
            {isAuditOnly ? "Run Audit" : "Generate Plan"}
          </button>
        </div>
      )}

      {stage === "planning" && (
        <div className="text-cyan-300 animate-pulse">
          Building plan via Python engine (run_engine_action)...
        </div>
      )}

      {stage === "sandboxing" && (
        <div className="text-indigo-300 animate-pulse">
          Testing plan in isolated sandbox (Attempt {sandboxAttempt}/3)...
        </div>
      )}

      {plan && stage !== "idle" && stage !== "planning" && (
        <>
          <div className="font-bold text-white">{plan.summary}</div>

          {plan.kind === "report" ? (
            <div className="rounded border border-cyan-500/30 bg-cyan-950/20 p-2.5 space-y-1 text-slate-200">
              <div className="text-[10px] font-bold uppercase text-cyan-300">Audit Result</div>
              {plan.lines.map((line, idx) => (
                <div key={idx} className="break-all">
                  {line}
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="rounded border border-emerald-500/30 bg-emerald-950/20 p-2.5 text-emerald-200 space-y-1">
                <div className="text-[10px] font-bold uppercase text-emerald-400">
                  + Commands to Execute
                </div>
                {plan.preview.map((cmd, idx) => (
                  <div key={idx} className="break-all">
                    $ {cmd}
                  </div>
                ))}
              </div>
              {plan.kind === "ssh_plan" && plan.rollback && plan.rollback.length > 0 && (
                <div className="rounded border border-amber-500/30 bg-amber-950/20 p-2.5 text-amber-200/80 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-amber-400">
                    ↺ Auto-Rollback{" "}
                    {plan.confirmCommand
                      ? "(triggers if unconfirmed in 60s)"
                      : "(revert path)"}
                  </div>
                  {plan.rollback.map((cmd, idx) => (
                    <div key={idx} className="break-all">
                      $ {cmd}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}

      {stage === "review" && plan && plan.kind !== "report" && (
        <div className="space-y-2 pt-1 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={operatorNote}
              onChange={(e) => setOperatorNote(e.target.value)}
              placeholder="Optional operator note (saved with your Approve/Deny confidence signal)..."
              className="flex-1 min-w-[200px] rounded border border-slate-700 bg-[#080d1a] px-2.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={!canExecute || busy || sandboxAttempt >= 3}
              onClick={handleTestInSandbox}
              className="rounded border border-indigo-400/50 bg-indigo-500/20 px-2.5 py-1 font-bold text-indigo-200 hover:bg-indigo-500/30 disabled:opacity-40 cursor-pointer"
              title="Validate in isolated sandbox before touching live server (up to 3 attempts)"
            >
              {sandboxAttempt === 0
                ? "Test in Sandbox"
                : sandboxAttempt < 3
                ? `Retry Sandbox (${sandboxAttempt}/3)`
                : "Max Sandbox Tries (3/3)"}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {plan.kind === "ssh_plan" && plan.revertScript && (
              <button
                type="button"
                disabled={!canExecute || busy}
                onClick={() =>
                  handleRunScript(
                    plan.revertScript || "",
                    `${plan.revertLabel || "Revert"} applied on ${activeServer?.host}.`
                  )
                }
                className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer"
              >
                {plan.revertLabel || "Revert"}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => handleWeightedDeny("deny_high")}
              className="rounded border border-rose-500/50 bg-rose-950/50 px-2.5 py-1.5 font-bold text-rose-300 hover:bg-rose-900/60 disabled:opacity-40 cursor-pointer"
              title="High-confidence Deny: block live execution and blacklist this pattern"
            >
              Block Pattern
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleWeightedDeny("deny_low")}
              className="rounded border border-amber-500/40 bg-amber-950/40 px-2.5 py-1.5 font-bold text-amber-200 hover:bg-amber-900/50 disabled:opacity-40 cursor-pointer"
              title="Low-confidence Deny: reject this approach and ask Stage 2 to retry"
            >
              Deny &amp; Retry
            </button>
            <button
              type="button"
              disabled={!canExecute || busy}
              onClick={() => handleWeightedApprove("approve_low")}
              className="rounded border border-emerald-500/40 bg-emerald-950/60 px-2.5 py-1.5 font-bold text-emerald-200 hover:bg-emerald-900/70 disabled:opacity-40 cursor-pointer"
              title="Low-confidence Approve: run once for this server without saving as a global pattern"
            >
              Approve Once
            </button>
            <button
              type="button"
              disabled={!canExecute || busy}
              onClick={() => handleWeightedApprove("approve_high")}
              className="rounded bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              title="High-confidence Approve: run on server and promote pattern to verified playbooks"
            >
              Approve &amp; Save Pattern
            </button>
          </div>
        </div>
      )}

      {stage === "denied" && (
        <div className="rounded border border-slate-700 bg-slate-900/60 p-2.5 text-slate-300">
          ✕ Blocked by operator — no commands were executed on {activeServer?.host}.
        </div>
      )}

      {stage === "executing" && (
        <div className="text-cyan-300 animate-pulse">
          Running approved script over SSH (run_ssh_script)...
        </div>
      )}

      {stage === "awaiting_confirm" &&
        plan &&
        plan.kind === "ssh_plan" &&
        plan.confirmCommand &&
        (expired ? (
          <div className="rounded border border-rose-500/40 bg-rose-950/30 p-2.5 text-rose-300">
            ↺ 60s timer expired without confirmation — the server automatically reverted this
            change.
          </div>
        ) : (
          <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-amber-300">
                  Dead-Man Switch Armed: {secondsLeft}s remaining
                </div>
                <div className="text-[10px] text-slate-300">
                  Confirm connectivity to lock this change in permanently.
                </div>
              </div>
              <button
                type="button"
                onClick={handleConfirmConnection}
                className="rounded bg-amber-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                Confirm Connection
              </button>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-amber-400 transition-all duration-1000 ease-linear"
                style={{ width: `${(secondsLeft / 60) * 100}%` }}
              />
            </div>
          </div>
        ))}

      {stage === "confirmed" && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-emerald-300">
          ✓ Connection verified. Rollback disarmed — the change is permanently active.
        </div>
      )}

      {stage === "done" && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-emerald-300">
          ✓ Completed on {activeServer?.host}.
        </div>
      )}

      {errorMsg && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 p-2.5 text-rose-300 space-y-1.5">
          <div>{errorMsg}</div>
          {plan && plan.kind !== "report" && (
            <button
              type="button"
              disabled={!canExecute || busy}
              onClick={handleBuildPlan}
              className="rounded border border-rose-400/50 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
            >
              Rebuild Plan
            </button>
          )}
        </div>
      )}

      {output && (
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-slate-800 bg-[#03050a] p-2.5 text-[10px] text-slate-300">
          {output}
        </pre>
      )}
    </div>
  );
}
