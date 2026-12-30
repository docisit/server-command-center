"use client";

import React, { useState } from "react";
import {
  controlFail2ban,
  deleteUfwPortRule,
  detectServerFirewallBackend,
  FirewallBackendStatus,
  FirewallExecutionPlan,
  getFirewallExecutionPlan,
  getFirewallInstallPlan,
  runSshScript,
  UfwRuleItem,
  FirewallSecurityReport,
  scanFirewallFail2ban,
  ServerProfile,
} from "@/lib/tauri-bridge";
import FirewallPlanCard from "@/components/FirewallPlanCard";

interface FirewallFail2banPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function FirewallFail2banPanel({
  activeServer,
  onLog,
  onAskAiCopilot,
}: FirewallFail2banPanelProps) {
  const [report, setReport] = useState<FirewallSecurityReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add UFW Rule State
  const [showAddRule, setShowAddRule] = useState(false);
  const [targetPort, setTargetPort] = useState("");
  const [protocol, setProtocol] = useState<"tcp" | "udp" | "any">("tcp");
  const [ruleAction, setRuleAction] = useState<"allow" | "deny">("allow");
  const [sourceIp, setSourceIp] = useState("");
  const [previewPlan, setPreviewPlan] = useState<FirewallExecutionPlan | null>(null);
const [generatingPlan, setGeneratingPlan] = useState(false);
  const [fwBackend, setFwBackend] = useState<FirewallBackendStatus | null>(null);
  const [switchingBackend, setSwitchingBackend] = useState(false);
  const [osFamily, setOsFamily] = useState<"debian" | "rhel">("debian");

  async function handleSwitchBackend(target: "ufw" | "firewalld") {
    if (!activeServer) return;
    setSwitchingBackend(true);
    setError(null);
    try {
      const plan = await getFirewallInstallPlan(target, osFamily, activeServer.port || 22);
      const joinedScript = plan.commands.join(" && ");
      onLog?.("firewall", `Switching firewall backend to ${target.toUpperCase()}...`, false);
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: joinedScript,
      });
      onLog?.("firewall", `${target.toUpperCase()} installed and enabled (SSH port ${activeServer.port} whitelisted).`, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("firewall-error", msg, true);
    } finally {
      setSwitchingBackend(false);
    }
  }

