"use client";

import React, { useEffect, useRef, useState } from "react";
import DomainInventoryPanel from "@/components/DomainInventoryPanel";
import DomainManageCockpit from "@/components/DomainManageCockpit";
import SecurityAuditPanel from "@/components/SecurityAuditPanel";
import UserManagementPanel from "@/components/UserManagementPanel";
import DatabaseManagementPanel from "@/components/DatabaseManagementPanel";
import AiCoPilotPanel, { AiExternalQuery } from "@/components/AiCoPilotPanel";
import FirewallFail2banPanel from "@/components/FirewallFail2banPanel";
import SccSelfHealthPanel from "@/components/SccSelfHealthPanel";
import NetworkDnsPanel from "@/components/NetworkDnsPanel";
import FileManagerPanel from "@/components/FileManagerPanel";
import SshTerminalPanel from "@/components/SshTerminalPanel";
import Pm2ManagerPanel from "@/components/Pm2ManagerPanel";
import SslMonitorPanel from "@/components/SslMonitorPanel";
import DomainEnvPanel from "@/components/DomainEnvPanel";
import DockerManagerPanel from "@/components/DockerManagerPanel";
import ExtensionsHubPanel from "@/components/ExtensionsHubPanel";
import SwarmMeshPanel from "@/components/SwarmMeshPanel";
import MailServerPanel from "@/components/MailServerPanel";
import CronBackupPanel from "@/components/CronBackupPanel";
import SystemdQuotaPanel from "@/components/SystemdQuotaPanel";
import UbuntuStackPanel from "@/components/UbuntuStackPanel";
import VirtualMailManager from "@/components/VirtualMailManager";
import DnsMailDiagnosticsPanel from "@/components/DnsMailDiagnosticsPanel";
import SmarthostRelayCard from "@/components/SmarthostRelayCard";
import WebmailInstallerCard from "@/components/WebmailInstallerCard";
import MinecraftServerPanel from "@/components/MinecraftServerPanel";
import CloudBackupSyncCard from "@/components/CloudBackupSyncCard";
import MigrationStagingPanel, {
  MigrationImportPreset,
} from "@/components/MigrationStagingPanel";
import WireGuardVpnPanel from "@/components/WireGuardVpnPanel";
import Pm2EcosystemManager from "@/components/Pm2EcosystemManager";
import {
  connectWithVaultKey,
  createProfileWithKey,
  deleteProfile,
  DomainSite,
  listProfiles,
  onProvisionLog,
  ProvisionLog,
  ServerAuditReport,
  ServerProfile,
  AdminProfileConfig,
  getAdminProfile, 
  getServerSnapshots,
  appendAuditMemory,
  saveServerSnapshot,
  ServerStateSnapshot,
  setAdminProfile,
  provisionSccSudoers,
} from "@/lib/tauri-bridge";


type WorkspaceTab = "domains" | "security" | "users" | "databases" | "network"| "mail" |"pipeline" | "ai" | "files" | "terminal" | "docker" | "minecraft" | "extensions";

interface PipelineStage {
  id: string;
  title: string;
  subtitle: string;
  status: "idle" | "active" | "done";
}

const INITIAL_STAGES: PipelineStage[] = [
  {
    id: "ssh-handshake",
    title: "01 // SSH & OS KEY VAULT",
    subtitle: "Ed25519 handshake, host fingerprint TOFU & Ubuntu check",
    status: "idle",
  },
  {
    id: "security",
    title: "02 // PERIMETER HARDENING",
    subtitle: "Disable root SSH login, configure UFW & Fail2ban jails",
    status: "idle",
  },
  {
    id: "dns-nginx",
    title: "03 // Users & Databases",
    subtitle: "Manage Users and Databases. ",
    status: "idle",
  },
  {
    id: "ssl",
    title: "04 // LET'S ENCRYPT TLS",
    subtitle: "Automated Certbot HTTP-01/DNS-01 challenge & renewal timer",
    status: "idle",
  },
  {
    id: "services",
    title: "05 // WEB & MAIL STACK",
    subtitle: "Deploy runtime services, firewall rules & health probes",
    status: "idle",
  },
];

// Global text-size scale: Compact / Standard / Large / XL (persisted in localStorage)
const FONT_SCALE_STEPS = [15, 16, 18, 20] as const;
const FONT_SCALE_LABELS: Record<number, string> = {
  15: "Compact",
  16: "Standard",
  18: "Large",
  20: "XL",
};
const FONT_SCALE_STORAGE_KEY = "scc_font_scale_px";

function fontScaleLabel(px: number): string {
  return FONT_SCALE_LABELS[px] || "Standard";
}

