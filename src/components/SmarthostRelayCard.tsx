"use client";

import React, { useState } from "react";
import {
  buildSmarthostPlan,
  runSshScript,
  ServerProfile,
  SmarthostPlan,
} from "@/lib/tauri-bridge";

interface SmarthostRelayCardProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
}

export default function SmarthostRelayCard({
  activeServer,
  onLog,
}: SmarthostRelayCardProps) {
  const [relayHost, setRelayHost] = useState("");
  const [relayPort, setRelayPort] = useState("587");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [testRecipient, setTestRecipient] = useState("");

  const [building, setBuilding] = useState(false);
  const [applying, setApplying] = useState(false);
  const [plan, setPlan] = useState<SmarthostPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  async function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    if (!relayHost.trim() || !username.trim() || !password.trim()) return;
    setBuilding(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await buildSmarthostPlan({
        relay_host: relayHost.trim(),
        relay_port: Number(relayPort) || 587,
        username: username.trim(),
        password: password.trim(),
        test_recipient: testRecipient.trim() || undefined,
      });
      setPlan(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuilding(false);
    }
  }

  async function handleExecute(script: string, label: string) {
    if (!activeServer) return;
    setApplying(true);
    setError(null);
    setStatusMsg(null);
    try {
      onLog?.("smarthost", `Applying ${label} on ${activeServer.host}...`, false);
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script,
      });
      setStatusMsg(`✓ ${label} applied cleanly on ${activeServer.host}.`);
      onLog?.("smarthost", `${label} completed on ${activeServer.host}.`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("smarthost-error", msg, true);
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header + Provider Presets */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-3">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            External SMTP Smarthost Relay
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Route system alerts and outbound app mail through Mailgun, Amazon SES, SendGrid, or Postmark when port 25 is blocked.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
          <button
            type="button"
            onClick={() => {
              setRelayHost("smtp.mailgun.org");
              setRelayPort("587");
            }}
            className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
          >
            Preset: Mailgun
          </button>
          <button
            type="button"
            onClick={() => {
              setRelayHost("amazonaws.com");
              setRelayPort("587");
            }}
            className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
          >
            Preset: Amazon SES
          </button>
          <button
            type="button"
            onClick={() => {
              setRelayHost("smtp.sendgrid.net");
              setRelayPort("587");
              setUsername("apikey");
            }}
            className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
          >
            Preset: SendGrid
          </button>
          <button
            type="button"
            onClick={() => {
              setRelayHost("postmarkapp.com");
              setRelayPort("587");
            }}
            className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
          >
            Preset: Postmark
          </button>
        </div>
      </div>

      {/* Smarthost Form */}
      <form onSubmit={handlePreview} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
        <div className="sm:col-span-2">
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            SMTP Relay Host
          </label>
          <input
            type="text"
            required
            value={relayHost}
            onChange={(e) => setRelayHost(e.target.value)}
            placeholder="smtp.mailgun.org"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Port (TLS)
          </label>
          <input
            type="number"
            required
            value={relayPort}
            onChange={(e) => setRelayPort(e.target.value)}
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            SMTP Username
          </label>
          <input
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="postmaster@domain.com"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div>
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            SMTP Password / API Key
          </label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div className="sm:col-span-3">
          <label className="block font-mono text-[11px] text-slate-400 mb-1">
            Optional Test Email Recipient (Sends verification email after reload)
          </label>
          <input
            type="email"
            value={testRecipient}
            onChange={(e) => setTestRecipient(e.target.value)}
            placeholder="admin@yourdomain.com"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100"
          />
        </div>

        <div className="sm:col-span-2 flex items-end justify-end gap-2">
          <button
            type="submit"
            disabled={building}
            className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
          >
            {building ? "Generating Plan..." : "Preview Smarthost Plan"}
          </button>
        </div>
      </form>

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

      {/* Plan-Diff-Approve Card */}
      {plan && (
        <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">{plan.summary}</span>
            <span className="text-[11px] text-slate-400">
              Auto-backs up /etc/postfix/main.cf first
            </span>
          </div>

          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1">
            {plan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>

          {activeServer && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={applying}
                onClick={() =>
                  handleExecute(plan.wrapped_revert_script, "Revert to Direct MX Delivery")
                }
                className="rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer"
              >
                Revert to Direct MX
              </button>
              <button
                type="button"
                disabled={applying}
                onClick={() =>
                  handleExecute(plan.wrapped_execution_script, `Smarthost (${plan.relay_target})`)
                }
                className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              >
                {applying
                  ? "Configuring Postfix..."
                  : `Approve & Enable Relay on ${activeServer.host}`}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
