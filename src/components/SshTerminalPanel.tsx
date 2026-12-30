"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  execSshTerminalCommand,
  ServerProfile,
  TerminalExecResult,
} from "@/lib/tauri-bridge";

interface SshTerminalPanelProps {
  activeServer: ServerProfile | null;
}

export default function SshTerminalPanel({
  activeServer,
}: SshTerminalPanelProps) {
  const [cwd, setCwd] = useState("/home");
  const [command, setCommand] = useState("");
  const [useSudo, setUseSudo] = useState(false);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<TerminalExecResult[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [error, setError] = useState<string | null>(null);

  const outputEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (activeServer) {
      setCwd(
        activeServer.username === "root"
          ? "/root"
          : `/home/${activeServer.username}`
      );
      setHistory([]);
      setError(null);
    }
  }, [activeServer]);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [history]);

  async function runCommand(overrideCmd?: string, overrideSudo?: boolean) {
    const rawCmd = (overrideCmd ?? command).trim();
    const sudoFlag = overrideSudo ?? useSudo;
    if (!activeServer || !rawCmd || running) return;

    setRunning(true);
    setError(null);
    if (!overrideCmd) {
      setCommand("");
      setCmdHistory((prev) => [rawCmd, ...prev.slice(0, 49)]);
      setHistoryIdx(-1);
    }

    try {
      const res = await execSshTerminalCommand({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        command: rawCmd,
        current_dir: cwd,
        use_sudo: sudoFlag,
      });
      setCwd(res.cwd);
      setHistory((prev) => [...prev, res]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (cmdHistory.length === 0) return;
      const nextIdx = Math.min(historyIdx + 1, cmdHistory.length - 1);
      setHistoryIdx(nextIdx);
      setCommand(cmdHistory[nextIdx]);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setCommand("");
      } else {
        const nextIdx = historyIdx - 1;
        setHistoryIdx(nextIdx);
        setCommand(cmdHistory[nextIdx]);
      }
    }
  }

  const quickSnippets: Array<{ label: string; cmd: string; sudo?: boolean }> = [
    { label: "Disk & RAM", cmd: "df -h / && echo '---' && free -h" },
    { label: "Top Processes", cmd: "ps aux --sort=-%mem | head -n 12" },
    { label: "Test Nginx", cmd: "nginx -t", sudo: true },
    { label: "Active Services", cmd: "systemctl list-units --type=service --state=running | head -n 20" },
    { label: "Listening Ports", cmd: "ss -tulpn" },
    { label: "Recent Auth Log", cmd: "tail -n 25 /var/log/auth.log", sudo: true },
  ];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
              Embedded SSH Command Terminal
            </h2>
            {activeServer && (
              <span className="rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                {activeServer.username}@{activeServer.host}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Authenticated directly via your OS Keychain vault. Tracks working directory (<code className="text-cyan-400">cd</code>) and supports ↑/↓ command history.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setHistory([])}
          className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 font-mono text-xs text-slate-300 hover:border-cyan-400/50 cursor-pointer"
        >
          Clear Console
        </button>
      </div>

      {/* Quick One-Click Sysadmin Commands */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-[11px] uppercase text-slate-500 mr-1">
          Quick Run:
        </span>
        {quickSnippets.map((snip) => (
          <button
            key={snip.label}
            type="button"
            disabled={!activeServer || running}
            onClick={() => runCommand(snip.cmd, Boolean(snip.sudo))}
            className="rounded border border-slate-700/90 bg-[#060a15] px-2.5 py-1 font-mono text-[11px] text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {snip.label}
          </button>
        ))}
      </div>

      {/* Terminal Screen */}
      <div
        onClick={() => inputRef.current?.focus()}
        className="h-96 overflow-y-auto rounded-lg border border-slate-800 bg-[#03050a] p-4 font-mono text-xs space-y-4 cursor-text"
      >
        {history.length === 0 && !error && (
          <div className="text-slate-500 space-y-1">
            <div>
              Connected to vault profile:{" "}
              <span className="text-cyan-400">
                {activeServer
                  ? `${activeServer.username}@${activeServer.host}:${activeServer.port}`
                  : "No server selected"}
              </span>
            </div>
            <div>Working directory: {cwd}</div>
            <div>Type any Linux command below or click a Quick Run snippet above.</div>
          </div>
        )}

        {history.map((item, idx) => (
          <div key={idx} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-cyan-300">
              <div>
                <span className="text-emerald-400">
                  {activeServer?.username}@{activeServer?.host}
                </span>
                <span className="text-slate-500">:</span>
                <span className="text-cyan-400">{item.cwd}</span>
                <span className="text-slate-400">$ </span>
                <span className="font-bold text-slate-100">{item.command}</span>
              </div>
              <span
                className={`text-[10px] ${
                  item.exit_code === 0 ? "text-slate-500" : "text-rose-400"
                }`}
              >
                exit {item.exit_code} • {item.duration_ms}ms
              </span>
            </div>

            {item.stdout && (
              <pre className="whitespace-pre-wrap text-slate-200 leading-relaxed pl-2 border-l border-slate-800">
                {item.stdout}
              </pre>
            )}
          </div>
        ))}

        {running && (
          <div className="text-cyan-400 animate-pulse">Executing on remote host...</div>
        )}

        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-950/40 p-2.5 text-rose-300">
            {error}
          </div>
        )}

        <div ref={outputEndRef} />
      </div>

      {/* Command Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runCommand();
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <div className="flex-1 min-w-[240px] flex items-center rounded-lg border border-slate-700 bg-[#060a15] px-3 py-2 font-mono text-xs focus-within:border-cyan-400">
          <span className="text-cyan-400 mr-2 shrink-0">{cwd} $</span>
          <input
            ref={inputRef}
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!activeServer || running}
            placeholder="Enter Linux command (e.g. ls -la, ufw status, htop -n 1)..."
            className="w-full bg-transparent text-slate-100 placeholder-slate-600 focus:outline-none"
          />
        </div>

        <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#060a15] px-3 py-2 font-mono text-xs text-amber-300 cursor-pointer">
          <input
            type="checkbox"
            checked={useSudo}
            onChange={(e) => setUseSudo(e.target.checked)}
            className="rounded border-slate-600 bg-slate-900 text-amber-400"
          />
          sudo
        </label>

        <button
          type="submit"
          disabled={!activeServer || running || !command.trim()}
          className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
        >
          Run
        </button>
      </form>
    </section>
  );
}