async function handlePreviewPlan() {
  if (!activeServer || !targetPort) return;
  setGeneratingPlan(true);
  setError(null);
  try {
    const activeDriver = fwBackend?.active === "firewalld" ? "firewalld" : "ufw";
    const plan = await getFirewallExecutionPlan(
      activeDriver,
      {
        port: Number(targetPort),
        protocol,
        action: ruleAction,
        source_ip: sourceIp.trim() || undefined,
        comment: editingRule ? `Edit rule #${editingRule.rule_number}` : "SCC Rule",
      },
      "add"
    );
    setPreviewPlan(plan);
  } catch (err) {
    setError(err instanceof Error ? err.message : String(err));
  } finally {
    setGeneratingPlan(false);
  }
}


  const [editingRule, setEditingRule] = useState<UfwRuleItem | null>(null);

  function startEditRule(r: UfwRuleItem) {
    setEditingRule(r);
    const toClean = r.to.replace(/\s*\(v6\)/i, "").trim();
    const parts = toClean.split("/");
    const portPart = parts[0].replace(/[^0-9]/g, "");
    const protoPart = (parts[1] || "any").toLowerCase();
    setTargetPort(portPart || (toClean.toLowerCase() === "openssh" ? "22" : ""));
    setProtocol(
      protoPart === "tcp" || protoPart === "udp" ? protoPart : "any"
    );
    setRuleAction(r.action.toLowerCase().includes("deny") ? "deny" : "allow");
    const fromClean = r.from.replace(/\s*\(v6\)/i, "").trim();
    setSourceIp(fromClean.toLowerCase() === "anywhere" ? "" : fromClean);
    setShowAddRule(true);
  }

  function cancelRuleForm() {
    setShowAddRule(false);
    setEditingRule(null);
    setTargetPort("");
    setSourceIp("");
    setPreviewPlan(null);
  }

  // Fail2ban & Threat Shield State
  const [reloadingF2b, setReloadingF2b] = useState(false);
  const [unbanningIp, setUnbanningIp] = useState<string | null>(null);
  const [banIpInput, setBanIpInput] = useState("");
  const [banJailInput, setBanJailInput] = useState("sshd");
  const [banningIp, setBanningIp] = useState(false);
  const [syncingFeed, setSyncingFeed] = useState(false);

  async function handleManualBanIp(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !banIpInput.trim()) return;
    setBanningIp(true);
    setError(null);
    try {
      const msg = await controlFail2ban({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action: "ban",
        jail: banJailInput.trim() || "sshd",
        ip: banIpInput.trim(),
      });
      onLog?.("fail2ban", msg, false);
      setBanIpInput("");
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBanningIp(false);
    }
  }

  async function handleSyncThreatFeed() {
    if (!activeServer) return;
    setSyncingFeed(true);
    setError(null);
    try {
      const msg = await controlFail2ban({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action: "sync_threat_blocklist",
      });
      onLog?.("firewall", msg, false);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingFeed(false);
    }
  }

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanFirewallFail2ban({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
      try {
        const backendStatus = await detectServerFirewallBackend({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
        });
        setFwBackend(backendStatus);
      } catch {
        // Fallback silently if probe fails on older distros
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDeleteRule(ruleNumber: number, ruleTarget: string) {
    if (!activeServer) return;
    setError(null);
    try {
      const msg = await deleteUfwPortRule({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        rule_number: ruleNumber,
        rule_target: ruleTarget,
      });
      onLog?.("firewall", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("firewall-error", msg, true);
    }
  }

  async function handleReloadFail2ban() {
    if (!activeServer) return;
    setReloadingF2b(true);
    setError(null);
    try {
      const msg = await controlFail2ban({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action: "reload",
      });
      onLog?.("fail2ban", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("fail2ban-error", msg, true);
    } finally {
      setReloadingF2b(false);
    }
  }

  async function handleUnbanIp(jail: string, ip: string) {
    if (!activeServer) return;
    setUnbanningIp(`${jail}:${ip}`);
    setError(null);
    try {
      const msg = await controlFail2ban({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        action: "unban",
        jail,
        ip,
      });
      onLog?.("fail2ban", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("fail2ban-error", msg, true);
    } finally {
      setUnbanningIp(null);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            UFW Firewall &amp; Fail2ban Active Controls
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Manage open ports safely (with SSH lockout protection), inspect Fail2ban jails, unban IPs, and reload rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (showAddRule ? cancelRuleForm() : setShowAddRule(true))}
            disabled={!activeServer || !report}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-mono text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showAddRule ? "CANCEL RULE" : "+ ADD PORT RULE"}
          </button>

          <button
            type="button"
            onClick={handleSyncThreatFeed}
            disabled={!activeServer || !report || syncingFeed}
            className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-mono text-rose-200 hover:bg-rose-500/25 disabled:opacity-40 cursor-pointer"
          >
            {syncingFeed ? "Syncing DROP..." : "Sync Botnet Blocklist"}
          </button>

          <button
            type="button"
            onClick={handleReloadFail2ban}
            disabled={!activeServer || !report?.fail2ban_running || reloadingF2b}
            className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-mono text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer"
          >
            {reloadingF2b ? "Reloading..." : "⟳ Reload Fail2ban"}
          </button>

                    <button
            type="button"
            onClick={handleScan}
            disabled={!activeServer || loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Loading..." : report ? "Refresh Controls" : "Load UFW & Fail2ban"}
          </button>
        </div>
      </div>

      {/* 👇 PASTE THE FIREWALL ENGINE DETECTOR & SWITCHER BAR RIGHT HERE 👇 */}
      {activeServer && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#060a15] px-4 py-2.5 font-mono text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">Active Engine:</span>
            <span
              className={`rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                fwBackend?.active === "ufw"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : fwBackend?.active === "firewalld"
                  ? "bg-amber-500/20 text-amber-300"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              {fwBackend ? fwBackend.active : "Not Probed Yet"}
            </span>
            <span className="text-[11px] text-slate-500">
              (SSH Port {activeServer.port} auto-protected on switch)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={osFamily}
              onChange={(e) => setOsFamily(e.target.value as "debian" | "rhel")}
              className="rounded border border-slate-700 bg-[#090f1d] px-2 py-1 text-[11px] text-slate-300"
              title="Select target server OS family for package installation"
            >
              <option value="debian">Ubuntu / Debian (apt)</option>
              <option value="rhel">AlmaLinux / RHEL / CentOS (dnf)</option>
            </select>

            <button
              type="button"
              disabled={switchingBackend || fwBackend?.active === "ufw"}
              onClick={() => handleSwitchBackend("ufw")}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
            >
              {switchingBackend ? "Switching..." : "Use UFW"}
            </button>

            <button
              type="button"
              disabled={switchingBackend || fwBackend?.active === "firewalld"}
              onClick={() => handleSwitchBackend("firewalld")}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer"
            >
              {switchingBackend ? "Switching..." : "Use firewalld"}
            </button>
          </div>
        </div>
      )}

      {/* Add Port Rule Drawer (Plan-Diff-Approve flow only; hidden while a plan is open) */}
      {showAddRule && report && !previewPlan && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handlePreviewPlan();
          }}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-mono uppercase text-cyan-300">
              {editingRule
                ? `Edit UFW Rule #${editingRule.rule_number} (${editingRule.to})`
                : `Add UFW Port Rule (Active SSH Port ${activeServer?.port} Protected)`}
            </div>
            <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
              <button
                type="button"
                onClick={() => {
                  setTargetPort("993");
                  setProtocol("tcp");
                  setRuleAction("allow");
                }}
                className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-cyan-300 hover:bg-cyan-500/20"
              >
                Preset: IMAP 993 (IP Lock)
              </button>
              <button
                type="button"
                onClick={() => {
                  setTargetPort("587");
                  setProtocol("tcp");
                  setRuleAction("allow");
                }}
                className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-cyan-300 hover:bg-cyan-500/20"
              >
                Preset: SMTP 587 (IP Lock)
              </button>
              <button
                type="button"
                onClick={() => {
                  setTargetPort(String(activeServer?.port || 22));
                  setProtocol("tcp");
                  setRuleAction("allow");
                }}
                className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300 hover:bg-amber-500/20"
              >
                Preset: SSH {activeServer?.port || 22} (IP Lock)
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-400">
            Tip: To lock down email access to known IPs, restrict IMAP (993) and Submission (587) to your trusted IP/CIDR, while keeping Port 25 open to Anywhere so external servers can deliver mail to you.
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Port Number
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={targetPort}
                onChange={(e) => setTargetPort(e.target.value)}
                placeholder="e.g. 443"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Protocol
              </label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as "tcp" | "udp" | "any")}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
                <option value="any">TCP &amp; UDP</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Action
              </label>
              <select
                value={ruleAction}
                onChange={(e) => setRuleAction(e.target.value as "allow" | "deny")}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="allow">ALLOW</option>
                <option value="deny">DENY</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Optional Source IP
              </label>
              <input
                type="text"
                value={sourceIp}
                onChange={(e) => setSourceIp(e.target.value)}
                placeholder="Anywhere (or IP/CIDR)"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="submit"
              disabled={generatingPlan || !targetPort}
              className="rounded border border-amber-400/60 bg-amber-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-amber-200 hover:bg-amber-500/30 disabled:opacity-40 cursor-pointer"
            >
              {generatingPlan ? "Building Plan..." : "Preview Plan & 60s Safety Switch"}
            </button>
          </div>
        </form>
      )}

      {previewPlan && activeServer && (
        <FirewallPlanCard
          plan={previewPlan}
          activeServer={activeServer}
          ruleInput={{
            target_port: Number(targetPort),
            protocol,
            action: ruleAction,
            source_ip: sourceIp.trim() || undefined,
          }}
          editingRule={editingRule}
          onSuccess={async (msg) => {
            onLog?.("firewall", msg, false);
            await handleScan();
          }}
          onDismiss={() => setPreviewPlan(null)}
        />
      )}


      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {!report && !loading && (
        <div className="rounded-lg border border-slate-800/80 bg-[#060a15] p-5 text-center font-mono text-xs text-slate-400">
          Click <span className="text-cyan-300">Load UFW &amp; Fail2ban</span> to inspect active firewall rules and manage banned IPs.
        </div>
      )}

      {report && onAskAiCopilot && (
        <div className="mb-3 flex justify-end">
          <button
            type="button"
            onClick={() =>
              onAskAiCopilot(
                `Audit these UFW firewall rules and Fail2ban jails on ${activeServer?.host} for exposed ports, brute-force risks, or missing protections:`,
                JSON.stringify(report, null, 2)
              )
            }
            className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            Audit Rules &amp; Jails with AI Co-Pilot
          </button>
        </div>
      )}
      {report && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left: UFW Numbered Rules */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-200">
                UFW Rules ({report.rules.length})
              </h3>
              <span className="font-mono text-[11px] text-emerald-400">
                {report.ufw_active ? `ACTIVE • ${report.default_incoming}` : "INACTIVE"}
              </span>
            </div>

            {report.rules.length === 0 ? (
              <p className="font-mono text-xs text-slate-500">No UFW rules found.</p>
            ) : (
              <div className="divide-y divide-slate-800/80 max-h-72 overflow-y-auto">
                {report.rules.map((r) => {
                  const isSshLocked =
                    r.to.startsWith(`${activeServer?.port}/`) ||
                    r.to === String(activeServer?.port) ||
                    r.to.toLowerCase() === "openssh";
                  return (
                    <div
                      key={r.rule_number}
                      className="py-2 flex items-center justify-between gap-2 font-mono text-xs"
                    >
                      <div>
                        <span className="text-slate-500 mr-2">[{r.rule_number}]</span>
                        <span className="font-bold text-cyan-300">{r.to}</span>
                        <span className="ml-2 text-[11px] text-slate-300">{r.action}</span>
                        <span className="ml-2 text-[11px] text-slate-500">from {r.from}</span>
                      </div>

                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => startEditRule(r)}
                          className="rounded border border-cyan-500/30 bg-cyan-950/30 px-2 py-0.5 text-[10px] text-cyan-300 hover:bg-cyan-500/20 cursor-pointer"
                        >
                          Edit
                        </button>
                        {isSshLocked ? (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            SSH LOCKED
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleDeleteRule(r.rule_number, r.to)}
                            className="rounded border border-rose-500/30 bg-rose-950/30 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Fail2ban Jails & Banned IPs */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-200">
                Fail2ban Jails ({report.jails.length})
              </h3>
              <span
                className={`font-mono text-[11px] ${
                  report.fail2ban_running ? "text-emerald-400" : "text-amber-300"
                }`}
              >
                {report.fail2ban_running ? "DAEMON RUNNING" : "INACTIVE"}
              </span>
            </div>

            <form
              onSubmit={handleManualBanIp}
              className="flex flex-wrap items-center gap-2 rounded border border-rose-500/30 bg-[#090f1d] p-2.5 font-mono text-xs"
            >
              <input
                type="text"
                required
                value={banIpInput}
                onChange={(e) => setBanIpInput(e.target.value)}
                placeholder="Malicious IP or CIDR (e.g. 45.33.x.x)"
                className="flex-1 min-w-44 rounded border border-slate-700 bg-[#050811] px-2.5 py-1 text-white"
              />
              <select
                value={banJailInput}
                onChange={(e) => setBanJailInput(e.target.value)}
                className="rounded border border-slate-700 bg-[#050811] px-2 py-1 text-cyan-200"
              >
                <option value="sshd">sshd</option>
                <option value="postfix">postfix</option>
                <option value="dovecot">dovecot</option>
                <option value="nginx-http-auth">nginx-http-auth</option>
                {report.jails.map((j) =>
                  !["sshd", "postfix", "dovecot", "nginx-http-auth"].includes(j.name) ? (
                    <option key={j.name} value={j.name}>
                      {j.name}
                    </option>
                  ) : null
                )}
              </select>
              <button
                type="submit"
                disabled={banningIp || !banIpInput.trim()}
                className="rounded bg-rose-600 px-3 py-1 font-bold text-white hover:bg-rose-500 disabled:opacity-40 cursor-pointer"
              >
                {banningIp ? "Banning..." : "Global Ban IP"}
              </button>
            </form>

            {report.jails.length === 0 ? (
              <p className="font-mono text-xs text-slate-500">
                No active Fail2ban jails reported.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-72 overflow-y-auto">
                {report.jails.map((j) => (
                  <div
                    key={j.name}
                    className="rounded border border-slate-800 bg-[#090f1d] p-3 space-y-2 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-cyan-300">{j.name}</span>
                      <span className="text-[11px] text-slate-400">
                        Banned: <strong className="text-amber-300">{j.currently_banned}</strong> (Total: {j.total_banned}) • Failed: {j.currently_failed}
                      </span>
                    </div>

                    {j.banned_ips.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {j.banned_ips.map((ip) => (
                          <span
                            key={ip}
                            className="inline-flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-950/40 px-2 py-0.5 text-[11px] text-rose-200"
                          >
                            {ip}
                            <button
                              type="button"
                              disabled={unbanningIp === `${j.name}:${ip}`}
                              onClick={() => handleUnbanIp(j.name, ip)}
                              className="rounded bg-rose-600/80 px-1.5 py-0.2 text-[10px] font-bold text-white hover:bg-rose-500 cursor-pointer"
                              title="Unban this IP immediately"
                            >
                              {unbanningIp === `${j.name}:${ip}` ? "..." : "Unban"}
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500">
                        0 IPs currently banned in this jail.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
