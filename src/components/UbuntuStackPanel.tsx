"use client";

import React, { useEffect, useState } from "react";
import {
  installUbuntuDevPackage,
  runUbuntuOsUpgrade,
  scanUbuntuHealthAndStack,
  ServerProfile,
  UbuntuHealthReport,
} from "@/lib/tauri-bridge";

interface UbuntuStackPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
}

export default function UbuntuStackPanel({
  activeServer,
  onLog,
}: UbuntuStackPanelProps) {
  const [report, setReport] = useState<UbuntuHealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [installingPkg, setInstallingPkg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanUbuntuHealthAndStack({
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

  useEffect(() => {
    if (activeServer) {
      handleScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer?.id]);

  async function handleOsUpgrade() {
    if (!activeServer) return;
    setUpgrading(true);
    setError(null);
    try {
      const msg = await runUbuntuOsUpgrade({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      onLog?.("ubuntu", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("ubuntu-error", msg, true);
    } finally {
      setUpgrading(false);
    }
  }

  async function handleInstallPackage(pkgId: string) {
    if (!activeServer) return;
    setInstallingPkg(pkgId);
    setError(null);
    try {
      const msg = await installUbuntuDevPackage({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        package_id: pkgId,
      });
      onLog?.("ubuntu", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("ubuntu-error", msg, true);
    } finally {
      setInstallingPkg(null);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Ubuntu LTS Health, OS Updates &amp; Developer Stack Installer
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Verify Ubuntu LTS release health, run safe <code className="text-cyan-400">apt update &amp;&amp; upgrade</code>, and install Node.js, FFmpeg, Python, Redis &amp; CLI tools.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!activeServer || upgrading}
            onClick={handleOsUpgrade}
            className="rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-3.5 py-2 font-mono text-xs font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
          >
            {upgrading ? "Upgrading OS..." : "⬆ Update & Upgrade Ubuntu"}
          </button>

          <button
            type="button"
            disabled={!activeServer || loading}
            onClick={handleScan}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Checking..." : "Refresh Health"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {report && (
        <>
          {/* Non-Ubuntu or Older Release Recommendation Banner */}
          {(!report.is_ubuntu || !report.is_latest_lts) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 font-mono text-xs text-amber-200">
              {!report.is_ubuntu
                ? `Detected ${report.pretty_name}. Server Command Center is optimized for Ubuntu LTS (24.04 LTS / 26.04 LTS).`
                : `Running ${report.pretty_name}. For longest security support and newest developer packages, we recommend Ubuntu 24.04 LTS or newer.`}
            </div>
          )}

          {/* OS Health Telemetry Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 font-mono text-xs">
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] uppercase text-slate-400">Ubuntu Release</div>
              <div className="mt-1 font-bold text-cyan-300">{report.pretty_name}</div>
              <div className="mt-0.5 text-[10px] text-slate-500">Kernel: {report.kernel}</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] uppercase text-slate-400">Pending APT Updates</div>
              <div
                className={`mt-1 font-bold ${
                  report.upgradable_packages > 0 ? "text-amber-300" : "text-emerald-400"
                }`}
              >
                {report.upgradable_packages} Package(s)
              </div>
              <div className="mt-0.5 text-[10px] text-slate-500">
                {report.security_updates} security patch(es)
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] uppercase text-slate-400">Kernel Reboot Status</div>
              <div
                className={`mt-1 font-bold ${
                  report.reboot_required ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {report.reboot_required ? "Reboot Required" : "No Reboot Needed"}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <div className="text-[10px] uppercase text-slate-400">LTS Support Tier</div>
              <div className="mt-1 font-bold text-emerald-300">
                {report.is_lts ? "Ubuntu LTS Verified" : "Standard Release"}
              </div>
            </div>
          </div>

          {/* Developer & Admin Toolset Grid */}
          <div>
            <h3 className="mb-2.5 font-mono text-xs font-bold uppercase tracking-wider text-slate-300">
              Developer &amp; Sysadmin Runtime Stack
            </h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {report.packages.map((pkg) => (
                <div
                  key={pkg.id}
                  className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="text-xs font-bold text-cyan-300">{pkg.label}</span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          pkg.installed
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {pkg.installed ? pkg.version : "Missing"}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-400">{pkg.description}</p>
                  </div>

                  {!pkg.installed && (
                    <button
                      type="button"
                      disabled={installingPkg !== null}
                      onClick={() => handleInstallPackage(pkg.id)}
                      className="w-full rounded border border-cyan-400/50 bg-cyan-500/15 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
                    >
                      {installingPkg === pkg.id ? "Installing..." : `Install ${pkg.label}`}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
