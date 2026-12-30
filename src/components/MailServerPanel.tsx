"use client";

import React, { useEffect, useState } from "react";
import {
  DomainMailDnsRecords,
  DomainSite,
  generateDomainDkimAndDns,
  installServerMailStack,
  MailStackReport,
  scanServerMailStack,
  ServerProfile,
  restartMailService,
  publishMailAutoconfig,
  renderMailAutoconfigXml,
} from "@/lib/tauri-bridge";
import {
  buildAppleMobileConfigXml,
  triggerFileDownload,
} from "@/lib/mail-autoconnect";

interface MailServerPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function MailServerPanel({
  activeServer,
  discoveredDomains = [],
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: MailServerPanelProps) {
  const [report, setReport] = useState<MailStackReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-Click Mail Stack Installer State
  const [mailHostname, setMailHostname] = useState("");
  const [installingStack, setInstallingStack] = useState(false);

  // DKIM + SPF + DMARC DNS Generator State
  const [dkimDomain, setDkimDomain] = useState("");
  const [injectBind9, setInjectBind9] = useState(true);
  const [generatingDns, setGeneratingDns] = useState(false);
  const [dnsRecords, setDnsRecords] = useState<DomainMailDnsRecords | null>(null);

  const [restartingSvc, setRestartingSvc] = useState<string | null>(null);

  // Device Auto-Connect (well-known Autoconfig XML + Apple .mobileconfig) State
  const [acDomain, setAcDomain] = useState("");
  const [acMailbox, setAcMailbox] = useState("");
  const [acDisplayName, setAcDisplayName] = useState("");
  const [acPreviewXml, setAcPreviewXml] = useState<string | null>(null);
  const [acBuildingPreview, setAcBuildingPreview] = useState(false);
  const [acPublishing, setAcPublishing] = useState(false);
  const [acNotice, setAcNotice] = useState<string | null>(null);
  const [acError, setAcError] = useState<string | null>(null);

  const effectiveAcDomain =
    acDomain.trim().toLowerCase() ||
    focusedSite?.primary_domain.toLowerCase() ||
    discoveredDomains[0]?.primary_domain.toLowerCase() ||
    "";
  const effectiveAcHost =
    mailHostname.trim().toLowerCase() ||
    (effectiveAcDomain ? `mail.${effectiveAcDomain}` : "");
  const mailboxOptions = (report?.mailboxes ?? []).map((m) => m.email);

  async function handlePreviewAutoconfig() {
    if (!effectiveAcDomain.includes(".")) {
      setAcError("Select or enter a mail domain first (e.g. yourdomain.com).");
      return;
    }
    setAcBuildingPreview(true);
    setAcError(null);
    setAcNotice(null);
    try {
      const xml = await renderMailAutoconfigXml({
        domain: effectiveAcDomain,
        mail_hostname: effectiveAcHost || undefined,
      });
      setAcPreviewXml(xml);
    } catch (err) {
      setAcError(err instanceof Error ? err.message : String(err));
    } finally {
      setAcBuildingPreview(false);
    }
  }

  async function handlePublishAutoconfig() {
    if (!activeServer || !effectiveAcDomain.includes(".")) return;
    setAcPublishing(true);
    setAcError(null);
    setAcNotice(null);
    try {
      const msg = await publishMailAutoconfig({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: effectiveAcDomain,
        mail_hostname: effectiveAcHost || undefined,
      });
      setAcNotice(msg);
      onLog?.("mail", msg, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAcError(msg);
      onLog?.("mail-error", msg, true);
    } finally {
      setAcPublishing(false);
    }
  }

  function handleDownloadAppleProfile() {
    const email = acMailbox.trim().toLowerCase();
    if (!email.includes("@")) {
      setAcError(
        "Select or enter a mailbox email address first (e.g. info@yourdomain.com)."
      );
      return;
    }
    const [user, domain] = email.split("@");
    const host = effectiveAcHost || `mail.${domain}`;
    const xml = buildAppleMobileConfigXml({
      email,
      user,
      domain,
      mailHost: host,
      displayName: acDisplayName.trim() || undefined,
    });
    triggerFileDownload(
      `${user}_${domain}.mobileconfig`,
      xml,
      "application/x-apple-aspen-config"
    );
    setAcError(null);
    setAcNotice(
      `Apple .mobileconfig generated for ${email} (IMAP ${host}:993 SSL / SMTP ${host}:587 STARTTLS).`
    );
    onLog?.("mail", `Generated iOS/iPadOS/macOS .mobileconfig for ${email}`, false);
  }

  async function handleRestartService(
    svc: "postfix" | "dovecot" | "opendkim"
  ) {
    if (!activeServer) return;
    setRestartingSvc(svc);
    setError(null);
    try {
      const msg = await restartMailService({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        service: svc,
      });
      onLog?.("mail", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("mail-error", msg, true);
    } finally {
      setRestartingSvc(null);
    }
  }

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanServerMailStack({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
      const defaultDomain =
        focusedSite?.primary_domain || discoveredDomains[0]?.primary_domain;
      if (defaultDomain) {
        if (!mailHostname) setMailHostname(`mail.${defaultDomain}`);
        if (!dkimDomain) setDkimDomain(defaultDomain);
        if (!acDomain) setAcDomain(defaultDomain);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Auto-scan and pre-focus the domain when arriving from the Site Cockpit deep-link.
  useEffect(() => {
    if (!activeServer || !focusedSite) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDkimDomain(focusedSite.primary_domain);
    setMailHostname(`mail.${focusedSite.primary_domain}`);
    setAcDomain(focusedSite.primary_domain);
    handleScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSite?.primary_domain]);

  async function handleInstallMailStack(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !mailHostname.trim()) return;
    setInstallingStack(true);
    setError(null);
    try {
      const msg = await installServerMailStack({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        mail_hostname: mailHostname.trim().toLowerCase(),
      });
      onLog?.("mail", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("mail-error", msg, true);
    } finally {
      setInstallingStack(false);
    }
  }

  async function handleGenerateDkimDns(e: React.FormEvent) {
    e.preventDefault();
    const dom =
      dkimDomain.trim().toLowerCase() ||
      focusedSite?.primary_domain.toLowerCase() ||
      discoveredDomains[0]?.primary_domain ||
      "";
    const ip = report?.primary_ip || activeServer?.host || "";
    if (!activeServer || !dom || !ip) return;

    setGeneratingDns(true);
    setError(null);
    try {
      const records = await generateDomainDkimAndDns({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: dom,
        server_ip: ip,
        inject_bind9: injectBind9,
      });
      setDnsRecords(records);
      onLog?.(
        "mail",
        `Generated 2048-bit DKIM, SPF & DMARC records for ${dom}${
          records.injected_into_bind9 ? " (synced to BIND9)" : ""
        }.`,
        false
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("mail-error", msg, true);
    } finally {
      setGeneratingDns(false);
    }
  }

  const stackInstalled =
    Boolean(report?.postfix_installed) && Boolean(report?.dovecot_installed);

  const dkimDomainOptions = Array.from(
    new Set([
      ...(focusedSite ? [focusedSite.primary_domain] : []),
      ...discoveredDomains.map((d) => d.primary_domain),
    ])
  );

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Email Server Stack (Postfix + Dovecot + OpenDKIM &amp; Mail DNS)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Manage isolated domain mailboxes, 2048-bit DKIM signing, SPF/DMARC DNS records, and PTR reverse-DNS health.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Audit the Postfix, Dovecot, OpenDKIM, and mail DNS posture for ${activeServer?.host} (check MX, SPF, DKIM, DMARC, PTR reverse DNS, and ports 25/465/587):`,
                  JSON.stringify({ mailHostname, dkimDomain, report, dnsRecords }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Audit Mail Stack
            </button>
          )}
          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "Refresh Mail" : "Scan Mail Stack"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Daemon Status & PTR Reverse DNS Bar */}
      {report && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 font-mono text-xs">
          {(
            [
              {
                id: "postfix" as const,
                label: "Postfix (SMTP)",
                installed: report.postfix_installed,
                running: report.postfix_running,
              },
              {
                id: "dovecot" as const,
                label: "Dovecot (IMAP)",
                installed: report.dovecot_installed,
                running: report.dovecot_running,
              },
              {
                id: "opendkim" as const,
                label: "OpenDKIM",
                installed: report.opendkim_installed,
                running: report.opendkim_running,
              },
            ] as const
          ).map((svc) => (
            <div
              key={svc.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#060a15] p-3"
            >
              <div>
                <div className="text-[10px] uppercase text-slate-400">
                  {svc.label}
                </div>
                <div
                  className={`mt-1 font-bold ${
                    svc.running ? "text-emerald-400" : "text-amber-300"
                  }`}
                >
                  {svc.running
                    ? "● Active"
                    : svc.installed
                    ? "Stopped"
                    : "Not Installed"}
                </div>
              </div>

              {svc.installed && (
                <button
                  type="button"
                  disabled={restartingSvc !== null}
                  onClick={() => handleRestartService(svc.id)}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2 py-1 text-[10px] text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
                >
                  {restartingSvc === svc.id
                    ? "..."
                    : svc.running
                    ? "Restart"
                    : "Start"}
                </button>
              )}
            </div>
          ))}

          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
            <div className="text-[10px] uppercase text-slate-400">
              Reverse DNS (PTR)
            </div>
            <div
              className="mt-1 truncate font-bold text-cyan-300"
              title={report.ptr_hostname}
            >
              {report.ptr_hostname}
            </div>
          </div>
        </div>
      )}

      {/* One-Click Full Mail Stack Installer if Missing */}
      {report && !stackInstalled && (
        <form
          onSubmit={handleInstallMailStack}
          className="rounded-lg border border-emerald-500/35 bg-[#050811] p-4 space-y-3"
        >
          <div className="font-mono text-xs font-bold uppercase text-emerald-300">
            Install Complete Mail Stack (Postfix + Dovecot + OpenDKIM)
          </div>
          <p className="text-xs text-slate-400">
            Sets up isolated virtual Maildirs (<code className="text-cyan-400">/var/mail/vhosts</code>), Dovecot SASL auth, OpenDKIM signing, and opens ports 25, 587 &amp; 993 in UFW.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={mailHostname}
              onChange={(e) => setMailHostname(e.target.value)}
              placeholder="yourdomain.com"
              className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={installingStack || !mailHostname.includes(".")}
              className="rounded border border-emerald-400/60 bg-emerald-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
            >
              {installingStack ? "Installing Mail Stack..." : "Install Mail Server"}
            </button>
          </div>
        </form>
      )}

      {/* DKIM Key + SPF + DMARC DNS Generator & BIND9 Sync */}
      {report && (
        <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
            Domain Mail Security: 2048-Bit DKIM, SPF &amp; DMARC DNS Generator
          </div>

          <form
            onSubmit={handleGenerateDkimDns}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-center"
          >
            <div className="sm:col-span-5">
              {dkimDomainOptions.length > 0 ? (
                <select
                  value={dkimDomain || focusedSite?.primary_domain || dkimDomainOptions[0]}
                  onChange={(e) => setDkimDomain(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                >
                  {dkimDomainOptions.map((domainOption) => (
                    <option key={domainOption} value={domainOption}>
                      {domainOption}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={dkimDomain}
                  onChange={(e) => setDkimDomain(e.target.value)}
                  placeholder="yourdomain.com"
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              )}
            </div>

            <div className="sm:col-span-4">
              <label className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={injectBind9}
                  onChange={(e) => setInjectBind9(e.target.checked)}
                />
                Auto-add to local BIND9 zone
              </label>
            </div>

            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={generatingDns || !report.opendkim_installed}
                className="w-full rounded border border-cyan-400/60 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
              >
                {generatingDns ? "Generating..." : "Generate DKIM & DNS"}
              </button>
            </div>
          </form>

          {dnsRecords && (
            <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-[#03050a] p-3.5 font-mono text-[11px]">
              <div className="flex items-center justify-between text-emerald-300 font-bold">
                <span>DNS Records for {dnsRecords.domain}</span>
                <span>
                  {dnsRecords.injected_into_bind9
                    ? "✓ Synced to Local BIND9 Zone"
                    : "Copy to External DNS Provider"}
                </span>
              </div>
              <div className="space-y-1.5 text-slate-300 break-all">
                <div><span className="text-cyan-400">A:</span> mail  IN  A  {dnsRecords.server_ip}</div>
                <div><span className="text-cyan-400">MX:</span> {dnsRecords.mx_record}</div>
                <div><span className="text-cyan-400">SPF:</span> {dnsRecords.spf_record}</div>
                <div><span className="text-cyan-400">DKIM:</span> {dnsRecords.dkim_txt_record}</div>
                <div><span className="text-cyan-400">DMARC:</span> {dnsRecords.dmarc_record}</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Device Auto-Connect Setup: well-known Autoconfig XML + Apple .mobileconfig */}
      <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
            Device Auto-Connect Setup (Thunderbird / Android / Apple)
          </div>
          <span className="font-mono text-[10px] text-slate-500">
            IMAP 993 SSL • SMTP 587 STARTTLS
          </span>
        </div>
        <p className="text-xs text-slate-400">
          Publishes{" "}
          <code className="text-cyan-400">
            https://{effectiveAcDomain || "yourdomain.com"}/.well-known/autoconfig/mail/config-v1.1.xml
          </code>{" "}
          on the domain&apos;s Nginx vhost so Thunderbird, Android &amp; desktop clients
          auto-detect <code className="text-cyan-400">{effectiveAcHost || "mail.yourdomain.com"}</code>{" "}
          using just the email address and password. Apple users can download a one-tap{" "}
          <code className="text-cyan-400">.mobileconfig</code> profile below.
        </p>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Mail Domain (publishes autoconfig on its Nginx vhost)
            </label>
            {dkimDomainOptions.length > 0 ? (
              <select
                value={acDomain || focusedSite?.primary_domain || dkimDomainOptions[0]}
                onChange={(e) => setAcDomain(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                {dkimDomainOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={acDomain}
                onChange={(e) => setAcDomain(e.target.value)}
                placeholder="yourdomain.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            )}
          </div>
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Mail Server Hostname (IMAP/SMTP)
            </label>
            <input
              type="text"
              value={mailHostname}
              onChange={(e) => setMailHostname(e.target.value)}
              placeholder={
                effectiveAcDomain ? `mail.${effectiveAcDomain}` : "mail.yourdomain.com"
              }
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="button"
              disabled={acBuildingPreview || !effectiveAcDomain.includes(".")}
              onClick={handlePreviewAutoconfig}
              className="w-full rounded border border-slate-600 bg-slate-800/80 px-3 py-1.5 font-mono text-xs font-bold text-slate-200 hover:border-cyan-400/60 hover:text-cyan-200 disabled:opacity-40 cursor-pointer"
            >
              {acBuildingPreview ? "Rendering..." : "Preview XML"}
            </button>
          </div>
          <div className="sm:col-span-2">
            <button
              type="button"
              disabled={acPublishing || !activeServer || !effectiveAcDomain.includes(".")}
              onClick={handlePublishAutoconfig}
              className="w-full rounded border border-cyan-400/60 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
            >
              {acPublishing ? "Publishing..." : "Publish Autoconfig"}
            </button>
          </div>
        </div>

        {acPreviewXml && (
          <pre className="max-h-56 overflow-auto rounded border border-slate-800 bg-[#03050a] p-2.5 font-mono text-[10px] text-cyan-200">
            {acPreviewXml}
          </pre>
        )}

        {acError && (
          <div className="rounded border border-rose-500/40 bg-rose-950/40 p-2.5 font-mono text-[11px] text-rose-300">
            {acError}
          </div>
        )}
        {acNotice && (
          <div className="rounded border border-emerald-500/40 bg-emerald-950/30 p-2.5 font-mono text-[11px] text-emerald-300">
            {acNotice}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 border-t border-slate-800/80 pt-3 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Mailbox for Apple .mobileconfig
            </label>
            {mailboxOptions.length > 0 ? (
              <select
                value={acMailbox || mailboxOptions[0]}
                onChange={(e) => setAcMailbox(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                {mailboxOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={acMailbox}
                onChange={(e) => setAcMailbox(e.target.value)}
                placeholder="info@yourdomain.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            )}
          </div>
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Sender Display Name (optional)
            </label>
            <input
              type="text"
              value={acDisplayName}
              onChange={(e) => setAcDisplayName(e.target.value)}
              placeholder="Company Support"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <button
              type="button"
              onClick={handleDownloadAppleProfile}
              className="w-full rounded border border-emerald-400/60 bg-emerald-500/20 px-3 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 cursor-pointer"
            >
              Download Apple .mobileconfig
            </button>
          </div>
        </div>
        <p className="font-mono text-[10px] text-slate-500">
          iPhone / iPad / Mac: AirDrop or email the .mobileconfig, tap Install, then enter
          the mailbox password once (IMAP {effectiveAcHost || "mail.yourdomain.com"}:993 SSL,
          SMTP :587 STARTTLS).
          {report && report.mailboxes.length === 0
            ? " Scan the mail stack to list existing mailboxes automatically, or type any address."
            : ""}
        </p>
      </div>
    </section>
  );
}
