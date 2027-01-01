"use client";

import React, { useState } from "react";
import {
  CloudflareDnsRecord,
  ExtensionStatusItem,
  installServerExtension,
  listCloudflareZoneRecords,
  runExtensionScan,
  saveCloudflareToken,
  scanServerExtensions,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface ExtensionsHubPanelProps {
  activeServer: ServerProfile | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function ExtensionsHubPanel({
  activeServer,
  onLog,
  onAskAiCopilot,
}: ExtensionsHubPanelProps) {
  const [items, setItems] = useState<ExtensionStatusItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // On-Demand Scanner / Git Repo Target & Output
  const [scanTarget, setScanTarget] = useState("/var/www");
  const [scanOutput, setScanOutput] = useState<{ title: string; text: string } | null>(null);

  // Cloudflare Zone Ops (OS Keychain Token)
  const [cfToken, setCfToken] = useState("");
  const [cfZoneId, setCfZoneId] = useState("");
  const [cfRecords, setCfRecords] = useState<CloudflareDnsRecord[]>([]);
  const [cfBusy, setCfBusy] = useState(false);

  async function handleProbe() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanServerExtensions({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setItems(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleInstall(ext: ExtensionStatusItem) {
    if (!activeServer) return;
    setBusyId(ext.id);
    setError(null);
    setNotice(null);
    try {
      const msg = await installServerExtension({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        extensionId: ext.id,
      });
      setNotice(msg);
      onLog?.("extensions", msg, false);
      await handleProbe();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunScanner(scannerId: string, label: string) {
    if (!activeServer) return;
    setBusyId(`run:${scannerId}`);
    setError(null);
    try {
      const out = await runExtensionScan({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        scannerId,
        target: scanTarget.trim() || "/var/www",
      });
      setScanOutput({ title: `${label} (${scanTarget})`, text: out || "Completed with empty output." });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveCfToken(e: React.FormEvent) {
    e.preventDefault();
    if (!cfToken.trim()) return;
    setCfBusy(true);
    setError(null);
    try {
      const msg = await saveCloudflareToken(cfToken);
      setCfToken("");
      setNotice(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCfBusy(false);
    }
  }

  async function handleLoadCfZone() {
    if (!cfZoneId.trim()) return;
    setCfBusy(true);
    setError(null);
    try {
      const recs = await listCloudflareZoneRecords(cfZoneId);
      setCfRecords(recs);
      setNotice(`Loaded ${recs.length} DNS record(s) from Cloudflare Zone.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCfBusy(false);
    }
  }

  const filteredItems = items.filter(
    (it) => categoryFilter === "all" || it.category === categoryFilter
  );

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Modular Extensions Hub (Opt-In Capabilities)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Optional add-ons for VPN, Chrooted SFTP, Malware/CVE/Vulnerability Scanners, Git, Kubernetes, Redis &amp; Cloudflare DNS. Nothing is installed unless you click Install.
          </p>
        </div>
        <button
          type="button"
          onClick={handleProbe}
          disabled={!activeServer || loading}
          className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
        >
          {loading ? "Probing..." : items.length > 0 ? "Refresh Extensions" : "Scan Server Extensions"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-3 font-mono text-xs text-emerald-300">
          {notice}
        </div>
      )}

      {/* Cloudflare Zone Ops & 3rd-Party DNS Connect Card (Client-Side Keychain — Zero Server Footprint) */}
      <div className="rounded-lg border border-amber-500/30 bg-[#060a15] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-mono font-bold uppercase text-amber-300">
              Cloudflare Zone Ops &amp; 3rd-Party DNS Bridge
            </span>
            <p className="text-[11px] text-slate-400">
              API token stays encrypted in your desktop OS Keychain—zero server daemon required.
            </p>
          </div>
          {cfRecords.length > 0 && onAskAiCopilot && (
            <button
              type="button"
              onClick={() =>
                onAskAiCopilot(
                  `Audit these live Cloudflare DNS records for ${activeServer?.host} (check MX, SPF, DKIM, DMARC, and proxy orange-cloud conflicts on mail hostnames):`,
                  JSON.stringify(cfRecords, null, 2)
                )
              }
              className="rounded bg-cyan-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              AI Audit Cloudflare DNS
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 font-mono">
          <form onSubmit={handleSaveCfToken} className="flex gap-2">
            <input
              type="password"
              value={cfToken}
              onChange={(e) => setCfToken(e.target.value)}
              placeholder="Cloudflare API Token (Zone:DNS:Read)"
              className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-white"
            />
            <button
              type="submit"
              disabled={cfBusy || !cfToken.trim()}
              className="rounded border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 text-amber-200 hover:bg-amber-500/30 disabled:opacity-40"
            >
              Save to Keychain
            </button>
          </form>

          <div className="flex gap-2">
            <input
              type="text"
              value={cfZoneId}
              onChange={(e) => setCfZoneId(e.target.value)}
              placeholder="Cloudflare Zone ID"
              className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-white"
            />
            <button
              type="button"
              disabled={cfBusy || !cfZoneId.trim()}
              onClick={handleLoadCfZone}
              className="rounded bg-cyan-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
            >
              Fetch Zone DNS
            </button>
          </div>
        </div>

        {cfRecords.length > 0 && (
          <div className="max-h-44 overflow-y-auto rounded border border-slate-800 bg-[#04070f] p-2.5 font-mono text-[11px] space-y-1">
            {cfRecords.map((r) => (
              <div key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-900 py-1">
                <span>
                  <strong className="text-cyan-300">{r.recordType}</strong> {r.name}
                </span>
                <span className="truncate max-w-md text-slate-400">{r.content}</span>
                <span className={r.proxied ? "text-amber-400" : "text-slate-500"}>
                  {r.proxied ? "Proxied" : "DNS Only"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* LiveKit & coturn WebRTC Infrastructure Card */}
      <div className="rounded-lg border border-cyan-500/35 bg-[#060a15] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-mono font-bold uppercase text-cyan-300">
              WebRTC Media Stack — LiveKit SFU &amp; coturn TURN/STUN
            </span>
            <p className="text-[11px] text-slate-400">
              Deploy LiveKit &amp; coturn as isolated Docker containers (<code>/opt/scc-webrtc/</code>) or native systemd services with auto-generated secrets.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 font-mono">
            <button
              type="button"
              disabled={!activeServer || busyId === "run:webrtc-inspect"}
              onClick={() => handleRunScanner("webrtc-inspect", "LiveKit & coturn Configs")}
              className="rounded border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
            >
              {busyId === "run:webrtc-inspect" ? "Reading..." : "View Generated Keys & Configs"}
            </button>
            {onAskAiCopilot && (
              <button
                type="button"
                disabled={!activeServer}
                onClick={() =>
                  onAskAiCopilot(
                    `Configure firewall rules and Nginx WSS reverse proxy for LiveKit (TCP 7880, TCP 7881, UDP 50000-60000) and coturn (TCP/UDP 3478, TLS 5349, UDP 49152-65535) on ${activeServer?.host}:`,
                    "Architecture note: LiveKit SFU runs on the media server behind Nginx WSS SSL; coturn TURN/STUN runs best on a separate dedicated VPS/bare-metal node."
                  )
                }
                className="rounded bg-cyan-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
              >
                AI Firewall &amp; WSS Proxy Plan
              </button>
            )}
          </div>
        </div>

        <div className="rounded border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200">
          <strong>Topology Best Practice:</strong> Run <strong>LiveKit</strong> alongside Redis on your media node, and deploy <strong>coturn</strong> on a <strong>separate dedicated VPS/bare-metal server</strong> whenever possible so TURN TLS (port 443/5349) and UDP media relays never contend with LiveKit or Nginx bandwidth.
        </div>
      </div>

      {/* Category Filter & Scanner Target Input */}
      {items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5 font-mono text-xs">
              {[
                { id: "all", label: "All Extensions" },
                { id: "webrtc", label: "LiveKit & WebRTC" },
                { id: "runtimes", label: "Runtimes & Media" },
                { id: "access", label: "VPN & SFTP" },
                { id: "security", label: "Malware & CVE Scanners" },
                { id: "devops", label: "Git, K3s & Redis" },
              ].map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={`rounded px-3 py-1 ${
                    categoryFilter === cat.id
                      ? "bg-cyan-500/25 text-cyan-200 border border-cyan-400/50"
                      : "bg-slate-900 text-slate-400 border border-slate-800"
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="text-slate-400">Scan / Repo Target:</span>
              <input
                type="text"
                value={scanTarget}
                onChange={(e) => setScanTarget(e.target.value)}
                placeholder="/var/www or image:tag or repo-name"
                className="w-56 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 text-white"
              />
            </div>
          </div>

          {/* Extension Cards Grid */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredItems.map((ext) => {
              const isBusy = busyId === ext.id;
              return (
                <div
                  key={ext.id}
                  className="rounded-lg border border-slate-800 bg-[#060a15] p-4 flex flex-col justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="font-bold text-cyan-200">{ext.name}</span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          ext.installed
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {ext.installed ? "INSTALLED" : "OPTIONAL"}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-500">
                      {ext.versionOrDetail} &bull; <span className="text-amber-300/80">{ext.ramImpact}</span>
                    </div>
                    <p className="mt-2 text-slate-300">{ext.description}</p>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800/80 pt-2.5 font-mono">
                    {!ext.installed ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleInstall(ext)}
                        className="rounded border border-cyan-500/50 bg-cyan-500/15 px-3 py-1 text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
                      >
                        {isBusy ? "Installing..." : "Install Extension"}
                      </button>
                    ) : (
                      <>
                        {["clamav", "lynis", "trivy", "rkhunter"].includes(ext.id) && (
                          <button
                            type="button"
                            disabled={busyId === `run:${ext.id}`}
                            onClick={() => handleRunScanner(ext.id, ext.name)}
                            className="rounded bg-emerald-500 px-3 py-1 font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40 cursor-pointer"
                          >
                            {busyId === `run:${ext.id}` ? "Scanning..." : "Run On-Demand Scan"}
                          </button>
                        )}
                        {ext.id === "git-server" && (
                          <button
                            type="button"
                            disabled={busyId === "run:git-init"}
                            onClick={() => handleRunScanner("git-init", "Create Bare Git Repo")}
                            className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
                          >
                            Init Bare Repo
                          </button>
                        )}
                        {["livekit", "livekit-docker", "coturn", "coturn-docker"].includes(ext.id) && (
                          <button
                            type="button"
                            disabled={busyId === "run:webrtc-inspect"}
                            onClick={() => handleRunScanner("webrtc-inspect", "LiveKit & coturn Config")}
                            className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
                          >
                            View Keys &amp; Config
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* On-Demand Scanner Output + AI Co-Pilot Handoff */}
      {scanOutput && (
        <div className="rounded-lg border border-cyan-500/30 bg-[#04070f] p-3.5 space-y-2">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="font-bold text-cyan-300">{scanOutput.title}</span>
            <div className="flex items-center gap-2">
              {onAskAiCopilot && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAiCopilot(
                      `Analyze this ${scanOutput.title} security/scan output from ${activeServer?.host} and recommend prioritized fixes:`,
                      scanOutput.text
                    )
                  }
                  className="rounded bg-cyan-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Diagnose Output with AI
                </button>
              )}
              <button
                type="button"
                onClick={() => setScanOutput(null)}
                className="text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
          </div>
          <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
            {scanOutput.text}
          </pre>
        </div>
      )}
    </section>
  );
}
