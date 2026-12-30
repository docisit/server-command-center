"use client";

import React, { useEffect, useState } from "react";
import {
  controlPm2Process,
  DomainSite,
  installPm2Runtime,
  Pm2InventoryReport,
  Pm2ProcessInfo,
  scanPm2Processes,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface Pm2ManagerPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  focusedDomain?: DomainSite | null;
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function Pm2ManagerPanel({
  activeServer,
  discoveredDomains = [],
  focusedDomain = null,
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: Pm2ManagerPanelProps) {

  const [report, setReport] = useState<Pm2InventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [domainFilter, setDomainFilter] = useState<string>("ALL");
  const [selectedLogs, setSelectedLogs] = useState<{
    name: string;
    text: string;
  } | null>(null);

  useEffect(() => {
    setDomainFilter(
      focusedSite
        ? focusedSite.primary_domain
        : focusedDomain
        ? focusedDomain.primary_domain
        : "ALL"
    );
  }, [focusedSite, focusedDomain]);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanPm2Processes({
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

  // Auto-scan PM2 processes when a domain focus arrives from the Site Cockpit deep-link.
  useEffect(() => {
    if (!activeServer || !focusedSite) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    handleScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSite?.primary_domain, activeServer?.host]);

  async function handleInstallPm2() {
    if (!activeServer) return;
    setInstalling(true);
    setError(null);
    try {
      const msg = await installPm2Runtime({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      onLog?.("pm2", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("pm2-error", msg, true);
    } finally {
      setInstalling(false);
    }
  }

  async function handleProcessAction(
    action: "start" | "restart" | "stop" | "delete" | "save" | "logs",
    procName?: string
  ) {
    if (!activeServer) return;
    setActionBusy(`${action}:${procName || "all"}`);
    setError(null);
    try {
      const out = await controlPm2Process({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action,
        target: procName,
      });
      if (action === "logs" && procName) {
        setSelectedLogs({ name: procName, text: out || "No log output." });
      } else {
        onLog?.("pm2", `PM2 ${action} completed${procName ? ` for ${procName}` : ""}.`, false);
        await handleScan();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("pm2-error", msg, true);
    } finally {
      setActionBusy(null);
    }
  }

  function matchDomainForProcess(proc: Pm2ProcessInfo): string | null {
    const match = discoveredDomains.find(
      (d) =>
        proc.script_path.toLowerCase().includes(d.primary_domain.toLowerCase()) ||
        proc.name.toLowerCase().includes(d.primary_domain.split(".")[0].toLowerCase())
    );
    return match ? match.primary_domain : null;
  }

  // Matches a PM2 process against the focused site's domain, filesystem root, or upstream port.
  function matchSiteForProcess(proc: Pm2ProcessInfo, site: DomainSite): boolean {
    const domain = site.primary_domain.toLowerCase();
    const firstLabel = domain.split(".")[0];
    const scriptPath = proc.script_path.toLowerCase();
    const procName = proc.name.toLowerCase();
    if (procName.includes(firstLabel) || scriptPath.includes(domain)) return true;

    const upstream = site.upstream_or_root.trim().toLowerCase();
    if (upstream.startsWith("/")) {
      const root = upstream.replace(/\/+$/, "");
      if (root && scriptPath.includes(root)) return true;
    } else {
      const portMatch = upstream.match(/:(\d{2,5})(?:\/|$)/);
      if (portMatch) {
        const port = portMatch[1];
        if (procName.includes(port) || scriptPath.includes(`:${port}`)) return true;
      }
    }
    return false;
  }

  const visibleProcesses =
    report?.processes.filter((p) => {
      if (domainFilter === "ALL") return true;
      if (focusedSite && domainFilter === focusedSite.primary_domain) {
        return (
          matchSiteForProcess(p, focusedSite) ||
          matchDomainForProcess(p) === domainFilter
        );
      }
      const linked = matchDomainForProcess(p);
      return linked === domainFilter;
    }) ?? [];

  const pm2FilterOptions = Array.from(
    new Set([
      ...(focusedSite ? [focusedSite.primary_domain] : []),
      ...discoveredDomains.map((d) => d.primary_domain),
    ])
  );

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            PM2 Node.js App Runtime &amp; Process Manager
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Detect Node/PM2, install in one click, and manage running Node/Next.js site processes per domain.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report?.pm2_installed && (
            <button
              type="button"
              disabled={!activeServer || actionBusy !== null}
              onClick={() => handleProcessAction("save")}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 font-mono text-xs text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
              title="Save current PM2 process list across reboots"
            >
              💾 Save Process List
            </button>
          )}

          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "Refresh PM2" : "Scan PM2 Apps"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Runtime Detection & One-Click Installer */}
      {report && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#060a15] p-3.5">
          <div className="flex flex-wrap items-center gap-4 font-mono text-xs">
            <div>
              <span className="text-slate-400">Node.js: </span>
              <span className={report.node_installed ? "text-emerald-400 font-bold" : "text-amber-300"}>
                {report.node_version}
              </span>
            </div>
            <div>
              <span className="text-slate-400">PM2 Daemon: </span>
              <span className={report.pm2_installed ? "text-emerald-400 font-bold" : "text-amber-300"}>
                {report.pm2_installed ? `v${report.pm2_version}` : "Not Installed"}
              </span>
            </div>
          </div>

          {!report.pm2_installed && (
            <button
              type="button"
              disabled={installing}
              onClick={handleInstallPm2}
              className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
            >
              {installing ? "Installing Node & PM2..." : "Install Node.js + PM2"}
            </button>
          )}
        </div>
      )}

      {/* Domain Filter Bar */}
      {report && report.pm2_installed && pm2FilterOptions.length > 0 && (
        <div className="flex items-center gap-2 font-mono text-xs">
          <span className="text-slate-400">Filter by Domain:</span>
          <select
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            className="rounded border border-slate-700 bg-[#060a15] px-2.5 py-1 text-xs text-cyan-200 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL">All Server PM2 Processes ({report.processes.length})</option>
            {pm2FilterOptions.map((domainOption) => (
              <option key={domainOption} value={domainOption}>
                {domainOption}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Process List */}
      {report && report.pm2_installed && (
        <>
          {visibleProcesses.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-5 text-center font-mono text-xs text-slate-400">
              No active PM2 processes found{domainFilter !== "ALL" ? ` for ${domainFilter}` : ""}.
            </div>
          ) : (
            <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
              {visibleProcesses.map((proc) => {
                const linkedDomain = matchDomainForProcess(proc);
                const focusedMatch = focusedSite
                  ? matchSiteForProcess(proc, focusedSite)
                  : false;
                return (
                  <div
                    key={proc.pm_id}
                    className="flex flex-col justify-between gap-3 p-3.5 lg:flex-row lg:items-center"
                  >
                    <div className="space-y-1 font-mono">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-slate-500">#{proc.pm_id}</span>
                        <span className="text-sm font-bold text-cyan-300">{proc.name}</span>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                            proc.status === "online"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-rose-500/20 text-rose-300"
                          }`}
                        >
                          {proc.status}
                        </span>
                        {linkedDomain && (
                          <span className="rounded border border-cyan-500/30 bg-cyan-950/40 px-2 py-0.5 text-[10px] text-cyan-200">
                            {linkedDomain}
                          </span>
                        )}
                        {focusedMatch && (
                          <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                            FOCUSED
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        CPU: {proc.cpu}% • RAM: {proc.memory_mb} MB • Restarts: {proc.restarts} •{" "}
                        <span className="text-slate-500">{proc.script_path}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => handleProcessAction("restart", proc.name)}
                        className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                      >
                        Restart
                      </button>
                      {proc.status === "online" ? (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => handleProcessAction("stop", proc.name)}
                          className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                        >
                          Stop
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => handleProcessAction("start", proc.name)}
                          className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          Start
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => handleProcessAction("logs", proc.name)}
                        className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:border-cyan-400/50 cursor-pointer"
                      >
                        Logs
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Collapsible PM2 App Log Viewer */}
      {selectedLogs && (
        <div className="rounded-lg border border-cyan-500/30 bg-[#04070f] p-3 space-y-2">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="text-cyan-300 font-bold">
              PM2 Logs: {selectedLogs.name} (Last 50 lines)
            </span>
            <div className="flex items-center gap-2">
              {onAskAiCopilot && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAiCopilot(
                      `Analyze these PM2 runtime logs for process "${selectedLogs.name}" and explain any crashes, memory leaks, or port errors:`,
                      selectedLogs.text
                    )
                  }
                  className="rounded bg-cyan-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Diagnose Logs with AI
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedLogs(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
          <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
            {selectedLogs.text}
          </pre>
        </div>
      )}
    </section>
  );
}
