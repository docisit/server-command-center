"use client";

import React, { useEffect, useState } from "react";
import {
  exportEncryptedSccBackup,
  importEncryptedSccBackup,
  runSccSelfHealthAudit,
  SccSelfHealthReport,
} from "@/lib/tauri-bridge";

interface SccSelfHealthPanelProps {
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function SccSelfHealthPanel({
  onLog,
  onAskAiCopilot,
}: SccSelfHealthPanelProps) {
  const [report, setReport] = useState<SccSelfHealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Encrypted Backup / Restore State
  const [backupPass, setBackupPass] = useState("");
  const [includeKeys, setIncludeKeys] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [restoreFileText, setRestoreFileText] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [restoring, setRestoring] = useState(false);

  async function runAudit(autoHarden = true) {
    setLoading(true);
    setError(null);
    try {
      const res = await runSccSelfHealthAudit(autoHarden);
      setReport(res);
      onLog?.(
        "self-health",
        `SCC Self-Health Audit complete: ${res.overallScore}/100 (${res.jsonFiles.length} local files locked at 0600).`,
        false
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    runAudit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleExportBackup(e: React.FormEvent) {
    e.preventDefault();
    if (backupPass.trim().length < 8) {
      setError("Enter a backup passphrase of at least 8 characters.");
      return;
    }
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const encryptedJson = await exportEncryptedSccBackup({
        passphrase: backupPass,
        includePrivateKeys: includeKeys,
      });
      const blob = new Blob([encryptedJson], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `scc-vault-backup-${stamp}.sccbackup`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupPass("");
      const msg = "Encrypted AES-256-GCM .sccbackup downloaded successfully.";
      setNotice(msg);
      onLog?.("self-health", msg, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  async function handleRestoreBackup(e: React.FormEvent) {
    e.preventDefault();
    if (!restoreFileText || !restorePass) return;
    setRestoring(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await importEncryptedSccBackup({
        passphrase: restorePass,
        backupJson: restoreFileText,
      });
      setRestorePass("");
      setRestoreFileText("");
      setNotice(`${msg} Reload SCC to refresh restored profiles.`);
      onLog?.("self-health", msg, false);
      await runAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoring(false);
    }
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            SCC Self-Health, Local JSON Lockdown &amp; Encrypted Vault Backup
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Verifies 0700/0600 permissions on local state JSON, OS Keychain isolation, local socket exposure, and AES-256-GCM backup/restore.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {report && onAskAiCopilot && (
            <button
              type="button"
              onClick={() =>
                onAskAiCopilot(
                  `Review my local Server Command Center Self-Health & Security check (${report.overallScore}/100) and verify my workstation security posture:`,
                  JSON.stringify(report, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              AI Verify Local Security
            </button>
          )}
          <button
            type="button"
            onClick={() => runAudit(true)}
            disabled={loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-3.5 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50"
          >
            {loading ? "Auditing..." : "Harden & Re-Check"}
          </button>
        </div>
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

      {report && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-400">
            <span>Data Dir: {report.appDataPath}</span>
            <span className="rounded-full bg-emerald-500/20 px-3 py-0.5 font-bold text-emerald-300">
              Self-Health Score: {report.overallScore}/100
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {report.items.map((item) => (
              <div
                key={item.id}
                className={`rounded-lg border p-3.5 text-xs ${
                  item.status === "pass"
                    ? "border-emerald-500/30 bg-emerald-950/15"
                    : item.status === "warn"
                    ? "border-amber-500/30 bg-amber-950/20"
                    : "border-rose-500/30 bg-rose-950/20"
                }`}
              >
                <div className="flex items-center justify-between font-mono font-bold">
                  <span className="text-slate-100">{item.title}</span>
                  <span
                    className={`uppercase text-[10px] ${
                      item.status === "pass"
                        ? "text-emerald-400"
                        : item.status === "warn"
                        ? "text-amber-300"
                        : "text-rose-400"
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
                <p className="mt-1.5 text-slate-300">{item.detail}</p>
                <p className="mt-1 text-[11px] text-slate-500">{item.remediation}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Encrypted Backup & Restore Grid */}
      <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 lg:grid-cols-2 text-xs">
        <form
          onSubmit={handleExportBackup}
          className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3"
        >
          <div className="font-mono font-bold uppercase text-cyan-300">
            Export AES-256-GCM Encrypted Backup
          </div>
          <p className="text-slate-400">
            Creates a portable <code className="text-cyan-300">.sccbackup</code> file containing your profiles, snapshots, audit memory, known_hosts, and optional Vault SSH keys.
          </p>
          <input
            type="password"
            required
            minLength={8}
            value={backupPass}
            onChange={(e) => setBackupPass(e.target.value)}
            placeholder="Strong encryption passphrase (min 8 chars)"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-white"
          />
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={includeKeys}
              onChange={(e) => setIncludeKeys(e.target.checked)}
            />
            Include OS Keychain SSH private keys inside encrypted bundle
          </label>
          <button
            type="submit"
            disabled={exporting}
            className="rounded-lg bg-cyan-500 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {exporting ? "Encrypting..." : "Download Encrypted .sccbackup"}
          </button>
        </form>

        <form
          onSubmit={handleRestoreBackup}
          className="rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-3"
        >
          <div className="font-mono font-bold uppercase text-amber-300">
            Restore From Encrypted Backup
          </div>
          <p className="text-slate-400">
            Migrate to a new workstation or recover state by decrypting a <code className="text-amber-300">.sccbackup</code> file.
          </p>
          <input
            type="file"
            accept=".sccbackup,.json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const reader = new FileReader();
              reader.onload = () => setRestoreFileText(String(reader.result || ""));
              reader.readAsText(f);
            }}
            className="block w-full text-slate-300 file:mr-3 file:rounded file:border-0 file:bg-slate-800 file:px-3 file:py-1 file:text-cyan-300"
          />
          <input
            type="password"
            required
            value={restorePass}
            onChange={(e) => setRestorePass(e.target.value)}
            placeholder="Backup decryption passphrase"
            className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-white"
          />
          <button
            type="submit"
            disabled={restoring || !restoreFileText}
            className="rounded-lg border border-amber-500/50 bg-amber-500/20 px-3.5 py-1.5 font-semibold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
          >
            {restoring ? "Decrypting & Restoring..." : "Restore Encrypted Backup"}
          </button>
        </form>
      </div>
    </section>
  );
}
