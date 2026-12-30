"use client";

import React, { useEffect, useState } from "react";
import {
  createServerSiteUser,
  deleteServerSiteUser,
  DomainSite,
  scanServerUsers,
  ServerProfile,
  ServerUserAccount,
  setLinuxUserDiskQuota,
  toggleServerUserSudo,
  updateServerUserPassword,
  UserInventoryReport,
} from "@/lib/tauri-bridge";

interface UserManagementPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function UserManagementPanel({
  activeServer,
  discoveredDomains = [],
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: UserManagementPanelProps) {
  const [report, setReport] = useState<UserInventoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Selected User for Editing
  const [selectedUsername, setSelectedUsername] = useState<string | null>(null);
  const [editPassword, setEditPassword] = useState("");
  const [editSudo, setEditSudo] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Disk Quota Editor State
  const [userQuotaMb, setUserQuotaMb] = useState("10240");
  const [savingQuota, setSavingQuota] = useState(false);
  const [quotaNotice, setQuotaNotice] = useState<string | null>(null);

  async function handleSaveUserQuota(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !selectedUser || selectedUser.username === "root") return;
    setSavingQuota(true);
    setError(null);
    setQuotaNotice(null);
    try {
      const msg = await setLinuxUserDiskQuota({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        linuxUser: selectedUser.username,
        limitMb: Number(userQuotaMb),
      });
      setQuotaNotice(msg);
      onLog?.("users", msg, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingQuota(false);
    }
  }

  // Two-Step Delete State
  const [confirmDeleteUser, setConfirmDeleteUser] = useState(false);
  const [deleteUserHomeDir, setDeleteUserHomeDir] = useState(false);
  const [deletingUser, setDeletingUser] = useState(false);

  // Create New Site Tenant User Form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [newGrantSudo, setNewGrantSudo] = useState(false);
  const [newSshPubKey, setNewSshPubKey] = useState("");
  const [creatingUser, setCreatingUser] = useState(false);

  const selectedUser: ServerUserAccount | null =
    report?.users.find((u) => u.username === selectedUsername) ?? null;

  const [newAssignedDomain, setNewAssignedDomain] = useState(
    focusedSite?.primary_domain || ""
  );
  const [newIsolationMode, setNewIsolationMode] = useState<
    "sftp_chroot" | "scoped_shell" | "sudo_admin"
  >("sftp_chroot");

  async function handleScanUsers() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanServerUsers({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domains: discoveredDomains,
      });
      setReport(res);
      const focusOwner = focusedSite
        ? res.users.find(
            (u) => u.username.toLowerCase() === focusedSite.owner_user.toLowerCase()
          )
        : undefined;
      if (focusOwner) {
        setSelectedUsername(focusOwner.username);
        setEditSudo(focusOwner.has_sudo);
      } else if (res.users.length > 0 && !selectedUsername) {
        const first = res.users[0];
        setSelectedUsername(first.username);
        setEditSudo(first.has_sudo);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Auto-scan when entering the Users tab or when a domain focus arrives from the Site Cockpit.
  useEffect(() => {
    if (!activeServer) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    handleScanUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer?.host, focusedSite?.primary_domain]);

  function handleSelectUser(u: ServerUserAccount) {
    setSelectedUsername(u.username);
    setEditSudo(u.has_sudo);
    setEditPassword("");
    setConfirmDeleteUser(false);
    setDeleteUserHomeDir(false);
    setError(null);
  }

  async function handleCreateUser(e: React.FormEvent) {
  e.preventDefault();
  if (!activeServer || !newUsername.trim()) return;
  setCreatingUser(true);
  setError(null);
  try {
    const isSudo = newGrantSudo || newIsolationMode === "sudo_admin";
    const msg = await createServerSiteUser({
      host: activeServer.host,
      port: activeServer.port,
      username: activeServer.username,
      key_id: activeServer.key_id,
      new_username: newUsername.trim().toLowerCase(),
      grant_sudo: isSudo,
      ssh_public_key: newSshPubKey.trim() || undefined,
      assigned_domain: newAssignedDomain.trim().toLowerCase() || undefined,
      isolation_mode: isSudo ? "sudo_admin" : newIsolationMode,
    });
    onLog?.("users", msg, false);
    setNewUsername("");
    setNewSshPubKey("");
    setNewGrantSudo(false);
    setNewIsolationMode("sftp_chroot");
    setShowCreateForm(false);
    await handleScanUsers();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setError(msg);
    onLog?.("users-error", msg, true);
  } finally {
    setCreatingUser(false);
  }
}

  async function handleSaveUserChanges(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !selectedUser) return;
    setSavingEdit(true);
    setError(null);
    try {
      if (editPassword.trim()) {
        const pwMsg = await updateServerUserPassword({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          target_user: selectedUser.username,
          new_password: editPassword.trim(),
        });
        onLog?.("users", pwMsg, false);
      }

      if (
        editSudo !== selectedUser.has_sudo &&
        activeServer.username !== selectedUser.username
      ) {
        const sudoMsg = await toggleServerUserSudo({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          target_user: selectedUser.username,
          grant_sudo: editSudo,
        });
        onLog?.("users", sudoMsg, false);
      }

      setEditPassword("");
      await handleScanUsers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("users-error", msg, true);
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteUser() {
    if (!activeServer || !selectedUser) return;
    setDeletingUser(true);
    setError(null);
    try {
      const msg = await deleteServerSiteUser({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        target_user: selectedUser.username,
        remove_home: deleteUserHomeDir,
      });
      onLog?.("users", msg, false);
      setConfirmDeleteUser(false);
      setDeleteUserHomeDir(false);
      setSelectedUsername(null);
      await handleScanUsers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("users-error", msg, true);
    } finally {
      setDeletingUser(false);
    }
  }

  function generateStrongPassword() {
    const chars =
      "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*";
    const arr = new Uint32Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr, (n) => chars[n % chars.length]).join("");
  }

  const isFocusedOwnerName = (username: string) =>
    Boolean(
      focusedSite && username.toLowerCase() === focusedSite.owner_user.toLowerCase()
    );
  const orderedUsers = report
    ? [...report.users].sort(
        (a, b) =>
          Number(isFocusedOwnerName(b.username)) -
          Number(isFocusedOwnerName(a.username))
      )
    : [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Linux Users &amp; Site Tenants
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Isolate each website under its own Linux account, manage sudo privileges, and reset passwords safely.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onAskAiCopilot && (
            <button
              type="button"
              disabled={!activeServer}
              onClick={() =>
                onAskAiCopilot(
                  `Audit Linux tenant users, sudo privileges, SSH key setup, chrooted SFTP isolation, and disk quotas on ${activeServer?.host}:`,
                  JSON.stringify({ discoveredDomains: discoveredDomains.map((d) => ({ domain: d.primary_domain, owner: d.owner_user })), report }, null, 2)
                )
              }
              className="rounded-lg bg-cyan-500 px-3 py-2 text-xs font-mono font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
            >
              AI Audit Users &amp; Quotas
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            disabled={!activeServer}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-mono text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showCreateForm ? "CANCEL" : "+ NEW TENANT USER"}
          </button>

          <button
            type="button"
            onClick={handleScanUsers}
            disabled={!activeServer || loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Scanning..." : report ? "Rescan Users" : "Scan Users"}
          </button>
        </div>
      </div>

      {/* Create New Tenant User Form */}
      {showCreateForm && (
        <form
          onSubmit={handleCreateUser}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="text-xs font-mono uppercase text-cyan-300">
            Create Isolated Site Tenant Account
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Linux Username (lowercase, no spaces)
              </label>
              <input
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="e.g. site_tenant1"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Assign to Domain (isolates ~/domains/&lt;domain&gt;)
              </label>
              {discoveredDomains.length > 0 ? (
                <select
                  value={newAssignedDomain}
                  onChange={(e) => setNewAssignedDomain(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="">-- Unassigned (~/public_html) --</option>
                  {discoveredDomains.map((d) => (
                    <option key={d.primary_domain} value={d.primary_domain}>
                      {d.primary_domain}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={newAssignedDomain}
                  onChange={(e) => setNewAssignedDomain(e.target.value)}
                  placeholder="optional e.g. example.com"
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              )}
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Access Isolation Level
              </label>
              <select
                value={newGrantSudo ? "sudo_admin" : newIsolationMode}
                onChange={(e) => {
                  const val = e.target.value as
                    | "sftp_chroot"
                    | "scoped_shell"
                    | "sudo_admin";
                  setNewIsolationMode(val);
                  setNewGrantSudo(val === "sudo_admin");
                }}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="sftp_chroot">
                  SFTP Chroot Only (Strict Site Isolation, No Shell)
                </option>
                <option value="scoped_shell">
                  Scoped SSH Shell (Git/PM2/Composer, No Sudo)
                </option>
                <option value="sudo_admin">
                  Global Admin (Full Sudo Access)
                </option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Optional SSH Public Key (ssh-ed25519 ...)
              </label>
              <input
                type="text"
                value={newSshPubKey}
                onChange={(e) => setNewSshPubKey(e.target.value)}
                placeholder="ssh-ed25519 AAAA..."
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="font-mono text-[11px] text-slate-400">
              {newIsolationMode === "sftp_chroot" && !newGrantSudo
                ? "Locks SFTP user inside their home directory via OpenSSH ChrootDirectory."
                : newGrantSudo
                ? "Warning: Grants full server-wide sudo privileges."
                : "Standard user shell locked to 0750 home directory without sudo."}
            </span>

            <button
              type="submit"
              disabled={creatingUser || !newUsername.trim()}
              className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
            >
              {creatingUser ? "Creating..." : "Create Isolated User"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {!report && !loading && (
        <div className="rounded-lg border border-slate-800/80 bg-[#060a15] p-6 text-center font-mono text-xs text-slate-400">
          Click <span className="text-cyan-300">Scan Users</span> to list server user accounts, sudo roles, SSH keys, and domain ownership.
        </div>
      )}

      {report && report.users.length === 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-4 font-mono text-xs text-amber-200">
          No user accounts with UID ≥ 1000 were returned. Click <strong>+ NEW TENANT USER</strong> above to create your first site account.
        </div>
      )}

      {report && report.users.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Clickable Discovered Users List */}
          <div className="lg:col-span-7 divide-y divide-slate-800 rounded-lg border border-slate-800 bg-[#060a15]">
            {orderedUsers.map((u) => {
              const isSelected = u.username === selectedUsername;
              const isFocusedOwner = isFocusedOwnerName(u.username);
              return (
                <button
                  key={u.username}
                  type="button"
                  onClick={() => handleSelectUser(u)}
                  className={`w-full text-left p-3.5 transition flex items-center justify-between gap-3 cursor-pointer ${
                    isSelected
                      ? "bg-cyan-950/35 border-l-2 border-l-cyan-400"
                      : isFocusedOwner
                      ? "bg-cyan-950/20 border-l-2 border-l-cyan-500/60 hover:bg-slate-900/70"
                      : "hover:bg-slate-900/70"
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-100">
                        {u.username}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          u.has_sudo
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {u.role_label}
                      </span>
                      {isFocusedOwner && (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-300">
                          DOMAIN OWNER
                        </span>
                      )}
                      {u.ssh_keys_count > 0 && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                          {u.ssh_keys_count} SSH Key(s)
                        </span>
                      )}
                      {u.is_locked && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                          LOCKED
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      {u.home_dir} • UID {u.uid} • Shell: {u.shell}
                    </div>
                    {u.owned_domains.length > 0 && (
                      <div className="mt-1 font-mono text-[11px] text-cyan-400">
                        Sites: {u.owned_domains.join(", ")}
                      </div>
                    )}
                  </div>
                  <span className="font-mono text-xs text-cyan-400">
                    {isSelected ? "Editing →" : "Edit →"}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right: Selected User Edit & Delete Card */}
          <div className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#060a15] p-4 space-y-4">
            {selectedUser ? (
              <>
                <form onSubmit={handleSaveUserChanges} className="space-y-4">
                  <div className="border-b border-slate-800 pb-2.5">
                    <div className="text-xs font-mono uppercase text-cyan-400">
                      Manage Account: {selectedUser.username}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      Role: {selectedUser.role_label} • UID {selectedUser.uid}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-mono text-slate-400 mb-1">
                      Set / Reset User Password (min 8 chars, blank to keep)
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        placeholder="New password..."
                        className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setEditPassword(generateStrongPassword())}
                        className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-mono text-[11px] text-cyan-300 cursor-pointer"
                      >
                        Gen
                      </button>
                    </div>
                  </div>

                  <div className="rounded border border-slate-800 bg-[#090f1d] p-3">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editSudo}
                        disabled={activeServer?.username === selectedUser.username}
                        onChange={(e) => setEditSudo(e.target.checked)}
                        className="mt-0.5 rounded border-slate-600 bg-slate-900 text-amber-400"
                      />
                      <div>
                        <div className="font-mono text-xs font-bold text-slate-200">
                          Sudo Administrator Access
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {activeServer?.username === selectedUser.username
                            ? "Locked on your active SSH user so you cannot lock yourself out."
                            : "Leave unchecked for isolated web-hosting tenants."}
                        </div>
                      </div>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="w-full rounded-lg border border-cyan-400/60 bg-cyan-500/20 py-2 font-mono text-xs font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                  >
                    {savingEdit ? "Applying Changes..." : "Save User Changes"}
                  </button>
                </form>

                {/* Protected Delete User Section */}
                {activeServer?.username !== selectedUser.username &&
                  selectedUser.username !== "root" && (
                    <div className="space-y-3">
                      {selectedUser.username !== "root" && (
                      <form
                        onSubmit={handleSaveUserQuota}
                        className="rounded-lg border border-cyan-500/30 bg-[#050811] p-3 space-y-2.5 font-mono text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold uppercase text-cyan-300">
                            Linux Disk Quota ({selectedUser.username})
                          </span>
                          <div className="flex gap-1 text-[10px]">
                            {[
                              { label: "5G", mb: "5120" },
                              { label: "10G", mb: "10240" },
                              { label: "25G", mb: "25600" },
                              { label: "50G", mb: "51200" },
                            ].map((p) => (
                              <button
                                key={p.label}
                                type="button"
                                onClick={() => setUserQuotaMb(p.mb)}
                                className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-cyan-400"
                              >
                                {p.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="number"
                            min={100}
                            required
                            value={userQuotaMb}
                            onChange={(e) => setUserQuotaMb(e.target.value)}
                            placeholder="Limit in MB"
                            className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 text-white"
                          />
                          <button
                            type="submit"
                            disabled={savingQuota}
                            className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
                          >
                            {savingQuota ? "Saving..." : "Set Quota (MB)"}
                          </button>
                        </div>
                        {quotaNotice && (
                          <div className="text-[11px] text-emerald-400">{quotaNotice}</div>
                        )}
                      </form>
                    )}

                    <div className="border-t border-slate-800 pt-3">
                      {!confirmDeleteUser ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUser(true)}
                          className="w-full rounded border border-rose-500/40 bg-rose-950/30 py-1.5 font-mono text-xs font-bold uppercase text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                        >
                          Delete User `{selectedUser.username}`
                        </button>
                      ) : (
                        <div className="rounded-lg border border-rose-500/50 bg-rose-950/40 p-3 space-y-2">
                          <div className="font-mono text-xs font-bold text-rose-200">
                            Confirm permanent removal of `{selectedUser.username}`?
                          </div>
                          <label className="flex items-center gap-2 font-mono text-[11px] text-rose-200 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={deleteUserHomeDir}
                              onChange={(e) => setDeleteUserHomeDir(e.target.checked)}
                            />
                            Also delete {selectedUser.home_dir} (unchecked keeps site files)
                          </label>
                          <div className="flex gap-2 pt-1">
                            <button
                              type="button"
                              disabled={deletingUser}
                              onClick={handleDeleteUser}
                              className="flex-1 rounded bg-rose-600 py-1.5 font-mono text-xs font-bold uppercase text-white hover:bg-rose-500 cursor-pointer"
                            >
                              {deletingUser ? "Deleting..." : "Confirm Delete"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUser(false)}
                              className="rounded border border-slate-600 px-3 py-1.5 font-mono text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                      </div>
                    </div>
                  )}
              </>
            ) : (
              <div className="text-xs font-mono text-slate-500 py-8 text-center">
                Select a user on the left to manage password, sudo role, or account removal.
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
