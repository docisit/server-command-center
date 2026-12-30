"use client";

import React, { useState } from "react";
import {
  DomainSite,
  EnvVarEntry,
  readDomainEnvFile,
  readRemoteFile,
  ServerProfile,
  writeDomainEnvFile,
} from "@/lib/tauri-bridge";

type CockpitTab =
  | "domains"
  | "security"
  | "users"
  | "databases"
  | "network"
  | "mail"
  | "pipeline"
  | "ai"
  | "files"
  | "terminal"
  | "docker"
  | "extensions";

interface DomainManageCockpitProps {
  activeServer: ServerProfile | null;
  domainSite: DomainSite | null;
  onClose: () => void;
  onNavigateTab: (tab: CockpitTab, site?: DomainSite | null) => void;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

const AUTHORITATIVE_TAB_LINKS: Array<{
  label: string;
  hint: string;
  tab: CockpitTab;
}> = [
  { label: "Users & Tenants", hint: "Linux accounts, sudo roles & disk quotas", tab: "users" },
  { label: "Databases", hint: "PostgreSQL / MariaDB engines, DBs & users", tab: "databases" },
  { label: "Mail & Mobile Auto-Config", hint: "Virtual mailboxes, forwarding & DKIM", tab: "mail" },
  { label: "Files", hint: "File browser, backups, cron & migration", tab: "files" },
  { label: "Apps & Runtimes", hint: "PM2 Node apps, ecosystem configs & Docker", tab: "domains" },
];

export default function DomainManageCockpit({
  activeServer,
  domainSite,
  onClose,
  onNavigateTab,
  onLog,
  onAskAiCopilot,
}: DomainManageCockpitProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Inline .env Quick Access State
  const [envLoaded, setEnvLoaded] = useState(false);
  const [envExists, setEnvExists] = useState(false);
  const [envEntries, setEnvEntries] = useState<EnvVarEntry[]>([]);
  const [envNewKey, setEnvNewKey] = useState("");
  const [envNewValue, setEnvNewValue] = useState("");
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});

  if (!activeServer || !domainSite) return null;

  // Non-null aliases so nested handlers keep narrowed types
  const server = activeServer;
  const site = domainSite;
  const dom = site.primary_domain;
  const siteRoot = site.upstream_or_root.startsWith("/")
    ? site.upstream_or_root
    : `/home/${site.owner_user}/${dom}`;
  const isProxy = !site.upstream_or_root.startsWith("/");
  const envPath = site.upstream_or_root.startsWith("/")
    ? `${site.upstream_or_root.replace(/\/+$/, "")}/.env`
    : `/opt/${dom}/.env.production`;

  async function handleInspectAndAskAi() {
    if (!onAskAiCopilot) return;
    setBusy("ai-inspect");
    setError(null);
    const manifests: string[] = [];
    for (const fname of ["package.json", "requirements.txt", "composer.json", "Dockerfile", "ecosystem.config.js"]) {
      try {
        const res = await readRemoteFile({
          host: server.host,
          port: server.port,
          username: server.username,
          key_id: server.key_id,
          path: `${siteRoot}/${fname}`,
        });
        if (res && res.trim()) {
          manifests.push(`=== ${fname} ===\n${res.slice(0, 2000)}`);
        }
      } catch {
        // File does not exist in this project root
      }
    }

    const context = `DOMAIN SITE PROFILE:\n${JSON.stringify(site, null, 2)}\n\nDETECTED PROJECT MANIFESTS (${siteRoot}):\n${
      manifests.length > 0 ? manifests.join("\n\n") : "No package.json / requirements.txt / composer.json detected in root."
    }`;

    onClose();
    onAskAiCopilot(
      `Inspect "${dom}" (${siteRoot}, owner: ${site.owner_user}) on ${server.host}. Tell me which runtimes, extensions (Redis, FFmpeg, PM2, ClamAV, etc.), SSL, DNS, or UFW rules are recommended for this project, and provide verified [SCC_ACTION] playbooks I can click to apply:`,
      context
    );
    setBusy(null);
  }

  async function handleLoadEnv() {
    setBusy("env-load");
    setError(null);
    try {
      const rep = await readDomainEnvFile({
        host: server.host,
        port: server.port,
        username: server.username,
        key_id: server.key_id,
        env_path: envPath,
      });
      setEnvExists(rep.exists);
      setEnvEntries(rep.entries);
      setEnvLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function handleUpdateEnvValue(idx: number, value: string) {
    setEnvEntries((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, value } : item))
    );
  }

  function handleAddEnvEntry(e: React.FormEvent) {
    e.preventDefault();
    const cleanKey = envNewKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (!cleanKey) return;
    const isSecret = ["SECRET", "PASS", "KEY", "TOKEN", "URL"].some((t) =>
      cleanKey.includes(t)
    );
    setEnvEntries((prev) => [
      ...prev.filter((item) => item.key !== cleanKey),
      { key: cleanKey, value: envNewValue, is_secret: isSecret },
    ]);
    setEnvNewKey("");
    setEnvNewValue("");
  }

  function handleRemoveEnvEntry(idx: number) {
    setEnvEntries((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSaveEnv() {
    setBusy("env-save");
    setError(null);
    setNotice(null);
    try {
      const msg = await writeDomainEnvFile({
        host: server.host,
        port: server.port,
        username: server.username,
        key_id: server.key_id,
        env_path: envPath,
        entries: envEntries,
        owner_user: site.owner_user,
      });
      setEnvExists(true);
      setNotice(msg);
      onLog?.("env", msg, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const sslTone =
    site.ssl_status === "valid"
      ? "text-emerald-300"
      : site.ssl_status === "expiring"
      ? "text-amber-300"
      : site.ssl_status === "expired"
      ? "text-rose-300"
      : "text-slate-400";
  const sslLabel =
    site.ssl_status === "valid"
      ? "VALID"
      : site.ssl_status === "expiring"
      ? "EXPIRING SOON"
      : site.ssl_status === "expired"
      ? "EXPIRED"
      : "NO SSL";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
      <div className="w-full max-w-4xl rounded-2xl border border-cyan-500/40 bg-[#080e1d] p-6 shadow-2xl space-y-5 my-8">
        {/* Top Cockpit Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-cyan-500/20 pb-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="rounded bg-cyan-500/20 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-cyan-300">
                DOMAIN COCKPIT
              </span>
              <h2 className="text-lg font-mono font-bold text-white">{dom}</h2>
            </div>
            <p className="mt-1 font-mono text-xs text-slate-400">
              Root/Upstream: <span className="text-cyan-200">{site.upstream_or_root}</span> &bull; Owner:{" "}
              <span className="text-cyan-200">{site.owner_user}</span> &bull; SSL:{" "}
              <span className={sslTone}>{sslLabel}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onAskAiCopilot && (
              <button
                type="button"
                disabled={busy === "ai-inspect"}
                onClick={handleInspectAndAskAi}
                className="rounded-lg bg-cyan-500 px-3.5 py-1.5 font-mono text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50 cursor-pointer"
              >
                {busy === "ai-inspect" ? "Inspecting Site..." : "AI Co-Pilot: Suggest Stack & Fixes"}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-mono text-xs text-slate-200 hover:border-cyan-400 cursor-pointer"
            >
              Close Cockpit
            </button>
          </div>
        </div>

        {/* Authoritative Tab Deep-Links */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 font-mono text-xs">
          {AUTHORITATIVE_TAB_LINKS.map((link) => (
            <button
              key={link.tab}
              type="button"
              onClick={() => {
                onNavigateTab(link.tab, site);
                onClose();
              }}
              className="rounded-xl border border-slate-800 bg-[#050914] p-3.5 text-left hover:border-cyan-400/60 hover:bg-cyan-500/10 cursor-pointer transition"
            >
              <div className="font-bold text-cyan-300">{link.label} &rarr;</div>
              <div className="mt-1 text-[11px] text-slate-400">{link.hint}</div>
            </button>
          ))}
        </div>

        {/* One-Click Fleet Transfer quick action */}
        <button
          type="button"
          onClick={() => {
            onNavigateTab("files", site);
            onClose();
          }}
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 font-mono text-xs text-emerald-200 hover:border-emerald-400 hover:bg-emerald-500/20 cursor-pointer transition"
        >
          <span className="font-bold">🚀 Transfer to Another Server</span>
          <span className="text-[11px] text-emerald-300/80">
            Pack on source → Hub Relay → Restore &amp; reload Nginx on target
          </span>
        </button>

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

        {/* Site Health, SSL & Runtime Overview */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 font-mono text-xs">
          {/* 1. SSL & HTTP Health */}
          <div className="rounded-xl border border-slate-800 bg-[#050914] p-4 space-y-2.5">
            <div className="font-bold uppercase text-cyan-300">
              SSL &amp; HTTP Health
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">HTTPS</span>
              <span className={site.has_https ? "text-emerald-300" : "text-slate-400"}>
                {site.has_https ? "ENABLED" : "OFF"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">SSL Status</span>
              <span className={sslTone}>
                {sslLabel}
                {site.ssl_days_remaining !== null ? ` \u2022 ${site.ssl_days_remaining}d left` : ""}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Expires</span>
              <span className="text-slate-200">{site.ssl_expires_at || "\u2014"}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">HTTP &rarr; HTTPS</span>
              <span className="text-slate-200">
                {site.redirects_to_https ? "301 Redirect" : "No Redirect"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Listen Ports</span>
              <span className="text-slate-200">{site.listen_ports.join(", ") || "\u2014"}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="shrink-0 text-slate-400">Cert Path</span>
              <span className="truncate text-slate-500" title={site.ssl_cert_path || ""}>
                {site.ssl_cert_path || "\u2014"}
              </span>
            </div>
          </div>

          {/* 2. Runtime & Ownership */}
          <div className="rounded-xl border border-slate-800 bg-[#050914] p-4 space-y-2.5">
            <div className="font-bold uppercase text-cyan-300">
              Runtime &amp; Ownership
            </div>
            <div>
              <div className="text-slate-400">Site Root</div>
              <div className="mt-0.5 break-all text-cyan-200">{siteRoot}</div>
            </div>
            <div className="flex justify-between gap-2">
              <span className="shrink-0 text-slate-400">Serving Mode</span>
              <span
                className={`truncate ${isProxy ? "text-indigo-300" : "text-emerald-300"}`}
                title={site.upstream_or_root}
              >
                {isProxy ? `Reverse Proxy \u2192 ${site.upstream_or_root}` : "Static / PHP Web Root"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Owner</span>
              <span className="text-slate-200">{site.owner_user}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="shrink-0 text-slate-400">Aliases</span>
              <span className="truncate text-slate-200" title={site.aliases.join(", ")}>
                {site.aliases.length > 0 ? site.aliases.join(", ") : "None"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="shrink-0 text-slate-400">Config Source</span>
              <span className="truncate text-slate-500" title={site.config_source}>
                {site.config_source}
              </span>
            </div>
          </div>
        </div>

        {/* Inline .env Access */}
        <div className="rounded-xl border border-slate-800 bg-[#050914] p-4 space-y-3 font-mono text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold uppercase text-cyan-300">Inline .env Access</div>
              <div className="mt-0.5 break-all text-[11px] text-slate-400">{envPath}</div>
            </div>
            <div className="flex items-center gap-2">
              {envLoaded && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={handleSaveEnv}
                  className="rounded border border-emerald-400/60 bg-emerald-500/20 px-3 py-1.5 font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
                >
                  {busy === "env-save" ? "Saving..." : "Save .env"}
                </button>
              )}
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleLoadEnv}
                className="rounded border border-cyan-400/60 bg-cyan-500/20 px-3 py-1.5 font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
              >
                {busy === "env-load" ? "Loading..." : envLoaded ? "Reload .env" : "Load .env"}
              </button>
            </div>
          </div>

          {!envLoaded ? (
            <p className="text-[11px] text-slate-500">
              Load this site&apos;s <code className="text-cyan-300">.env</code> to view or edit
              secrets inline (masked values, auto-backup &amp; chmod 600 on save).
            </p>
          ) : (
            <div className="space-y-3">
              {!envExists && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">
                  No <code>.env</code> exists at this path yet — add variables below and save to create it.
                </div>
              )}
              {envEntries.length > 0 ? (
                <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
                  {envEntries.map((item, idx) => {
                    const isRevealed = !item.is_secret || Boolean(revealedKeys[item.key]);
                    return (
                      <div key={item.key} className="flex flex-wrap items-center gap-2 p-2">
                        <span className="w-44 truncate font-bold text-cyan-300">{item.key}</span>
                        <input
                          type={isRevealed ? "text" : "password"}
                          value={item.value}
                          onChange={(e) => handleUpdateEnvValue(idx, e.target.value)}
                          className="flex-1 min-w-[160px] rounded border border-slate-800 bg-[#090f1d] px-2.5 py-1 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                        />
                        {item.is_secret && (
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedKeys((prev) => ({
                                ...prev,
                                [item.key]: !prev[item.key],
                              }))
                            }
                            className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/50 cursor-pointer"
                          >
                            {isRevealed ? "Hide" : "Show"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveEnvEntry(idx)}
                          className="rounded border border-rose-500/30 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                envExists && (
                  <p className="text-[11px] text-slate-500">
                    .env is empty — add your first variable below.
                  </p>
                )
              )}
              <form onSubmit={handleAddEnvEntry} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={envNewKey}
                  onChange={(e) => setEnvNewKey(e.target.value)}
                  placeholder="NEW_VARIABLE_KEY"
                  className="w-48 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-xs uppercase text-cyan-200 focus:border-cyan-400 focus:outline-none"
                />
                <input
                  type="text"
                  value={envNewValue}
                  onChange={(e) => setEnvNewValue(e.target.value)}
                  placeholder="value"
                  className="flex-1 min-w-[160px] rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!envNewKey.trim()}
                  className="rounded border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                >
                  + Add / Update Key
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
