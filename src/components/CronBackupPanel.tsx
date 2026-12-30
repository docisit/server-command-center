"use client";

import React, { useState } from "react";
import {
  addServerCronJob,
  configureSiteDbBackup,
  CronBackupReport,
  deleteServerCronJob,
  DomainSite,
  downloadRemoteFileBase64,
  scanCronAndBackups,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface CronBackupPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function CronBackupPanel({
  activeServer,
  discoveredDomains = [],
  onLog,
  onAskAiCopilot,
}: CronBackupPanelProps) {
  const [report, setReport] = useState<CronBackupReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Automated Backup Builder State
  const [backupLabel, setBackupLabel] = useState("");
  const [sourceDir, setSourceDir] = useState("");
  const [dbEngine, setDbEngine] = useState<"none" | "postgresql" | "mariadb">("none");
  const [dbName, setDbName] = useState("");
  const [retentionDays, setRetentionDays] = useState("7");
  const [backupSchedule, setBackupSchedule] = useState("0 2 * * *");
  const [runNow, setRunNow] = useState(true);
  const [savingBackup, setSavingBackup] = useState(false);
  const [downloadingBak, setDownloadingBak] = useState<string | null>(null);

  // Custom Cron Job Form State
  const [showCustomCron, setShowCustomCron] = useState(false);
  const [cronOwner, setCronOwner] = useState<"user" | "root">("root");
  const [cronSchedule, setCronSchedule] = useState("0 * * * *");
  const [cronCommand, setCronCommand] = useState("");
  const [addingCron, setAddingCron] = useState(false);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanCronAndBackups({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function handlePrefillFromDomain(domainName: string) {
    const site = discoveredDomains.find((d) => d.primary_domain === domainName);
    if (!site) return;
    setBackupLabel(site.primary_domain.replace(/\./g, "_"));
    if (site.upstream_or_root.startsWith("/")) {
      setSourceDir(site.upstream_or_root);
    } else {
      setSourceDir(`/home/${site.owner_user}/public_html/${site.primary_domain}`);
    }
  }

  async function handleCreateBackup(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !backupLabel.trim()) return;
    setSavingBackup(true);
    setError(null);
    try {
      const msg = await configureSiteDbBackup({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        label: backupLabel.trim(),
        source_dir: sourceDir.trim(),
        db_engine: dbEngine,
        db_name: dbName.trim(),
        retention_days: Number(retentionDays) || 7,
        cron_schedule: backupSchedule || undefined,
        run_now: runNow,
      });
      onLog?.("backup", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("backup-error", msg, true);
    } finally {
      setSavingBackup(false);
    }
  }

  async function handleDownloadArchive(fullPath: string, filename: string) {
    if (!activeServer) return;
    setDownloadingBak(fullPath);
    setError(null);
    try {
      const b64 = await downloadRemoteFileBase64({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: fullPath,
      });
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: "application/gzip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onLog?.("backup", `Downloaded backup archive ${filename}.`, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingBak(null);
    }
  }

  async function handleAddCustomCron(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !cronCommand.trim()) return;
    setAddingCron(true);
    setError(null);
    try {
      const msg = await addServerCronJob({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        owner: cronOwner,
        schedule: cronSchedule,
        command: cronCommand.trim(),
      });
      onLog?.("cron", msg, false);
      setCronCommand("");
      setShowCustomCron(false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingCron(false);
    }
  }

  async function handleDeleteCron(owner: string, rawLine: string) {
    if (!activeServer) return;
    setError(null);
    try {
      const msg = await deleteServerCronJob({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        owner,
        raw_line: rawLine,
      });
      onLog?.("cron", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Automated Backups &amp; Cron Job Scheduler
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Schedule compressed site + database backups (<code className="text-cyan-400">/var/backups/scc</code>), download snapshots, and manage custom cron jobs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Review scheduled backups, subdomain isolation coverage, retention, and cron jobs on ${activeServer?.host}:`,
                  JSON.stringify({ discoveredDomains: discoveredDomains.map((d) => d.primary_domain), report }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Audit Backups &amp; Cron
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCustomCron((v) => !v)}
            disabled={!activeServer}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 font-mono text-xs text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showCustomCron ? "CANCEL CRON" : "+ CUSTOM CRON JOB"}
          </button>

          <button
            type="button"
            onClick={handleScan}
            disabled={!activeServer || loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Scanning..." : report ? "Refresh Cron & Backups" : "Load Cron & Backups"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Custom Cron Job Form */}
      {showCustomCron && (
        <form
          onSubmit={handleAddCustomCron}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="font-mono text-xs uppercase text-cyan-300">
            Add Custom Scheduled Cron Job
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-2">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Crontab User
              </label>
              <select
                value={cronOwner}
                onChange={(e) => setCronOwner(e.target.value as "user" | "root")}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
              >
                <option value="root">root</option>
                <option value="user">{activeServer?.username || "user"}</option>
              </select>
            </div>
            <div className="sm:col-span-3">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Schedule Preset
              </label>
              <select
                value={cronSchedule}
                onChange={(e) => setCronSchedule(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
              >
                <option value="*/15 * * * *">Every 15 Mins (*/15 * * * *)</option>
                <option value="0 * * * *">Hourly (0 * * * *)</option>
                <option value="0 2 * * *">Daily @ 2:00 AM (0 2 * * *)</option>
                <option value="0 3 * * 0">Weekly Sunday @ 3 AM</option>
                <option value="@reboot">On Server Boot (@reboot)</option>
              </select>
            </div>
            <div className="sm:col-span-5">
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Command to Run
              </label>
              <input
                type="text"
                value={cronCommand}
                onChange={(e) => setCronCommand(e.target.value)}
                placeholder="/usr/bin/certbot renew --quiet"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={addingCron || !cronCommand.trim()}
                className="w-full rounded border border-cyan-400/60 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
              >
                {addingCron ? "..." : "Add Job"}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* One-Click Site & Database Backup Builder */}
      <form
        onSubmit={handleCreateBackup}
        className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-xs font-bold uppercase tracking-wider text-emerald-300">
            Create Site + Database Backup Snapshot / Schedule
          </span>
          {discoveredDomains.length > 0 && (
            <select
              onChange={(e) => handlePrefillFromDomain(e.target.value)}
              defaultValue=""
              className="rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 font-mono text-[11px] text-cyan-300"
            >
              <option value="" disabled>
                Quick-fill from Domain...
              </option>
              {discoveredDomains.map((d) => (
                <option key={d.primary_domain} value={d.primary_domain}>
                  {d.primary_domain}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Backup Label
            </label>
            <input
              type="text"
              value={backupLabel}
              onChange={(e) => setBackupLabel(e.target.value)}
              placeholder="mysite_prod"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Site Folder Path (Optional)
            </label>
            <input
              type="text"
              value={sourceDir}
              onChange={(e) => setSourceDir(e.target.value)}
              placeholder="/home/sammy/public_html/example.com"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
            />
          </div>

          <div>
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Auto-Schedule
            </label>
            <select
              value={backupSchedule}
              onChange={(e) => setBackupSchedule(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
            >
              <option value="0 2 * * *">Daily @ 2:00 AM</option>
              <option value="0 */6 * * *">Every 6 Hours</option>
              <option value="0 3 * * 0">Weekly (Sunday 3 AM)</option>
              <option value="">One-Time Snapshot Only</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end">
          <div>
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Include Database Dump
            </label>
            <select
              value={dbEngine}
              onChange={(e) =>
                setDbEngine(e.target.value as "none" | "postgresql" | "mariadb")
              }
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
            >
              <option value="none">Files Only (No DB)</option>
              <option value="postgresql">PostgreSQL (pg_dump)</option>
              <option value="mariadb">MariaDB / MySQL (mysqldump)</option>
            </select>
          </div>

          <div>
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Database Name
            </label>
            <input
              type="text"
              disabled={dbEngine === "none"}
              value={dbName}
              onChange={(e) => setDbName(e.target.value)}
              placeholder={dbEngine === "none" ? "—" : "app_db_name"}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100 disabled:opacity-40"
            />
          </div>

          <div>
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Keep Backups (Days)
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={runNow}
                onChange={(e) => setRunNow(e.target.checked)}
              />
              Run now
            </label>
            <button
              type="submit"
              disabled={!activeServer || savingBackup || !backupLabel.trim()}
              className="rounded border border-emerald-400/60 bg-emerald-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
            >
              {savingBackup ? "Running..." : "Save / Backup"}
            </button>
          </div>
        </div>
      </form>

      {/* Active Cron Jobs & Backup Archives Grid */}
      {report && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Active Cron Jobs */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-2.5">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-300">
              Active Scheduled Cron Jobs ({report.cron_jobs.length})
            </h3>
            {report.cron_jobs.length === 0 ? (
              <p className="font-mono text-xs text-slate-500">No active user or root cron jobs found.</p>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-64 overflow-y-auto">
                {report.cron_jobs.map((job) => (
                  <div
                    key={job.id}
                    className="py-2 flex items-center justify-between gap-2 font-mono text-xs"
                  >
                    <div className="truncate">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300 mr-2">
                        {job.owner}
                      </span>
                      <span className="font-bold text-amber-300 mr-2">{job.schedule}</span>
                      <span className="text-slate-300" title={job.command}>
                        {job.command}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteCron(job.owner, job.raw_line)}
                      className="shrink-0 rounded border border-rose-500/30 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Saved Backup Archives */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-2.5">
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-300">
              Saved Backup Archives in /var/backups/scc ({report.backups.length})
            </h3>
            {report.backups.length === 0 ? (
              <p className="font-mono text-xs text-slate-500">
                No backup archives created yet. Check <strong>Run now</strong> above to create your first snapshot.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-64 overflow-y-auto">
                {report.backups.map((bak) => (
                  <div
                    key={bak.full_path}
                    className="py-2 flex items-center justify-between gap-2 font-mono text-xs"
                  >
                    <div className="truncate">
                      <div className="font-bold text-cyan-300 truncate">{bak.filename}</div>
                      <div className="text-[10px] text-slate-500">
                        {bak.size_human} • {bak.created_at}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={downloadingBak === bak.full_path}
                      onClick={() => handleDownloadArchive(bak.full_path, bak.filename)}
                      className="shrink-0 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                    >
                      {downloadingBak === bak.full_path ? "..." : "↓ Download"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
