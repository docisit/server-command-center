"use client";

import React, { useState } from "react";
import {
  controlSystemdUnit,
  DomainDiskUsageItem,
  fetchSystemdUnitLogs,
  scanSystemdAndQuotas,
  ServerProfile,
  setLinuxUserDiskQuota,
  SystemdAndQuotaReport,
} from "@/lib/tauri-bridge";

interface SystemdQuotaPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function SystemdQuotaPanel({
  activeServer,
  onLog,
  onAskAiCopilot,
}: SystemdQuotaPanelProps) {
  const [report, setReport] = useState<SystemdAndQuotaReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyUnit, setBusyUnit] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filterText, setFilterText] = useState("");
  const [stateFilter, setStateFilter] = useState<"all" | "active" | "failed">("all");
  const [unitLogs, setUnitLogs] = useState<{ unit: string; text: string } | null>(null);

  // Disk Quota Edit Modal
  const [quotaTarget, setQuotaTarget] = useState<DomainDiskUsageItem | null>(null);
  const [quotaMbInput, setQuotaMbInput] = useState("10240");
  const [savingQuota, setSavingQuota] = useState(false);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanSystemdAndQuotas({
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

  async function handleUnitAction(
    unit: string,
    action: "start" | "stop" | "restart" | "enable" | "disable"
  ) {
    if (!activeServer) return;
    setBusyUnit(`${unit}:${action}`);
    setError(null);
    setNotice(null);
    try {
      const msg = await controlSystemdUnit({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        unit,
        action,
      });
      setNotice(msg);
      onLog?.("systemd", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyUnit(null);
    }
  }

  async function handleViewLogs(unit: string) {
    if (!activeServer) return;
    setBusyUnit(`${unit}:logs`);
    setError(null);
    try {
      const text = await fetchSystemdUnitLogs({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        unit,
      });
      setUnitLogs({ unit, text });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyUnit(null);
    }
  }

  async function handleSaveQuota(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !quotaTarget) return;
    setSavingQuota(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await setLinuxUserDiskQuota({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        linuxUser: quotaTarget.ownerUser,
        limitMb: Number(quotaMbInput),
      });
      setNotice(msg);
      setQuotaTarget(null);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingQuota(false);
    }
  }

  const filteredServices =
    report?.services.filter((s) => {
      if (stateFilter === "active" && s.activeState !== "active") return false;
      if (stateFilter === "failed" && s.activeState !== "failed") return false;
      if (
        filterText.trim() &&
        !s.unit.toLowerCase().includes(filterText.toLowerCase()) &&
        !s.description.toLowerCase().includes(filterText.toLowerCase())
      ) {
        return false;
      }
      return true;
    }) || [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Systemd Service Manager &amp; Domain / Mail Disk Quotas
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Start, stop, restart, enable/disable boot units, inspect journalctl logs, and monitor web + email storage per domain.
          </p>
        </div>
        <button
          type="button"
          onClick={handleScan}
          disabled={!activeServer || loading}
          className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
        >
          {loading ? "Scanning..." : report ? "Refresh Units & Quotas" : "Load Systemd & Quotas"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-3 font-mono text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {report && (
        <>
          {/* Domain Web + Email Storage & Linux Quota Overview */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
                Domain Web &amp; Email Disk Footprint ({report.domainUsage.length} Domains)
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                Root FS: {report.rootDiskSummary} • Linux Quotas:{" "}
                <strong className={report.fsQuotaSupported ? "text-emerald-400" : "text-amber-300"}>
                  {report.fsQuotaSupported ? "ENABLED" : "MONITOR ONLY"}
                </strong>
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-3">Domain</th>
                    <th className="py-2 pr-3">Owner</th>
                    <th className="py-2 pr-3">Web App Size</th>
                    <th className="py-2 pr-3">Email Size</th>
                    <th className="py-2 pr-3">FS Quota Cap</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {report.domainUsage.map((d) => (
                    <tr key={d.domain}>
                      <td className="py-2 pr-3 font-bold text-white">{d.domain}</td>
                      <td className="py-2 pr-3 text-slate-400">{d.ownerUser}</td>
                      <td className="py-2 pr-3 text-cyan-300">{d.webUsedMb} MB</td>
                      <td className="py-2 pr-3 text-indigo-300">{d.mailUsedMb} MB</td>
                      <td className="py-2 pr-3 text-slate-300">
                        {d.fsQuotaLimitMb ? `${d.fsQuotaUsedMb || 0} / ${d.fsQuotaLimitMb} MB` : "Unlimited"}
                      </td>
                      <td className="py-2 text-right">
                        {report.fsQuotaSupported && d.ownerUser !== "root" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setQuotaTarget(d);
                              setQuotaMbInput(String(d.fsQuotaLimitMb || 10240));
                            }}
                            className="rounded border border-cyan-500/40 px-2 py-0.5 text-[11px] text-cyan-300 hover:bg-cyan-500/20"
                          >
                            Set Quota
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-500">Per-mailbox in Mail tab</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Systemd Units Control Table */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter services (nginx, postfix, dovecot, postgresql...)"
                  className="w-64 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-white"
                />
                {(["all", "active", "failed"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStateFilter(st)}
                    className={`rounded px-2.5 py-1 font-mono text-[11px] uppercase ${
                      stateFilter === st
                        ? "bg-cyan-500/25 text-cyan-200 border border-cyan-400/50"
                        : "bg-slate-900 text-slate-400 border border-slate-800"
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                Showing {filteredServices.length} of {report.services.length} units
              </span>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/80">
              {filteredServices.map((s) => (
                <div
                  key={s.unit}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          s.activeState === "active"
                            ? "bg-emerald-400"
                            : s.activeState === "failed"
                            ? "bg-rose-500"
                            : "bg-slate-500"
                        }`}
                      />
                      <span className="font-bold text-cyan-200">{s.unit}</span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400">
                        {s.activeState}/{s.subState} • {s.enabledState}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-slate-500 pl-4">
                      {s.description}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      disabled={!!busyUnit}
                      onClick={() => handleUnitAction(s.unit, "restart")}
                      className="rounded border border-cyan-500/40 px-2 py-0.5 text-cyan-300 hover:bg-cyan-500/20"
                    >
                      Restart
                    </button>
                    {s.activeState === "active" ? (
                      <button
                        type="button"
                        disabled={!!busyUnit}
                        onClick={() => handleUnitAction(s.unit, "stop")}
                        className="rounded border border-rose-500/40 px-2 py-0.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        Stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!!busyUnit}
                        onClick={() => handleUnitAction(s.unit, "start")}
                        className="rounded border border-emerald-500/40 px-2 py-0.5 text-emerald-300 hover:bg-emerald-500/20"
                      >
                        Start
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!!busyUnit}
                      onClick={() =>
                        handleUnitAction(
                          s.unit,
                          s.enabledState === "enabled" ? "disable" : "enable"
                        )
                      }
                      className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-amber-400"
                    >
                      {s.enabledState === "enabled" ? "Disable Boot" : "Enable Boot"}
                    </button>
                    <button
                      type="button"
                      disabled={!!busyUnit}
                      onClick={() => handleViewLogs(s.unit)}
                      className="rounded border border-indigo-500/40 px-2 py-0.5 text-indigo-300 hover:bg-indigo-500/20"
                    >
                      Logs
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Journalctl Log Drawer */}
      {unitLogs && (
        <div className="rounded-lg border border-cyan-500/30 bg-[#04070f] p-3.5 space-y-2">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="font-bold text-cyan-300">
              journalctl -u {unitLogs.unit} (Last 45 lines)
            </span>
            <div className="flex items-center gap-2">
              {onAskAiCopilot && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAiCopilot(
                      `Analyze these systemd journalctl logs for ${unitLogs.unit} on ${activeServer?.host} and help resolve any errors:`,
                      unitLogs.text
                    )
                  }
                  className="rounded bg-cyan-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Diagnose with AI
                </button>
              )}
              <button
                type="button"
                onClick={() => setUnitLogs(null)}
                className="text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
          </div>
          <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
            {unitLogs.text}
          </pre>
        </div>
      )}

      {/* Linux User Disk Quota Modal */}
      {quotaTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSaveQuota}
            className="w-full max-w-md rounded-xl border border-cyan-500/40 bg-slate-900 p-5 text-xs space-y-3"
          >
            <h4 className="text-base font-semibold text-cyan-300">
              Set Linux Disk Quota: {quotaTarget.domain} ({quotaTarget.ownerUser})
            </h4>
            <div>
              <label className="block text-slate-300">Hard Storage Limit (MB)</label>
              <input
                type="number"
                min={100}
                required
                value={quotaMbInput}
                onChange={(e) => setQuotaMbInput(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setQuotaTarget(null)}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingQuota}
                className="rounded bg-cyan-500 px-4 py-1.5 font-semibold text-slate-950"
              >
                {savingQuota ? "Saving..." : "Apply Quota"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
