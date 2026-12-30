"use client";

import React, { useState, useEffect } from "react";
import {
  DnsMailAuditReport,
  runDnsMailAudit,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface DnsMailDiagnosticsPanelProps {
  activeServer: ServerProfile | null;
  defaultDomain?: string;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function DnsMailDiagnosticsPanel({
  activeServer,
  defaultDomain = "",
  onLog,
  onAskAiCopilot,
}: DnsMailDiagnosticsPanelProps) {
  const [domain, setDomain] = useState(defaultDomain);
  const [serverIp, setServerIp] = useState(activeServer?.host || "");
  const [mailHostname, setMailHostname] = useState("");
  const [dkimSelector, setDkimSelector] = useState("default");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DnsMailAuditReport | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Sync server IP automatically when switching servers in the fleet
  useEffect(() => {
    if (activeServer?.host) {
      setServerIp(activeServer.host);
    }
  }, [activeServer]);

  function copyToClipboard(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  }

  async function handleRunAudit(e: React.FormEvent) {
    e.preventDefault();
    if (!domain.trim()) return;

    setLoading(true);
    setError(null);
    try {
      const cleanDomain = domain.trim().toLowerCase();
      const res = await runDnsMailAudit({
        domain: cleanDomain,
        server_ip: serverIp.trim(),
        mail_hostname: mailHostname.trim() || `mail.${cleanDomain}`,
        dkim_selector: dkimSelector.trim() || "default",
      });
      setReport(res);
      onLog?.(
        "dns-audit",
        res.healthy
          ? `DNS & PTR audit passed for ${res.domain}`
          : `DNS & PTR audit found ${res.issues.length} issue(s) for ${res.domain}`,
        !res.healthy
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("dns-audit-error", msg, true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Live DNS &amp; Mail Deliverability Diagnostics
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Verify A, MX, SPF, DKIM, DMARC, and Bare-Metal Reverse DNS (PTR) against public resolvers (1.1.1.1 / 8.8.8.8).
          </p>
        </div>

        {report && onAskAiCopilot && (
          <button
            type="button"
            onClick={() =>
              onAskAiCopilot(
                `Review this DNS and Mail Deliverability report for ${report.domain} (IP: ${report.server_ip}) and give me the exact DNS records or Postfix tweaks needed to fix any issues:`,
                JSON.stringify(report, null, 2)
              )
            }
            className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 cursor-pointer"
          >
            Fix DNS Issues with AI Co-Pilot
          </button>
        )}
      </div>

      {/* Audit Input Form */}
      <form onSubmit={handleRunAudit} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Domain Name
          </label>
          <input
            type="text"
            required
            value={domain}
            onChange={(e) => {
              const val = e.target.value;
              setDomain(val);
              if (!mailHostname || mailHostname.startsWith("mail.")) {
                setMailHostname(val ? `mail.${val.trim()}` : "");
              }
            }}
            placeholder="example.com"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Server Public IP
          </label>
          <input
            type="text"
            value={serverIp}
            onChange={(e) => setServerIp(e.target.value)}
            placeholder="e.g. 198.51.100.10"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Expected Mail HELO / PTR
          </label>
          <input
            type="text"
            value={mailHostname}
            onChange={(e) => setMailHostname(e.target.value)}
            placeholder="example.com"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            DKIM Selector
          </label>
          <input
            type="text"
            value={dkimSelector}
            onChange={(e) => setDkimSelector(e.target.value)}
            placeholder="default"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={loading || !domain.trim()}
            className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Checking DNS..." : "Run DNS & PTR Audit"}
          </button>
        </div>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Results View */}
      {report && (
        <div className="space-y-4">
          {/* Bare-Metal PTR / rDNS Alert Banner & One-Click Support Ticket */}
          {report.ptr_remediation && (
            <div className="rounded-xl border border-amber-500/50 bg-amber-950/25 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="inline-block rounded bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    BARE-METAL EMAIL ALERT • REVERSE DNS (PTR) MISMATCH
                  </span>
                  <h3 className="mt-1 font-mono text-xs font-bold text-amber-200">
                    IP {report.server_ip} does not resolve back to {report.expected_mail_hostname}
                  </h3>
                  <p className="mt-1 text-xs text-slate-300">
                    When hosting email on bare-metal servers, Gmail and Microsoft 365 require your IP&apos;s PTR record to match your mail hostname. Ask your hosting provider to set this PTR record—or add it in your own DNS if you control the IP block.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 font-mono text-xs">
                {/* Option A: Support Ticket Email for Bare-Metal Host */}
                <div className="rounded-lg border border-amber-500/30 bg-[#050811] p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-amber-300">
                      Option A: Send to Hosting Provider Support
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          "ticket",
                          `Subject: ${report.ptr_remediation!.subject}\n\n${report.ptr_remediation!.body}`
                        )
                      }
                      className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                    >
                      {copiedKey === "ticket" ? "✓ Copied Email!" : "Copy Support Ticket Email"}
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Subject: <span className="text-slate-200">{report.ptr_remediation.subject}</span>
                  </div>
                  <pre className="whitespace-pre-wrap rounded border border-slate-800 bg-[#090f1d] p-2.5 text-[11px] text-slate-300">
                    {report.ptr_remediation.body}
                  </pre>
                </div>

                {/* Option B: Self-Managed in-addr.arpa PTR Record */}
                <div className="rounded-lg border border-cyan-500/30 bg-[#050811] p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-cyan-300">
                      Option B: Self-Managed Reverse DNS Zone
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          "ptr-record",
                          `${report.ptr_remediation!.self_managed_dns_record.name} ${report.ptr_remediation!.self_managed_dns_record.ttl} IN PTR ${report.ptr_remediation!.self_managed_dns_record.value}`
                        )
                      }
                      className="rounded border border-cyan-400/50 bg-cyan-500/20 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
                    >
                      {copiedKey === "ptr-record" ? "✓ Copied PTR!" : "Copy PTR Record"}
                    </button>
                  </div>
                  <p className="font-sans text-[11px] text-slate-400">
                    If your provider delegated the <code className="text-cyan-300">in-addr.arpa</code> zone to your own DNS (Cloudflare, BIND, PowerDNS), add this exact record:
                  </p>
                  <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-[11px] text-cyan-200 space-y-1">
                    <div>
                      <span className="text-slate-500">Type:</span>{" "}
                      {report.ptr_remediation.self_managed_dns_record.type}
                    </div>
                    <div>
                      <span className="text-slate-500">Name:</span>{" "}
                      {report.ptr_remediation.self_managed_dns_record.name}
                    </div>
                    <div>
                      <span className="text-slate-500">Value:</span>{" "}
                      {report.ptr_remediation.self_managed_dns_record.value}
                    </div>
                    <div>
                      <span className="text-slate-500">TTL:</span>{" "}
                      {report.ptr_remediation.self_managed_dns_record.ttl}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Overall Issues Summary (if any non-PTR issues exist) */}
          {report.issues.length > 0 && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-3 font-mono text-xs space-y-1">
              <div className="font-bold text-rose-300">
                Detected Deliverability &amp; DNS Issues ({report.issues.length}):
              </div>
              <ul className="list-disc pl-5 text-rose-200/90 space-y-0.5">
                {report.issues.map((issue, idx) => (
                  <li key={idx}>{issue}</li>
                ))}
              </ul>
            </div>
          )}

          {report.healthy && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 font-mono text-xs text-emerald-300">
              ✓ All DNS, SPF, DKIM, DMARC, and Forward-Confirmed PTR records passed for {report.domain}!
            </div>
          )}

          {/* 6-Card DNS Record Grid */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 font-mono text-xs">
            <DnsRecordCard
              title="A Record (Web / Root)"
              ok={report.records.a.length > 0}
              values={report.records.a}
              emptyText="No A record found"
            />
            <DnsRecordCard
              title="MX Records (Mail Routing)"
              ok={report.records.mx.length > 0}
              values={report.records.mx}
              emptyText="No MX records found"
            />
            <DnsRecordCard
              title="Reverse DNS (PTR / rDNS)"
              ok={report.ptr_status.matches_expected_hostname && report.ptr_status.forward_confirmed}
              values={report.records.ptr}
              emptyText="No PTR record found"
            />
            <DnsRecordCard
              title="SPF Record (Sender Policy)"
              ok={report.records.spf.length > 0}
              values={report.records.spf}
              emptyText="Missing v=spf1 TXT record"
            />
            <DnsRecordCard
              title={`DKIM (${dkimSelector}._domainkey)`}
              ok={report.records.dkim.length > 0}
              values={report.records.dkim}
              emptyText="No DKIM public key found"
            />
            <DnsRecordCard
              title="DMARC (_dmarc)"
              ok={report.records.dmarc.length > 0}
              values={report.records.dmarc}
              emptyText="Missing _dmarc TXT record"
            />
          </div>
        </div>
      )}
    </section>
  );
}

function DnsRecordCard({
  title,
  ok,
  values,
  emptyText,
}: {
  title: string;
  ok: boolean;
  values: string[];
  emptyText: string;
}) {
  return (
    <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3 space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="font-bold text-slate-200">{title}</span>
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
            ok
              ? "bg-emerald-500/20 text-emerald-300"
              : "bg-rose-500/20 text-rose-300"
          }`}
        >
          {ok ? "PASS" : "CHECK"}
        </span>
      </div>
      {values.length > 0 ? (
        <div className="space-y-1 text-[11px] text-cyan-200 break-all">
          {values.map((v, idx) => (
            <div key={idx} className="rounded bg-[#090f1d] px-2 py-1">
              {v}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[11px] text-slate-500">{emptyText}</div>
      )}
    </div>
  );
}
