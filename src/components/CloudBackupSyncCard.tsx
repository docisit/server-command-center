"use client";

import React, { useState } from "react";
import {
  buildCloudBackupSetupPlan,
  buildCloudBackupSyncPlan,
  CloudBackupProvider,
  CloudBackupSetupPlan,
  CloudBackupSyncPlan,
  runSshScript,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface CloudBackupSyncCardProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
}

const PROVIDER_PRESETS: Array<{
  key: CloudBackupProvider;
  label: string;
  endpoint: string;
  region: string;
  hint: string;
}> = [
  {
    key: "cloudflare",
    label: "Cloudflare R2",
    endpoint: "https://ACCOUNT_ID.r2.cloudflarestorage.com",
    region: "auto",
    hint: "Zero egress fees",
  },
  {
    key: "backblaze",
    label: "Backblaze B2",
    endpoint: "https://s3.us-west-004.backblazeb2.com",
    region: "us-west-004",
    hint: "Low-cost cold storage",
  },
  {
    key: "aws",
    label: "AWS S3",
    endpoint: "https://s3.us-east-1.amazonaws.com",
    region: "us-east-1",
    hint: "Native Amazon S3",
  },
  {
    key: "wasabi",
    label: "Wasabi",
    endpoint: "https://s3.us-east-1.wasabisys.com",
    region: "us-east-1",
    hint: "No egress fees",
  },
];

