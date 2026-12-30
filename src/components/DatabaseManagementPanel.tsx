"use client";

import React, { useEffect, useState } from "react";
import {
  createDatabaseAndUser,
  DatabaseEntry,
  DatabaseInventoryReport,
  DatabaseUserEntry,
  DomainSite,
  installDatabaseEngine,
  scanServerDatabases,
  ServerProfile,
  updateDatabaseUserPassword,
  deleteServerDatabase,
} from "@/lib/tauri-bridge";

function focusTokensForSite(site: DomainSite): string[] {
  const domain = site.primary_domain.toLowerCase();
  const sanitized = domain.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return Array.from(
    new Set(
      [domain, sanitized, domain.split(".")[0], site.owner_user.toLowerCase()].filter(
        Boolean
      )
    )
  );
}

function matchesFocusText(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const lower = text.toLowerCase();
  return tokens.some((token) => lower.includes(token));
}

function suggestedDbBase(site: DomainSite): string {
  const base = site.primary_domain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (base || "site_db").slice(0, 40);
}

interface DatabaseManagementPanelProps {
  activeServer: ServerProfile | null;
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function DatabaseManagementPanel({
  activeServer,
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: DatabaseManagementPanelProps) {
  const [report, setReport] = useState<DatabaseInventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [installingEngine, setInstallingEngine] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Selected DB / DB User Management State
  const [selectedDb, setSelectedDb] = useState<DatabaseEntry | null>(null);
  const [selectedDbUser, setSelectedDbUser] = useState<DatabaseUserEntry | null>(
    null
  );
  const [resetDbPassword, setResetDbPassword] = useState("");
  const [updatingDbUser, setUpdatingDbUser] = useState(false);

  // Create DB + User Form
  const [showCreate, setShowCreate] = useState(false);
  const [engine, setEngine] = useState<"postgresql" | "mariadb">("postgresql");
  const [dbName, setDbName] = useState("");
  const [dbUser, setDbUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [creating, setCreating] = useState(false);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanServerDatabases({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
      if (!res.postgres.installed && res.mariadb.installed) {
        setEngine("mariadb");
      }
      const tokens = focusedSite ? focusTokensForSite(focusedSite) : [];
      const focusedDb =
        tokens.length > 0
          ? res.databases.find(
              (d) =>
                matchesFocusText(d.name, tokens) || matchesFocusText(d.owner, tokens)
            )
          : undefined;
      const focusedDbUser =
        tokens.length > 0
          ? res.db_users.find((u) => matchesFocusText(u.username, tokens))
          : undefined;
      if (focusedDb) {
        setSelectedDb(focusedDb);
      } else if (res.databases.length > 0 && !selectedDb) {
        setSelectedDb(res.databases[0]);
      }
      if (focusedDbUser) {
        setSelectedDbUser(focusedDbUser);
      } else if (res.db_users.length > 0 && !selectedDbUser) {
        setSelectedDbUser(res.db_users[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Auto-scan when entering the Databases tab or when a domain focus arrives from the Site Cockpit.
  useEffect(() => {
    if (!activeServer) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    handleScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer?.host, focusedSite?.primary_domain]);

  // Pre-fill the Create Database form with a domain-derived DB + user suggestion.
  useEffect(() => {
    if (!focusedSite) return;
    const base = suggestedDbBase(focusedSite);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDbName(base);
    setDbUser(`${base}_user`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSite?.primary_domain]);

  async function handleInstallEngine(targetEngine: "postgresql" | "mariadb") {
    if (!activeServer) return;
    setInstallingEngine(targetEngine);
    setError(null);
    try {
      const msg = await installDatabaseEngine({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        engine: targetEngine,
      });
      onLog?.("databases", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("databases-error", msg, true);
    } finally {
      setInstallingEngine(null);
    }
  }

  async function handleCreateDb(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !dbName.trim() || !dbUser.trim() || !dbPassword) return;
    setCreating(true);
    setError(null);
    try {
      const msg = await createDatabaseAndUser({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        engine,
        db_name: dbName.trim().toLowerCase(),
        db_user: dbUser.trim().toLowerCase(),
        db_password: dbPassword,
      });
      onLog?.("databases", msg, false);
      setDbName("");
      setDbUser("");
      setDbPassword("");
      setShowCreate(false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("databases-error", msg, true);
    } finally {
      setCreating(false);
    }
  }

  async function handleResetDbUserPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !selectedDbUser || resetDbPassword.length < 8) return;
    setUpdatingDbUser(true);
    setError(null);
    try {
      const msg = await updateDatabaseUserPassword({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        engine: selectedDbUser.engine,
        db_user: selectedDbUser.username,
        new_password: resetDbPassword,
      });
      onLog?.("databases", msg, false);
      setResetDbPassword("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("databases-error", msg, true);
    } finally {
      setUpdatingDbUser(false);
    }
  }

const [confirmDropDb, setConfirmDropDb] = useState(false);
const [droppingDb, setDroppingDb] = useState(false);

async function handleDropDatabase() {
  if (!activeServer || !selectedDb) return;
  setDroppingDb(true);
  setError(null);
  try {
    const msg = await deleteServerDatabase({
      host: activeServer.host,
      port: activeServer.port,
      username: activeServer.username,
      key_id: activeServer.key_id,
      engine: selectedDb.engine,
      db_name: selectedDb.name,
    });
    onLog?.("databases", msg, false);
    setConfirmDropDb(false);
    setSelectedDb(null);
    await handleScan();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setError(msg);
    onLog?.("databases-error", msg, true);
  } finally {
    setDroppingDb(false);
  }
}

  function makeRandomPassword() {
    const chars =
      "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*";
    const array = new Uint32Array(18);
    crypto.getRandomValues(array);
    return Array.from(array, (n) => chars[n % chars.length]).join("");
  }

  const focusTokens = focusedSite ? focusTokensForSite(focusedSite) : [];
  const dbMatchesFocus = (db: DatabaseEntry) =>
    matchesFocusText(db.name, focusTokens) || matchesFocusText(db.owner, focusTokens);
  const orderedDatabases = report
    ? [...report.databases].sort(
        (a, b) => Number(dbMatchesFocus(b)) - Number(dbMatchesFocus(a))
      )
    : [];
  const focusedDbCount = report ? report.databases.filter(dbMatchesFocus).length : 0;
  const orderedDbUsers = report
    ? [...report.db_users].sort(
        (a, b) =>
          Number(matchesFocusText(b.username, focusTokens)) -
          Number(matchesFocusText(a.username, focusTokens))
      )
    : [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            04 // Databases &amp; DB Users (PostgreSQL &amp; MariaDB)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Select any database or DB user to inspect details, reset passwords, install PostgreSQL/MariaDB, or create new databases.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            disabled={!activeServer}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-mono text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showCreate ? "CANCEL" : "+ NEW DB & USER"}
          </button>

          <button
            type="button"
            onClick={handleScan}
            disabled={!activeServer || loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "Refresh Databases" : "Scan Databases"}
          </button>
        </div>
      </div>

      {/* Create DB + User Form */}
      {showCreate && (
        <form
          onSubmit={handleCreateDb}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="text-xs font-mono uppercase text-cyan-300">
            Provision Database &amp; Dedicated Localhost User
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Database Engine
              </label>
              <select
                value={engine}
                onChange={(e) =>
                  setEngine(e.target.value as "postgresql" | "mariadb")
                }
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="postgresql">PostgreSQL</option>
                <option value="mariadb">MariaDB / MySQL</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Database Name
              </label>
              <input
                type="text"
                value={dbName}
                onChange={(e) => setDbName(e.target.value)}
                placeholder="e.g. drupal_site"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                DB Username
              </label>
              <input
                type="text"
                value={dbUser}
                onChange={(e) => setDbUser(e.target.value)}
                placeholder="e.g. drupal_user"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Password (min 8 chars, no quotes/slashes)
              </label>
              <input
                type="text"
                value={dbPassword}
                onChange={(e) => setDbPassword(e.target.value)}
                placeholder="Enter or generate strong password"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setDbPassword(makeRandomPassword())}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 font-mono text-xs text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
            >
              Generate Password
            </button>

            <button
              type="submit"
              disabled={
                creating ||
                !dbName.trim() ||
                !dbUser.trim() ||
                dbPassword.length < 8
              }
              className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
            >
              {creating ? "Provisioning..." : "Create DB & User"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-xs font-mono text-rose-300">
          {error}
        </div>
      )}

      {!report && !loading && (
        <div className="rounded-lg border border-slate-800/80 bg-[#060a15] p-6 text-center font-mono text-xs text-slate-400">
          Click <span className="text-cyan-300">Scan Databases</span> to check PostgreSQL &amp; MariaDB engines, databases, and users.
        </div>
      )}

      {/* Engine Status & One-Click Install Cards */}
      {report && onAskAiCopilot && (
        <div className="mb-3 flex justify-end">
          <button
            type="button"
            onClick={() =>
              onAskAiCopilot(
                `Review these PostgreSQL / MySQL databases and user privileges on ${activeServer?.host} for least-privilege security and backup best practices:`,
                JSON.stringify(report, null, 2)
              )
            }
            className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            Audit DB Security with AI Co-Pilot
          </button>
        </div>
      )}
      {report && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* PostgreSQL Card */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold text-slate-100">
                  PostgreSQL
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    report.postgres.running
                      ? "bg-emerald-500/20 text-emerald-300"
                      : report.postgres.installed
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {report.postgres.running
                    ? "RUNNING"
                    : report.postgres.installed
                    ? "STOPPED"
                    : "NOT INSTALLED"}
                </span>
                {report.postgres.installed && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      report.postgres.bind_scope === "localhost"
                        ? "bg-cyan-500/15 text-cyan-300"
                        : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {report.postgres.bind_scope.toUpperCase()}
                  </span>
                )}
              </div>
              <div className="font-mono text-[11px] text-slate-400 truncate max-w-xs">
                {report.postgres.version}
              </div>
            </div>

            {!report.postgres.installed && (
              <button
                type="button"
                onClick={() => handleInstallEngine("postgresql")}
                disabled={installingEngine !== null}
                className="rounded border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer shrink-0"
              >
                {installingEngine === "postgresql"
                  ? "Installing..."
                  : "Install Postgres"}
              </button>
            )}
          </div>

          {/* MariaDB / MySQL Card */}
          <div className="rounded-lg border border-slate-800 bg-[#060a15] p-4 flex items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold text-slate-100">
                  MariaDB / MySQL
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    report.mariadb.running
                      ? "bg-emerald-500/20 text-emerald-300"
                      : report.mariadb.installed
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {report.mariadb.running
                    ? "RUNNING"
                    : report.mariadb.installed
                    ? "STOPPED"
                    : "NOT INSTALLED"}
                </span>
                {report.mariadb.installed && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      report.mariadb.bind_scope === "localhost"
                        ? "bg-cyan-500/15 text-cyan-300"
                        : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {report.mariadb.bind_scope.toUpperCase()}
                  </span>
                )}
              </div>
              <div className="font-mono text-[11px] text-slate-400 truncate max-w-xs">
                {report.mariadb.version}
              </div>
            </div>

            {!report.mariadb.installed && (
              <button
                type="button"
                onClick={() => handleInstallEngine("mariadb")}
                disabled={installingEngine !== null}
                className="rounded border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer shrink-0"
              >
                {installingEngine === "mariadb"
                  ? "Installing..."
                  : "Install MariaDB"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Interactive Selectable Databases, DB Users & Management Card */}
      {report && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Column 1: Selectable Databases */}
          <div className="lg:col-span-4 rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-slate-300">
              Databases ({report.databases.length})
            </h3>
            {focusedSite && (
              <div className="rounded border border-cyan-500/30 bg-cyan-950/20 px-2 py-1 font-mono text-[10px] text-cyan-300">
                Focused: {focusedSite.primary_domain} — {focusedDbCount} matching
                database(s)
              </div>
            )}
            {report.databases.length === 0 ? (
              <p className="font-mono text-xs text-slate-500 py-2">
                No user databases found yet.
              </p>
            ) : (
              <div className="space-y-1.5">
                {orderedDatabases.map((db) => {
                  const isSelected =
                    selectedDb?.name === db.name &&
                    selectedDb?.engine === db.engine;
                  const isFocusedMatch = dbMatchesFocus(db);
                  return (
                    <div
                      key={`${db.engine}-${db.name}`}
                      onClick={() => setSelectedDb(db)}
                      className={`rounded border p-2.5 cursor-pointer transition flex items-center justify-between font-mono text-xs ${
                        isSelected
                          ? "border-cyan-400/70 bg-cyan-950/30"
                          : isFocusedMatch
                          ? "border-cyan-500/40 bg-cyan-950/15 hover:border-cyan-400/70"
                          : "border-slate-800/80 bg-[#090f1d] hover:border-slate-700"
                      }`}
                    >
                      <div>
                        <div className="font-bold text-cyan-300">{db.name}</div>
                        <div className="text-[10px] text-slate-400">
                          {db.size} • owner: {db.owner}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        {isFocusedMatch && (
                          <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-bold text-cyan-300">
                            FOCUS
                          </span>
                        )}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                          {db.engine === "postgresql" ? "PG" : "MY"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Column 2: Selectable DB Users */}
          <div className="lg:col-span-4 rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-slate-300">
              DB Users ({report.db_users.length})
            </h3>
            {report.db_users.length === 0 ? (
              <p className="font-mono text-xs text-slate-500 py-2">
                No database users found.
              </p>
            ) : (
              <div className="space-y-1.5">
                {orderedDbUsers.map((u, i) => {
                  const isSelected =
                    selectedDbUser?.username === u.username &&
                    selectedDbUser?.engine === u.engine;
                  const isFocusedMatch = matchesFocusText(u.username, focusTokens);
                  return (
                    <div
                      key={`${u.engine}-${u.username}-${i}`}
                      onClick={() => {
                        setSelectedDbUser(u);
                        setResetDbPassword("");
                      }}
                      className={`rounded border p-2.5 cursor-pointer transition flex items-center justify-between font-mono text-xs ${
                        isSelected
                          ? "border-cyan-400/70 bg-cyan-950/30"
                          : isFocusedMatch
                          ? "border-cyan-500/40 bg-cyan-950/15 hover:border-cyan-400/70"
                          : "border-slate-800/80 bg-[#090f1d] hover:border-slate-700"
                      }`}
                    >
                      <div>
                        <div className="font-bold text-slate-200">
                          {u.username}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {u.host_or_attrs}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        {isFocusedMatch && (
                          <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-bold text-cyan-300">
                            FOCUS
                          </span>
                        )}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                          {u.engine === "postgresql" ? "PG" : "MY"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Column 3: Selected Database & User Inspector Card */}
          <div className="lg:col-span-4 rounded-lg border border-cyan-500/30 bg-[#060a15] p-4 space-y-4">
            <div className="border-b border-slate-800 pb-2">
              <div className="text-[10px] font-mono uppercase text-slate-400">
                Selected Inspector
              </div>
              <div className="font-mono text-sm font-bold text-cyan-300">
                {selectedDb ? selectedDb.name : "No Database Selected"}
              </div>
              {selectedDb && (
                <div className="mt-1 font-mono text-[11px] text-slate-400">
                  Engine: {selectedDb.engine} • Size: {selectedDb.size}
                </div>
              )}
            </div>

            {selectedDb && (
                <div className="mt-2">
                  {!confirmDropDb ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDropDb(true)}
                      className="rounded border border-rose-500/40 bg-rose-950/30 px-2.5 py-1 font-mono text-[11px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                    >
                      Drop `{selectedDb.name}`
                    </button>
                  ) : (
                    <div className="mt-2 rounded border border-rose-500/50 bg-rose-950/40 p-2.5 space-y-2">
                      <div className="font-mono text-[11px] text-rose-200">
                        Drop `{selectedDb.name}` permanently?
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={droppingDb}
                          onClick={handleDropDatabase}
                          className="flex-1 rounded bg-rose-600 py-1 font-mono text-[11px] font-bold text-white hover:bg-rose-500 cursor-pointer"
                        >
                          {droppingDb ? "Dropping..." : "Confirm Drop"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDropDb(false)}
                          className="rounded border border-slate-600 px-2 py-1 font-mono text-[11px] text-slate-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

            {selectedDbUser ? (
              <form onSubmit={handleResetDbUserPassword} className="space-y-2.5">
                <div>
                  <div className="text-[10px] font-mono uppercase text-slate-400">
                    Manage DB User Password
                  </div>
                  <div className="font-mono text-xs font-bold text-slate-200">
                    {selectedDbUser.username}{" "}
                    <span className="text-slate-500">
                      ({selectedDbUser.engine})
                    </span>
                  </div>
                </div>

                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={resetDbPassword}
                    onChange={(e) => setResetDbPassword(e.target.value)}
                    placeholder="New password (8+ chars)"
                    className="flex-1 min-w-0 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setResetDbPassword(makeRandomPassword())}
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-1.5 font-mono text-[11px] text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
                  >
                    Gen
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={updatingDbUser || resetDbPassword.length < 8}
                  className="w-full rounded border border-cyan-400/50 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                >
                  {updatingDbUser ? "Saving..." : "Update DB Password"}
                </button>
              </form>
            ) : (
              <p className="font-mono text-xs text-slate-500">
                Click any DB user on the left to update their password.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
