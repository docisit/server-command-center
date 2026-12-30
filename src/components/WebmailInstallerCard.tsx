"use client";

import React, { useState } from "react";
import {
  buildWebmailPlan,
  DomainSite,
  runSshScript,
  ServerProfile,
  WebmailPlan,
} from "@/lib/tauri-bridge";

interface WebmailInstallerCardProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
}

export default function WebmailInstallerCard({
  activeServer,
  discoveredDomains = [],
  focusedSite = null,
  onLog,
}: WebmailInstallerCardProps) {
  const initialDomain =
    focusedSite?.primary_domain || discoveredDomains[0]?.primary_domain || "";

  const [domain, setDomain] = useState(initialDomain);
  const [client, setClient] = useState<"snappymail" | "roundcube">("snappymail");
  const [enableSsl, setEnableSsl] = useState(true);
  const [certbotEmail, setCertbotEmail] = useState("");

  const [building, setBuilding] = useState(false);
  const [applying, setApplying] = useState(false);
  const [plan, setPlan] = useState<WebmailPlan | null>(null);
  const [deployedUrl, setDeployedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const domainOptions = Array.from(
    new Set(
      [focusedSite?.primary_domain, ...discoveredDomains.map((d) => d.primary_domain)].filter(
        (d): d is string => Boolean(d)
      )
    )
  );

  async function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    const cleanDomain = domain.trim().toLowerCase();
    if (!cleanDomain.includes(".")) {
      setError("Select or enter a domain first (e.g. example.com).");
      return;
    }
    setBuilding(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await buildWebmailPlan({
        domain: cleanDomain,
        client,
        enable_ssl: enableSsl,
        certbot_email: enableSsl ? certbotEmail.trim() : undefined,
      });
      setPlan(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuilding(false);
    }
  }

  async function handleDeploy() {
    if (!activeServer || !plan) return;
    setApplying(true);
    setError(null);
    setStatusMsg(null);
    try {
      onLog?.(
        "webmail",
        `Installing ${plan.client} webmail at ${plan.webmail_domain} on ${activeServer.host}...`,
        false
      );
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: plan.wrapped_execution_script,
      });
      setDeployedUrl(plan.webmail_url);
      setStatusMsg(`✓ ${plan.summary}`);
      onLog?.("webmail", `Webmail is live: ${plan.webmail_url}`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("webmail-error", msg, true);
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-3">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            One-Click Modern Webmail (SnappyMail &amp; Roundcube)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Deploy <code className="text-cyan-300">webmail.&lt;domain&gt;</code> with PHP-FPM + Nginx,
            pre-configured IMAP (127.0.0.1:993 SSL) &amp; SMTP (127.0.0.1:587 STARTTLS), and optional
            Let&apos;s Encrypt SSL — Plan-Diff-Approve before anything runs.
          </p>
        </div>
        {deployedUrl && (
          <a
            href={deployedUrl}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-3.5 py-2 font-mono text-xs font-bold text-emerald-200 hover:bg-emerald-500/30"
          >
            Open Webmail ↗
          </a>
        )}
      </div>

      {/* Client choice */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setClient("snappymail")}
          className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
            client === "snappymail"
              ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
              : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-cyan-500/40"
          }`}
        >
          <div className="font-bold">SnappyMail (Recommended)</div>
          <div className="mt-1 text-[11px] text-slate-400">
            Lightweight modern webmail, zero database required, fastest install &amp; updates.
          </div>
        </button>
        <button
          type="button"
          onClick={() => setClient("roundcube")}
          className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
            client === "roundcube"
              ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
              : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-cyan-500/40"
          }`}
        >
          <div className="font-bold">Roundcube</div>
          <div className="mt-1 text-[11px] text-slate-400">
            Classic full-featured webmail on SQLite (roundcube-core + roundcube-sqlite3, no MySQL needed).
          </div>
        </button>
      </div>

      {/* Domain + SSL form */}
      <form onSubmit={handlePreview} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="sm:col-span-4">
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Mail Domain (deploys at webmail.&lt;domain&gt;)
          </label>
          {domainOptions.length > 0 ? (
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
            >
              {domainOptions.map((d) => (
                <option key={d} value={d}>
                  {d} → webmail.{d}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="example.com"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
            />
          )}
        </div>

        <div className="sm:col-span-5">
          <label className="inline-flex items-center gap-2 font-mono text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={enableSsl}
              onChange={(e) => setEnableSsl(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-cyan-400"
            />
            Issue Let&apos;s Encrypt HTTPS (certbot --nginx)
          </label>
          {enableSsl && (
            <input
              type="email"
              value={certbotEmail}
              onChange={(e) => setCertbotEmail(e.target.value)}
              placeholder="Admin email for renewal alerts (required for SSL)"
              className="mt-1.5 w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
            />
          )}
        </div>

        <div className="sm:col-span-3 flex items-end">
          <button
            type="submit"
            disabled={building || !activeServer}
            className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
          >
            {building ? "Generating Plan..." : "Preview Install Plan"}
          </button>
        </div>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {statusMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3 font-mono text-xs text-emerald-300">
          {statusMsg}
        </div>
      )}

      {/* Plan-Diff-Approve Card */}
      {plan && (
        <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">{plan.summary}</span>
            <span className="text-[11px] text-slate-400">Target: {plan.web_root}</span>
          </div>

          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1">
            {plan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>

          {activeServer && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={applying}
                onClick={handleDeploy}
                className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              >
                {applying
                  ? "Installing Webmail..."
                  : `Approve & Install ${
                      plan.client === "snappymail" ? "SnappyMail" : "Roundcube"
                    } on ${activeServer.host}`}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
