"use client";

import React, { useState } from "react";
import {
  buildWireGuardInitPlan,
  buildWireGuardPeerPlan,
  runSshScript,
  ServerProfile,
  WireGuardInitPlan,
  WireGuardPeerPlan,
} from "@/lib/tauri-bridge";

interface WireGuardVpnPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function WireGuardVpnPanel({
  activeServer,
  onLog,
  onAskAiCopilot,
}: WireGuardVpnPanelProps) {
  const [listenPort, setListenPort] = useState("51820");
  const [peerName, setPeerName] = useState("laptop-admin");
  const [clientIp, setClientIp] = useState("10.66.66.2/32");
  const [fullTunnel, setFullTunnel] = useState(true);

  const [initPlan, setInitPlan] = useState<WireGuardInitPlan | null>(null);
  const [peerPlan, setPeerPlan] = useState<WireGuardPeerPlan | null>(null);
  const [generatedConf, setGeneratedConf] = useState<string | null>(null);
  const [copiedConf, setCopiedConf] = useState(false);

  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePreviewInit() {
    setLoading(true);
    setError(null);
    try {
      const plan = await buildWireGuardInitPlan({
        listen_port: Number(listenPort) || 51820,
      });
      setInitPlan(plan);
      setPeerPlan(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleExecuteInit() {
    if (!activeServer || !initPlan) return;
    setExecuting(true);
    setError(null);
    try {
      onLog?.("wireguard", `Initializing WireGuard VPN on ${activeServer.host}...`, false);
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: initPlan.wrapped_execution_script,
      });
      onLog?.("wireguard", `WireGuard wg0 active on ${activeServer.host}:${listenPort}`, false);
      setInitPlan(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("wireguard-error", msg, true);
    } finally {
      setExecuting(false);
    }
  }

  async function handlePreviewPeer(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !peerName.trim()) return;
    setLoading(true);
    setError(null);
    setGeneratedConf(null);
    try {
      const plan = await buildWireGuardPeerPlan({
        peer_name: peerName.trim(),
        client_ip: clientIp.trim(),
        server_public_host: activeServer.host,
        listen_port: Number(listenPort) || 51820,
        full_tunnel: fullTunnel,
      });
      setPeerPlan(plan);
      setInitPlan(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleCreatePeer() {
    if (!activeServer || !peerPlan) return;
    setExecuting(true);
    setError(null);
    try {
      onLog?.("wireguard", `Provisioning peer '${peerPlan.peer_name}' on ${activeServer.host}...`, false);
      const output = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: peerPlan.wrapped_execution_script,
      });
      // Extract clean [Interface] ... config block from output
      const idx = output.indexOf("[Interface]");
      const cleanConf = idx >= 0 ? output.slice(idx).trim() : output.trim();
      setGeneratedConf(cleanConf);
      setPeerPlan(null);
      onLog?.("wireguard", `Peer '${peerPlan.peer_name}' (${peerPlan.client_ip}) active.`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("wireguard-error", msg, true);
    } finally {
      setExecuting(false);
    }
  }

  function handleDownloadConf() {
    if (!generatedConf) return;
    const blob = new Blob([generatedConf], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${peerName.trim() || "wg-client"}.conf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            WireGuard Private VPN Server &amp; Peer Generator
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Turn any server in your fleet into a private WireGuard VPN or create zero-trust split-tunnel access for admin ports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Review WireGuard VPN configuration, UDP port ${listenPort} firewall rules, AllowedIPs (${clientIp}), and private fleet tunnel routing on ${activeServer?.host}:`,
                  JSON.stringify({ listenPort, peerName, clientIp, fullTunnel, hasInitPlan: Boolean(initPlan), hasPeerPlan: Boolean(peerPlan) }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Troubleshoot VPN
            </button>
          )}
          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handlePreviewInit}
            className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-4 py-2 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
          >
            1. Setup / Enable WireGuard Server
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Step 1 Plan-Diff-Approve Card (Server Init) */}
      {initPlan && activeServer && (
        <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="font-bold text-emerald-300">{initPlan.summary}</div>
          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1">
            {initPlan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setInitPlan(null)}
              className="rounded border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={executing}
              onClick={handleExecuteInit}
              className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
            >
              {executing ? "Installing WireGuard..." : `Approve & Start wg0 on ${activeServer.host}`}
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Client Peer Generator Form */}
      <form onSubmit={handlePreviewPeer} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Device / Peer Name
          </label>
          <input
            type="text"
            required
            value={peerName}
            onChange={(e) => setPeerName(e.target.value)}
            placeholder="iphone-doc"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Assigned Tunnel IP
          </label>
          <input
            type="text"
            required
            value={clientIp}
            onChange={(e) => setClientIp(e.target.value)}
            placeholder="10.66.66.2/32"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            UDP Port
          </label>
          <input
            type="number"
            required
            value={listenPort}
            onChange={(e) => setListenPort(e.target.value)}
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Routing Mode
          </label>
          <select
            value={fullTunnel ? "full" : "split"}
            onChange={(e) => setFullTunnel(e.target.value === "full")}
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          >
            <option value="full">Full VPN (0.0.0.0/0)</option>
            <option value="split">Admin Split-Tunnel (10.66.66.0/24)</option>
          </select>
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={!activeServer || loading}
            className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
          >
            Generate Client Peer
          </button>
        </div>
      </form>

      {/* Peer Plan-Diff-Approve Card */}
      {peerPlan && activeServer && (
        <div className="rounded-lg border border-cyan-500/40 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-cyan-300">{peerPlan.summary}</span>
            <span className="text-[11px] text-slate-400">{peerPlan.tunnel_mode}</span>
          </div>
          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-emerald-200 space-y-1">
            {peerPlan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPeerPlan(null)}
              className="rounded border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={executing}
              onClick={handleCreatePeer}
              className="rounded bg-cyan-500 px-4 py-1.5 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              {executing ? "Generating Keys..." : "Approve & Create Peer Config"}
            </button>
          </div>
        </div>
      )}

      {/* Ready-to-Import Client Config Output */}
      {generatedConf && (
        <div className="rounded-lg border border-emerald-500/40 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">
              ✓ Client Profile Ready — Import into WireGuard Desktop or Mobile App
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(generatedConf);
                  setCopiedConf(true);
                  setTimeout(() => setCopiedConf(false), 2000);
                }}
                className="rounded border border-cyan-400/50 bg-cyan-500/20 px-3 py-1 font-bold text-cyan-200 hover:bg-cyan-500/30 cursor-pointer"
              >
                {copiedConf ? "✓ Copied!" : "Copy Config"}
              </button>
              <button
                type="button"
                onClick={handleDownloadConf}
                className="rounded bg-emerald-600 px-3 py-1 font-bold text-white hover:bg-emerald-500 cursor-pointer"
              >
                Download .conf
              </button>
            </div>
          </div>

          <pre className="whitespace-pre-wrap rounded border border-slate-800 bg-[#090f1d] p-3 text-[11px] text-cyan-200">
            {generatedConf}
          </pre>
        </div>
      )}
    </section>
  );
}
