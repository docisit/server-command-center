"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  chownRemotePath,
  createRemoteDirectory,
  deleteRemotePath,
  DirectoryListingReport,
  DomainSite,
  listRemoteDirectory,
  readRemoteFile,
  RemoteFileEntry,
  ServerProfile,
  writeRemoteFile,
  downloadRemoteFileBase64,
  loadAuditMemory,
  uploadRemoteFileBase64,
  resolveKnowledgePath,
  getKnowledge,
  getActiveFacts,
} from "@/lib/tauri-bridge";

interface FileManagerPanelProps {
  activeServer: ServerProfile | null;
  startPath?: string | null;
  focusedSite?: DomainSite | null;
  onStartPathConsumed?: () => void;
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function FileManagerPanel({
  activeServer,
  startPath = null,
  focusedSite = null,
  onStartPathConsumed,
  onLog,
  onAskAiCopilot,
}: FileManagerPanelProps) {
  const [pathInput, setPathInput] = useState(startPath || "/home");
  const [listing, setListing] = useState<DirectoryListingReport | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Active File Editor State
  const [editingFile, setEditingFile] = useState<RemoteFileEntry | null>(null);
  const [fileContent, setFileContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [fileKnowledge, setFileKnowledge] = useState<Record<string, unknown> | null>(null);
  const [fileKnowledgeStem, setFileKnowledgeStem] = useState<string | null>(null);

  // Quick Create Folder / File & Ownership State
  const [newItemName, setNewItemName] = useState("");
  const [creatingType, setCreatingType] = useState<"dir" | "file" | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [chownOwner, setChownOwner] = useState("");

  async function browsePath(targetPath: string) {
    if (!activeServer) return;
    setLoadingDir(true);
    setError(null);
    setConfirmDeletePath(null);
    try {
      const res = await listRemoteDirectory({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: targetPath,
      });
      setListing(res);
      setPathInput(res.current_path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDir(false);
    }
  }

  // Resolve the focused site's web root: absolute directory path, or /var/www/<domain> for proxy sites.
  const focusedRootPath = focusedSite
    ? focusedSite.upstream_or_root.startsWith("/")
      ? focusedSite.upstream_or_root
      : `/var/www/${focusedSite.primary_domain}`
    : null;

  useEffect(() => {
    if (!activeServer) return;
    const target = startPath || focusedRootPath;
    if (!target) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    browsePath(target);
    if (startPath) onStartPathConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startPath, focusedRootPath, activeServer?.host]);

  async function handleOpenFile(entry: RemoteFileEntry) {
    if (!activeServer) return;
    setLoadingFile(true);
    setError(null);
    try {
      const text = await readRemoteFile({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: entry.path,
      });
      setEditingFile(entry);
      setFileContent(text);
      setOriginalContent(text);

      // Resolve the file path to a knowledge stem and pre-load the config reference
      try {
        const resolved = await resolveKnowledgePath(entry.path);
        if (resolved?.stem) {
          const knowledge = await getKnowledge(resolved.stem);
          if (knowledge?.doc) {
            setFileKnowledge(knowledge.doc);
            setFileKnowledgeStem(resolved.stem);
          } else {
            setFileKnowledge(null);
            setFileKnowledgeStem(null);
          }
        } else {
          setFileKnowledge(null);
          setFileKnowledgeStem(null);
        }
      } catch {
        setFileKnowledge(null);
        setFileKnowledgeStem(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFile(false);
    }
  }

  async function handleSaveFile() {
    if (!activeServer || !editingFile) return;
    setSavingFile(true);
    setError(null);
    try {
      const msg = await writeRemoteFile({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: editingFile.path,
        content: fileContent,
      });
      setOriginalContent(fileContent);
      onLog?.("files", msg, false);
      if (listing) await browsePath(listing.current_path);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("files-error", msg, true);
    } finally {
      setSavingFile(false);
    }
  }

  async function handleCreateItem(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !listing || !newItemName.trim() || !creatingType) return;
    const cleanName = newItemName.trim().replace(/^\/+/, "");
    const fullPath =
      listing.current_path === "/"
        ? `/${cleanName}`
        : `${listing.current_path}/${cleanName}`;

    setError(null);
    try {
      if (creatingType === "dir") {
        const msg = await createRemoteDirectory({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          path: fullPath,
        });
        onLog?.("files", msg, false);
      } else {
        const msg = await writeRemoteFile({
          host: activeServer.host,
          port: activeServer.port,
          username: activeServer.username,
          key_id: activeServer.key_id,
          path: fullPath,
          content: "",
        });
        onLog?.("files", msg, false);
      }
      setNewItemName("");
      setCreatingType(null);
      await browsePath(listing.current_path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(targetPath: string) {
    if (!activeServer || !listing) return;
    setError(null);
    try {
      const msg = await deleteRemotePath({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: targetPath,
      });
      onLog?.("files", msg, false);
      setConfirmDeletePath(null);
      if (editingFile?.path === targetPath) {
        setEditingFile(null);
      }
      await browsePath(listing.current_path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleFixOwnership(targetPath: string) {
    const owner = chownOwner || activeServer?.username || "";
    if (!activeServer || !listing || !owner) return;
    setError(null);
    try {
      const msg = await chownRemotePath({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: targetPath,
        owner,
      });
      onLog?.("files", msg, false);
      await browsePath(listing.current_path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function formatBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  const quickShortcuts = [
    { label: "/home", path: "/home" },
    { label: "Nginx Sites", path: "/etc/nginx/sites-available" },
    { label: "Nginx Conf.d", path: "/etc/nginx/conf.d" },
    { label: "BIND Zones", path: "/etc/bind/zones" },
    { label: "Fail2ban", path: "/etc/fail2ban" },
  ];

  const hasUnsavedChanges = fileContent !== originalContent;

    const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !activeServer || !listing) return;
    if (file.size > 10 * 1024 * 1024) {
      setError("Upload exceeds 10 MB limit. Use scp/rsync for larger archives.");
      e.target.value = "";
      return;
    }

    setUploading(true);
    setError(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);

      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const destPath =
        listing.current_path === "/"
          ? `/${safeName}`
          : `${listing.current_path}/${safeName}`;

      const msg = await uploadRemoteFileBase64({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        dest_path: destPath,
        base64_data: b64,
      });
      onLog?.("files", msg, false);
      await browsePath(listing.current_path);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("files-error", msg, true);
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function handleDownloadFile(entry: RemoteFileEntry) {
    if (!activeServer) return;
    setDownloadingPath(entry.path);
    setError(null);
    try {
      const b64 = await downloadRemoteFileBase64({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        path: entry.path,
      });

      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      onLog?.("files", `Downloaded ${entry.name} (${formatBytes(entry.size_bytes)}).`, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("files-error", msg, true);
    } finally {
      setDownloadingPath(null);
    }
  }


  async function handleAuditOpenFileWithAi() {
    if (!activeServer || !editingFile || !onAskAiCopilot) return;
    let memoryBlock = "No prior audit memory recorded yet.";
    try {
      const mem = await loadAuditMemory(activeServer.id);
      if (mem.length > 0) {
        memoryBlock = mem
          .map((m) => `[${m.recordedAt}] (${m.category}): ${m.summary}
${m.detailsJson}`)
          .join("\n---\n");
      }
    } catch {
      // Ignore memory read issues and still audit file
    }

    // Resolve the knowledge for this file if it was not pre-loaded
    let knowledgeBlock = "";
    let knowledgeStem = fileKnowledgeStem;
    let knowledgeDoc = fileKnowledge;
    if (!knowledgeDoc) {
      try {
        const resolved = await resolveKnowledgePath(editingFile.path);
        if (resolved?.stem) {
          const k = await getKnowledge(resolved.stem);
          if (k?.doc) {
            knowledgeDoc = k.doc;
            knowledgeStem = resolved.stem;
            setFileKnowledge(k.doc);
            setFileKnowledgeStem(resolved.stem);
          }
        }
      } catch {
        // fall through — no knowledge for this file
      }
    }
    if (knowledgeDoc) {
      knowledgeBlock = `\n\n=== KNOWLEDGE FOR THIS FILE (${knowledgeStem}) ===\n${JSON.stringify(knowledgeDoc, null, 2)}\n=== END KNOWLEDGE ===`;
    }

    // Active environment facts for this host (ports, layout, per-host overrides)
    let factsBlock = "";
    try {
      const facts = await getActiveFacts(activeServer.label || activeServer.id);
      if (facts.length > 0) {
        factsBlock = `\n\n=== ACTIVE ENVIRONMENT FACTS (this host) ===\n${JSON.stringify(facts, null, 2)}\n=== END FACTS ===`;
      }
    } catch {
      // facts are also in the system prompt — not critical if this fails
    }

        // The whole payload goes in the PROMPT — not the server_context.
    // The server_context is pre-scrubbed for log lines and mangles the JSON knowledge.
    const fullPrompt = `Audit and help me harden "${editingFile.path}" on ${activeServer.host}.

=== OPEN FILE: ${editingFile.path} ===
${fileContent}

=== STORED SERVER AUDIT MEMORY ===
${memoryBlock}${knowledgeBlock}${factsBlock}



Use the KNOWLEDGE FOR THIS FILE for field meanings, common issues, fixes, and do_not_flag items. Use the ACTIVE ENVIRONMENT FACTS for this server's SSH port and layout. Use the STORED SERVER AUDIT MEMORY for prior findings. Do NOT report items listed in do_not_flag as findings. Give exact line-by-line edits.`;

    onAskAiCopilot(fullPrompt, undefined);
  }

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            Remote File Browser &amp; Safe Config Editor
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Browse site roots &amp; configs, edit safely with automatic backups +{" "}
            <code className="text-cyan-400">nginx -t</code> validation, and repair file ownership.
          </p>
        </div>

        {/* Quick Bookmarks */}
        <div className="flex flex-wrap gap-1.5">
          {quickShortcuts.map((sc) => (
            <button
              key={sc.path}
              type="button"
              disabled={!activeServer || loadingDir}
              onClick={() => browsePath(sc.path)}
              className="rounded border border-slate-700 bg-[#060a15] px-2.5 py-1 font-mono text-[11px] text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
            >
              {sc.label}
            </button>
          ))}
        </div>
      </div>

      {/* Path Navigation Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          browsePath(pathInput);
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          disabled={!activeServer || !listing || listing.current_path === "/" || loadingDir}
          onClick={() => listing && browsePath(listing.parent_path)}
          className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 font-mono text-xs text-slate-200 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          title="Go to parent directory"
        >
          ↑ Up
        </button>

        <input
          type="text"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          placeholder="/home/sammy/public_html"
          className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-[#060a15] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
        />

        <button
          type="submit"
          disabled={!activeServer || loadingDir}
          className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
        >
          {loadingDir ? "Loading..." : "Browse"}
        </button>

        {listing && (
          <>
            <button
              type="button"
              onClick={() => setCreatingType(creatingType === "dir" ? null : "dir")}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 font-mono text-xs text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
            >
              + Folder
            </button>
            <button
              type="button"
              onClick={() => setCreatingType(creatingType === "file" ? null : "file")}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 font-mono text-xs text-emerald-300 hover:border-emerald-400/50 cursor-pointer"
            >
              + File
            </button>

            <input
              ref={uploadInputRef}
              type="file"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => uploadInputRef.current?.click()}
              className="rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-1.5 font-mono text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40 cursor-pointer"
            >
              {uploading ? "Uploading..." : "↑ Upload"}
            </button>
          </>
        )}
      </form>

      {/* Inline Create Folder/File Bar */}
      {creatingType && listing && (
        <form
          onSubmit={handleCreateItem}
          className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-[#050811] p-3"
        >
          <span className="font-mono text-xs text-cyan-300 uppercase">
            New {creatingType === "dir" ? "Folder" : "File"} in {listing.current_path}:
          </span>
          <input
            type="text"
            value={newItemName}
            onChange={(e) => setNewItemName(e.target.value)}
            placeholder={creatingType === "dir" ? "folder_name" : "filename.conf"}
            className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-cyan-500/25 border border-cyan-400/50 px-3 py-1 font-mono text-xs font-bold text-cyan-200 cursor-pointer"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setCreatingType(null)}
            className="font-mono text-xs text-slate-400 hover:text-white px-2 cursor-pointer"
          >
            Cancel
          </button>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Main Split Workspace: File List + Config Editor */}
      {listing && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Directory Table */}
          <div
            className={`${
              editingFile ? "lg:col-span-4" : "lg:col-span-12"
            } rounded-lg border border-slate-800 bg-[#060a15] overflow-hidden`}
          >
            {/* Ownership Repair Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#090f1d] px-3 py-2 font-mono text-[11px]">
              <span className="text-slate-400 truncate">
                {listing.entries.length} item(s) in {listing.current_path}
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={chownOwner}
                  onChange={(e) => setChownOwner(e.target.value)}
                  placeholder={activeServer?.username || "www-data"}
                  className="w-24 rounded border border-slate-700 bg-[#050811] px-2 py-0.5 text-[11px] text-cyan-200"
                />
                <button
                  type="button"
                  onClick={() => handleFixOwnership(listing.current_path)}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
                  title="Recursively set owner:group on current directory"
                >
                  Chown Dir
                </button>
              </div>
            </div>

            {listing.entries.length === 0 ? (
              <div className="p-6 text-center font-mono text-xs text-slate-500">
                Directory is empty.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80 h-[560px] overflow-y-auto">
                {listing.entries.map((entry) => (
                  <div
                    key={entry.path}
                    className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-900/80 font-mono text-xs"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        entry.is_dir ? browsePath(entry.path) : handleOpenFile(entry)
                      }
                      className="flex items-center gap-2 text-left truncate flex-1 cursor-pointer"
                    >
                      <span>{entry.is_dir ? "📁" : "📄"}</span>
                      <span
                        className={
                          entry.is_dir
                            ? "font-bold text-cyan-300 hover:underline"
                            : "text-slate-200 hover:text-cyan-200"
                        }
                      >
                        {entry.name}
                      </span>
                    </button>

                    <div className="flex items-center gap-2 shrink-0 text-[10px] text-slate-400">
                      <span>{entry.owner}:{entry.group}</span>
                      <span>{entry.permissions}</span>
                      {!entry.is_dir && (
                        <>
                          <span>{formatBytes(entry.size_bytes)}</span>
                          <button
                            type="button"
                            disabled={downloadingPath === entry.path}
                            onClick={() => handleDownloadFile(entry)}
                            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:border-cyan-400/50 cursor-pointer"
                            title="Download file to your computer"
                          >
                            {downloadingPath === entry.path ? "..." : "↓"}
                          </button>
                        </>
                      )}

                      {confirmDeletePath === entry.path ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDelete(entry.path)}
                            className="rounded bg-rose-600 px-1.5 py-0.5 text-white font-bold cursor-pointer"
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeletePath(null)}
                            className="text-slate-300 px-1 cursor-pointer"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePath(entry.path)}
                          className="text-slate-500 hover:text-rose-400 px-1 cursor-pointer"
                          title="Delete item"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Safe Config & File Editor Pane */}
          {editingFile && (
            <div className="lg:col-span-8 rounded-lg border border-cyan-500/30 bg-[#050811] flex flex-col overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#090f1d] px-3.5 py-2.5">
                <div className="truncate font-mono text-xs">
                  <span className="font-bold text-cyan-300">{editingFile.path}</span>
                  {hasUnsavedChanges && (
                    <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                      UNSAVED
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {onAskAiCopilot && (
                    <button
                      type="button"
                      onClick={handleAuditOpenFileWithAi}
                      className="rounded border border-indigo-400/60 bg-indigo-500/20 px-3 py-1 font-mono text-xs font-bold text-indigo-200 hover:bg-indigo-500/30 cursor-pointer"
                    >
                      Audit File with AI
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={savingFile || !hasUnsavedChanges}
                    onClick={handleSaveFile}
                    className="rounded border border-emerald-400/60 bg-emerald-500/20 px-3 py-1 font-mono text-xs font-bold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40 cursor-pointer"
                  >
                    {savingFile
                      ? "Saving..."
                      : editingFile.path.startsWith("/etc/nginx/")
                      ? "Save & Test Nginx"
                      : "Save File"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingFile(null)}
                    className="rounded border border-slate-700 px-2.5 py-1 font-mono text-xs text-slate-300 hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>

              {loadingFile ? (
                <div className="p-8 text-center font-mono text-xs text-cyan-400">
                  Loading file...
                </div>
              ) : (
                <textarea
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  spellCheck={false}
                  className="h-[560px] w-full flex-1 bg-[#04070f] p-4 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none resize-y"
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