function stepFontScale(current: number, dir: -1 | 1): number {
  const idx = FONT_SCALE_STEPS.findIndex((step) => step === current);
  const safeIdx = idx < 0 ? 1 : idx;
  const nextIdx = Math.min(
    FONT_SCALE_STEPS.length - 1,
    Math.max(0, safeIdx + dir)
  );
  return FONT_SCALE_STEPS[nextIdx];
}

export default function CommandCenterPage() {
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("domains");

  // Global text-size switcher state (restored from localStorage on first client render)
  const [fontScalePx, setFontScalePx] = useState<number>(() => {
    if (typeof window === "undefined") return 16;
    try {
      const saved = Number(window.localStorage.getItem(FONT_SCALE_STORAGE_KEY));
      if ((FONT_SCALE_STEPS as readonly number[]).includes(saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return 16;
  });

  // Apply the root font size (Tailwind rem units scale the whole UI) and persist the preference.
  useEffect(() => {
    document.documentElement.style.fontSize = `${fontScalePx}px`;
    try {
      localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(fontScalePx));
    } catch {
      // ignore storage errors
    }
  }, [fontScalePx]);

  // New Profile Form State
  const [label, setLabel] = useState("");
  const [host, setHost] = useState(process.env.NEXT_PUBLIC_DEFAULT_HOST || "");
  const [username, setUsername] = useState(
    process.env.NEXT_PUBLIC_DEFAULT_USER || "ubuntu"
  );
  const [port, setPort] = useState(process.env.NEXT_PUBLIC_DEFAULT_PORT || "22");
  const [isSaving, setIsSaving] = useState(false);
  
  // Connection & Shared Module State
  const [isConnecting, setIsConnecting] = useState(false);
  const [serverStatus, setServerStatus] = useState<string>("DISCONNECTED");
  const [copiedKey, setCopiedKey] = useState(false);
  const [sudoRequired, setSudoRequired] = useState(false);
  const [installingSudoers, setInstallingSudoers] = useState(false);
  const [copiedSudoCmd, setCopiedSudoCmd] = useState(false);
  const [stages, setStages] = useState<PipelineStage[]>(INITIAL_STAGES);
  const [discoveredDomains, setDiscoveredDomains] = useState<DomainSite[]>([]);
  const [auditTargetDomain, setAuditTargetDomain] = useState<DomainSite | null>(
    null
  );
  const [latestAuditReport, setLatestAuditReport] = useState<ServerAuditReport | null>(null);
  const [fileBrowserStartPath, setFileBrowserStartPath] = useState<string | null>(null);
    const [adminConfig, setAdminConfig] = useState<AdminProfileConfig | null>(
    null
  );
  const [snapshots, setSnapshots] = useState<
    Record<string, ServerStateSnapshot>
  >({});

  useEffect(() => {
    getAdminProfile()
      .then(setAdminConfig)
      .catch((err) =>
        appendLog("config-warn", `Admin profile init: ${err}`, true)
      );
    getServerSnapshots()
      .then(setSnapshots)
      .catch((err) =>
        appendLog("snapshot-warn", `Snapshot load: ${err}`, true)
      );
  }, []);

  const persistSnapshot = async (
    profileId: string,
    patch: Partial<ServerStateSnapshot>
  ) => {
    const existing = snapshots[profileId] || {
      profile_id: profileId,
      last_seen_at: new Date().toLocaleString(),
      os_summary: "Linux Server",
      uptime: "—",
      load_average: "—",
      memory_summary: "—",
      disk_summary: "—",
      security_score: null,
      domain_count: 0,
      last_ai_summary: null,
    };
    const updated: ServerStateSnapshot = {
      ...existing,
      ...patch,
      profile_id: profileId,
      last_seen_at: new Date().toLocaleString(),
    };
    setSnapshots((prev) => ({ ...prev, [profileId]: updated }));
    try {
      await saveServerSnapshot(updated);
    } catch (err) {
      appendLog("snapshot-warn", String(err), true);
    }
  };

  const [aiExternalQuery, setAiExternalQuery] = useState<AiExternalQuery | null>(null);

  const handleAskAiCopilot = (prompt: string, context?: string) => {
    setAiExternalQuery({ id: Date.now(), prompt, context });
    setActiveTab("ai");
  };

  const handleToggleExperience = async () => {
    if (!adminConfig) return;
    const nextLevel =
      adminConfig.experience_level === "novice" ? "advanced" : "novice";
    const updated: AdminProfileConfig = {
      ...adminConfig,
      experience_level: nextLevel,
    };
    setAdminConfig(updated);
    await setAdminProfile(updated);
    appendLog(
      "profile",
      `Switched interface mode to ${nextLevel.toUpperCase()} ADMIN.`
    );
  };

  const [logs, setLogs] = useState<
    Array<ProvisionLog & { timestamp: string }>
  >([
    {
      step: "system",
      line: "Tauri IPC bridge & OS Keychain vault online. Select or add a server node.",
      is_error: false,
      timestamp: "BOOT",
    },
    
  ]);

  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const activeProfile =
    profiles.find((p) => p.id === selectedId) || profiles[0] || null;
  const [selectedDomainSite, setSelectedDomainSite] = useState<DomainSite | null>(null);
  const [focusedSite, setFocusedSite] = useState<DomainSite | null>(null);
  const [migrationImportPreset, setMigrationImportPreset] =
    useState<MigrationImportPreset | null>(null);


  const appendLog = (step: string, line: string, is_error = false) => {
    setLogs((prev) => [
      ...prev,
      {
        step,
        line,
        is_error,
        timestamp: new Date().toLocaleTimeString(),
      },
    ]);
  };

  useEffect(() => {
    listProfiles()
      .then((items) => {
        setProfiles(items);
        if (items.length > 0) {
          setSelectedId(items[0].id);
        } else {
          setShowAddForm(true);
        }
      })
      .catch((err) => {
        appendLog("vault-error", `Failed to load profiles: ${err}`, true);
      });
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    onProvisionLog((payload) => {
      setLogs((prev) => [
        ...prev,
        {
          ...payload,
          timestamp: new Date().toLocaleTimeString(),
        },
      ]);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    if (logContainerRef.current) { logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight; }
  }, [logs]);

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !host.trim() || !username.trim()) return;

    setIsSaving(true);
    try {
      const created = await createProfileWithKey({
        label: label.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
      });

      setProfiles((prev) => [...prev, created]);
      setSelectedId(created.id);
      setShowAddForm(false);
      setLabel("");
      setHost("");
      appendLog(
        "vault",
        `Generated Ed25519 key [${created.key_id}] in OS Keychain for "${created.label}".`
      );
    } catch (err) {
      appendLog("vault-error", String(err), true);
    } finally {
      setIsSaving(false);
    }
  };

  const handleInstallSudoers = async () => {
    if (!activeProfile) return;
    setInstallingSudoers(true);
    try {
      const msg = await provisionSccSudoers({
        host: activeProfile.host,
        port: activeProfile.port,
        username: activeProfile.username,
        key_id: activeProfile.key_id,
      });
      appendLog("sudoers", msg, false);
      setSudoRequired(false);
      await handleConnect();
    } catch (err) {
      appendLog(
        "sudoers-error",
        `${err} — Run the one-line sudoers command on your server terminal first if your user currently requires a sudo password.`,
        true
      );
    } finally {
      setInstallingSudoers(false);
    }
  };

  const handleDeleteProfile = async (profile: ServerProfile) => {
    try {
      await deleteProfile(profile.id);
      const remaining = profiles.filter((p) => p.id !== profile.id);
      setProfiles(remaining);
      if (selectedId === profile.id) {
        setSelectedId(remaining[0]?.id || null);
      }
      appendLog(
        "vault",
        `Deleted profile "${profile.label}" and purged key [${profile.key_id}] from OS Keychain.`
      );
    } catch (err) {
      appendLog("vault-error", String(err), true);
    }
  };

  const handleCopyPublicKey = async (pubKey: string) => {
    await navigator.clipboard.writeText(pubKey);
    setCopiedKey(true);
    appendLog(
      "clipboard",
      "Copied Ed25519 public key. Add it to ~/.ssh/authorized_keys on the target server."
    );
    setTimeout(() => setCopiedKey(false), 2500);
  };

    const handleConnect = async () => {
      if (!activeProfile) return;

      setIsConnecting(true);
      setServerStatus("HANDSHAKING...");
      setStages((prev) =>
        prev.map((s, idx) =>
          idx === 0 ? { ...s, status: "active" } : { ...s, status: "idle" }
        )
      );

      try {
        const osSummary = await connectWithVaultKey({
          host: activeProfile.host,
          port: activeProfile.port,
          username: activeProfile.username,
          key_id: activeProfile.key_id,
        });

        const needsSudo = osSummary.includes("[SUDO_REQUIRED]");
        const cleanSummary = osSummary.replace("[SUDO_REQUIRED]", "").trim();
        setSudoRequired(needsSudo);
        setServerStatus(cleanSummary.toUpperCase());
        await persistSnapshot(activeProfile.id, { os_summary: cleanSummary });

        appendLog(
          "verified",
          `ONLINE: ${cleanSummary} (${activeProfile.username}@${activeProfile.host}:${activeProfile.port})`
        );
        setStages((prev) =>
          prev.map((s, idx) => (idx === 0 ? { ...s, status: "done" } : s))
        );
      } catch (err) {
        setServerStatus("CONNECTION FAILED");
        appendLog("ssh-error", String(err), true);
        setStages((prev) => prev.map((s) => ({ ...s, status: "idle" })));
      } finally {
        setIsConnecting(false);
      }
    };


    const tabs: Array<{
    id: WorkspaceTab;
    label: string;
    badge?: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "domains",
      label: "Domains & SSL",
      badge: discoveredDomains.length > 0 ? String(discoveredDomains.length) : undefined,
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
      ),
    },
    {
      id: "security",
      label: "Security Audit",
      badge: auditTargetDomain ? "1 TARGET" : undefined,
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
      ),
    },
    {
      id: "users",
      label: "Users",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      ),
    },
    {
      id: "databases",
      label: "Databases",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <ellipse cx="12" cy="5" rx="9" ry="3" />
          <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
          <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
        </svg>
      ),
    },
    {
      id: "network",
      label: "IP & DNS",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="2" y="2" width="20" height="8" rx="2" ry="2" />
          <rect x="2" y="14" width="20" height="8" rx="2" ry="2" />
          <line x1="6" y1="6" x2="6.01" y2="6" />
          <line x1="6" y1="18" x2="6.01" y2="18" />
        </svg>
      ),
    },
    {
      id: "mail",
      label: "Email",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
          <polyline points="22,6 12,13 2,6" />
        </svg>
      ),
    },
    {
      id: "files",
      label: "Files",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      ),
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      ),
    },
    {
      id: "ai",
      label: "AI Co-Pilot",
      badge: "LIVE",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2z" />
        </svg>
      ),
    },
    {
      id: "pipeline",
      label: "Hardening",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      ),
    },
    {
      id: "extensions",
      label: "Extensions",
      badge: "HUB",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
        </svg>
      ),
    },
    {
      id: "docker",
      label: "Docker",
      icon: (<svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      ),
    },
    {
      id: "minecraft",
      label: "Minecraft",
      icon: (
        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
          <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
          <line x1="12" y1="22.08" x2="12" y2="12" />
        </svg>
      ),
    },
  ];

  const focusBanner = focusedSite ? (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-400/40 bg-[#0b1224]/80 px-4 py-2.5 shadow-[0_0_30px_rgba(6,182,212,0.06)]">
      <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
        <span className="uppercase tracking-wider text-slate-500">Focused on Domain:</span>
        <span className="font-bold text-cyan-300">{focusedSite.primary_domain}</span>
        <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200">
          owner: {focusedSite.owner_user}
        </span>
        <span
          className="max-w-[280px] truncate text-[11px] text-slate-500"
          title={focusedSite.upstream_or_root}
        >
          {focusedSite.upstream_or_root}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedDomainSite(focusedSite)}
          className="rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 font-mono text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
        >
          ← Back to Site Cockpit
        </button>
        <button
          type="button"
          onClick={() => setFocusedSite(null)}
          className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 font-mono text-[11px] text-slate-300 hover:border-cyan-400/50 cursor-pointer"
        >
          Show All Server Resources
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 font-sans selection:bg-cyan-500/30 selection:text-cyan-200 flex flex-col">
      {/* Top HUD Status Bar */}
      <header className="border-b border-cyan-500/20 bg-[#0a101f]/90 backdrop-blur px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-3 w-3 rounded-full bg-cyan-400 shadow-[0_0_12px_#22d3ee] animate-pulse" />
          <h1 className="text-sm font-bold tracking-[0.22em] text-cyan-300 uppercase">
            Server Command Center
          </h1>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-950/80 border border-cyan-500/30 text-cyan-400">
            LOCAL TUNNEL MODE
          </span>
        </div>

          {adminConfig && (
            <button
              type="button"
              onClick={handleToggleExperience}
              className="px-2.5 py-1 rounded border border-cyan-500/40 bg-cyan-950/50 text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
              title="Toggle between Novice Guided Mode and Advanced Sysadmin Mode"
            >
              MODE: {adminConfig.experience_level.toUpperCase()}
            </button>
          )}

        <div className="flex items-center gap-4 text-xs font-mono">
          <div
            className="flex items-center gap-1 rounded-lg border border-slate-700 bg-[#060a15] px-1.5 py-1"
            title={`Text size: ${fontScaleLabel(fontScalePx)} (${fontScalePx}px)`}
          >
            <button
              type="button"
              onClick={() => setFontScalePx((prev) => stepFontScale(prev, -1))}
              disabled={fontScalePx <= FONT_SCALE_STEPS[0]}
              className="rounded px-1.5 py-0.5 font-mono text-[11px] text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-30 cursor-pointer"
              aria-label="Decrease text size"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => setFontScalePx(16)}
              className="rounded px-1.5 py-0.5 font-mono text-[11px] text-slate-300 hover:bg-cyan-500/20 cursor-pointer"
              title="Reset to Standard (16px)"
            >
              A
            </button>
            <button
              type="button"
              onClick={() => setFontScalePx((prev) => stepFontScale(prev, 1))}
              disabled={fontScalePx >= FONT_SCALE_STEPS[FONT_SCALE_STEPS.length - 1]}
              className="rounded px-1.5 py-0.5 font-mono text-[11px] text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-30 cursor-pointer"
              aria-label="Increase text size"
            >
              A+
            </button>
            <span className="ml-1 hidden font-mono text-[10px] text-slate-500 xl:inline">
              {fontScaleLabel(fontScalePx)} · {fontScalePx}px
            </span>
          </div>
          <span className="text-slate-400">VAULT: OS KEYCHAIN</span>
          <span
            className={`px-2.5 py-1 rounded border ${
              serverStatus !== "DISCONNECTED" &&
              !serverStatus.includes("FAILED") &&
              !serverStatus.includes("HANDSHAKING")
                ? "bg-emerald-950/60 border-emerald-500/40 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.2)]"
                : serverStatus.includes("FAILED")
                ? "bg-rose-950/60 border-rose-500/40 text-rose-300"
                : "bg-slate-900 border-slate-700 text-slate-300"
            }`}
          >
            {serverStatus}
          </span>
        </div>
      </header>

      {/* Main Grid */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 p-6 max-w-[1600px] w-full mx-auto">
        {/* Left Column: Pinned Server Fleet & SSH Key Vault */}
        <section className="lg:col-span-4 flex flex-col gap-5">
          <div className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)]">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-mono uppercase tracking-widest text-cyan-400">
                Saved Server Fleet ({profiles.length})
              </h2>
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="text-[11px] font-mono px-2.5 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/40 text-cyan-300 cursor-pointer"
              >
                {showAddForm ? "CANCEL" : "+ NEW NODE"}
              </button>
            </div>

            {showAddForm && (
              <form
                onSubmit={handleCreateProfile}
                className="mb-4 p-3.5 rounded-lg border border-cyan-500/30 bg-[#050811] space-y-3"
              >
                <div className="text-[11px] font-mono text-cyan-300 uppercase">
                  Generate Ed25519 Key & Save Node
                </div>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Node Name (e.g. Prod Ubuntu)"
                  className="w-full rounded bg-[#090f1d] border border-slate-700 px-3 py-1.5 text-xs font-mono text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
                <input
                  type="text"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="Server IP / Hostname"
                  className="w-full rounded bg-[#090f1d] border border-slate-700 px-3 py-1.5 text-xs font-mono text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="ubuntu"
                    className="col-span-2 rounded bg-[#090f1d] border border-slate-700 px-3 py-1.5 text-xs font-mono text-cyan-100 focus:border-cyan-400 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="22"
                    className="rounded bg-[#090f1d] border border-slate-700 px-3 py-1.5 text-xs font-mono text-cyan-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="w-full rounded bg-cyan-500/25 hover:bg-cyan-500/35 border border-cyan-400/60 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 cursor-pointer disabled:opacity-50"
                >
                  {isSaving ? "Generating Key..." : "Generate Key & Save"}
                </button>
              </form>
            )}

            {profiles.length === 0 ? (
              <p className="text-xs font-mono text-slate-400 py-3">
                No nodes saved yet. Add a server above to generate an Ed25519
                keypair in your OS Keychain.
              </p>
            ) : (
              <div className="space-y-2">
                {profiles.map((p) => {
                  const isSelected = activeProfile?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      onClick={() => {
                        setSelectedId(p.id);
                        setDiscoveredDomains([]);
                        setAuditTargetDomain(null);
                        setFocusedSite(null);
                      }}
                      className={`rounded-lg border p-3 cursor-pointer transition flex items-center justify-between ${
                        isSelected
                          ? "border-cyan-400/70 bg-cyan-950/30"
                          : "border-slate-800 bg-[#060a15] hover:border-slate-700"
                      }`}
                    >
                      <div>
                        <div className="text-xs font-mono font-bold text-slate-100">
                          {p.label}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          {p.username}@{p.host}:{p.port}
                        </div>
                        {snapshots[p.id] && (
                          <div className="mt-1.5 flex flex-wrap gap-2 text-[10px] font-mono text-slate-400">
                            <span className="text-cyan-400">
                              {snapshots[p.id].os_summary}
                            </span>
                            {snapshots[p.id].security_score !== null && (
                              <span className="text-emerald-400">
                                Score: {snapshots[p.id].security_score}/100
                              </span>
                            )}
                            {snapshots[p.id].disk_summary !== "—" && (
                              <span>Disk: {snapshots[p.id].disk_summary}</span>
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteProfile(p);
                        }}
                        className="text-[10px] font-mono text-slate-500 hover:text-rose-400 px-2 py-1 cursor-pointer"
                        title="Delete profile & purge OS Keychain entry"
                      >
                        PURGE
                      </button>
                    </div>
                    
                  );
                })}
              </div>
            )}
          </div>

                    {/* Active Node Key Onboarding & Connect */}
          {activeProfile && (
            <div className="rounded-xl border border-slate-800 bg-[#0b1224]/80 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-mono uppercase tracking-widest text-slate-300">
                  Node Key &amp; Uplink
                </h3>
                <button
                  type="button"
                  onClick={() => handleCopyPublicKey(activeProfile.public_key)}
                  className="text-[11px] font-mono px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 cursor-pointer"
                >
                  {copiedKey ? "COPIED!" : "COPY PUBLIC KEY"}
                </button>
              </div>

              <div className="rounded bg-[#04070f] border border-slate-800 p-2.5 font-mono text-[10px] text-slate-400 break-all select-all">
                {activeProfile.public_key}
              </div>

              <button
                type="button"
                onClick={handleConnect}
                disabled={isConnecting}
                className="w-full rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/60 py-2.5 px-4 text-xs font-mono font-bold uppercase tracking-widest text-cyan-200 shadow-[0_0_20px_rgba(34,211,238,0.18)] transition disabled:opacity-50 cursor-pointer"
              >
                {isConnecting
                  ? "Authenticating via Vault..."
                  : `Connect to ${activeProfile.label}`}
              </button>

              {sudoRequired && activeProfile.username !== "root" && (
                <div className="rounded-lg border border-amber-500/50 bg-amber-950/30 p-3.5 space-y-2.5 font-mono text-xs">
                  <div className="font-bold text-amber-300 uppercase">
                    Action Required: Enable /etc/sudoers.d/scc-admin
                  </div>
                  <p className="text-[11px] text-slate-300 font-sans leading-relaxed">
                    Connected as <code className="text-cyan-300">{activeProfile.username}</code>, but non-interactive <code className="text-cyan-300">sudo</code> is not enabled yet. Service controls, firewall rules, and mail configs need <code className="text-cyan-300">/etc/sudoers.d/scc-admin</code>.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={installingSudoers}
                      onClick={handleInstallSudoers}
                      className="flex-1 rounded bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/60 py-1.5 px-2.5 text-[11px] font-bold uppercase text-amber-200 cursor-pointer disabled:opacity-50"
                    >
                      {installingSudoers ? "Installing..." : "1-Click Install Sudoers"}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const oneLiner = `echo "${activeProfile.username} ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/scc-admin > /dev/null && sudo chmod 0440 /etc/sudoers.d/scc-admin && sudo visudo -cf /etc/sudoers.d/scc-admin`;
                        await navigator.clipboard.writeText(oneLiner);
                        setCopiedSudoCmd(true);
                        appendLog("clipboard", "Copied /etc/sudoers.d/scc-admin one-line setup command.");
                        setTimeout(() => setCopiedSudoCmd(false), 2500);
                      }}
                      className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-cyan-300 hover:border-cyan-400 cursor-pointer"
                    >
                      {copiedSudoCmd ? "COPIED!" : "Copy One-Liner"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

        </section>

        {/* Right Column: Tabbed Command Workspace + Pinned Live Terminal */}
        <section className="lg:col-span-8 flex flex-col gap-5">
          {/* Workspace Tab Bar */}
          <nav
            aria-label="Command Center Modules"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-cyan-500/25 bg-[#0b1224]/90 p-2"
          >
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-mono font-bold uppercase tracking-wider transition cursor-pointer ${
                    isActive
                      ? "border border-cyan-400/60 bg-cyan-500/20 text-cyan-200 shadow-[0_0_15px_rgba(34,211,238,0.15)]"
                      : "border border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        isActive
                          ? "bg-cyan-400/20 text-cyan-200"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Tab 1: Domains, SSL & Per-Domain App Workspace */}
          <div className={activeTab === "domains" ? "block space-y-5" : "hidden"}>
            {focusBanner}

            <DomainInventoryPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              selectedDomain={selectedDomainSite}
              onLog={appendLog}
              onSelectDomain={(site) => setSelectedDomainSite(site)}
              onOpenImporter={(domain, targetDir) => {
                setMigrationImportPreset({
                  id: Date.now(),
                  domain,
                  targetDir,
                });
                setFocusedSite(null);
                setActiveTab("files");
                appendLog(
                  "migrator",
                  `Opened Migration Importer for ${domain} (target: ${targetDir}).`
                );
              }}
              onOpenDomainFiles={(site) => {
                setSelectedDomainSite(site);
                setActiveTab("files");
                appendLog(
                  "files-target",
                  `Opened File Browser for ${site.primary_domain}.`
                );
                setFileBrowserStartPath(
                  site.upstream_or_root.startsWith("/")
                    ? site.upstream_or_root
                    : `/home/${site.owner_user}/${site.primary_domain}`
                );
              }}
              onReportLoaded={(rep) => {
                setDiscoveredDomains(rep.sites);
                setAuditTargetDomain(null);
                if (activeProfile) {
                  persistSnapshot(activeProfile.id, { domain_count: rep.sites.length });
                }
              }}
              onSelectDomainForAudit={(site) => {
                setAuditTargetDomain(site);
                setActiveTab("security");
                appendLog(
                  "audit-target",
                  `Focused security audit on ${site.primary_domain}.`
                );
              }}
            />

            <SslMonitorPanel
              activeServer={activeProfile}
              focusedDomain={selectedDomainSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <Pm2ManagerPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedDomain={selectedDomainSite}
              focusedSite={focusedSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <Pm2EcosystemManager
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <DomainEnvPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedDomain={selectedDomainSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 2: Live Security & Health Audit + UFW/Fail2ban Controls */}
          <div className={activeTab === "security" ? "block space-y-5" : "hidden"}>
            <SecurityAuditPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedDomain={auditTargetDomain}
              onClearFocusedDomain={() => setAuditTargetDomain(null)}
              onAskAiCopilot={handleAskAiCopilot}
              onReportLoaded={(rep) => {
                setLatestAuditReport(rep);
                if (activeProfile) {
                  persistSnapshot(activeProfile.id, {
                    uptime: rep.uptime,
                    load_average: rep.load_average,
                    memory_summary: rep.memory_summary,
                    disk_summary: rep.disk_summary,
                    security_score: rep.security_score,
                  });
                  appendAuditMemory({
                    profileId: activeProfile.id,
                    recordedAt: new Date().toLocaleString(),
                    category: "security-audit",
                    summary: `Security Score ${rep.security_score}/100 • Load ${rep.load_average} • Disk ${rep.disk_summary}`,
                    detailsJson: JSON.stringify(rep),
                  }).catch(() => {});
                }
              }}
            />

            <FirewallFail2banPanel
              activeServer={activeProfile}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <WireGuardVpnPanel
              activeServer={activeProfile}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 3: Linux Users */}
          <div className={activeTab === "users" ? "block space-y-5" : "hidden"}>
            {focusBanner}

            <UserManagementPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedSite={focusedSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 4: Databases & DB Users */}
          <div className={activeTab === "databases" ? "block space-y-5" : "hidden"}>
            {focusBanner}

            <DatabaseManagementPanel
              activeServer={activeProfile}
              focusedSite={focusedSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 5: IP Addresses, Netplan & DNS Server */}
          <div className={activeTab === "network" ? "block" : "hidden"}>
            <NetworkDnsPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 6: Email Server Stack (Postfix, Dovecot & OpenDKIM) */}
          <div className={activeTab === "mail" ? "block space-y-5" : "hidden"}>
            {focusBanner}

            <MailServerPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedSite={focusedSite}
              onLog={appendLog}
            />

            <VirtualMailManager
              activeServer={activeProfile}
              focusedSite={focusedSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <DnsMailDiagnosticsPanel
              key={`dns-mail-${focusedSite?.primary_domain || discoveredDomains[0]?.primary_domain || "all"}`}
              activeServer={activeProfile}
              defaultDomain={
                focusedSite?.primary_domain ||
                discoveredDomains[0]?.primary_domain ||
                ""
              }
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <SmarthostRelayCard activeServer={activeProfile} onLog={appendLog} />

            <WebmailInstallerCard
              key={`webmail-${focusedSite?.primary_domain || discoveredDomains[0]?.primary_domain || "all"}`}
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              focusedSite={focusedSite}
              onLog={appendLog}
            />
          </div>

          {/* Tab 7: Remote File Browser, Backups, Cron Jobs & Panel Migration */}
          <div className={activeTab === "files" ? "block space-y-5" : "hidden"}>
            {focusBanner}

            <FileManagerPanel
              activeServer={activeProfile}
              startPath={fileBrowserStartPath}
              focusedSite={focusedSite}
              onStartPathConsumed={() => setFileBrowserStartPath(null)}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <CronBackupPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <MigrationStagingPanel
              activeServer={activeProfile}
              profiles={profiles}
              focusedSite={focusedSite}
              importPreset={migrationImportPreset}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <CloudBackupSyncCard
              key={`cloud-backup-${activeProfile?.id || activeProfile?.host || "none"}`}
              activeServer={activeProfile}
              onLog={appendLog}
            />
          </div>

          {/* Tab 8: Terminal */}
          <div className={activeTab === "terminal" ? "block" : "hidden"}>
            <SshTerminalPanel activeServer={activeProfile} />
          </div>

          {/* Tab 9: AI Co-Pilot */}
          <div className={activeTab === "ai" ? "block" : "hidden"}>
            <AiCoPilotPanel
              activeServer={activeProfile}
              discoveredDomains={discoveredDomains}
              latestAuditReport={latestAuditReport}
              activeSnapshot={activeProfile ? snapshots[activeProfile.id] : null}
              adminConfig={adminConfig}
              externalQuery={aiExternalQuery}
              onAuditCompleted={(rep) => setLatestAuditReport(rep)}
              onUpdateAdminConfig={(cfg) => { setAdminConfig(cfg); setAdminProfile(cfg); }}
            />
          </div>

          {/* Extensions Hub Tab */}
          <div className={activeTab === "extensions" ? "block space-y-5" : "hidden"}>
            <ExtensionsHubPanel
              activeServer={activeProfile}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <SccSelfHealthPanel
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Tab 10: Hardening & Deployment Stages */}
          <div className={activeTab === "pipeline" ? "block space-y-5" : "hidden"}>
            <SystemdQuotaPanel
              activeServer={activeProfile}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
            <div className="rounded-xl border border-slate-800 bg-[#0b1224]/80 p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-xs font-mono uppercase tracking-widest text-cyan-400">
                  Deployment &amp; Hardening Sequence
                </h2>
                <span className="text-[11px] font-mono text-slate-500">
                  TYPED RUST PLAYBOOKS
                </span>
                
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {stages.map((stage) => (
                  <div
                    key={stage.id}
                    className={`rounded-lg border p-3.5 transition ${
                      stage.status === "done"
                        ? "border-emerald-500/40 bg-emerald-950/20"
                        : stage.status === "active"
                        ? "border-cyan-400/60 bg-cyan-950/30 shadow-[0_0_15px_rgba(34,211,238,0.12)]"
                        : "border-slate-800/90 bg-[#070c18]/80"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-mono font-bold text-slate-200">
                        {stage.title}
                      </span>
                      <span
                        className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                          stage.status === "done"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : stage.status === "active"
                            ? "bg-cyan-500/20 text-cyan-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {stage.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{stage.subtitle}</p>
                  </div>
                ))}
              </div>
            </div>
            <UbuntuStackPanel
              activeServer={activeProfile}
              onLog={appendLog}
            />
          </div>

          {/* Tab 12: Docker Engine, Containers & Swarm Mesh */}
          <div className={activeTab === "docker" ? "block space-y-5" : "hidden"}>
            <DockerManagerPanel
              activeServer={activeProfile}
              focusedSite={focusedSite}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />

            <SwarmMeshPanel
              activeServer={activeProfile}
              fleetProfiles={profiles}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Minecraft Dedicated Server Manager */}
          <div className={activeTab === "minecraft" ? "block space-y-5" : "hidden"}>
            <MinecraftServerPanel
              activeServer={activeProfile}
              onLog={appendLog}
              onAskAiCopilot={handleAskAiCopilot}
            />
          </div>

          {/* Pinned Bottom Terminal: Live Rust IPC // SSH Execution Stream */}
          <div className="flex-1 rounded-xl border border-cyan-500/25 bg-[#04070f] flex flex-col overflow-hidden min-h-[240px]">
            <div className="px-4 py-2.5 border-b border-slate-800 bg-[#090f1d] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span className="text-xs font-mono uppercase tracking-wider text-slate-300">
                  Live Rust IPC // SSH Execution Stream
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLogs([])}
                className="text-[11px] font-mono text-slate-400 hover:text-cyan-300 cursor-pointer"
              >
                CLEAR BUFFER
              </button>
            </div>

            <div ref={logContainerRef} className="p-4 font-mono text-xs space-y-1.5 overflow-y-auto flex-1 max-h-[300px]">
              {logs.map((entry, index) => (
                <div key={index} className="flex items-start gap-3 leading-relaxed">
                  <span className="text-slate-600 shrink-0">
                    [{entry.timestamp}]
                  </span>
                  <span className="text-cyan-500 shrink-0 uppercase">
                    [{entry.step}]
                  </span>
                  <span
                    className={
                      entry.is_error ? "text-rose-400" : "text-slate-200"
                    }
                  >
                    {entry.line}
                  </span>
                </div>
              ))}
                          </div>
          </div>
        </section>
      </main>

      {/* Domain Cockpit modal (Summary + Deep-Links) mounted outside the workspace grid */}
      <DomainManageCockpit
        activeServer={activeProfile}
        domainSite={selectedDomainSite}
        onClose={() => setSelectedDomainSite(null)}
        onNavigateTab={(tab, site) => {
          if (site) setFocusedSite(site);
          setActiveTab(tab);
        }}
        onLog={appendLog}
        onAskAiCopilot={handleAskAiCopilot}
      />
    </div>
  );
}
