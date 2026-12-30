"use client";

import React, { useState } from "react";
import {
  buildMinecraftControlPlan,
  buildMinecraftInstallPlan,
  MinecraftControlAction,
  MinecraftControlPlan,
  MinecraftInstallPlan,
  runSshScript,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface MinecraftServerPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

type ServerState = "active" | "inactive" | "failed" | "unknown";

function sanitizeServerName(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "survival"
  );
}

function parseActiveState(output: string): ServerState {
  const lines = output.split(/\r?\n/).map((l) => l.trim().toLowerCase());
  if (lines.includes("active") || lines.includes("activating")) return "active";
  if (lines.includes("failed")) return "failed";
  if (lines.includes("inactive") || lines.includes("deactivating")) return "inactive";
  return "unknown";
}

export default function MinecraftServerPanel({
  activeServer,
  onLog,
  onAskAiCopilot,
}: MinecraftServerPanelProps) {
  // Quick Setup Wizard state
  const [serverName, setServerName] = useState("survival");
  const [engine, setEngine] = useState<"paper" | "vanilla" | "fabric">("paper");
  const [mcVersion, setMcVersion] = useState("1.21.4");
  const [ramGb, setRamGb] = useState(4);
  const [port, setPort] = useState("25565");
  const [motd, setMotd] = useState("Server Command Center Minecraft Server");
  const [gamemode, setGamemode] = useState("survival");
  const [difficulty, setDifficulty] = useState("normal");
  const [maxPlayers, setMaxPlayers] = useState("20");
  const [whitelistOn, setWhitelistOn] = useState(false);
  const [acceptEula, setAcceptEula] = useState(false);

  const [buildingInstall, setBuildingInstall] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installPlan, setInstallPlan] = useState<MinecraftInstallPlan | null>(null);
  const [installedServer, setInstalledServer] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Live Server Controls state
  const [controlServer, setControlServer] = useState("");
  const [playerName, setPlayerName] = useState("");
  const [buildingControl, setBuildingControl] =
    useState<MinecraftControlAction | null>(null);
  const [runningControl, setRunningControl] = useState(false);
  const [controlPlan, setControlPlan] = useState<MinecraftControlPlan | null>(null);
  const [lastControlOutput, setLastControlOutput] = useState<string | null>(null);
  const [serverState, setServerState] = useState<ServerState>("unknown");

  const effectiveControlServer =
    controlServer.trim() || sanitizeServerName(serverName);

  async function handlePreviewInstall(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer) return;
    setBuildingInstall(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await buildMinecraftInstallPlan({
        server_name: serverName,
        engine,
        mc_version: mcVersion.trim() || "1.21.4",
        ram_gb: ramGb,
        port: Number(port) || 25565,
        motd: motd.trim() || undefined,
        gamemode: gamemode as "survival" | "creative" | "adventure" | "spectator",
        difficulty: difficulty as "peaceful" | "easy" | "normal" | "hard",
        max_players: Number(maxPlayers) || 20,
        whitelist: whitelistOn,
        accept_eula: acceptEula,
        open_firewall: true,
      });
      setInstallPlan(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuildingInstall(false);
    }
  }

  async function handleInstall() {
    if (!activeServer || !installPlan) return;
    setInstalling(true);
    setError(null);
    setStatusMsg(null);
    try {
      onLog?.(
        "minecraft",
        `Installing ${installPlan.summary} on ${activeServer.host}...`,
        false
      );
      const out = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: installPlan.wrapped_execution_script,
      });
      setInstalledServer(installPlan.server_name);
      setControlServer(installPlan.server_name);
      setServerState(parseActiveState(out));
      setStatusMsg(
        `✓ ${installPlan.service_name} installed at ${installPlan.server_dir} (port ${installPlan.port}).`
      );
      onLog?.(
        "minecraft",
        `Minecraft server '${installPlan.server_name}' installed (${installPlan.service_name}).`,
        false
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("minecraft-error", msg, true);
    } finally {
      setInstalling(false);
    }
  }

  async function handleBuildControl(
    action: MinecraftControlAction,
    player?: string
  ) {
    if (!activeServer) return;
    setBuildingControl(action);
    setError(null);
    try {
      const plan = await buildMinecraftControlPlan({
        server_name: effectiveControlServer,
        action,
        player,
      });
      setControlPlan(plan);
      setLastControlOutput(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuildingControl(null);
    }
  }

  async function handleRunControl() {
    if (!activeServer || !controlPlan) return;
    setRunningControl(true);
    setError(null);
    try {
      onLog?.("minecraft", `${controlPlan.summary} on ${activeServer.host}...`, false);
      const out = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: controlPlan.wrapped_execution_script,
      });
      setLastControlOutput(out || "(no output)");
      if (
        controlPlan.action === "status" ||
        controlPlan.action === "start" ||
        controlPlan.action === "stop" ||
        controlPlan.action === "restart"
      ) {
        setServerState(parseActiveState(out));
      }
      onLog?.("minecraft", `${controlPlan.summary} — done.`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("minecraft-error", msg, true);
    } finally {
      setRunningControl(false);
    }
  }

  const stateBadge =
    serverState === "active"
      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
      : serverState === "failed"
      ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
      : "border-slate-600/60 bg-slate-800/70 text-slate-400";
  const stateLabel =
    serverState === "active"
      ? "● ACTIVE"
      : serverState === "failed"
      ? "✕ FAILED"
      : serverState === "inactive"
      ? "○ INACTIVE"
      : "? UNKNOWN";

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-3">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Minecraft Server Manager
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            PaperMC / Vanilla / Fabric on Java 21 under the isolated{" "}
            <code className="text-cyan-300">minecraft</code> system user at{" "}
            <code className="text-cyan-300">/opt/minecraft/&lt;name&gt;</code> — hardened
            systemd unit, one-click controls &amp; world backups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Review Minecraft server "${serverName}" (${engine} ${mcVersion}) on ${activeServer?.host} — check Java 21 JVM heap sizing, firewall port 25565, systemd status, and world backups:`,
                  JSON.stringify({ serverName, engine, mcVersion, stateLabel }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-1.5 font-mono text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Tune &amp; Diagnose
            </button>
          )}
          <span
            className={`rounded-full border px-3 py-1 font-mono text-[11px] font-bold ${stateBadge}`}
          >
            {stateLabel}
          </span>
        </div>
      </div>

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

      {/* Quick Setup Wizard */}
      <form
        onSubmit={handlePreviewInstall}
        className="rounded-xl border border-emerald-500/30 bg-[#050811] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-emerald-300">
            Quick Setup Wizard
          </div>
          <div className="font-mono text-[11px] text-slate-500">
            systemd unit: minecraft-{sanitizeServerName(serverName)}.service
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Server Name
            </label>
            <input
              type="text"
              value={serverName}
              onChange={(e) => setServerName(e.target.value)}
              placeholder="survival"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Engine
            </label>
            <select
              value={engine}
              onChange={(e) =>
                setEngine(e.target.value as "paper" | "vanilla" | "fabric")
              }
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value="paper">PaperMC (Recommended)</option>
              <option value="vanilla">Vanilla</option>
              <option value="fabric">Fabric</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              MC Version
            </label>
            <input
              type="text"
              value={mcVersion}
              onChange={(e) => setMcVersion(e.target.value)}
              placeholder="1.21.4 or latest"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Port
            </label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Max Players
            </label>
            <input
              type="number"
              min={1}
              max={500}
              value={maxPlayers}
              onChange={(e) => setMaxPlayers(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Gamemode
            </label>
            <select
              value={gamemode}
              onChange={(e) => setGamemode(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value="survival">Survival</option>
              <option value="creative">Creative</option>
              <option value="adventure">Adventure</option>
              <option value="spectator">Spectator</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Difficulty
            </label>
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value="peaceful">Peaceful</option>
              <option value="easy">Easy</option>
              <option value="normal">Normal</option>
              <option value="hard">Hard</option>
            </select>
          </div>
          <div className="sm:col-span-8">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              MOTD
            </label>
            <input
              type="text"
              value={motd}
              onChange={(e) => setMotd(e.target.value)}
              placeholder="Welcome to our SMP!"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              RAM Allocation: <span className="font-bold text-cyan-300">{ramGb} GB</span>
              <span className="text-slate-500"> ({ramGb} GB -Xms / -Xmx)</span>
            </label>
            <input
              type="range"
              min={2}
              max={16}
              step={1}
              value={ramGb}
              onChange={(e) => setRamGb(Number(e.target.value))}
              className="w-full accent-emerald-400 cursor-pointer"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-500">
              <span>2 GB</span>
              <span>16 GB</span>
            </div>
          </div>

          <div className="sm:col-span-2 flex items-end pb-1">
            <label className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={whitelistOn}
                onChange={(e) => setWhitelistOn(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-cyan-400"
              />
              Whitelist On
            </label>
          </div>

          <div className="sm:col-span-4 flex items-end pb-1">
            <label className="inline-flex items-start gap-2 font-mono text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={acceptEula}
                onChange={(e) => setAcceptEula(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 bg-slate-900 text-cyan-400"
              />
              <span>
                I accept the{" "}
                <a
                  href="https://aka.ms/MinecraftEULA"
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-300 underline"
                >
                  Minecraft EULA
                </a>{" "}
                (writes <code>eula=true</code>)
              </span>
            </label>
          </div>

          <div className="sm:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={buildingInstall || !activeServer || !acceptEula}
              className="w-full rounded border border-emerald-400/60 bg-emerald-500/25 px-3 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/35 disabled:opacity-40 cursor-pointer"
            >
              {buildingInstall ? "Generating..." : "Preview Plan"}
            </button>
          </div>
        </div>
      </form>

      {/* Install Plan-Diff-Approve Card */}
      {installPlan && (
        <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">{installPlan.summary}</span>
            <span className="text-[11px] text-slate-400">
              {installPlan.server_dir} • {installPlan.service_name}
            </span>
          </div>

          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1">
            {installPlan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>

          {activeServer && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={installing}
                onClick={handleInstall}
                className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              >
                {installing
                  ? "Installing (Java 21 + server jar)..."
                  : `Approve & Install on ${activeServer.host}`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Live Server Controls */}
      <div className="rounded-xl border border-slate-800 bg-[#050811] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
          <div className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
            Live Server Controls
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
            {installedServer && (
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                installed: {installedServer}
              </span>
            )}
            <span className={`rounded-full border px-2.5 py-0.5 font-bold ${stateBadge}`}>
              {stateLabel}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Target Server (name → minecraft-&lt;name&gt;.service)
            </label>
            <input
              type="text"
              value={controlServer}
              onChange={(e) => setControlServer(e.target.value)}
              placeholder={sanitizeServerName(serverName)}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-8 flex flex-wrap items-end gap-2">
            {(
              [
                {
                  action: "start",
                  label: "▶ Start",
                  cls: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25",
                },
                {
                  action: "stop",
                  label: "■ Stop",
                  cls: "border-rose-400/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25",
                },
                {
                  action: "restart",
                  label: "↻ Restart",
                  cls: "border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25",
                },
                {
                  action: "status",
                  label: "● Status",
                  cls: "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25",
                },
                {
                  action: "backup",
                  label: "💾 World Backup",
                  cls: "border-slate-500/60 bg-slate-800/80 text-slate-200 hover:bg-slate-700",
                },
              ] as Array<{ action: MinecraftControlAction; label: string; cls: string }>
            ).map((b) => (
              <button
                key={b.action}
                type="button"
                disabled={buildingControl !== null || runningControl || !activeServer}
                onClick={() => handleBuildControl(b.action)}
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-bold cursor-pointer disabled:opacity-40 ${b.cls}`}
              >
                {buildingControl === b.action ? "Planning..." : b.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Player Name (whitelist / OP)
            </label>
            <input
              type="text"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="Notch"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-8 flex flex-wrap items-end gap-2">
            <button
              type="button"
              disabled={
                buildingControl !== null || runningControl || !activeServer || !playerName.trim()
              }
              onClick={() => handleBuildControl("whitelist_add", playerName.trim())}
              className="rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
            >
              {buildingControl === "whitelist_add" ? "Planning..." : "＋ Add to Whitelist"}
            </button>
            <button
              type="button"
              disabled={
                buildingControl !== null || runningControl || !activeServer || !playerName.trim()
              }
              onClick={() => handleBuildControl("op_add", playerName.trim())}
              className="rounded-lg border border-purple-400/50 bg-purple-500/15 px-3 py-1.5 font-mono text-xs font-bold text-purple-200 hover:bg-purple-500/25 disabled:opacity-40 cursor-pointer"
            >
              {buildingControl === "op_add" ? "Planning..." : "★ Grant OP"}
            </button>
          </div>
        </div>

        {controlPlan && (
          <div className="rounded-lg border border-cyan-500/30 bg-[#0b1224]/70 p-3 font-mono text-xs space-y-2">
            <div className="font-bold text-cyan-300">{controlPlan.summary}</div>
            <div className="rounded border border-slate-800 bg-[#090f1d] p-2 text-cyan-200 space-y-0.5">
              {controlPlan.preview_commands.map((cmd, idx) => (
                <div key={idx}>$ {cmd}</div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={runningControl}
                onClick={() => setControlPlan(null)}
                className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"
              >
                Dismiss
              </button>
              <button
                type="button"
                disabled={runningControl || !activeServer}
                onClick={handleRunControl}
                className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              >
                {runningControl
                  ? "Running..."
                  : `Approve & Run on ${activeServer?.host ?? ""}`}
              </button>
            </div>
          </div>
        )}

        {lastControlOutput && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-[#03060c] p-2.5 font-mono text-[11px] text-slate-300">
            {lastControlOutput}
          </pre>
        )}
      </div>
    </section>
  );
}
