"use client";

import React, { useState, useEffect } from "react";
import {
  addUfwPortRule,
  deleteUfwPortRule,
  editUfwPortRule,
  FirewallExecutionPlan,
  ServerProfile,
  UfwRuleItem,
} from "@/lib/tauri-bridge";

interface FirewallPlanCardProps {
  plan: FirewallExecutionPlan;
  activeServer: ServerProfile;
  ruleInput: {
    target_port: number;
    protocol: "tcp" | "udp" | "any";
    action: "allow" | "deny";
    source_ip?: string;
  };
  editingRule?: UfwRuleItem | null;
  onSuccess: (message: string) => Promise<void>;
  onDismiss: () => void;
}

type PlanState =
  | "review"
  | "applying"
  | "awaiting_confirm"
  | "confirmed"
  | "rolled_back"
  | "error";

export default function FirewallPlanCard({
  plan,
  activeServer,
  ruleInput,
  editingRule,
  onSuccess,
  onDismiss,
}: FirewallPlanCardProps) {
  const [status, setStatus] = useState<PlanState>("review");
  const [secondsLeft, setSecondsLeft] = useState<number>(60);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "awaiting_confirm") return;

    if (secondsLeft <= 0) {
      handleAutoRollback();
      return;
    }

    const timer = setInterval(() => {
      setSecondsLeft((prev) => prev - 1);
    }, 1000);

    return () => clearInterval(timer);
  }, [status, secondsLeft]);

  async function handleAutoRollback() {
    setStatus("rolled_back");
    try {
      const targetStr =
        ruleInput.protocol === "any"
          ? String(ruleInput.target_port)
          : `${ruleInput.target_port}/${ruleInput.protocol}`;
      await deleteUfwPortRule({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        rule_number: 0,
        rule_target: targetStr,
      });
      await onSuccess("Dead-man timer expired: automatically reverted firewall rule.");
    } catch {
      setErrorMsg("Timer expired, but automatic rollback call failed.");
    }
  }

  async function handleApprove() {
    setStatus("applying");
    setErrorMsg(null);
    try {
      const msg = editingRule
        ? await editUfwPortRule({
            host: activeServer.host,
            port: activeServer.port,
            username: activeServer.username,
            key_id: activeServer.key_id,
            old_rule_number: editingRule.rule_number,
            old_rule_target: editingRule.to,
            target_port: ruleInput.target_port,
            protocol: ruleInput.protocol,
            action: ruleInput.action,
            source_ip: ruleInput.source_ip,
          })
        : await addUfwPortRule({
            host: activeServer.host,
            port: activeServer.port,
            username: activeServer.username,
            key_id: activeServer.key_id,
            target_port: ruleInput.target_port,
            protocol: ruleInput.protocol,
            action: ruleInput.action,
            source_ip: ruleInput.source_ip,
          });

      setSecondsLeft(60);
      setStatus("awaiting_confirm");
      await onSuccess(msg);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatus("error");
    }
  }

  function handleConfirmConnection() {
    setStatus("confirmed");
  }

  return (
    <div className="rounded-xl border border-cyan-500/40 bg-[#050811] p-4 shadow-lg text-slate-100 space-y-3">
      <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
        <div>
          <span className="inline-block rounded bg-cyan-500/20 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-300">
            PLAN-DIFF-APPROVE • {plan.backend} • TX #{plan.transaction_id}
          </span>
          <h3 className="mt-1 font-mono text-xs font-bold text-white">{plan.summary}</h3>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="font-mono text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
        >
          ✕ Close
        </button>
      </div>

      {/* Command Diff Preview */}
      <div className="space-y-2 font-mono text-xs">
        <div>
          <p className="mb-1 text-[11px] text-emerald-400">+ Commands to Execute</p>
          <div className="rounded border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-emerald-200">
            {plan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-1 text-[11px] text-amber-400">
            ↺ Auto-Rollback Safety Net (Triggers if unconfirmed in 60s)
          </p>
          <div className="rounded border border-amber-500/30 bg-amber-950/20 p-2.5 text-amber-200/80">
            {plan.rollback_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded border border-rose-500/40 bg-rose-950/40 p-2.5 font-mono text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Footer Actions */}
      <div className="pt-1">
        {status === "review" && (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onDismiss}
              className="rounded border border-slate-700 px-3 py-1.5 font-mono text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApprove}
              className="rounded border border-emerald-400/60 bg-emerald-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/35 cursor-pointer"
            >
              Approve &amp; Apply with 60s Safety Switch
            </button>
          </div>
        )}

        {status === "applying" && (
          <div className="text-center font-mono text-xs text-cyan-300">
            Applying rule and arming 60-second safety switch...
          </div>
        )}

        {status === "awaiting_confirm" && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-xs font-bold text-amber-300">
                  Dead-Man Switch Armed: {secondsLeft}s remaining
                </p>
                <p className="text-[11px] text-slate-300">
                  Confirm connectivity to permanently lock in this rule.
                </p>
              </div>
              <button
                type="button"
                onClick={handleConfirmConnection}
                className="rounded bg-amber-500 px-3 py-1.5 font-mono text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                Confirm Connection
              </button>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-amber-400 transition-all duration-1000 ease-linear"
                style={{ width: `${(secondsLeft / 60) * 100}%` }}
              />
            </div>
          </div>
        )}

        {status === "confirmed" && (
          <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-center font-mono text-xs text-emerald-300">
            ✓ Connection verified. Rollback disarmed and firewall rule is permanently active.
          </div>
        )}

        {status === "rolled_back" && (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-center font-mono text-xs text-rose-300">
            ↺ 60s timer expired without confirmation. Rule was automatically reverted.
          </div>
        )}
      </div>
    </div>
  );
}
