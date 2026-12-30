"use client";

import React, { useEffect, useState } from "react";
import {
  deleteVirtualDomain,
  deleteVirtualMailbox,
  DomainSite,
  getMailInventory,
  MailInventory,
  saveVirtualDomain,
  saveVirtualMailbox,
  ServerProfile,
  VirtualDomain,
  VirtualMailbox,
} from "@/lib/tauri-bridge";
import {
  buildAppleMobileConfigXml,
  buildMailAutoconfigXml,
  triggerFileDownload,
} from "@/lib/mail-autoconnect";

interface VirtualMailManagerProps {
  activeServer: ServerProfile | null;
  focusedSite?: DomainSite | null;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export default function VirtualMailManager({
  activeServer,
  focusedSite = null,
  onLog,
  onAskAiCopilot,
}: VirtualMailManagerProps) {
  const focusedDomainName = focusedSite
    ? focusedSite.primary_domain.toLowerCase()
    : null;
  const [inventory, setInventory] = useState<MailInventory | null>(null);
  const [selectedDomain, setSelectedDomain] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Domain Modal State
  const [domainModalOpen, setDomainModalOpen] = useState(false);
  const [editingDomain, setEditingDomain] = useState<VirtualDomain | null>(null);
  const [domainInput, setDomainInput] = useState("");
  const [catchAllInput, setCatchAllInput] = useState("");

  // Mailbox Modal State
  const [mboxModalOpen, setMboxModalOpen] = useState(false);
  const [editingMbox, setEditingMbox] = useState<VirtualMailbox | null>(null);
  const [mboxUserInput, setMboxUserInput] = useState("");
  const [mboxDomainInput, setMboxDomainInput] = useState("");
  const [mboxPasswordInput, setMboxPasswordInput] = useState("");
  const [mboxQuotaNum, setMboxQuotaNum] = useState("5");
  const [mboxQuotaUnit, setMboxQuotaUnit] = useState<"M" | "G">("G");
  const [mboxForwardInput, setMboxForwardInput] = useState("");
  const [mboxKeepLocal, setMboxKeepLocal] = useState(true);

  // Mobile Auto-Config Modal State
  const [mobileMbox, setMobileMbox] = useState<VirtualMailbox | null>(null);
  const [mobileMailHost, setMobileMailHost] = useState("");
  const [mobileDisplayName, setMobileDisplayName] = useState("");
  const [mobileIncludePass, setMobileIncludePass] = useState("");

  function openMobileSetup(mb: VirtualMailbox) {
    setMobileMbox(mb);
    setMobileMailHost(`mail.${mb.domain}`);
    setMobileDisplayName(mb.user.charAt(0).toUpperCase() + mb.user.slice(1));
    setMobileIncludePass("");
  }

  function downloadAppleMobileConfig() {
    if (!mobileMbox) return;
    const host = mobileMailHost.trim() || `mail.${mobileMbox.domain}`;
    const xml = buildAppleMobileConfigXml({
      email: mobileMbox.email,
      user: mobileMbox.user,
      domain: mobileMbox.domain,
      mailHost: host,
      displayName: mobileDisplayName,
      password: mobileIncludePass,
    });
    triggerFileDownload(
      `${mobileMbox.user}_${mobileMbox.domain}.mobileconfig`,
      xml,
      "application/x-apple-aspen-config"
    );
    onLog?.("mail", `Generated iOS/iPadOS .mobileconfig for ${mobileMbox.email}`, false);
  }

  function downloadAndroidAutoconfig() {
    if (!mobileMbox) return;
    const host = mobileMailHost.trim() || `mail.${mobileMbox.domain}`;
    const xml = buildMailAutoconfigXml(mobileMbox.domain, host);
    triggerFileDownload(`autoconfig_${mobileMbox.domain}.xml`, xml, "application/xml");
    onLog?.("mail", `Generated Android/Thunderbird autoconfig.xml for ${mobileMbox.email}`, false);
  }

  // Delete Confirmation State
  const [deleteTarget, setDeleteTarget] = useState<{
    type: "domain" | "mailbox";
    name: string;
  } | null>(null);
  const [purgeDiskData, setPurgeDiskData] = useState(false);

  async function refreshInventory() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getMailInventory({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setInventory(data);
      if (data.domains.length > 0) {
        const focusMatch = focusedDomainName
          ? data.domains.find((d) => d.domain.toLowerCase() === focusedDomainName)
          : undefined;
        const stillExists = data.domains.some((d) => d.domain === selectedDomain);
        if (focusMatch) {
          setSelectedDomain(focusMatch.domain);
        } else if (!stillExists) {
          setSelectedDomain(data.domains[0].domain);
        }
      } else {
        setSelectedDomain("");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("mail", `Inventory probe failed: ${msg}`, true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeServer) {
      refreshInventory();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServer?.host]);

  // Re-probe and jump straight to the focused domain when arriving from the Site Cockpit.
  useEffect(() => {
    if (!activeServer || !focusedDomainName) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedDomain(focusedDomainName);
    refreshInventory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedDomainName]);

  function openAddDomain() {
    setEditingDomain(null);
    setDomainInput(focusedDomainName || "");
    setCatchAllInput("");
    setDomainModalOpen(true);
  }

  function openEditDomain(dom: VirtualDomain) {
    setEditingDomain(dom);
    setDomainInput(dom.domain);
    setCatchAllInput(dom.catchAllForward || "");
    setDomainModalOpen(true);
  }

  async function handleSaveDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !domainInput.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await saveVirtualDomain({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: domainInput.trim(),
        catchAllForward: catchAllInput.trim() || null,
      });
      setNotice(res);
      setDomainModalOpen(false);
      setSelectedDomain(domainInput.trim().toLowerCase());
      await refreshInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function openAddMailbox(defaultDomain?: string) {
    setEditingMbox(null);
    setMboxUserInput("");
    setMboxDomainInput(
      defaultDomain ||
        focusedDomainName ||
        selectedDomain ||
        inventory?.domains[0]?.domain ||
        ""
    );
    setMboxPasswordInput("");
    setMboxQuotaNum("5");
    setMboxQuotaUnit("G");
    setMboxForwardInput("");
    setMboxKeepLocal(true);
    setMboxModalOpen(true);
  }

  function openEditMailbox(mb: VirtualMailbox) {
    setEditingMbox(mb);
    setMboxUserInput(mb.user);
    setMboxDomainInput(mb.domain);
    setMboxPasswordInput("");
    const match = mb.quota.match(/^(\d+)([MG])$/i);
    if (match) {
      setMboxQuotaNum(match[1]);
      setMboxQuotaUnit(match[2].toUpperCase() as "M" | "G");
    } else {
      setMboxQuotaNum("5");
      setMboxQuotaUnit("G");
    }
    setMboxForwardInput(mb.forwardTo.join(", "));
    setMboxKeepLocal(mb.hasLocalInbox);
    setMboxModalOpen(true);
  }

  async function handleSaveMailbox(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer) return;
    const email = editingMbox
      ? editingMbox.email
      : `${mboxUserInput.trim().toLowerCase()}@${mboxDomainInput.trim().toLowerCase()}`;
    const quota = `${mboxQuotaNum.trim()}${mboxQuotaUnit}`;
    const forwards = mboxForwardInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await saveVirtualMailbox({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        email,
        password: mboxPasswordInput.trim() || undefined,
        quota,
        forwardTo: forwards,
        keepLocalCopy: mboxKeepLocal,
      });
      setNotice(res);
      setMboxModalOpen(false);
      await refreshInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!activeServer || !deleteTarget) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res =
        deleteTarget.type === "domain"
          ? await deleteVirtualDomain({
              host: activeServer.host,
              port: activeServer.port,
              username: activeServer.username,
              key_id: activeServer.key_id,
              domain: deleteTarget.name,
              deleteMailData: purgeDiskData,
            })
          : await deleteVirtualMailbox({
              host: activeServer.host,
              port: activeServer.port,
              username: activeServer.username,
              key_id: activeServer.key_id,
              email: deleteTarget.name,
              deleteMailData: purgeDiskData,
            });
      setNotice(res);
      setDeleteTarget(null);
      setPurgeDiskData(false);
      await refreshInventory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  if (!activeServer) return null;

  const resolvedDomainName = focusedDomainName || selectedDomain;
  const currentDomainObj =
    inventory?.domains.find((d) => d.domain === resolvedDomainName) || null;
  const visibleDomains = inventory
    ? focusedDomainName
      ? inventory.domains.filter(
          (d) => d.domain.toLowerCase() === focusedDomainName
        )
      : inventory.domains
    : [];

  // AI Security & Configuration Advisor
  const aiWarnings: string[] = [];
  if (catchAllInput.trim()) {
    aiWarnings.push(
      "AI Security Note: Catch-all domain forwarding (@domain) receives all misaddressed spam and can hurt your server's IP reputation if forwarded externally."
    );
  }
  if (
    mboxForwardInput
      .toLowerCase()
      .includes(`@${mboxDomainInput.trim().toLowerCase()}`) &&
    mboxDomainInput.trim() !== ""
  ) {
    aiWarnings.push(
      "AI Loop Check: Forwarding to another address on the same domain works if that target mailbox exists, otherwise Postfix will bounce."
    );
  }

  return (
    <div className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h3 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Virtual Domains &amp; Mailboxes
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Live Postfix &amp; Dovecot flat-file inventory • Zero extra daemons
          </p>
          {focusedDomainName && (
            <p className="mt-1 font-mono text-[11px] text-cyan-300">
              Filtered to mailboxes for @{focusedDomainName}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refreshInventory}
            disabled={loading}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-50"
          >
            {loading ? "Probing..." : "Refresh Probe"}
          </button>
          <button
            type="button"
            onClick={openAddDomain}
            className="rounded-lg border border-cyan-500/50 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
          >
            + Add Domain
          </button>
          <button
            type="button"
            onClick={() => openAddMailbox()}
            className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            + Add Email
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
          <span>{error}</span>
          {onAskAiCopilot && (
            <button
              type="button"
              onClick={() =>
                onAskAiCopilot(
                  `Diagnose and fix this Postfix/Dovecot mail server error on ${activeServer?.host}:`,
                  error
                )
              }
              className="rounded bg-cyan-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
            >
              Diagnose with AI Co-Pilot
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* Domain Selector Pills */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {visibleDomains.map((dom) => {
          const active = dom.domain === resolvedDomainName;
          return (
            <button
              key={dom.domain}
              type="button"
              onClick={() => setSelectedDomain(dom.domain)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                active
                  ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                  : "border-slate-700 bg-slate-800/70 text-slate-300 hover:border-slate-500"
              }`}
            >
              <span>{dom.domain}</span>
              <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-cyan-400">
                {dom.mailboxes.length}
              </span>
              {dom.catchAllForward && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Catch-All
                </span>
              )}
            </button>
          );
        })}
        {inventory && visibleDomains.length === 0 && (
          <p className="text-xs text-slate-400">
            {focusedDomainName
              ? `No virtual mailboxes configured for @${focusedDomainName} yet. Use "+ Add Domain" or "+ Add Email" to create it.`
              : "No virtual domains found yet. Click “+ Add Domain” to begin."}
          </p>
        )}
      </div>

      {/* Active Domain Details & Mailbox Table */}
      {currentDomainObj && (
        <div className="mt-4 rounded-lg border border-slate-800 bg-[#060a15] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-semibold text-white">
                {currentDomainObj.domain}
              </span>
              {currentDomainObj.catchAllForward ? (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs text-amber-300">
                  Domain Catch-All &rarr; {currentDomainObj.catchAllForward}
                </span>
              ) : (
                <span className="text-xs text-slate-500">
                  No domain catch-all forward
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openEditDomain(currentDomainObj)}
                className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:border-cyan-400 hover:text-cyan-300"
              >
                Edit Domain / Forward
              </button>
              <button
                type="button"
                onClick={() => {
                  setPurgeDiskData(false);
                  setDeleteTarget({
                    type: "domain",
                    name: currentDomainObj.domain,
                  });
                }}
                className="rounded border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
              >
                Remove Domain
              </button>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-4">Email Address</th>
                  <th className="py-2 pr-4">Storage / Quota</th>
                  <th className="py-2 pr-4">Forwarding</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {currentDomainObj.mailboxes.map((mb) => (
                  <tr key={mb.email} className="hover:bg-slate-900/50">
                    <td className="py-2.5 pr-4 font-mono text-cyan-200">
                      {mb.email}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-300">
                      {formatBytes(mb.usedBytes)} /{" "}
                      <span className="font-semibold text-cyan-400">
                        {mb.quota}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4">
                      {mb.forwardTo.length > 0 ? (
                        <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-indigo-300">
                          &rarr; {mb.forwardTo.join(", ")}
                        </span>
                      ) : (
                        <span className="text-slate-500">Direct inbox</span>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          onClick={() => openMobileSetup(mb)}
                          className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20"
                        >
                          Mobile Setup
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditMailbox(mb)}
                          className="rounded border border-slate-700 px-2 py-1 text-slate-200 hover:border-cyan-400 hover:text-cyan-300"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPurgeDiskData(false);
                            setDeleteTarget({
                              type: "mailbox",
                              name: mb.email,
                            });
                          }}
                          className="rounded border border-rose-500/40 px-2 py-1 text-rose-300 hover:bg-rose-500/20"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {currentDomainObj.mailboxes.length === 0 && (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-4 text-center text-slate-500"
                    >
                      No mailboxes under {currentDomainObj.domain} yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add / Edit Domain Modal */}
      {domainModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSaveDomain}
            className="w-full max-w-md rounded-xl border border-cyan-500/40 bg-slate-900 p-5 shadow-2xl"
          >
            <h4 className="text-base font-semibold text-cyan-300">
              {editingDomain ? `Edit ${editingDomain.domain}` : "Add Virtual Domain"}
            </h4>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block text-slate-300">Domain Name</label>
                <input
                  type="text"
                  required
                  disabled={!!editingDomain}
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  placeholder="example.com"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-slate-300">
                  Domain-Wide Catch-All Forward To (Optional)
                </label>
                <input
                  type="email"
                  value={catchAllInput}
                  onChange={(e) => setCatchAllInput(e.target.value)}
                  placeholder="Leave blank for none, or admin@example.com"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>
              {aiWarnings.map((w, i) => (
                <div
                  key={i}
                  className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-2.5 text-amber-200"
                >
                  {w}
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setDomainModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-cyan-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Domain"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Mailbox Modal */}
      {mboxModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSaveMailbox}
            className="w-full max-w-md rounded-xl border border-cyan-500/40 bg-slate-900 p-5 shadow-2xl"
          >
            <h4 className="text-base font-semibold text-cyan-300">
              {editingMbox ? `Edit ${editingMbox.email}` : "Add Virtual Mailbox"}
            </h4>
            <div className="mt-4 space-y-3 text-xs">
              {!editingMbox && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-300">Username</label>
                    <input
                      type="text"
                      required
                      value={mboxUserInput}
                      onChange={(e) => setMboxUserInput(e.target.value)}
                      placeholder="sales"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300">Domain</label>
                    <input
                      type="text"
                      required
                      value={mboxDomainInput}
                      onChange={(e) => setMboxDomainInput(e.target.value)}
                      placeholder="barndo.pro"
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-slate-300">
                  {editingMbox
                    ? "New Password (leave blank to keep current password)"
                    : "Mailbox Password"}
                </label>
                <input
                  type="password"
                  required={!editingMbox}
                  value={mboxPasswordInput}
                  onChange={(e) => setMboxPasswordInput(e.target.value)}
                  placeholder="••••••••••••"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>

              <div>
                <label className="block text-slate-300">Mailbox Quota Size</label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="number"
                    min={1}
                    max={99999}
                    required
                    value={mboxQuotaNum}
                    onChange={(e) => setMboxQuotaNum(e.target.value)}
                    className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                  <select
                    value={mboxQuotaUnit}
                    onChange={(e) => setMboxQuotaUnit(e.target.value as "M" | "G")}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="M">MB (Megabytes)</option>
                    <option value="G">GB (Gigabytes)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-300">
                  Forward To Address(es) (Optional, comma-separated)
                </label>
                <input
                  type="text"
                  value={mboxForwardInput}
                  onChange={(e) => setMboxForwardInput(e.target.value)}
                  placeholder="you@gmail.com, partner@barndo.pro"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
              </div>

              {mboxForwardInput.trim() !== "" && (
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={mboxKeepLocal}
                    onChange={(e) => setMboxKeepLocal(e.target.checked)}
                    className="rounded border-slate-600"
                  />
                  Keep a copy in this server mailbox while forwarding
                </label>
              )}

              {aiWarnings.map((w, i) => (
                <div
                  key={i}
                  className="rounded-lg border border-amber-500/40 bg-amber-950/40 p-2.5 text-amber-200"
                >
                  {w}
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setMboxModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-cyan-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Mailbox"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Mobile One-Click Auto-Config Modal */}
      {mobileMbox && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-xl border border-cyan-500/40 bg-slate-900 p-5 shadow-2xl text-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h4 className="text-base font-semibold text-cyan-300">
                  Mobile Auto-Config: {mobileMbox.email}
                </h4>
                <p className="text-[11px] text-slate-400">
                  One-tap iPhone/iPad profile &amp; Android SSL/TLS autoconfig
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileMbox(null)}
                className="text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-300">Mail Server Hostname</label>
                <input
                  type="text"
                  value={mobileMailHost}
                  onChange={(e) => setMobileMailHost(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                />
                <div className="mt-1 flex gap-1.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setMobileMailHost(`mail.${mobileMbox.domain}`)}
                    className="text-cyan-400 hover:underline"
                  >
                    Use mail.{mobileMbox.domain}
                  </button>
                  <span className="text-slate-600">|</span>
                  <button
                    type="button"
                    onClick={() => setMobileMailHost("mail.example.com")}
                    className="text-cyan-400 hover:underline"
                  >
                    Use mail.example.com
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-slate-300">Sender Display Name</label>
                <input
                  type="text"
                  value={mobileDisplayName}
                  onChange={(e) => setMobileDisplayName(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-300">
                Optional Password (embeds into .mobileconfig so phone connects without prompting)
              </label>
              <input
                type="password"
                value={mobileIncludePass}
                onChange={(e) => setMobileIncludePass(e.target.value)}
                placeholder="Leave blank to let device prompt once on install"
                className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] text-slate-300 space-y-1">
              <div className="text-cyan-300 font-semibold">Verified Secure Connection Parameters:</div>
              <div>Username: {mobileMbox.email}</div>
              <div>IMAP (Incoming): {mobileMailHost} • Port 993 • SSL/TLS</div>
              <div>SMTP (Outgoing): {mobileMailHost} • Port 587 • STARTTLS (Auth Required)</div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={downloadAppleMobileConfig}
                className="rounded-lg bg-cyan-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-cyan-400"
              >
                Download iOS / iPadOS (.mobileconfig)
              </button>
              <button
                type="button"
                onClick={downloadAndroidAutoconfig}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 font-semibold text-emerald-300 hover:bg-emerald-500/20"
              >
                Download Android / Thunderbird (.xml)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl border border-rose-500/40 bg-slate-900 p-5 shadow-2xl text-xs">
            <h4 className="text-base font-semibold text-rose-300">
              Remove {deleteTarget.type === "domain" ? "Domain" : "Mailbox"}:{" "}
              {deleteTarget.name}
            </h4>
            <p className="mt-2 text-slate-300">
              This will immediately remove routing from Postfix and Dovecot.
            </p>
            <label className="mt-3 flex items-center gap-2 text-rose-200">
              <input
                type="checkbox"
                checked={purgeDiskData}
                onChange={(e) => setPurgeDiskData(e.target.checked)}
              />
              Also permanently delete stored emails from /var/mail/vhosts
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={saving}
                className="rounded-lg bg-rose-600 px-4 py-1.5 font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {saving ? "Removing..." : "Confirm Remove"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
