"use client";

import React, { useEffect, useState } from "react";
import {
  discoverProjectEnvFiles,
  DomainSite,
  EnvVarEntry,
  readDomainEnvFile,
  ServerProfile,
  writeDomainEnvFile,
} from "@/lib/tauri-bridge";

interface DomainEnvPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  focusedDomain?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function DomainEnvPanel({
  activeServer,
  discoveredDomains = [],
  focusedDomain = null,
  onLog,
  onAskAiCopilot,
}: DomainEnvPanelProps) {
  const [selectedDomain, setSelectedDomain] = useState<string>("");
  const [envPath, setEnvPath] = useState<string>("");
  const [ownerUser, setOwnerUser] = useState<string>("");
  const [fileExists, setFileExists] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<EnvVarEntry[]>([]);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [discoveredEnvFiles, setDiscoveredEnvFiles] = useState<string[]>([]);
  const [scanningEnvFiles, setScanningEnvFiles] = useState(false);

  async function handleDiscoverEnvFiles(targetDom?: string) {
    if (!activeServer) return;
    setScanningEnvFiles(true);
    try {
      const files = await discoverProjectEnvFiles({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: targetDom || selectedDomain || undefined,
      });
      setDiscoveredEnvFiles(files);
      if (files.length > 0) {
        const prodMatch = files.find((f) => f.endsWith(".env.production"));
        setEnvPath(prodMatch || files[0]);
      }
    } catch {
      // non-fatal probe
    } finally {
      setScanningEnvFiles(false);
    }
  }
  // Add New Variable Row
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");

  function handleDomainSelect(domainName: string) {
    setSelectedDomain(domainName);
    setFileExists(null);
    setEntries([]);
    const site = discoveredDomains.find((d) => d.primary_domain === domainName);
    if (site) {
      setOwnerUser(site.owner_user);
      if (site.upstream_or_root.startsWith("/")) {
        const base = site.upstream_or_root.replace(/\/+$/, "");
        setEnvPath(`${base}/.env.production`);
      } else {
        setEnvPath(`/opt/${site.primary_domain}/.env.production`);
      }
      handleDiscoverEnvFiles(domainName);
    }
  }

  useEffect(() => {
  if (focusedDomain) {
    handleDomainSelect(focusedDomain.primary_domain);
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [focusedDomain?.primary_domain]);


  async function handleLoadEnv() {
    const targetPath =
      envPath.trim() ||
      (discoveredDomains[0]
        ? `/home/${discoveredDomains[0].owner_user}/${discoveredDomains[0].primary_domain}/.env`
        : "");
    if (!activeServer || !targetPath) return;

    if (!envPath.trim()) setEnvPath(targetPath);
    setLoading(true);
    setError(null);
    try {
      const rep = await readDomainEnvFile({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        env_path: targetPath,
      });
      setFileExists(rep.exists);
      setEntries(rep.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleAddVar(e: React.FormEvent) {
    e.preventDefault();
    const cleanKey = newKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (!cleanKey) return;
    const isSecret =
      cleanKey.includes("SECRET") ||
      cleanKey.includes("PASS") ||
      cleanKey.includes("KEY") ||
      cleanKey.includes("TOKEN") ||
      cleanKey.includes("URL");

    setEntries((prev) => {
      const filtered = prev.filter((item) => item.key !== cleanKey);
      return [...filtered, { key: cleanKey, value: newVal, is_secret: isSecret }];
    });
    setNewKey("");
    setNewVal("");
  }

  function handleUpdateValue(idx: number, val: string) {
    setEntries((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, value: val } : item))
    );
  }

  function handleRemoveVar(idx: number) {
    setEntries((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSaveEnv() {
    if (!activeServer || !envPath.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const msg = await writeDomainEnvFile({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        env_path: envPath.trim(),
        entries,
        owner_user: ownerUser || undefined,
      });
      setFileExists(true);
      onLog?.("env", msg, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("env-error", msg, true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Domain Environment Variables (.env Manager)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Select a domain to safely manage <code className="text-cyan-400">.env</code> secrets with masked values, auto-backups, and <code className="text-cyan-400">chmod 600</code> protection.
          </p>
        </div>

      <div className="flex flex-wrap items-center gap-2">
        {onAskAiCopilot && (
          <button
            type="button"
            disabled={!activeServer}
            onClick={() => {
              const masked = entries.map((e) => ({
                key: e.key,
                value: e.is_secret ? "***REDACTED***" : e.value,
              }));
              onAskAiCopilot(
                `Review or help configure the .env file at ${envPath || "/opt/<app>/.env.production"} for domain ${selectedDomain || activeServer?.host} (check missing production keys, localhost DB bindings, and URL/port alignment):`,
                JSON.stringify({ envPath, fileExists, discoveredEnvFiles, variables: masked }, null, 2)
              );
            }}
            className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
          >
            AI Audit / Draft .env
          </button>
        )}

        {fileExists !== null && (
          <button
            type="button"
            disabled={!activeServer || saving}
            onClick={handleSaveEnv}
            className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
          >
            {saving ? "Saving .env..." : "💾 Save .env File"}
          </button>
        )}
      </div>


        {fileExists !== null && (
          <button
            type="button"
            disabled={!activeServer || saving}
            onClick={handleSaveEnv}
            className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
          >
            {saving ? "Saving .env..." : "💾 Save .env File"}
          </button>
        )}
      </div>

      {/* Domain Picker & .env Path Bar */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-end">
        <div className="sm:col-span-4">
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Select Domain
          </label>
          {discoveredDomains.length > 0 ? (
            <select
              value={selectedDomain}
              onChange={(e) => handleDomainSelect(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-cyan-200 focus:border-cyan-400 focus:outline-none"
            >
              <option value="">-- Choose a scanned domain --</option>
              {discoveredDomains.map((d) => (
                <option key={d.primary_domain} value={d.primary_domain}>
                  {d.primary_domain} ({d.owner_user})
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-slate-500">
              Scan Domains above or enter path →
            </div>
          )}
        </div>

        <div className="sm:col-span-6">
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Target .env Path
          </label>
          <input
            type="text"
            value={envPath}
            onChange={(e) => setEnvPath(e.target.value)}
            placeholder="/opt/<app>/.env.production"
            className="w-full rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="sm:col-span-2">
          <button
            type="button"
            disabled={!activeServer || loading || !envPath.trim()}
            onClick={handleLoadEnv}
            className="w-full rounded-lg border border-cyan-400/60 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Loading..." : "Load .env"}
          </button>
        </div>
      </div>

      {/* Auto-Discovered .env / .env.production Files */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-[#050914] px-3 py-2 font-mono text-xs">
        <button
          type="button"
          disabled={!activeServer || scanningEnvFiles}
          onClick={() => handleDiscoverEnvFiles()}
          className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
        >
          {scanningEnvFiles ? "Scanning..." : "Detect .env / .env.production Files"}
        </button>
        {discoveredEnvFiles.map((fp) => (
          <button
            key={fp}
            type="button"
            onClick={() => setEnvPath(fp)}
            className={`rounded border px-2 py-0.5 text-[11px] ${
              envPath === fp
                ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                : "border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-400"
            }`}
          >
            {fp}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Variable Editor Table */}
      {fileExists !== null && (
        <div className="space-y-3">
          {!fileExists && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-3.5 py-2 font-mono text-xs text-amber-200">
              No <code>.env</code> file exists at <code>{envPath}</code> yet — add variables below and click <strong>Save .env File</strong> to create it.
            </div>
          )}

          {/* Add Key=Value Form */}
          <form
            onSubmit={handleAddVar}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-[#060a15] p-3"
          >
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="NEW_VARIABLE_KEY"
              className="w-48 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs uppercase text-cyan-200 focus:border-cyan-400 focus:outline-none"
            />
            <input
              type="text"
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              placeholder="value"
              className="flex-1 min-w-[180px] rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!newKey.trim()}
              className="rounded border border-cyan-400/50 bg-cyan-500/20 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
            >
              + Add / Update Key
            </button>
          </form>

          {/* Existing Entries */}
          {entries.length > 0 && (
            <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
              {entries.map((item, idx) => {
                const isRevealed = !item.is_secret || Boolean(revealedKeys[item.key]);
                return (
                  <div
                    key={item.key}
                    className="flex flex-wrap items-center gap-2 p-2.5 font-mono text-xs"
                  >
                    <span className="w-52 truncate font-bold text-cyan-300">
                      {item.key}
                    </span>
                    <input
                      type={isRevealed ? "text" : "password"}
                      value={item.value}
                      onChange={(e) => handleUpdateValue(idx, e.target.value)}
                      className="flex-1 min-w-[180px] rounded border border-slate-800 bg-[#090f1d] px-2.5 py-1 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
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
                      onClick={() => handleRemoveVar(idx)}
                      className="rounded border border-rose-500/30 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                      title="Remove variable"
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
