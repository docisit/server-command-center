"use client";

import React, { useState } from "react";
import {
  DomainSite,
  ServerAuditReport,
  ServerProfile,
  runSecurityAudit,
} from "@/lib/tauri-bridge";

interface SecurityAuditPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains: DomainSite[];
  focusedDomain?: DomainSite | null;
  onClearFocusedDomain?: () => void;
  onReportLoaded?: (report: ServerAuditReport) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function SecurityAuditPanel({
  activeServer,
  discoveredDomains,
  focusedDomain,
  onClearFocusedDomain,
  onReportLoaded,
  onAskAiCopilot,
}: SecurityAuditPanelProps) {
  const [report, setReport] = useState<ServerAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPorts, setShowPorts] = useState(false);

  const targetDomains = focusedDomain ? [focusedDomain] : discoveredDomains;

  async function handleRunAudit() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const result = await runSecurityAudit({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domains: targetDomains,
      });
      setReport(result);
      onReportLoaded?.(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function scoreColor(score: number) {
    if (score >= 85) return "text-emerald-400 border-emerald-500/40 bg-emerald-950/30";
    if (score >= 65) return "text-amber-300 border-amber-500/40 bg-amber-950/30";
    return "text-rose-400 border-rose-500/40 bg-rose-950/30";
  }

  function statusBadge(status: string) {
    switch (status) {
      case "pass":
        return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
      case "warn":
        return "border-amber-500/40 bg-amber-500/15 text-amber-300";
      case "fail":
        return "border-rose-500/40 bg-rose-500/15 text-rose-300";
      default:
        return "border-cyan-500/40 bg-cyan-500/15 text-cyan-300";
    }
  }

  function gradeBadge(grade: string) {
    switch (grade) {
      case "A":
        return "border-emerald-400/50 bg-emerald-500/15 text-emerald-300";
      case "B":
        return "border-cyan-400/50 bg-cyan-500/15 text-cyan-300";
      case "C":
        return "border-amber-400/50 bg-amber-500/15 text-amber-300";
      default:
        return "border-rose-500/60 bg-rose-500/20 text-rose-300";
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-cyan-500/15 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
              02 // Live Security &amp; Health Audit
            </h2>
            {focusedDomain ? (
              <span className="inline-flex items-center gap-1.5 rounded border border-amber-400/40 bg-amber-950/40 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                Single Target: {focusedDomain.primary_domain}
                {onClearFocusedDomain && (
                  <button
                    type="button"
                    onClick={onClearFocusedDomain}
                    className="ml-1 text-amber-300 hover:text-white cursor-pointer"
                    title="Switch back to all discovered domains"
                  >
                    ✕
                  </button>
                )}
              </span>
            ) : (
              <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                Scope: Host + {discoveredDomains.length} Discovered Domain(s)
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Audits SSH policy, UFW, Fail2ban jails, listening sockets, HSTS, and exposed{" "}
            <code className="text-cyan-400">.env</code> endpoints.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunAudit}
          disabled={!activeServer || loading}
          className="inline-flex items-center gap-2 rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 transition hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
        >
          {loading ? (
            <>
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cyan-300 border-t-transparent" />
              Auditing Perimeter...
            </>
          ) : (
            <>
              <span>🛡</span>
              {focusedDomain
                ? `Audit ${focusedDomain.primary_domain}`
                : "Run Full Security Audit"}
            </>
          )}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3.5 text-xs text-rose-200">
          <div className="font-semibold text-rose-300">Audit Error</div>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">{error}</pre>
        </div>
      )}

      {!report && !loading && (
        <div className="rounded-lg border border-slate-800/80 bg-[#060a15] p-6 text-center text-xs font-mono text-slate-400">
          {discoveredDomains.length === 0
            ? "Tip: Scan Server Domains above first so the audit automatically inspects every active domain and SSL cert."
            : `Ready to audit host perimeter and ${targetDomains.length} discovered domain(s).`}
        </div>
      )}

      {report && onAskAiCopilot && (
        <div className="mb-3 flex justify-end">
          <button
            type="button"
            onClick={() =>
              onAskAiCopilot(
                `Review this live Security & Health Audit for ${activeServer?.host} (Score: ${report.security_score}/100) and give me prioritized hardening steps:`,
                JSON.stringify(report, null, 2)
              )
            }
            className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            Analyze Audit with AI Co-Pilot
          </button>
        </div>
      )}
      {report && (
        <>
          {/* Top Telemetry & Score Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className={`rounded-lg border p-3 ${scoreColor(report.security_score)}`}>
              <div className="text-[10px] font-mono uppercase opacity-80">Security Score</div>
              <div className="mt-1 text-2xl font-mono font-bold">
                {report.security_score}
                <span className="text-xs font-normal opacity-75">/100</span>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Host / Uptime</div>
              <div className="mt-1 truncate font-mono text-xs font-semibold text-slate-200">
                {report.hostname}
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                {report.uptime}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">CPU Load</div>
              <div className="mt-1 font-mono text-xs font-semibold text-cyan-300">
                {report.load_average}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-500">1m / 5m / 15m</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Memory</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-200">
                {report.memory_summary}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] font-mono uppercase text-slate-400">Root Disk</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-200">
                {report.disk_summary}
              </div>
            </div>
          </div>

          {/* Host Perimeter Checks */}
          <div className="space-y-2">
            <h3 className="text-xs font-mono uppercase tracking-wider text-slate-300">
              Host Perimeter &amp; Service Hardening
            </h3>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {report.checks.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${statusBadge(
                        item.status
                      )}`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">{item.detail}</p>
                  {item.remediation && (
                    <p className="rounded bg-slate-900/90 px-2.5 py-1.5 font-mono text-[11px] text-amber-300">
                      Fix: {item.remediation}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Per-Domain Security Grades */}
          {report.domain_audits.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-mono uppercase tracking-wider text-slate-300">
                Domain Web &amp; TLS Posture ({report.domain_audits.length})
              </h3>
              <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
                {report.domain_audits.map((dom) => (
                  <div
                    key={dom.domain}
                    className="flex flex-col justify-between gap-3 p-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-cyan-300">
                          {dom.domain}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                            dom.hsts_enabled
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                              : "border-slate-700 bg-slate-800 text-slate-400"
                          }`}
                        >
                          {dom.hsts_enabled ? "HSTS ON" : "NO HSTS"}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                            dom.dotenv_exposed
                              ? "border-rose-500/50 bg-rose-500/20 text-rose-300"
                              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                          }`}
                        >
                          {dom.dotenv_exposed ? ".ENV EXPOSED!" : ".ENV BLOCKED"}
                        </span>
                      </div>
                      <ul className="space-y-0.5 text-xs text-slate-400">
                        {dom.notes.map((n, idx) => (
                          <li key={idx}>• {n}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-center">
                      <span className="text-[10px] font-mono uppercase text-slate-500">Grade</span>
                      <span
                        className={`flex h-8 w-8 items-center justify-center rounded-lg border font-mono text-sm font-bold ${gradeBadge(
                          dom.overall_grade
                        )}`}
                      >
                        {dom.overall_grade}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Collapsible Listening Ports Table */}
          {report.listening_ports.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <button
                type="button"
                onClick={() => setShowPorts((v) => !v)}
                className="flex w-full items-center justify-between text-xs font-mono text-slate-300 hover:text-cyan-300 cursor-pointer"
              >
                <span>
                  Active Listening Sockets ({report.listening_ports.length} detected via ss -tulnp)
                </span>
                <span>{showPorts ? "▲ HIDE" : "▼ EXPAND"}</span>
              </button>
              {showPorts && (
                <div className="mt-3 max-h-48 overflow-y-auto rounded bg-[#04070f] p-2.5 font-mono text-[11px] text-slate-300 space-y-1">
                  {report.listening_ports.map((line, i) => (
                    <div key={i} className="truncate">
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
