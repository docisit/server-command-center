"use client";

import React, { useEffect, useState } from "react";
import {
  controlPm2Ecosystem,
  DomainSite,
  EcosystemAppEntry,
  EcosystemFile,
  savePm2Ecosystem,
  scanPm2Ecosystems,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface Pm2EcosystemManagerProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

const EMPTY_APP: EcosystemAppEntry = {
  name: "",
  script: "npm",
  args: "run start",
  cwd: "/var/www/",
  execMode: "fork",
  instances: "1",
  autorestart: true,
  env: { NODE_ENV: "production", PORT: "3000" },
};

export default function Pm2EcosystemManager({
  activeServer,
  discoveredDomains = [],
  onLog,
  onAskAiCopilot,
}: Pm2EcosystemManagerProps) {
  const [ecosystems, setEcosystems] = useState<EcosystemFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [customDirInput, setCustomDirInput] = useState<string>("");
  const [customPaths, setCustomPaths] = useState<string[]>([]);

  useEffect(() => {
    if (!activeServer) return;
    try {
      const saved = localStorage.getItem(`scc_eco_paths_${activeServer.host}`);
      if (saved) setCustomPaths(JSON.parse(saved));
    } catch {
      // ignore storage error
    }
  }, [activeServer?.host]);

  function handleAddCustomPath(e: React.FormEvent) {
    e.preventDefault();
    const clean = customDirInput.trim();
    if (!clean || !activeServer) return;
    const next = Array.from(new Set([...customPaths, clean]));
    setCustomPaths(next);
    setCustomDirInput("");
    try {
      localStorage.setItem(`scc_eco_paths_${activeServer.host}`, JSON.stringify(next));
    } catch {}
    loadEcosystems(next);
  }
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create New Ecosystem File Modal
  const [newEcoModal, setNewEcoModal] = useState(false);
  const [newEcoPath, setNewEcoPath] = useState("/var/www/app/ecosystem.config.js");

  // Add / Edit App Modal
  const [appModalOpen, setAppModalOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draftApp, setDraftApp] = useState<EcosystemAppEntry>({ ...EMPTY_APP });
  const [envText, setEnvText] = useState("NODE_ENV=production\nPORT=3000");

  async function loadEcosystems(overridePaths?: string[]) {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const files = await scanPm2Ecosystems({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        extraPaths: overridePaths ?? customPaths,
      });
      setEcosystems(files);
      if (files.length > 0) {
        const exists = files.some((f) => f.path === selectedPath);
        if (!exists) setSelectedPath(files[0].path);
      } else {
        setSelectedPath("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeServer) loadEcosystems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer?.host]);

  const currentEco = ecosystems.find((e) => e.path === selectedPath) || null;

  function openAddApp() {
    const baseDir = selectedPath
      ? selectedPath.replace(/\/ecosystem\.config\.(js|cjs)$/, "")
      : "/var/www/app";
    setEditingIndex(null);
    setDraftApp({
      ...EMPTY_APP,
      cwd: baseDir,
      env: { NODE_ENV: "production", PORT: "3000" },
    });
    setEnvText("NODE_ENV=production\nPORT=3000");
    setAppModalOpen(true);
  }

  function openEditApp(appItem: EcosystemAppEntry, idx: number) {
    setEditingIndex(idx);
    setDraftApp({ ...appItem, env: { ...appItem.env } });
    const lines = Object.entries(appItem.env || {}).map(([k, v]) => `${k}=${v}`);
    setEnvText(lines.join("\n"));
    setAppModalOpen(true);
  }

  async function handleSaveAppEntry(e: React.FormEvent, startOrReload: boolean) {
    e.preventDefault();
    if (!activeServer || !currentEco) return;

    const parsedEnv: Record<string, string> = {};
    for (const line of envText.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) {
        parsedEnv[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
      }
    }

    const updatedApp: EcosystemAppEntry = {
      ...draftApp,
      name: draftApp.name.trim(),
      script: draftApp.script.trim(),
      args: draftApp.args.trim(),
      cwd: draftApp.cwd.trim(),
      env: parsedEnv,
    };

    const nextApps = [...currentEco.apps];
    if (editingIndex !== null) {
      nextApps[editingIndex] = updatedApp;
    } else {
      nextApps.push(updatedApp);
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await savePm2Ecosystem({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: currentEco.path,
        apps: nextApps,
        startOrReload,
      });
      setNotice(msg);
      setAppModalOpen(false);
      await loadEcosystems();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveApp(idx: number) {
    if (!activeServer || !currentEco) return;
    const nextApps = currentEco.apps.filter((_, i) => i !== idx);
    if (nextApps.length === 0) {
      setError("An ecosystem.config.js must keep at least one app entry.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const msg = await savePm2Ecosystem({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: currentEco.path,
        apps: nextApps,
        startOrReload: false,
      });
      setNotice(msg);
      await loadEcosystems();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLifecycle(action: "startOrReload" | "restart" | "stop") {
    if (!activeServer || !currentEco) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await controlPm2Ecosystem({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: currentEco.path,
        action,
      });
      setNotice(msg);
      onLog?.("pm2", msg, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function handleCreateNewEcoSkeleton(e: React.FormEvent) {
    e.preventDefault();
    const cleanPath = newEcoPath.trim();
    if (!cleanPath) return;
    const dir = cleanPath.replace(/\/ecosystem\.config\.(js|cjs)$/, "");
    const folderName = dir.split("/").filter(Boolean).pop() || "web-app";
    const skeleton: EcosystemFile = {
      path: cleanPath,
      apps: [
        {
          ...EMPTY_APP,
          name: folderName,
          cwd: dir,
        },
      ],
    };
    setEcosystems((prev) => [
      ...prev.filter((f) => f.path !== cleanPath),
      skeleton,
    ]);
    setSelectedPath(cleanPath);
    setNewEcoModal(false);
    setEditingIndex(0);
    setDraftApp(skeleton.apps[0]);
    setEnvText("NODE_ENV=production\nPORT=3000");
    setAppModalOpen(true);
  }

  if (!activeServer) return null;

  // AI Guardrails for Draft App
  const aiHints: string[] = [];
  if (
    ["npm", "yarn", "pnpm"].includes(draftApp.script.trim()) &&
    draftApp.execMode === "cluster"
  ) {
    aiHints.push(
      "AI Trap Warning: Running 'npm' in cluster mode causes port conflicts. Keep exec_mode set to 'fork' when using npm/yarn, or point script directly to your .js entry file for cluster mode."
    );
  }
  if (!envText.includes("PORT=")) {
    aiHints.push(
      "AI Tip: Consider specifying PORT=3000 (or your Nginx upstream port) in Environment Variables so Nginx reverse proxy routing stays predictable."
    );
  }

  return (
    <div className="mt-5 rounded-xl border border-cyan-500/30 bg-[#050914] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <h4 className="text-sm font-bold text-cyan-300">
            PM2 Ecosystem Config Manager (ecosystem.config.js)
          </h4>
          <p className="text-[11px] text-slate-400">
            Visually add apps, edit environment variables, and start/reload with --update-env
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => loadEcosystems()}
            disabled={loading}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:border-cyan-400"
          >
            {loading ? "Scanning..." : "Scan Configs"}
          </button>
          <button
            type="button"
            onClick={() => {
              const firstDomain = discoveredDomains[0]?.primary_domain;
              setNewEcoPath(
                firstDomain
                  ? `/var/www/${firstDomain}/ecosystem.config.js`
                  : "/var/www/app/ecosystem.config.js"
              );
              setNewEcoModal(true);
            }}
            className="rounded bg-cyan-500 px-3 py-1 font-semibold text-slate-950 hover:bg-cyan-400"
          >
            + New ecosystem.config.js
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* Custom Directory / Ecosystem Path Bar */}
      <form onSubmit={handleAddCustomPath} className="flex flex-wrap items-center gap-2 text-xs font-mono">
        <span className="text-slate-400">Add Custom App Folder:</span>
        <input
          type="text"
          value={customDirInput}
          onChange={(e) => setCustomDirInput(e.target.value)}
          placeholder="/opt/myapp or /srv/projects/site"
          className="flex-1 min-w-52 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-white"
        />
        <button
          type="submit"
          className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-cyan-300 hover:bg-cyan-500/20"
        >
          + Scan Folder
        </button>
      </form>

      {/* Discovered Ecosystem File Tabs */}
      <div className="flex flex-wrap gap-2">
        {ecosystems.map((eco) => (
          <button
            key={eco.path}
            type="button"
            onClick={() => setSelectedPath(eco.path)}
            className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition ${
              eco.path === selectedPath
                ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
            }`}
          >
            {eco.path} ({eco.apps.length})
          </button>
        ))}
        {ecosystems.length === 0 && !loading && (
          <p className="text-xs text-slate-400">
            No ecosystem.config.js files detected yet. Click &ldquo;+ New ecosystem.config.js&rdquo; to create one.
          </p>
        )}
      </div>

      {/* Selected Ecosystem Apps & Actions */}
      {currentEco && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs text-cyan-300">{currentEco.path}</span>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {onAskAiCopilot && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAiCopilot(
                      `Audit this PM2 ecosystem.config.js (${currentEco.path}) for production stability, memory limits, cluster vs fork mode, and security best practices:`,
                      JSON.stringify(currentEco, null, 2)
                    )
                  }
                  className="rounded border border-indigo-400/50 bg-indigo-500/15 px-2.5 py-1 text-indigo-300 hover:bg-indigo-500/25"
                >
                  AI Audit Config
                </button>
              )}
              <button
                type="button"
                onClick={openAddApp}
                className="rounded border border-cyan-500/50 bg-cyan-500/10 px-2.5 py-1 text-cyan-300 hover:bg-cyan-500/20"
              >
                + Add App Entry
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleLifecycle("startOrReload")}
                className="rounded bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
              >
                Start / Reload (--update-env)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleLifecycle("restart")}
                className="rounded bg-amber-500/20 border border-amber-500/40 px-2.5 py-1 font-medium text-amber-300 hover:bg-amber-500/30 disabled:opacity-50"
              >
                Restart All
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleLifecycle("stop")}
                className="rounded bg-rose-500/20 border border-rose-500/40 px-2.5 py-1 font-medium text-rose-300 hover:bg-rose-500/30 disabled:opacity-50"
              >
                Stop All
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">App Name</th>
                  <th className="py-2 pr-3">Command &amp; CWD</th>
                  <th className="py-2 pr-3">Mode</th>
                  <th className="py-2 pr-3">Env Vars</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {currentEco.apps.map((a, idx) => (
                  <tr key={`${a.name}-${idx}`}>
                    <td className="py-2 pr-3 font-mono font-semibold text-white">
                      {a.name}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-300">
                      <div>
                        {a.script} {a.args}
                      </div>
                      <div className="text-slate-500">{a.cwd}</div>
                    </td>
                    <td className="py-2 pr-3 text-slate-300">
                      {a.execMode} ({a.instances})
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-cyan-300">
                      {Object.entries(a.env || {})
                        .map(([k, v]) => `${k}=${v}`)
                        .join(", ") || "none"}
                    </td>
                    <td className="py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditApp(a, idx)}
                          className="rounded border border-slate-700 px-2 py-0.5 text-slate-200 hover:border-cyan-400"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveApp(idx)}
                          className="rounded border border-rose-500/40 px-2 py-0.5 text-rose-300 hover:bg-rose-500/20"
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New ecosystem.config.js Path Modal */}
      {newEcoModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreateNewEcoSkeleton}
            className="w-full max-w-md rounded-xl border border-cyan-500/40 bg-slate-900 p-5 text-xs space-y-3"
          >
            <h4 className="text-base font-semibold text-cyan-300">
              Create New ecosystem.config.js
            </h4>
            <div>
              <label className="block text-slate-300">
                Full Server File Path (must end in ecosystem.config.js)
              </label>
              <input
                type="text"
                required
                value={newEcoPath}
                onChange={(e) => setNewEcoPath(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewEcoModal(false)}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-cyan-500 px-4 py-1.5 font-semibold text-slate-950"
              >
                Next: Configure App
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit App Modal */}
      {appModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={(e) => handleSaveAppEntry(e, true)}
            className="w-full max-w-lg rounded-xl border border-cyan-500/40 bg-slate-900 p-5 text-xs space-y-3"
          >
            <h4 className="text-base font-semibold text-cyan-300">
              {editingIndex !== null ? `Edit App: ${draftApp.name}` : "Add App to Ecosystem"}
            </h4>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300">PM2 Process Name</label>
                <input
                  type="text"
                  required
                  value={draftApp.name}
                  onChange={(e) => setDraftApp({ ...draftApp, name: e.target.value })}
                  placeholder="barndo-web"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-300">Working Directory (cwd)</label>
                <input
                  type="text"
                  required
                  value={draftApp.cwd}
                  onChange={(e) => setDraftApp({ ...draftApp, cwd: e.target.value })}
                  placeholder="/var/www/barndo.pro"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300">Script / Executable</label>
                <input
                  type="text"
                  required
                  value={draftApp.script}
                  onChange={(e) => setDraftApp({ ...draftApp, script: e.target.value })}
                  placeholder="npm or gunicorn or server.js"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-slate-300">Arguments</label>
                <input
                  type="text"
                  value={draftApp.args}
                  onChange={(e) => setDraftApp({ ...draftApp, args: e.target.value })}
                  placeholder="run start"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300">Exec Mode</label>
                <select
                  value={draftApp.execMode}
                  onChange={(e) => setDraftApp({ ...draftApp, execMode: e.target.value })}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                >
                  <option value="fork">fork (Recommended for npm / Python)</option>
                  <option value="cluster">cluster (Direct Node.js file only)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-300">Instances</label>
                <input
                  type="text"
                  value={draftApp.instances}
                  onChange={(e) => setDraftApp({ ...draftApp, instances: e.target.value })}
                  placeholder="1 or max"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-300">
                Environment Variables (one KEY=VALUE per line)
              </label>
              <textarea
                rows={4}
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 font-mono text-white"
              />
            </div>

            {aiHints.map((h, i) => (
              <div
                key={i}
                className="rounded border border-amber-500/40 bg-amber-950/40 p-2.5 text-amber-200"
              >
                {h}
              </div>
            ))}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAppModalOpen(false)}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(e) => handleSaveAppEntry(e, false)}
                className="rounded border border-cyan-500/50 bg-cyan-500/10 px-3 py-1.5 font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                Save File Only
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-cyan-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400"
              >
                {busy ? "Applying..." : "Save & Start/Reload PM2"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
