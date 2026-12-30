"use client";

import React, { useState } from "react";
import {
  DomainSite,
  enableCertbotAutoRenew,
  renewSslCertificate,
  scanSslCertificates,
  ServerProfile,
  SslInventoryReport,
} from "@/lib/tauri-bridge";

interface SslMonitorPanelProps {
  activeServer: ServerProfile | null;
  focusedDomain?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function SslMonitorPanel({
  activeServer,
  focusedDomain = null,
  onLog,
  onAskAiCopilot,
}: SslMonitorPanelProps) {
  const [report, setReport] = useState<SslInventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyCert, setBusyCert] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanSslCertificates({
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

  async function handleRenew(certName?: string) {
    if (!activeServer) return;
    setBusyCert(certName || "__ALL__");
    setError(null);
    setNotice(null);
    try {
      const msg = await renewSslCertificate({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        certName: certName || null,
      });
      setNotice(msg);
      onLog?.("ssl", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyCert(null);
    }
  }

  async function handleEnableTimer() {
    if (!activeServer) return;
    setBusyCert("__TIMER__");
    setError(null);
    try {
      const msg = await enableCertbotAutoRenew({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setNotice(msg);
      onLog?.("ssl", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyCert(null);
    }
  }

  const visibleCerts =
    report?.certificates.filter((c) => {
      if (!focusedDomain) return true;
      const target = focusedDomain.primary_domain.toLowerCase();
      return (
        c.certName.toLowerCase().includes(target) ||
        c.domains.some((d) => d.toLowerCase().includes(target))
      );
    }) || [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-3.5">
        <div>
          <h3 className="text-xs font-mono font-bold uppercase tracking-widest text-cyan-400">
            SSL / TLS Certificate Expiry Monitor &amp; Auto-Renew
            {focusedDomain ? ` • ${focusedDomain.primary_domain}` : ""}
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Tracks Let&apos;s Encrypt expiration countdowns, systemd certbot.timer auto-renewal, and 1-click live renewals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report && onAskAiCopilot && (
            <button
              type="button"
              onClick={() =>
                onAskAiCopilot(
                  `Audit these SSL/TLS certificates and auto-renewal timer status on ${activeServer?.host} and propose [SCC_ACTION] renewals for any expiring certs:`,
                  JSON.stringify(report, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              AI Audit SSL
            </button>
          )}
          <button
            type="button"
            disabled={!activeServer || !!busyCert}
            onClick={() => handleRenew()}
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 font-mono text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
          >
            {busyCert === "__ALL__" ? "Renewing..." : "Renew Due Certs"}
          </button>
          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-3.5 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40"
          >
            {loading ? "Checking..." : report ? "Refresh SSL" : "Check SSL Status"}
          </button>
        </div>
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
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#060a15] px-3.5 py-2.5 font-mono text-xs">
            <div>
              Auto-Renew Timer (<code>certbot.timer</code>):{" "}
              <strong
                className={
                  report.autoRenewTimerActive ? "text-emerald-400" : "text-rose-400"
                }
              >
                {report.autoRenewTimerActive ? "ACTIVE" : "INACTIVE"}
              </strong>{" "}
              <span className="text-slate-500">({report.nextTimerRun})</span>
            </div>
            {!report.autoRenewTimerActive && (
              <button
                type="button"
                disabled={busyCert === "__TIMER__"}
                onClick={handleEnableTimer}
                className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
              >
                Enable Auto-Renew Timer
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-[#060a15] px-3.5">
            {visibleCerts.map((c) => (
              <div
                key={c.certName}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-xs"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-cyan-200">{c.certName}</span>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                        c.status === "healthy"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : c.status === "expiring_soon"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      {c.daysRemaining >= 0
                        ? `${c.daysRemaining} DAYS LEFT`
                        : "EXPIRED"}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    SANs: {c.domains.join(", ")} &bull; Expires: {c.expiryDate}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!!busyCert}
                  onClick={() => handleRenew(c.certName)}
                  className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40"
                >
                  {busyCert === c.certName ? "Renewing..." : "Force Renew"}
                </button>
              </div>
            ))}
            {visibleCerts.length === 0 && (
              <div className="py-4 text-center font-mono text-xs text-slate-500">
                No matching Let&apos;s Encrypt certificates found.
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