export default function CloudBackupSyncCard({
  activeServer,
  onLog,
}: CloudBackupSyncCardProps) {
  const [provider, setProvider] = useState<CloudBackupProvider>("cloudflare");
  const [endpoint, setEndpoint] = useState(PROVIDER_PRESETS[0].endpoint);
  const [region, setRegion] = useState(PROVIDER_PRESETS[0].region);
  const [bucket, setBucket] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [remotePrefix, setRemotePrefix] = useState(
    activeServer?.label || activeServer?.host || ""
  );
  const [retentionDays, setRetentionDays] = useState("");
  const [enableDailyCron, setEnableDailyCron] = useState(false);

  const [building, setBuilding] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [setupPlan, setSetupPlan] = useState<CloudBackupSetupPlan | null>(null);
  const [configured, setConfigured] = useState<{
    bucket: string;
    prefix: string;
  } | null>(null);

  const [buildingSync, setBuildingSync] = useState<"push" | "pull" | null>(null);
  const [runningSync, setRunningSync] = useState(false);
  const [syncPlan, setSyncPlan] = useState<CloudBackupSyncPlan | null>(null);
  const [syncOutput, setSyncOutput] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  function applyPreset(key: CloudBackupProvider) {
    const preset = PROVIDER_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    setProvider(preset.key);
    setEndpoint(preset.endpoint);
    setRegion(preset.region);
    setError(null);
  }

  async function handlePreviewSetup(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer) return;
    setBuilding(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await buildCloudBackupSetupPlan({
        provider,
        endpoint: endpoint.trim() || undefined,
        access_key_id: accessKeyId.trim(),
        secret_access_key: secretAccessKey.trim(),
        region: region.trim() || undefined,
        bucket: bucket.trim(),
        remote_prefix: remotePrefix.trim() || undefined,
        retention_days: retentionDays.trim() ? Number(retentionDays) : undefined,
        enable_daily_cron: enableDailyCron,
        local_dir: "/tmp/scc_backups",
      });
      setSetupPlan(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuilding(false);
    }
  }

  async function handleRunSetup() {
    if (!activeServer || !setupPlan) return;
    setExecuting(true);
    setError(null);
    setStatusMsg(null);
    try {
      onLog?.(
        "cloud-backup",
        `Configuring rclone remote [${setupPlan.remote_name}] → ${setupPlan.remote_target} on ${activeServer.host}...`,
        false
      );
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: setupPlan.wrapped_execution_script,
      });
      setConfigured({
        bucket: setupPlan.bucket,
        prefix: setupPlan.remote_prefix,
      });
      setStatusMsg(`✓ ${setupPlan.summary}`);
      onLog?.(
        "cloud-backup",
        `Off-site remote ready: ${setupPlan.remote_target}`,
        false
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("cloud-backup-error", msg, true);
    } finally {
      setExecuting(false);
    }
  }

  async function handleRevert() {
    if (!activeServer || !setupPlan) return;
    setReverting(true);
    setError(null);
    setStatusMsg(null);
    try {
      onLog?.(
        "cloud-backup",
        `Removing rclone remote [${setupPlan.remote_name}] + cron on ${activeServer.host}...`,
        false
      );
      await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: setupPlan.wrapped_revert_script,
      });
      setConfigured(null);
      setSyncPlan(null);
      setSyncOutput(null);
      setStatusMsg("✓ Remote [scc_offsite] removed and automated cron disabled.");
      onLog?.("cloud-backup", "rclone remote [scc_offsite] removed.", false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("cloud-backup-error", msg, true);
    } finally {
      setReverting(false);
    }
  }

  async function handleBuildQuickSync(direction: "push" | "pull") {
    if (!configured) return;
    setBuildingSync(direction);
    setError(null);
    try {
      const plan = await buildCloudBackupSyncPlan({
        bucket: configured.bucket,
        remote_prefix: configured.prefix,
        direction,
        local_dir: "/tmp/scc_backups",
        mode: "copy",
      });
      setSyncPlan(plan);
      setSyncOutput(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBuildingSync(null);
    }
  }

  async function handleRunSync() {
    if (!activeServer || !syncPlan) return;
    setRunningSync(true);
    setError(null);
    try {
      onLog?.("cloud-backup", `${syncPlan.summary} on ${activeServer.host}...`, false);
      const out = await runSshScript({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        script: syncPlan.wrapped_execution_script,
      });
      setSyncOutput(out || "(no output)");
      setStatusMsg(`✓ ${syncPlan.summary}`);
      onLog?.("cloud-backup", `${syncPlan.summary} — done.`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("cloud-backup-error", msg, true);
    } finally {
      setRunningSync(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-3">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Off-Site Cloud Backup Sync (rclone)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Mirror <code className="text-cyan-300">/tmp/scc_backups</code> (.scc archives, DB dumps
            &amp; Minecraft worlds) to Cloudflare R2, Backblaze B2, AWS S3 or Wasabi via an{" "}
            <code className="text-cyan-300">[scc_offsite]</code> rclone S3 remote.
          </p>
        </div>
        {configured && (
          <span className="rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3 py-1.5 font-mono text-[11px] font-bold text-emerald-200">
            scc_offsite:{configured.bucket}
            {configured.prefix ? `/${configured.prefix}` : ""}
          </span>
        )}
      </div>

      {/* Quick Provider Presets */}
      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
        <span className="mr-1 uppercase tracking-wider text-slate-500">Quick presets:</span>
        {PROVIDER_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => applyPreset(p.key)}
            title={p.hint}
            className={`rounded border px-2 py-1 cursor-pointer ${
              provider === p.key
                ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Configuration Form */}
      <form onSubmit={handlePreviewSetup} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Bucket Name
            </label>
            <input
              type="text"
              value={bucket}
              onChange={(e) => setBucket(e.target.value)}
              placeholder="scc-backups"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-5">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Endpoint URL
            </label>
            <input
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://ACCOUNT_ID.r2.cloudflarestorage.com"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Region
            </label>
            <input
              type="text"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              placeholder="auto"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Server Prefix
            </label>
            <input
              type="text"
              value={remotePrefix}
              onChange={(e) => setRemotePrefix(e.target.value)}
              placeholder={activeServer?.label || activeServer?.host || "web-01"}
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Access Key ID
            </label>
            <input
              type="text"
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
              placeholder="AKIA… / R2 access key"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Secret Access Key (masked as &lt;REDACTED&gt; in previews)
            </label>
            <input
              type="password"
              value={secretAccessKey}
              onChange={(e) => setSecretAccessKey(e.target.value)}
              placeholder="••••••••••••••••"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">
              Retention (days)
            </label>
            <input
              type="number"
              min={1}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              placeholder="optional"
              className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={building || !activeServer}
              className="w-full rounded border border-cyan-400/60 bg-cyan-500/25 px-3 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
            >
              {building ? "Generating..." : "Preview Plan"}
            </button>
          </div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#080d1a] p-3">
          <label className="inline-flex items-start gap-2 font-mono text-xs font-bold text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={enableDailyCron}
              onChange={(e) => setEnableDailyCron(e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-slate-900 text-cyan-400"
            />
            <span>
              Enable Automated Daily Off-Site Sync (3:00 AM)
              <span className="mt-1 block text-[11px] font-normal text-slate-400">
                Installs cron <code className="text-cyan-300">0 3 * * *</code> →{" "}
                <code className="text-cyan-300">
                  rclone copy /tmp/scc_backups scc_offsite:
                  {bucket.trim() || "<bucket>"}
                  {remotePrefix.trim() ? `/${remotePrefix.trim()}` : ""}
                </code>
                {retentionDays.trim()
                  ? ` (+ retention delete older than ${retentionDays.trim()} days)`
                  : ""}
              </span>
            </span>
          </label>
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

      {/* Setup Plan-Diff-Approve Card */}
      {setupPlan && (
        <div className="rounded-lg border border-emerald-500/30 bg-[#050811] p-4 font-mono text-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">{setupPlan.summary}</span>
            <span className="text-[11px] text-slate-400">
              Remote: [scc_offsite] • Secret masked in preview
            </span>
          </div>

          <div className="rounded border border-slate-800 bg-[#090f1d] p-2.5 text-cyan-200 space-y-1">
            {setupPlan.preview_commands.map((cmd, idx) => (
              <div key={idx}>$ {cmd}</div>
            ))}
          </div>

          {activeServer && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={reverting || executing}
                onClick={handleRevert}
                className="rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 cursor-pointer"
              >
                {reverting ? "Removing..." : "Remove Remote & Disable Cron"}
              </button>
              <button
                type="button"
                disabled={executing || reverting}
                onClick={handleRunSetup}
                className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
              >
                {executing
                  ? "Configuring rclone Remote..."
                  : `Approve & Configure on ${activeServer.host}`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Quick Sync Actions (available once the remote is configured) */}
      {configured && (
        <div className="rounded-xl border border-slate-800 bg-[#050811] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
              Cloud Sync Quick Actions
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              Target: scc_offsite:{configured.bucket}
              {configured.prefix ? `/${configured.prefix}` : ""}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={buildingSync !== null || runningSync || !activeServer}
              onClick={() => handleBuildQuickSync("push")}
              className="rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-3.5 py-1.5 font-mono text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer"
            >
              {buildingSync === "push" ? "Planning..." : "⬆ Push Backups Off-Site Now"}
            </button>
            <button
              type="button"
              disabled={buildingSync !== null || runningSync || !activeServer}
              onClick={() => handleBuildQuickSync("pull")}
              className="rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
            >
              {buildingSync === "pull" ? "Planning..." : "⬇ Pull Off-Site Archives to Server"}
            </button>
          </div>

          {syncPlan && (
            <div className="rounded-lg border border-emerald-500/30 bg-[#0b1224]/70 p-3 font-mono text-xs space-y-2">
              <div className="font-bold text-emerald-300">{syncPlan.summary}</div>
              <div className="rounded border border-slate-800 bg-[#090f1d] p-2 text-cyan-200 space-y-0.5">
                {syncPlan.preview_commands.map((cmd, idx) => (
                  <div key={idx}>$ {cmd}</div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={runningSync}
                  onClick={() => setSyncPlan(null)}
                  className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"
                >
                  Dismiss
                </button>
                <button
                  type="button"
                  disabled={runningSync || !activeServer}
                  onClick={handleRunSync}
                  className="rounded bg-emerald-600 px-4 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                >
                  {runningSync
                    ? syncPlan.direction === "push"
                      ? "Pushing archives off-site..."
                      : "Pulling archives down..."
                    : `Approve & Run on ${activeServer?.host ?? ""}`}
                </button>
              </div>
            </div>
          )}

          {syncOutput && (
            <pre className="max-h-52 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-[#03060c] p-2.5 font-mono text-[11px] text-slate-300">
              {syncOutput}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
