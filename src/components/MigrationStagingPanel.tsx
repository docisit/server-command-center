"use client";

import React, { useEffect, useState } from "react";
import {
  ArchiveInspectionResult,
  buildSitePackPlan,
  buildSiteRestorePlan,
  buildStagingClonePlan,
  DomainSite,
  inspectMigrationArchive,
  onProvisionLog,
  runSshScript,
  ServerProfile,
  SitePackPlan,
  SiteRestorePlan,
  StagingClonePlan,
  transferFileBetweenServers,
} from "@/lib/tauri-bridge";

export interface MigrationImportPreset {
  id: number;
  domain: string;
  targetDir: string;
}

interface MigrationStagingPanelProps {
  activeServer: ServerProfile | null;
  profiles?: ServerProfile[];
  focusedSite?: DomainSite | null;
  importPreset?: MigrationImportPreset | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function MigrationStagingPanel({
  activeServer,
  profiles = [],
  focusedSite = null,
  importPreset = null,
  onLog,
  onAskAiCopilot,
}: MigrationStagingPanelProps) {
  const [activeTab, setActiveTab] = useState<
    "import" | "staging" | "pack" | "transfer"
  >("import");
  const [loading, setLoading] = useState(false);
  const [runningAction, setRunningAction] = useState<
    "staging" | "pack" | "transfer" | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  // Tab 1: Archive Importer State
  const [archivePath, setArchivePath] = useState("");
  const [importDomain, setImportDomain] = useState("");
  const [importTargetDir, setImportTargetDir] = useState("");
  const [inspection, setInspection] = useState<ArchiveInspectionResult | null>(null);

  // Tab 2: One-Click Staging State
  const [sourceDomain, setSourceDomain] = useState("");
  const [sourceDir, setSourceDir] = useState("/var/www/example.com");
  const [stagingDomain, setStagingDomain] = useState("");
  const [stagingDir, setStagingDir] = useState("/var/www/example.com");
  const [dbName, setDbName] = useState("");
  const [stagingPlan, setStagingPlan] = useState<StagingClonePlan | null>(null);

  // Tab 3: Subdomain Isolation Packager State
  const [packDomain, setPackDomain] = useState("");
  const [packSiteDir, setPackSiteDir] = useState("/var/www/example.com");
  const [packNginxPath, setPackNginxPath] = useState("/etc/nginx/sites-available/example.com");
  const [packDbName, setPackDbName] = useState("");
  const [packPlan, setPackPlan] = useState<SitePackPlan | null>(null);

  // Tab 4: One-Click Fleet Server Transfer State (Pack → Hub Relay → Restore)
  const [fleetDomain, setFleetDomain] = useState("");
  const [fleetSiteDir, setFleetSiteDir] = useState("/var/www/example.com/public_html");
  const [fleetNginxPath, setFleetNginxPath] = useState(
    "/etc/nginx/sites-available/example.com"
  );
  const [fleetTargetSiteDir, setFleetTargetSiteDir] = useState(
    "/var/www/example.com/public_html"
  );
  const [fleetTargetNginxPath, setFleetTargetNginxPath] = useState(
    "/etc/nginx/sites-available/example.com"
  );
  const [fleetDbName, setFleetDbName] = useState("");
  const [fleetDbEngine, setFleetDbEngine] = useState<
    "none" | "mysql" | "mariadb" | "postgres"
  >("none");
  const [fleetTargetId, setFleetTargetId] = useState("");
  const [fleetPackPlan, setFleetPackPlan] = useState<SitePackPlan | null>(null);
  const [fleetRestorePlan, setFleetRestorePlan] = useState<SiteRestorePlan | null>(null);
  const [fleetConsole, setFleetConsole] = useState<string[]>([]);
  const [fleetResult, setFleetResult] = useState<string | null>(null);

  const fleetTargets = profiles.filter((p) => p.id !== activeServer?.id);
  const fleetTargetProfile =
    fleetTargets.find((p) => p.id === fleetTargetId) || fleetTargets[0] || null;

  // Deep-link from DomainManageCockpit "🚀 Transfer to Another Server": open Tab 4 and prefill.
  useEffect(() => {
    if (!focusedSite) return;
    const dom = focusedSite.primary_domain.toLowerCase();
    const siteRoot = focusedSite.upstream_or_root.startsWith("/")
      ? focusedSite.upstream_or_root
      : `/var/www/${dom}`;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveTab("transfer");
    setFleetDomain(dom);
    setFleetSiteDir(siteRoot);
    setFleetTargetSiteDir(siteRoot);
    setFleetNginxPath(`/etc/nginx/sites-available/${dom}`);
    setFleetTargetNginxPath(`/etc/nginx/sites-available/${dom}`);
    setFleetPackPlan(null);
    setFleetRestorePlan(null);
    setFleetConsole([]);
    setFleetResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSite?.primary_domain]);

  // Live "fleet-transfer" progress logs streamed from the Rust hub relay.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    onProvisionLog((log) => {
      if (log.step === "fleet-transfer") {
        setFleetConsole((prev) => [...prev, log.line]);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Preset from the DomainInventoryPanel "Import Website Backup" starter:
  // open Tab 1 (Importer) pre-filled with the new domain + target site directory.
  useEffect(() => {
    if (!importPreset) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveTab("import");
    setImportDomain(importPreset.domain);
    setImportTargetDir(importPreset.targetDir);
    setInspection(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importPreset?.id]);

  async function handleInspectArchive(e: React.FormEvent) {
    e.preventDefault();
    if (!archivePath.trim() || !importDomain.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await inspectMigrationArchive(archivePath.trim(), importDomain.trim());
      setInspection(res);
      onLog?.(
        "migrator",
        `Detected ${res.detected_panel.toUpperCase()} archive (${res.total_files} files)`,
        false
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handlePreviewStaging(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceDomain.trim() || !stagingDomain.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const plan = await buildStagingClonePlan({
        source_domain: sourceDomain.trim(),
        source_dir: sourceDir.trim(),
        staging_domain: stagingDomain.trim(),
        staging_dir: stagingDir.trim(),
        db_name: dbName.trim() || undefined,
      });
      setStagingPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleBuildPackPlan(e: React.FormEvent) {
    e.preventDefault();
    if (!packDomain.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const parts = packDomain.trim().split(".");
      const isSub = parts.length > 2;
      const plan = await buildSitePackPlan(
        {
          domain: packDomain.trim(),
          is_subdomain: isSub,
          parent_domain: isSub ? parts.slice(-2).join(".") : null,
          source_panel: "scc",
          runtime: "php",
          runtime_version: "8.3",
          web_root_relpath: "files/",
          db_engine: packDbName.trim() ? "mysql" : null,
          db_name: packDbName.trim() || null,
          db_dump_relpath: packDbName.trim() ? "database.sql" : null,
          nginx_conf_relpath: "nginx.conf",
          ssl_enabled: true,
          http3_enabled: true,
        },
        packSiteDir.trim(),
        packNginxPath.trim()
      );
      setPackPlan(plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleFleetDomainChange(val: string) {
    setFleetDomain(val);
    if (val) {
      setFleetSiteDir(`/var/www/${val}/public_html`);
      setFleetTargetSiteDir(`/var/www/${val}/public_html`);
      setFleetNginxPath(`/etc/nginx/sites-available/${val}`);
      setFleetTargetNginxPath(`/etc/nginx/sites-available/${val}`);
    }
    setFleetPackPlan(null);
    setFleetRestorePlan(null);
    setFleetResult(null);
  }

  async function handlePreviewFleetPipeline(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !fleetTargetProfile || !fleetDomain.trim()) return;
    setLoading(true);
    setError(null);
    setFleetResult(null);
    setFleetConsole([]);
    try {
      const domain = fleetDomain.trim().toLowerCase();
      const parts = domain.split(".");
      const isSub = parts.length > 2;
      const dbName = fleetDbName.trim();
      const dbEngine = dbName
        ? fleetDbEngine === "none"
          ? "mysql"
          : fleetDbEngine
        : null;
      const packPlan = await buildSitePackPlan(
        {
          domain,
          is_subdomain: isSub,
          parent_domain: isSub ? parts.slice(-2).join(".") : null,
          source_panel: "scc",
          runtime: "php",
          runtime_version: "8.3",
          web_root_relpath: "files/",
          db_engine: dbEngine,
          db_name: dbName || null,
          db_dump_relpath: dbName ? "database.sql" : null,
          nginx_conf_relpath: "nginx.conf",
          ssl_enabled: true,
          http3_enabled: true,
        },
        fleetSiteDir.trim(),
        fleetNginxPath.trim()
      );
      const restorePlan = await buildSiteRestorePlan({
        archive_path: packPlan.archive_path,
        domain,
        target_site_dir: fleetTargetSiteDir.trim(),
        target_nginx_path: fleetTargetNginxPath.trim(),
        db_name: dbName || undefined,
        db_engine: dbEngine || undefined,
      });
      setFleetPackPlan(packPlan);
      setFleetRestorePlan(restorePlan);
      onLog?.(
        "migrator",
        `Fleet pipeline preview ready: ${domain} (${activeServer.label} -> ${fleetTargetProfile.label})`,
        false
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleExecuteFleetTransfer() {
    if (!activeServer || !fleetTargetProfile || !fleetPackPlan || !fleetRestorePlan) return;
    const source = activeServer;
    const target = fleetTargetProfile;
    const domain = fleetDomain.trim();
    setRunningAction("transfer");
    setError(null);
    setFleetResult(null);
    const pushConsole = (line: string) => setFleetConsole((prev) => [...prev, line]);
    try {
      pushConsole(`[1/3] Packing ${domain} on ${source.label} (${source.host})...`);
      onLog?.("migrator", `Fleet transfer: packing ${domain} on ${source.host}...`, false);
      await runSshScript({
        host: source.host,
        port: source.port,
        username: source.username,
        key_id: source.key_id,
        script: fleetPackPlan.execution_script,
      });
      pushConsole(`✓ Source archive ready: ${fleetPackPlan.archive_path}`);

      pushConsole(`[2/3] Relaying archive via hub: ${source.host} → ${target.host}...`);
      onLog?.(
        "fleet-transfer",
        `Relaying ${fleetPackPlan.archive_path} from ${source.host} to ${target.host}...`,
        false
      );
      const relayMsg = await transferFileBetweenServers({
        source: {
          host: source.host,
          port: source.port,
          username: source.username,
          key_id: source.key_id,
          remote_path: fleetPackPlan.archive_path,
        },
        target: {
          host: target.host,
          port: target.port,
          username: target.username,
          key_id: target.key_id,
          remote_path: fleetPackPlan.archive_path,
        },
      });
      pushConsole(`✓ ${relayMsg}`);
      onLog?.("fleet-transfer", relayMsg, false);

      pushConsole(
        `[3/3] Restoring ${domain} & reloading Nginx on ${target.label} (${target.host})...`
      );
      onLog?.("migrator", `Restoring ${domain} on ${target.host}...`, false);
      const restoreOut = await runSshScript({
        host: target.host,
        port: target.port,
        username: target.username,
        key_id: target.key_id,
        script: fleetRestorePlan.wrapped_execution_script,
      });
      if (restoreOut) pushConsole(`✓ ${restoreOut.replace(/\n+/g, " | ")}`);
      const doneMsg = `🚀 Fleet transfer complete — ${domain} restored on ${target.label} (${target.host}).`;
      pushConsole(doneMsg);
      setFleetResult(doneMsg);
      onLog?.("fleet-transfer", doneMsg, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushConsole(`✗ ${msg}`);
      setError(msg);
      onLog?.("fleet-transfer-error", msg, true);
    } finally {
      setRunningAction(null);
    }
  }

  async function executeScript(
    script: string,
    label: string,
    action: "staging" | "pack"
  ) {
    if (!activeServer) return;
    setRunningAction(action);
    setError(null);
    try {
      onLog?.("migrator", `Starting ${label} on ${activeServer.host}...`, false);
      const output = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script,
      });
      onLog?.("migrator", output || `${label} completed.`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("migrator-error", msg, true);
    } finally {
      setRunningAction(null);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header & Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Subdomain Isolation &amp; Universal Panel Migrator
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Import backups from Plesk, cPanel, or Virtualmin, clone sites to isolated staging, pack portable .scc fleet archives, or transfer them one-click to another fleet server.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Review our site migration / staging plan on ${activeServer?.host} (verify layout.* directory facts, file ownership, database import, and pre-DNS checks):`,
                  JSON.stringify({ activeTab, importDomain, importTargetDir, archivePath, focusedSite, inspection }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Migration Check
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab("import")}
            className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
              activeTab === "import"
                ? "border-cyan-400 bg-cyan-500/25 text-cyan-200 font-bold"
                : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-cyan-500/40"
            }`}
          >
            1. Plesk / cPanel / Virtualmin Import
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("staging")}
            className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
              activeTab === "staging"
                ? "border-cyan-400 bg-cyan-500/25 text-cyan-200 font-bold"
                : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-cyan-500/40"
            }`}
          >
            2. One-Click Staging
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("pack")}
            className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
              activeTab === "pack"
                ? "border-cyan-400 bg-cyan-500/25 text-cyan-200 font-bold"
                : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-cyan-500/40"
            }`}
          >
            3. Pack Subdomain Archive
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("transfer")}
            className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
              activeTab === "transfer"
                ? "border-emerald-400 bg-emerald-500/25 text-emerald-200 font-bold"
                : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-emerald-500/40"
            }`}
          >
            4. Fleet Server Transfer
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* TAB 1: UNIVERSAL IMPORTER */}
      {activeTab === "import" && (
        <div className="space-y-4">
          <form onSubmit={handleInspectArchive} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Local Backup Archive Path (.tar.gz / .zip)
              </label>
              <input
                type="text"
                required
                value={archivePath}
                onChange={(e) => setArchivePath(e.target.value)}
                placeholder="/home/user/backups/cpmove-site.tar.gz"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Target Domain / Subdomain
              </label>
              <input
                type="text"
                required
                value={importDomain}
                onChange={(e) => setImportDomain(e.target.value)}
                placeholder="example.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Target Site Directory (restore destination)
              </label>
              <input
                type="text"
                value={importTargetDir}
                onChange={(e) => setImportTargetDir(e.target.value)}
                placeholder="/var/www/example.com/public_html"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div className="sm:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
              >
                {loading ? "Inspecting..." : "Inspect & Normalize Backup"}
              </button>
            </div>
          </form>

          {inspection && (
            <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300">
                  ✓ Detected Format: {inspection.detected_panel.toUpperCase()}
                </span>
                <span className="text-slate-400">{inspection.total_files} files indexed</span>
              </div>
              <div className="text-slate-300">
                Web Root Inside Archive: <span className="text-cyan-300">{inspection.detected_web_root}</span>
              </div>
              <div className="text-slate-300">
                SQL Dumps Found:{" "}
                <span className="text-amber-300">
                  {inspection.detected_sql_dumps.length > 0
                    ? inspection.detected_sql_dumps.join(", ")
                    : "None detected"}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ONE-CLICK STAGING */}
      {activeTab === "staging" && (
        <div className="space-y-4">
          <form onSubmit={handlePreviewStaging} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Live Source Domain
              </label>
              <input
                type="text"
                required
                value={sourceDomain}
                onChange={(e) => {
                  const val = e.target.value;
                  setSourceDomain(val);
                  if (val) {
                    setStagingDomain(`staging.${val}`);
                    setSourceDir(`/var/www/${val}/public_html`);
                    setStagingDir(`/var/www/staging.${val}/public_html`);
                  }
                }}
                placeholder="example.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Target Staging Subdomain
              </label>
              <input
                type="text"
                required
                value={stagingDomain}
                onChange={(e) => setStagingDomain(e.target.value)}
                placeholder="example.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Source Web Directory
              </label>
              <input
                type="text"
                required
                value={sourceDir}
                onChange={(e) => setSourceDir(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Target Staging Directory
              </label>
              <input
                type="text"
                required
                value={stagingDir}
                onChange={(e) => setStagingDir(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Optional MySQL Database to Clone
              </label>
              <input
                type="text"
                value={dbName}
                onChange={(e) => setDbName(e.target.value)}
                placeholder="e.g. wp_production"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={loading}
                className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 cursor-pointer"
              >
                Preview Staging Clone Plan
              </button>
            </div>
          </form>

          {stagingPlan && (
            <PlanApprovalCard
              summary={stagingPlan.summary}
              commands={stagingPlan.preview_commands}
              approveLabel={`Approve & Clone on ${activeServer?.host}`}
              busyLabel="Cloning..."
              busy={runningAction === "staging"}
              canExecute={Boolean(activeServer)}
              onApprove={() =>
                executeScript(
                  stagingPlan.wrapped_execution_script,
                  "Staging Clone",
                  "staging"
                )
              }
            />
          )}
        </div>
      )}

      {/* TAB 3: SUBDOMAIN ISOLATION PACKAGER */}
      {activeTab === "pack" && (
        <div className="space-y-4">
          <form onSubmit={handleBuildPackPlan} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Domain or Subdomain to Isolate
              </label>
              <input
                type="text"
                required
                value={packDomain}
                onChange={(e) => {
                  const val = e.target.value;
                  setPackDomain(val);
                  if (val) {
                    setPackSiteDir(`/var/www/${val}/public_html`);
                    setPackNginxPath(`/etc/nginx/sites-available/${val}`);
                  }
                }}
                placeholder="example.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Database Name (Optional)
              </label>
              <input
                type="text"
                value={packDbName}
                onChange={(e) => setPackDbName(e.target.value)}
                placeholder="e.g. app_db"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Web Root Path
              </label>
              <input
                type="text"
                required
                value={packSiteDir}
                onChange={(e) => setPackSiteDir(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Nginx Config Path
              </label>
              <input
                type="text"
                required
                value={packNginxPath}
                onChange={(e) => setPackNginxPath(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={loading}
                className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 cursor-pointer"
              >
                Generate Portable .scc Package Script
              </button>
            </div>
          </form>

          {packPlan && (
            <PlanApprovalCard
              summary={`Target Archive: ${packPlan.archive_path}`}
              commands={[packPlan.execution_script]}
              approveLabel={`Run Packager on ${activeServer?.host}`}
              busyLabel="Packaging..."
              busy={runningAction === "pack"}
              canExecute={Boolean(activeServer)}
              onApprove={() =>
                executeScript(packPlan.execution_script, "Subdomain Packager", "pack")
              }
            />
          )}
        </div>
      )}

      {/* TAB 4: ONE-CLICK FLEET SERVER TRANSFER (Pack → Hub Relay → Restore) */}
      {activeTab === "transfer" && (
        <div className="space-y-4">
          {!fleetTargetProfile ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-3 font-mono text-xs text-amber-200">
              Add a second server to your Saved Server Fleet first — Fleet Transfer moves a
              packed .scc archive from the active source server to another saved fleet node.
            </div>
          ) : (
            <>
              <form
                onSubmit={handlePreviewFleetPipeline}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2"
              >
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Domain / Subdomain to Transfer (from{" "}
                    {activeServer?.label || "source server"})
                  </label>
                  <input
                    type="text"
                    required
                    value={fleetDomain}
                    onChange={(e) => handleFleetDomainChange(e.target.value)}
                    placeholder="example.com"
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Target Fleet Server
                  </label>
                  <select
                    value={fleetTargetProfile.id}
                    onChange={(e) => {
                      setFleetTargetId(e.target.value);
                      setFleetPackPlan(null);
                      setFleetRestorePlan(null);
                      setFleetResult(null);
                    }}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  >
                    {fleetTargets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} ({p.username}@{p.host}:{p.port})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Source Web Root ({activeServer?.label || "source"})
                  </label>
                  <input
                    type="text"
                    required
                    value={fleetSiteDir}
                    onChange={(e) => setFleetSiteDir(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Source Nginx Config Path
                  </label>
                  <input
                    type="text"
                    required
                    value={fleetNginxPath}
                    onChange={(e) => setFleetNginxPath(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Target Restore Web Root ({fleetTargetProfile.label})
                  </label>
                  <input
                    type="text"
                    required
                    value={fleetTargetSiteDir}
                    onChange={(e) => setFleetTargetSiteDir(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Target Nginx Config Path
                  </label>
                  <input
                    type="text"
                    required
                    value={fleetTargetNginxPath}
                    onChange={(e) => setFleetTargetNginxPath(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Database Name (Optional — restores dump on target)
                  </label>
                  <input
                    type="text"
                    value={fleetDbName}
                    onChange={(e) => setFleetDbName(e.target.value)}
                    placeholder="e.g. wp_prod"
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[11px] text-slate-400 mb-1">
                    Database Engine
                  </label>
                  <select
                    value={fleetDbEngine}
                    onChange={(e) =>
                      setFleetDbEngine(
                        e.target.value as "none" | "mysql" | "mariadb" | "postgres"
                      )
                    }
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
                  >
                    <option value="none">No Database Dump</option>
                    <option value="mysql">MySQL / MariaDB (mysqldump)</option>
                    <option value="mariadb">MariaDB (explicit)</option>
                    <option value="postgres">PostgreSQL (pg_dump)</option>
                  </select>
                </div>
                <div className="sm:col-span-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={loading || !activeServer || !fleetDomain.trim()}
                    className="rounded border border-emerald-400/60 bg-emerald-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
                  >
                    {loading ? "Building Pipeline..." : "Preview 3-Step Transfer Pipeline"}
                  </button>
                </div>
              </form>
              {fleetPackPlan && fleetRestorePlan && activeServer && (
                <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
                  <div className="font-bold text-emerald-300">
                    🚀 3-Step Plan-Diff-Approve: {fleetDomain.trim()} — {activeServer.label} →{" "}
                    {fleetTargetProfile.label}
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-400">
                      Step 1 — Pack on Source ({activeServer.host})
                    </div>
                    <div className="mt-1 rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1 break-all">
                      {fleetPackPlan.execution_script.split(" && ").map((cmd, idx) => (
                        <div key={idx}>$ {cmd}</div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-cyan-400">
                      Step 2 — Relay Archive via Hub (local temp buffer, deleted afterwards)
                    </div>
                    <div className="mt-1 rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1 break-all">
                      <div>$ pull {fleetPackPlan.archive_path} from {activeServer.host}</div>
                      <div>
                        $ stream base64 → {fleetTargetProfile.host}:
                        {fleetPackPlan.archive_path}
                      </div>
                      <div>$ delete hub temp file</div>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-400">
                      Step 3 — Restore &amp; Reload Nginx on Target ({fleetTargetProfile.host})
                    </div>
                    <div className="mt-1 rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1 break-all">
                      {fleetRestorePlan.preview_commands.map((cmd, idx) => (
                        <div key={idx}>$ {cmd}</div>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={runningAction !== null}
                      onClick={handleExecuteFleetTransfer}
                      className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                    >
                      {runningAction === "transfer"
                        ? "Running 3-Step Pipeline..."
                        : `🚀 Approve & Transfer to ${fleetTargetProfile.label}`}
                    </button>
                  </div>
                </div>
              )}

              {fleetResult && (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 font-mono text-xs text-emerald-200">
                  {fleetResult}
                </div>
              )}

              {fleetConsole.length > 0 && (
                <div className="rounded-lg border border-cyan-500/30 bg-[#04070f] p-3 font-mono text-[11px] text-slate-300 space-y-1 max-h-56 overflow-y-auto">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                    Live Fleet Transfer Console
                  </div>
                  {fleetConsole.map((line, idx) => (
                    <div key={idx} className="whitespace-pre-wrap break-all">
                      › {line}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function PlanApprovalCard({
  summary,
  commands,
  approveLabel,
  busyLabel,
  busy,
  canExecute,
  onApprove,
}: {
  summary: React.ReactNode;
  commands: string[];
  approveLabel: string;
  busyLabel: string;
  busy: boolean;
  canExecute: boolean;
  onApprove: () => void;
}) {
  return (
    <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
      <div className="font-bold text-emerald-300">{summary}</div>
      <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1 break-all">
        {commands.map((cmd, idx) => (
          <div key={idx}>$ {cmd}</div>
        ))}
      </div>
      {canExecute && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy}
            onClick={onApprove}
            className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
          >
            {busy ? busyLabel : approveLabel}
          </button>
        </div>
      )}
    </div>
  );
}
