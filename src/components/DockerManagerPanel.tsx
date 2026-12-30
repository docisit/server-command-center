"use client";

import React, { useEffect, useState } from "react";
import {
  controlDockerContainer,
  DockerContainerInfo,
  DockerInventoryReport,
  DomainSite,
  installDockerEngine,
  scanDockerContainers,
  ServerProfile,
} from "@/lib/tauri-bridge";

function matchSiteForContainer(c: DockerContainerInfo, site: DomainSite): boolean {
  const domain = site.primary_domain.toLowerCase();
  const firstLabel = domain.split(".")[0];
  const haystack = `${c.name} ${c.image}`.toLowerCase();
  if (haystack.includes(domain) || haystack.includes(firstLabel)) return true;

  const portMatch = site.upstream_or_root.toLowerCase().match(/:(\d{2,5})(?:\/|$)/);
  if (portMatch && (c.ports || "").includes(portMatch[1])) return true;
  return false;
}

interface DockerManagerPanelProps {
  activeServer: ServerProfile | null;
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function DockerManagerPanel({
  activeServer,
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: DockerManagerPanelProps) {
  const [report, setReport] = useState<DockerInventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [busyContainer, setBusyContainer] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [containerLogs, setContainerLogs] = useState<{
    name: string;
    text: string;
  } | null>(null);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanDockerContainers({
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

  // Auto-scan containers when a domain focus arrives from the Site Cockpit deep-link.
  useEffect(() => {
    if (!activeServer || !focusedSite) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    handleScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSite?.primary_domain, activeServer?.host]);

  async function handleInstallDocker() {
    if (!activeServer) return;
    setInstalling(true);
    setError(null);
    try {
      const msg = await installDockerEngine({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      onLog?.("docker", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("docker-error", msg, true);
    } finally {
      setInstalling(false);
    }
  }

  async function handleContainerAction(
    action: "start" | "stop" | "restart" | "remove" | "logs",
    name: string
  ) {
    if (!activeServer) return;
    setBusyContainer(`${action}:${name}`);
    setError(null);
    try {
      const out = await controlDockerContainer({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action,
        container_name: name,
      });
      if (action === "logs") {
        setContainerLogs({ name, text: out || "No container logs." });
      } else {
        setConfirmRemove(null);
        onLog?.("docker", `Docker ${action} completed for ${name}.`, false);
        await handleScan();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("docker-error", msg, true);
    } finally {
      setBusyContainer(null);
    }
  }

  const orderedContainers = report
    ? [...report.containers].sort(
        (a, b) =>
          Number(focusedSite ? matchSiteForContainer(b, focusedSite) : false) -
          Number(focusedSite ? matchSiteForContainer(a, focusedSite) : false)
      )
    : [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Docker Engine &amp; Container Manager
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Detect Docker &amp; Compose, install in one click, inspect live container stats, and manage container lifecycle.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Inspect Docker containers, port bindings (check for 0.0.0.0 exposure past UFW), and container health/logs on ${activeServer?.host}:`,
                  JSON.stringify({ focusedSite: focusedSite?.primary_domain || null, report, containerLogs }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Diagnose Docker
            </button>
          )}
          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "Refresh Docker" : "Scan Docker"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Engine Telemetry & One-Click Install */}
      {report && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#060a15] p-3.5 font-mono text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <span className="text-slate-400">Engine: </span>
              <span
                className={
                  report.daemon_running
                    ? "text-emerald-400 font-bold"
                    : "text-amber-300"
                }
              >
                {report.daemon_running
                  ? `${report.docker_version} (Running)`
                  : report.docker_installed
                  ? "Installed (Daemon Stopped)"
                  : "Not Installed"}
              </span>
            </div>
            <div>
              <span className="text-slate-400">Compose: </span>
              <span className="text-slate-200">{report.compose_version}</span>
            </div>
            <div>
              <span className="text-slate-400">Swarm: </span>
              <span className={report.swarm_active ? "text-cyan-300 font-bold" : "text-slate-500"}>
                {report.swarm_active ? "ACTIVE" : "Standalone"}
              </span>
            </div>
          </div>

          {!report.docker_installed && (
            <button
              type="button"
              disabled={installing}
              onClick={handleInstallDocker}
              className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
            >
              {installing ? "Installing Docker..." : "Install Docker Engine"}
            </button>
          )}
        </div>
      )}

      {/* Container List */}
      {report && report.daemon_running && (
        <>
          {report.containers.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-6 text-center font-mono text-xs text-slate-400">
              Docker Engine is active, with 0 containers deployed on this node.
            </div>
          ) : (
            <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
              {orderedContainers.map((c) => {
                const isRunning = c.state === "running";
                const focusedMatch = focusedSite
                  ? matchSiteForContainer(c, focusedSite)
                  : false;
                return (
                  <div
                    key={c.id}
                    className="flex flex-col justify-between gap-3 p-4 lg:flex-row lg:items-center"
                  >
                    <div className="space-y-1 font-mono">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-cyan-300">
                          {c.name}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          ({c.id})
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                            isRunning
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {c.state}
                        </span>
                        {focusedMatch && (
                          <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                            FOCUSED
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300">
                        Image: <span className="text-slate-400">{c.image}</span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {c.status} • CPU: {c.cpu_percent} • Mem: {c.memory_usage}
                        {c.ports && ` • Ports: ${c.ports}`}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                      {isRunning ? (
                        <>
                          <button
                            type="button"
                            disabled={busyContainer !== null}
                            onClick={() => handleContainerAction("restart", c.name)}
                            className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                          >
                            Restart
                          </button>
                          <button
                            type="button"
                            disabled={busyContainer !== null}
                            onClick={() => handleContainerAction("stop", c.name)}
                            className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                          >
                            Stop
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busyContainer !== null}
                            onClick={() => handleContainerAction("start", c.name)}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                          >
                            Start
                          </button>

                          {confirmRemove === c.name ? (
                            <div className="flex items-center gap-1 rounded border border-rose-500/50 bg-rose-950/50 px-2 py-0.5">
                              <button
                                type="button"
                                onClick={() => handleContainerAction("remove", c.name)}
                                className="font-bold text-rose-200 hover:text-white cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemove(null)}
                                className="text-slate-400 ml-1 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRemove(c.name)}
                              className="rounded border border-rose-500/30 bg-rose-950/30 px-2.5 py-1 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                            >
                              Remove
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        disabled={busyContainer !== null}
                        onClick={() => handleContainerAction("logs", c.name)}
                        className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:border-cyan-400/50 cursor-pointer"
                      >
                        Logs
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Container Log Drawer */}
      {containerLogs && (
        <div className="rounded-lg border border-cyan-500/30 bg-[#04070f] p-3 space-y-2">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="font-bold text-cyan-300">
              Container Logs: {containerLogs.name} (Last 60 lines)
            </span>
            <button
              type="button"
              onClick={() => setContainerLogs(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              Close
            </button>
          </div>
          <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
            {containerLogs.text}
          </pre>
        </div>
      )}
    </section>
  );
}
