"use client";

import React, { useState } from "react";
import {
  initDockerSwarm,
  joinNodeToSwarm,
  leaveDockerSwarm,
  scanDockerSwarm,
  ServerProfile,
  SwarmClusterReport,
} from "@/lib/tauri-bridge";

interface SwarmMeshPanelProps {
  activeServer: ServerProfile | null;
  fleetProfiles: ServerProfile[];
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function SwarmMeshPanel({
  activeServer,
  fleetProfiles,
  onLog,
  onAskAiCopilot,
}: SwarmMeshPanelProps) {
  const [report, setReport] = useState<SwarmClusterReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Init Swarm State
  const [advertiseIp, setAdvertiseIp] = useState("");
  const [openUfwPorts, setOpenUfwPorts] = useState(true);
  const [initializing, setInitializing] = useState(false);

  // Enroll Fleet Node State
  const [selectedWorkerId, setSelectedWorkerId] = useState("");
  const [joinRole, setJoinRole] = useState<"worker" | "manager">("worker");
  const [joining, setJoining] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const otherNodes = fleetProfiles.filter((p) => p.id !== activeServer?.id);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanDockerSwarm({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
      if (res.advertise_addr && !advertiseIp) {
        setAdvertiseIp(res.advertise_addr);
      } else if (!advertiseIp) {
        setAdvertiseIp(activeServer.host);
      }
      if (otherNodes.length > 0 && !selectedWorkerId) {
        setSelectedWorkerId(otherNodes[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleInitSwarm(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !advertiseIp.trim()) return;
    setInitializing(true);
    setError(null);
    try {
      const msg = await initDockerSwarm({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        advertise_ip: advertiseIp.trim(),
        open_ufw_ports: openUfwPorts,
      });
      onLog?.("swarm", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("swarm-error", msg, true);
    } finally {
      setInitializing(false);
    }
  }

  async function handleJoinFleetNode(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !report || !selectedWorkerId) return;
    const workerNode = otherNodes.find((n) => n.id === selectedWorkerId);
    if (!workerNode) return;

    const token =
      joinRole === "manager"
        ? report.manager_join_token
        : report.worker_join_token;
    if (!token) {
      setError("Join token unavailable. Make sure this node is an active Swarm manager.");
      return;
    }

    setJoining(true);
    setError(null);
    try {
      const msg = await joinNodeToSwarm({
        host: workerNode.host,
        port: workerNode.port,
        username: workerNode.username,
        key_id: workerNode.key_id,
        manager_addr: `${report.advertise_addr || activeServer.host}:2377`,
        join_token: token,
      });
      onLog?.("swarm", `${workerNode.label}: ${msg}`, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("swarm-error", msg, true);
    } finally {
      setJoining(false);
    }
  }

  async function handleLeaveSwarm() {
    if (!activeServer || !report) return;
    setError(null);
    try {
      const msg = await leaveDockerSwarm({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        force: report.is_manager,
      });
      onLog?.("swarm", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const manualJoinCommand =
    report?.is_manager && report.worker_join_token
      ? `docker swarm join --token ${report.worker_join_token} ${
          report.advertise_addr || activeServer?.host
        }:2377`
      : "";

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Docker Swarm &amp; Multi-Server Node Mesh
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Link multiple servers from your fleet into an encrypted Swarm cluster or generate join commands for external nodes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Inspect Docker Swarm cluster health, node reachability, and Swarm firewall ports (2377/tcp, 7946/tcp+udp, 4789/udp) across ${activeServer?.host}:`,
                  JSON.stringify({ advertiseIp, openUfwPorts, joinRole, fleetCount: fleetProfiles.length, report }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Swarm Health Check
            </button>
          )}
          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Inspecting..." : report ? "Refresh Swarm" : "Inspect Swarm"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Case 1: Swarm Not Initialized Yet */}
      {report && report.local_state === "inactive" && (
        <form
          onSubmit={handleInitSwarm}
          className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3"
        >
          <div className="font-mono text-xs font-bold uppercase text-cyan-300">
            Initialize New Docker Swarm Manager on {activeServer?.label}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
            <div>
              <label className="block font-mono text-[11px] text-slate-400 mb-1">
                Manager Advertise IPv4
              </label>
              <input
                type="text"
                value={advertiseIp}
                onChange={(e) => setAdvertiseIp(e.target.value)}
                placeholder="192.0.2.10"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div className="pb-1">
              <label className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={openUfwPorts}
                  onChange={(e) => setOpenUfwPorts(e.target.checked)}
                />
                Open UFW Swarm ports (2377, 7946, 4789)
              </label>
            </div>

            <div>
              <button
                type="submit"
                disabled={initializing || !advertiseIp.trim()}
                className="w-full rounded border border-emerald-400/60 bg-emerald-500/20 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
              >
                {initializing ? "Initializing..." : "Init Swarm Manager"}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Case 2: Active Swarm Manager */}
      {report && report.local_state === "active" && (
        <div className="space-y-4">
          {/* Fleet One-Click Join Bar */}
          {report.is_manager && (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold uppercase text-cyan-300">
                  Connect Another Server to This Swarm
                </span>
                <button
                  type="button"
                  onClick={handleLeaveSwarm}
                  className="font-mono text-[11px] text-rose-400 hover:underline cursor-pointer"
                >
                  Leave / Teardown Swarm
                </button>
              </div>

              {otherNodes.length > 0 ? (
                <form
                  onSubmit={handleJoinFleetNode}
                  className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-center"
                >
                  <div className="sm:col-span-6">
                    <select
                      value={selectedWorkerId}
                      onChange={(e) => setSelectedWorkerId(e.target.value)}
                      className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                    >
                      {otherNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label} ({n.username}@{n.host})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <select
                      value={joinRole}
                      onChange={(e) =>
                        setJoinRole(e.target.value as "worker" | "manager")
                      }
                      className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
                    >
                      <option value="worker">Join as Worker</option>
                      <option value="manager">Join as Manager</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <button
                      type="submit"
                      disabled={joining}
                      className="w-full rounded border border-cyan-400/60 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      {joining ? "Enrolling..." : "Enroll Node"}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="font-mono text-xs text-slate-400">
                  Add another server to your <strong>Saved Server Fleet</strong> on the left to enroll it with one click, or copy the join command below for an external host:
                </p>
              )}

              {manualJoinCommand && (
                <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-[#03050a] px-3 py-2 font-mono text-[11px] text-slate-300">
                  <span className="truncate select-all">{manualJoinCommand}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(manualJoinCommand);
                      setCopiedCmd(true);
                      setTimeout(() => setCopiedCmd(false), 2000);
                    }}
                    className="shrink-0 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[10px] text-cyan-300 cursor-pointer"
                  >
                    {copiedCmd ? "COPIED!" : "COPY CMD"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Active Cluster Nodes Table */}
          {report.nodes.length > 0 && (
            <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
              {report.nodes.map((n) => (
                <div
                  key={n.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3 font-mono text-xs"
                >
                  <div>
                    <span className="font-bold text-cyan-300">{n.hostname}</span>
                    <span className="ml-2 text-[11px] text-slate-500">
                      ({n.id})
                    </span>
                    <span className="ml-2 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200">
                      {n.manager_status || "Worker"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className="text-slate-400">Docker {n.engine_version}</span>
                    <span
                      className={
                        n.status === "Ready"
                          ? "text-emerald-400 font-bold"
                          : "text-rose-400"
                      }
                    >
                      {n.status} / {n.availability}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
