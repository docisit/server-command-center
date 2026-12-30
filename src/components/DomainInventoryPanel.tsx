"use client";

import React, { useEffect, useState } from "react";
import {
  deleteServerDomain,
  DomainInventoryReport,
  DomainSite,
  listServerIps,
  provisionServerDomain,
  scanServerDomains,
  ServerIpList,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface DomainInventoryPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  selectedDomain?: DomainSite | null;
  onSelectDomain?: (site: DomainSite | null) => void;
  onOpenDomainFiles?: (site: DomainSite) => void;
  onOpenImporter?: (domain: string, targetDir: string) => void;
  onReportLoaded?: (report: DomainInventoryReport) => void;
  onSelectDomainForAudit?: (site: DomainSite) => void;
  onLog?: (step: string, line: string, isError?: boolean) => void;
}

type WizardMode = "primary" | "subdomain";
type IsolationMode = "isolated" | "shared";
type StarterKind = "website" | "app" | "import";

function sanitizeLinuxUser(fqdn: string): string {
  let user = fqdn
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!user) return "site";
  if (/^[0-9]/.test(user)) user = `s${user}`;
  return user.slice(0, 32);
}

export default function DomainInventoryPanel({
  activeServer,
  discoveredDomains = [],
  selectedDomain = null,
  onSelectDomain,
  onOpenDomainFiles,
  onOpenImporter,
  onReportLoaded,
  onSelectDomainForAudit,
  onLog,
}: DomainInventoryPanelProps) {

  const [report, setReport] = useState<DomainInventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [lastScanned, setLastScanned] = useState<string | null>(null);

  // + Unified Create Website or Subdomain Wizard State
  const [showWizard, setShowWizard] = useState(false);
  const [wizardMode, setWizardMode] = useState<WizardMode>("primary");
  const [newDomain, setNewDomain] = useState("");
  const [parentDomain, setParentDomain] = useState("");
  const [subPrefix, setSubPrefix] = useState("");
  const [isolationMode, setIsolationMode] = useState<IsolationMode>("isolated");
  const [starterKind, setStarterKind] = useState<StarterKind>("website");
  const [websiteEngine, setWebsiteEngine] = useState<"html" | "php">("html");
  const [bindIp, setBindIp] = useState("");
  const [ipList, setIpList] = useState<ServerIpList | null>(null);
  const [loadingIps, setLoadingIps] = useState(false);
  const [ipError, setIpError] = useState<string | null>(null);
  const [includeWww, setIncludeWww] = useState(true);
  const [ownerUser, setOwnerUser] = useState("");
  const [proxyPort, setProxyPort] = useState("3000");
  const [createDnsZone, setCreateDnsZone] = useState(false);
  const [targetIp, setTargetIp] = useState("");
  const [enableSsl, setEnableSsl] = useState(true);
  const [certbotEmail, setCertbotEmail] = useState("");
  const [showConfigPreview, setShowConfigPreview] = useState(false);
  const [provisioning, setProvisioning] = useState(false);

  const parentCandidates = (
    discoveredDomains.length > 0 ? discoveredDomains : report?.sites ?? []
  ).filter((s) => !s.primary_domain.startsWith("www."));

  const computedFqdn =
    wizardMode === "subdomain"
      ? subPrefix.trim() && parentDomain
        ? `${subPrefix.trim().toLowerCase()}.${parentDomain.toLowerCase()}`
        : ""
      : newDomain.trim().toLowerCase();

  const parentSite =
    parentCandidates.find((s) => s.primary_domain === parentDomain) || null;

  const sanitizedFqdn = computedFqdn ? sanitizeLinuxUser(computedFqdn) : "";

  const usesSharedParent =
    wizardMode === "subdomain" && isolationMode === "shared" && Boolean(parentSite);

  const effectiveOwner = usesSharedParent
    ? parentSite?.owner_user || activeServer?.username || "sysadmin"
    : ownerUser.trim() || sanitizedFqdn || activeServer?.username || "sysadmin";

  const siteBaseDir = usesSharedParent
    ? `/var/www/${parentDomain}/subdomains/${subPrefix.trim().toLowerCase()}`
    : `/var/www/${computedFqdn || "<fqdn>"}`;

  const computedSiteRoot =
    starterKind === "app" ? `${siteBaseDir}/app` : `${siteBaseDir}/public_html`;

  const effectiveIp = targetIp || activeServer?.host || "";

  // Load every global server IP for the Bind IP dropdown when the wizard opens.
  useEffect(() => {
    if (!showWizard || !activeServer) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadingIps(true);
    setIpError(null);
    listServerIps({
      host: activeServer.host,
      port: activeServer.port,
      username: activeServer.username,
      key_id: activeServer.key_id,
    })
      .then((res) => {
        if (!cancelled) setIpList(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setIpError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingIps(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWizard, activeServer?.host]);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const result = await scanServerDomains({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(result);
      onReportLoaded?.(result);
      setLastScanned(new Date().toLocaleTimeString());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleProvisionDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !computedFqdn) return;
    setProvisioning(true);
    setError(null);
    try {
      const starter: "index-html" | "index-php" | "app-dir" | "none" =
        starterKind === "app"
          ? "app-dir"
          : starterKind === "import"
          ? "none"
          : websiteEngine === "php"
          ? "index-php"
          : "index-html";
      const msg = await provisionServerDomain({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        request: {
          domain: computedFqdn,
          include_www: wizardMode === "primary" && includeWww,
          owner_user: effectiveOwner,
          site_type: starterKind === "app" ? "proxy" : "static",
          proxy_port: starterKind === "app" ? Number(proxyPort) || 3000 : undefined,
          create_dns_zone: createDnsZone,
          target_ip: createDnsZone ? effectiveIp : undefined,
          enable_ssl: enableSsl,
          certbot_email: enableSsl ? certbotEmail.trim() : undefined,
          bind_ip: bindIp || undefined,
          site_root: computedSiteRoot,
          create_user: !usesSharedParent,
          starter,
        },
      });
      onLog?.("provision", msg, false);
      const importedDomain = computedFqdn;
      const importedRoot = computedSiteRoot;
      setNewDomain("");
      setSubPrefix("");
      setShowWizard(false);
      await handleScan();
      if (starterKind === "import") {
        onLog?.(
          "migrator",
          `Scaffolding ready for ${importedDomain} — opening Migration Importer (target: ${importedRoot}).`,
          false
        );
        onOpenImporter?.(importedDomain, importedRoot);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("provision-error", msg, true);
    } finally {
      setProvisioning(false);
    }
  }

  const previewDomain = computedFqdn || "example.com";
  const previewServerNames =
    wizardMode === "primary" && includeWww && !previewDomain.startsWith("www.")
      ? `${previewDomain} www.${previewDomain}`
      : previewDomain;
  const previewListen = bindIp
    ? `listen ${bindIp.includes(":") ? `[${bindIp}]` : bindIp}:80;`
    : "listen 80;\n    listen [::]:80;";
  const previewRoot =
    computedFqdn ? computedSiteRoot : `/var/www/${previewDomain}/public_html`;

  const nginxPreviewText = `server {
    ${previewListen}
    server_name ${previewServerNames};

    # Block .env & .git while allowing Certbot ACME
    location ~ /\\.(?!well-known) { deny all; }

${
  starterKind === "app"
    ? `    location / {
        proxy_pass http://127.0.0.1:${Number(proxyPort) || 3000};
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }`
    : `    root ${previewRoot};
    index index.html index.htm index.php;
    location / { try_files $uri $uri/ =404; }`
}
}`;

  const filteredSites =
    report?.sites.filter((site) => {
      const q = filter.toLowerCase().trim();
      if (!q) return true;
      return (
        site.primary_domain.toLowerCase().includes(q) ||
        site.aliases.some((a) => a.toLowerCase().includes(q)) ||
        site.upstream_or_root.toLowerCase().includes(q)
      );
    }) ?? [];

  function renderSslBadge(site: DomainSite) {
    switch (site.ssl_status) {
      case "valid":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            SSL Valid
            {site.ssl_days_remaining !== null && ` • ${site.ssl_days_remaining}d`}
          </span>
        );
      case "expiring":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
            Expiring Soon
            {site.ssl_days_remaining !== null && ` • ${site.ssl_days_remaining}d`}
          </span>
        );
      case "expired":
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-0.5 text-xs font-medium text-rose-300">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            SSL Expired
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-600/50 bg-slate-800/70 px-2.5 py-0.5 text-xs font-medium text-slate-400">
            HTTP Only (No SSL)
          </span>
        );
    }
  }

  const [confirmDeleteDomain, setConfirmDeleteDomain] = useState<string | null>(null);
const [removeDnsWithDomain, setRemoveDnsWithDomain] = useState(false);
const [deletingDomain, setDeletingDomain] = useState(false);

async function handleDeleteDomain(domain: string) {
  if (!activeServer) return;
  setDeletingDomain(true);
  setError(null);
  try {
    const msg = await deleteServerDomain({
      host: activeServer.host,
      port: activeServer.port,
      username: activeServer.username,
      key_id: activeServer.key_id,
      domain,
      remove_dns_zone: removeDnsWithDomain,
    });
    onLog?.("domains", msg, false);
    setConfirmDeleteDomain(null);
    setRemoveDnsWithDomain(false);
    await handleScan();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setError(msg);
    onLog?.("domains-error", msg, true);
  } finally {
    setDeletingDomain(false);
  }
}


  return (
    <section className="rounded-xl border border-cyan-500/25 bg-slate-950/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.08)] space-y-4">
      {/* Header & Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-cyan-500/15 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-semibold tracking-wide text-cyan-300">
              Domain, Nginx &amp; SSL Inventory
            </h2>
            {activeServer && (
              <span className="rounded border border-cyan-500/30 bg-cyan-950/50 px-2 py-0.5 font-mono text-xs text-cyan-200">
                {activeServer.label} ({activeServer.host})
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Live discovery &amp; automated Nginx + DNS + Certbot provisioning
            {lastScanned && ` • Last scanned at ${lastScanned}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowWizard((v) => !v)}
            disabled={!activeServer}
            className="rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3.5 py-2 font-mono text-xs font-bold uppercase tracking-wider text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            {showWizard ? "✕ Close Wizard" : "+ New Website / Subdomain"}
          </button>

          <button
            type="button"
            onClick={handleScan}
            disabled={!activeServer || loading}
            className="inline-flex items-center gap-2 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 transition hover:bg-cyan-500/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "⟳ Rescan Domains" : "⟳ Scan Domains"}
          </button>
        </div>
      </div>

      {/* Unified Create Website or Subdomain Wizard */}
      {showWizard && activeServer && (
        <form
          onSubmit={handleProvisionDomain}
          className="rounded-xl border border-emerald-500/35 bg-[#050811] p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div>
              <div className="font-mono text-xs font-bold uppercase tracking-wider text-emerald-300">
                Create Website or Subdomain Wizard
              </div>
              <div className="text-[11px] text-slate-400">
                IP binding, Linux user isolation, directory scaffolding &amp; Plesk-style starters — validated with{" "}
                <code className="text-cyan-400">nginx -t</code> and auto-rolled back on failure.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowConfigPreview((v) => !v)}
              className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
            >
              {showConfigPreview ? "Hide Nginx Preview" : "Preview Nginx Config"}
            </button>
          </div>

          {/* Mode Toggle: Primary Domain vs Subdomain */}
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="text-[11px] uppercase tracking-wider text-slate-400">Mode:</span>
            <button
              type="button"
              onClick={() => setWizardMode("primary")}
              className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
                wizardMode === "primary"
                  ? "border-cyan-400 bg-cyan-500/25 text-cyan-200 font-bold"
                  : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-cyan-500/40"
              }`}
            >
              Primary Domain
            </button>
            <button
              type="button"
              onClick={() => {
                setWizardMode("subdomain");
                if (!parentDomain && parentCandidates.length > 0) {
                  setParentDomain(parentCandidates[0].primary_domain);
                }
              }}
              className={`rounded-lg border px-3 py-1.5 cursor-pointer ${
                wizardMode === "subdomain"
                  ? "border-cyan-400 bg-cyan-500/25 text-cyan-200 font-bold"
                  : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-cyan-500/40"
              }`}
            >
              Subdomain
            </button>
            {wizardMode === "subdomain" && parentCandidates.length === 0 && (
              <span className="text-[11px] text-amber-300">
                Scan domains first so the Parent Domain dropdown is populated.
              </span>
            )}
          </div>

          {wizardMode === "primary" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="block font-mono text-[11px] text-slate-400 mb-1">
                  Primary Domain Name
                </label>
                <input
                  type="text"
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  placeholder="e.g. mynewsite.com"
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWww}
                    onChange={(e) => setIncludeWww(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                  />
                  Include www.{newDomain.trim() || "domain"} alias
                </label>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="block font-mono text-[11px] text-slate-400 mb-1">
                  Parent Domain
                </label>
                <select
                  value={parentDomain}
                  onChange={(e) => setParentDomain(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="">-- Select parent domain --</option>
                  {parentCandidates.map((d) => (
                    <option key={d.primary_domain} value={d.primary_domain}>
                      {d.primary_domain} (owner: {d.owner_user})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-mono text-[11px] text-slate-400 mb-1">
                  Subdomain Prefix
                </label>
                <input
                  type="text"
                  value={subPrefix}
                  onChange={(e) => setSubPrefix(e.target.value)}
                  placeholder="e.g. shop"
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div className="flex items-end">
                <div className="w-full rounded border border-cyan-500/30 bg-cyan-950/20 px-3 py-1.5 font-mono text-[11px] text-cyan-200">
                  Live FQDN:{" "}
                  <span className="font-bold">
                    {computedFqdn ||
                      (parentDomain ? `<prefix>.${parentDomain}` : "<prefix>.<parent>")}
                  </span>
                </div>
              </div>
            </div>
          )}

          {wizardMode === "subdomain" && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setIsolationMode("isolated")}
                className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
                  isolationMode === "isolated" || !parentSite
                    ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                    : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-cyan-500/40"
                }`}
              >
                <div className="font-bold">Isolated User &amp; Root (Recommended)</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Dedicated system user{" "}
                  <code className="text-cyan-300">{sanitizedFqdn || "<sanitized_fqdn>"}</code> and{" "}
                  <code className="text-cyan-300">
                    /var/www/{computedFqdn || "<fqdn>"}/public_html
                  </code>{" "}
                  so the subdomain can be backed up and migrated independently across the fleet.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setIsolationMode("shared")}
                disabled={!parentSite}
                className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  isolationMode === "shared" && parentSite
                    ? "border-cyan-400 bg-cyan-500/15 text-cyan-200"
                    : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-cyan-500/40"
                }`}
              >
                <div className="font-bold">Shared Parent User</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Reuses{" "}
                  <code className="text-cyan-300">{parentSite?.owner_user || "<parent_owner>"}</code>{" "}
                  and places files at{" "}
                  <code className="text-cyan-300">
                    /var/www/{parentDomain || "<parent>"}/subdomains/
                    {subPrefix.trim() || "<prefix>"}/public_html
                  </code>
                </div>
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Bind IP Address (Nginx listen)
              </label>
              <select
                value={bindIp}
                onChange={(e) => setBindIp(e.target.value)}
                disabled={loadingIps}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
              >
                <option value="">All Server IPs (*)</option>
                {(ipList?.ipv4 ?? []).map((ip) => (
                  <option key={ip} value={ip}>
                    {ip} (IPv4{ip === ipList?.primary_ipv4 ? " • primary" : ""})
                  </option>
                ))}
                {(ipList?.ipv6 ?? []).map((ip) => (
                  <option key={ip} value={ip}>
                    {ip} (IPv6)
                  </option>
                ))}
              </select>
              {loadingIps && (
                <div className="mt-1 font-mono text-[10px] text-slate-500">
                  Detecting server IP addresses...
                </div>
              )}
              {ipError && (
                <div className="mt-1 font-mono text-[10px] text-amber-300">
                  IP probe failed ({ipError}) — defaulting to all interfaces.
                </div>
              )}
            </div>

            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                {usesSharedParent
                  ? "Owning Linux User (Shared Parent)"
                  : "Owning Linux User (Isolated)"}
              </label>
              <input
                type="text"
                value={effectiveOwner}
                onChange={(e) => setOwnerUser(e.target.value)}
                disabled={usesSharedParent}
                placeholder={sanitizedFqdn || activeServer?.username || "ubuntu"}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="flex items-end">
              <div className="w-full rounded border border-slate-800 bg-[#080d1a] px-3 py-1.5 font-mono text-[10px] text-slate-400">
                Site Root:{" "}
                <span className="break-all text-cyan-300">{computedSiteRoot}</span>
              </div>
            </div>
          </div>

          {/* Plesk-Style Project Starter Choice */}
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
              Project Starter
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => setStarterKind("website")}
                className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
                  starterKind === "website"
                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-emerald-500/40"
                }`}
              >
                <div className="font-bold">A — Create Website (Static / PHP)</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Scaffolds public_html/, writes a clean starter index file, sets strict{" "}
                  <code>chown</code> + <code>chmod 750</code>, and binds a web-root Nginx server
                  block to the chosen IP.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setStarterKind("app")}
                className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
                  starterKind === "app"
                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-emerald-500/40"
                }`}
              >
                <div className="font-bold">B — Create App (Node.js / Python / Docker Proxy)</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Scaffolds app/, configures Nginx <code>proxy_pass</code> to your local upstream
                  port bound to the chosen IP, and sets folder ownership to the site owner.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setStarterKind("import")}
                className={`rounded-lg border p-3 text-left font-mono text-xs cursor-pointer transition ${
                  starterKind === "import"
                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-emerald-500/40"
                }`}
              >
                <div className="font-bold">C — Import Website Backup</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Creates the user / directory / Nginx scaffolding, then jumps to the Migration
                  Importer (Tab 1) pre-filled with the new domain and target directory for Plesk,
                  cPanel, Virtualmin or .scc archives.
                </div>
              </button>
            </div>

            {starterKind === "website" && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-[#080d1a] p-3 font-mono text-xs">
                <span className="text-[11px] text-slate-400">Starter page:</span>
                <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="radio"
                    name="website-engine"
                    checked={websiteEngine === "html"}
                    onChange={() => setWebsiteEngine("html")}
                  />
                  Static HTML (index.html)
                </label>
                <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="radio"
                    name="website-engine"
                    checked={websiteEngine === "php"}
                    onChange={() => setWebsiteEngine("php")}
                  />
                  PHP (index.php)
                </label>
              </div>
            )}

            {starterKind === "app" && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-[#080d1a] p-3 font-mono text-xs">
                <label className="text-[11px] text-slate-400">
                  Local Upstream Port (127.0.0.1)
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={proxyPort}
                  onChange={(e) => setProxyPort(e.target.value)}
                  className="w-28 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
                <span className="text-[11px] text-slate-500">
                  Nginx proxies <code>location /</code> to http://127.0.0.1:
                  {Number(proxyPort) || 3000}
                </span>
              </div>
            )}

            {starterKind === "import" && (
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-3 font-mono text-[11px] text-cyan-200">
                After scaffolding succeeds, the Migration Staging panel opens on Tab 1 (Importer)
                with <span className="font-bold">{computedFqdn || "<fqdn>"}</span> and{" "}
                <span className="break-all font-bold">{computedSiteRoot}</span> pre-filled.
              </div>
            )}
          </div>

          {/* Optional Auto-DNS & Certbot SSL Toggles */}
          <div className="grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-2">
            <div className="space-y-2 rounded-lg border border-slate-800 bg-[#080d1a] p-3">
              <label className="inline-flex items-center gap-2 font-mono text-xs font-bold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createDnsZone}
                  onChange={(e) => setCreateDnsZone(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Auto-Create BIND9 DNS Zone
              </label>
              {createDnsZone && (
                <input
                  type="text"
                  value={effectiveIp}
                  onChange={(e) => setTargetIp(e.target.value)}
                  placeholder="Server IPv4 (e.g. 192.0.2.10)"
                  className="w-full rounded border border-slate-700 bg-[#050811] px-2.5 py-1 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              )}
            </div>

            <div className="space-y-2 rounded-lg border border-slate-800 bg-[#080d1a] p-3">
              <label className="inline-flex items-center gap-2 font-mono text-xs font-bold text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableSsl}
                  onChange={(e) => setEnableSsl(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Issue Let&apos;s Encrypt HTTPS (Certbot)
              </label>
              {enableSsl && (
                <input
                  type="email"
                  value={certbotEmail}
                  onChange={(e) => setCertbotEmail(e.target.value)}
                  placeholder="Admin email for renewal alerts"
                  className="w-full rounded border border-slate-700 bg-[#050811] px-2.5 py-1 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              )}
            </div>
          </div>

          {showConfigPreview && (
            <pre className="rounded-lg border border-slate-800 bg-[#03060c] p-3 font-mono text-[11px] text-cyan-200 overflow-x-auto">
              {nginxPreviewText}
            </pre>
          )}

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="submit"
              disabled={
                provisioning ||
                !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(computedFqdn) ||
                (enableSsl && !certbotEmail.includes("@"))
              }
              className="rounded-lg border border-emerald-400/60 bg-emerald-500/25 px-5 py-2 font-mono text-xs font-bold uppercase tracking-wider text-emerald-200 hover:bg-emerald-500/35 disabled:opacity-40 cursor-pointer"
            >
              {provisioning
                ? "Provisioning..."
                : starterKind === "import"
                ? "Scaffold Site & Open Importer"
                : `Deploy ${computedFqdn || "Domain"} & Nginx`}
            </button>
          </div>
        </form>
      )}

      {/* No Server Selected */}
      {!activeServer && (
        <div className="py-10 text-center text-sm text-slate-400">
          Select or connect to a server profile first to discover or deploy domains.
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3.5 text-xs text-rose-200">
          <div className="font-semibold text-rose-300">Error</div>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">{error}</pre>
        </div>
      )}

      {/* Nginx Config Warning */}
      {report && !report.nginx_config_valid && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-200">
          <div className="font-semibold text-amber-300">Nginx Dump Warning</div>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">
            {report.raw_error || "Could not read nginx -T output."}
          </pre>
        </div>
      )}

      {/* Summary Telemetry Strip */}
      {report && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">Nginx Daemon</div>
            <div
              className={`mt-1 text-sm font-semibold ${
                report.nginx_running ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              {report.nginx_running ? "● Active / Running" : "● Stopped"}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              Discovered Domains
            </div>
            <div className="mt-1 text-sm font-semibold text-cyan-300">
              {report.sites.length} {report.sites.length === 1 ? "Site" : "Sites"}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">HTTPS Secured</div>
            <div className="mt-1 text-sm font-semibold text-emerald-300">
              {report.sites.filter((s) => s.has_https).length} / {report.sites.length}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              Expiring / Alerts
            </div>
            <div
              className={`mt-1 text-sm font-semibold ${
                report.sites.some((s) => s.ssl_status === "expiring" || s.ssl_status === "expired")
                  ? "text-amber-400"
                  : "text-slate-300"
              }`}
            >
              {
                report.sites.filter(
                  (s) => s.ssl_status === "expiring" || s.ssl_status === "expired"
                ).length
              }{" "}
              Attention Needed
            </div>
          </div>
        </div>
      )}

      {/* Focused Site Workspace Banner */}
      {selectedDomain && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-400/50 bg-cyan-950/30 px-4 py-2.5">
              <div className="font-mono text-xs">
                <span className="text-slate-400">MANAGING SITE: </span>
                <span className="font-bold text-cyan-300">
                  {selectedDomain.primary_domain}
                </span>
                <span className="ml-2 text-slate-400">
                  (Owner: {selectedDomain.owner_user})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                {onOpenDomainFiles && (
                  <button
                    type="button"
                    onClick={() => onOpenDomainFiles(selectedDomain)}
                    className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                  >
                    📁 Open Files
                  </button>
                )}
                {onSelectDomainForAudit && (
                  <button
                    type="button"
                    onClick={() => onSelectDomainForAudit(selectedDomain)}
                    className="rounded border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                  >
                    🛡️ Security Audit
                  </button>
                )}
                {onSelectDomain && (
                  <button
                    type="button"
                    onClick={() => onSelectDomain(null)}
                    className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-300 hover:text-white cursor-pointer"
                  >
                    Show All Sites
                  </button>
                )}
              </div>
            </div>
          )}

      {/* Filter Bar + Domain List */}
      {report && report.sites.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter domains, aliases, or proxy targets..."
              className="w-full max-w-sm rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
            />
            <span className="text-xs text-slate-400">
              Showing {filteredSites.length} of {report.sites.length}
            </span>
          </div>

          <div className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-slate-900/50">
            {filteredSites.map((site) => {
              const isSelected =
                selectedDomain?.primary_domain === site.primary_domain;
              return (
                <div
                  key={site.primary_domain}
                  className={`flex flex-col justify-between gap-3 p-4 transition lg:flex-row lg:items-center ${
                    isSelected
                      ? "bg-cyan-950/30 border-l-2 border-l-cyan-400"
                      : "hover:bg-slate-900/90"
                  }`}
                >
                  {/* Left: Domain Name, Aliases, Owner & Upstream/Root */}
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`${site.has_https ? "https" : "http"}://${site.primary_domain}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-sm font-semibold text-cyan-300 hover:underline"
                      >
                        {site.primary_domain}
                      </a>
                      {site.aliases.map((alias) => (
                        <span
                          key={alias}
                          className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300"
                        >
                          {alias}
                        </span>
                      ))}
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        owner: {site.owner_user}
                      </span>
                      {site.redirects_to_https && (
                        <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                          301 → HTTPS
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-slate-400">
                      <span className="text-slate-300">{site.upstream_or_root}</span>
                      <span>Ports: {site.listen_ports.join(", ") || "—"}</span>
                      <span className="truncate text-[11px] text-slate-500">
                        {site.config_source}
                      </span>
                    </div>
                  </div>

                  {/* Right: SSL Badge, Manage, Audit & Remove */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="text-right mr-1">
                      {renderSslBadge(site)}
                      {site.ssl_expires_at && (
                        <div className="mt-1 font-mono text-[11px] text-slate-400">
                          Expires: {site.ssl_expires_at}
                        </div>
                      )}
                    </div>

                    {onSelectDomain && (
                      <button
                        type="button"
                        onClick={() => onSelectDomain(isSelected ? null : site)}
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-mono font-bold transition cursor-pointer ${
                          isSelected
                            ? "border-cyan-400 bg-cyan-500/25 text-cyan-200"
                            : "border-slate-700 bg-slate-800/80 text-slate-200 hover:border-cyan-400/50 hover:text-cyan-300"
                        }`}
                      >
                        {isSelected ? "Managing ✓" : "Manage"}
                      </button>
                    )}

                    {onSelectDomainForAudit && (
                      <button
                        type="button"
                        onClick={() => onSelectDomainForAudit(site)}
                        className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/50 hover:text-cyan-300 cursor-pointer"
                      >
                        Audit →
                      </button>
                    )}

                    {confirmDeleteDomain === site.primary_domain ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-md border border-rose-500/50 bg-rose-950/50 px-2.5 py-1.5">
                        <label className="inline-flex items-center gap-1 font-mono text-[10px] text-rose-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={removeDnsWithDomain}
                            onChange={(e) => setRemoveDnsWithDomain(e.target.checked)}
                          />
                          +DNS
                        </label>
                        <button
                          type="button"
                          disabled={deletingDomain}
                          onClick={() => handleDeleteDomain(site.primary_domain)}
                          className="rounded bg-rose-600 px-2 py-0.5 font-mono text-[10px] font-bold text-white hover:bg-rose-500 cursor-pointer"
                        >
                          {deletingDomain ? "..." : "Confirm"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDomain(null)}
                          className="font-mono text-[10px] text-slate-300 hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDomain(site.primary_domain)}
                        className="rounded-md border border-rose-500/30 bg-rose-950/30 px-2.5 py-1.5 text-xs font-medium text-rose-300 transition hover:border-rose-400 hover:bg-rose-500/20 cursor-pointer"
                        title="Remove Nginx virtual host (preserves /home files)"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {report && report.nginx_config_valid && report.sites.length === 0 && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
          Nginx is running, but no named <code>server_name</code> virtual hosts were found. Click <strong>+ New Website / Subdomain</strong> above to deploy your first site.
        </div>
      )}
    </section>
  );
}
