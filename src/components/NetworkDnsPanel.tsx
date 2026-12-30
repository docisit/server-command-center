"use client";

import React, { useState } from "react";
import {
  addServerNetplanIpv6,
  addServerNetplanIp,
  assignDomainToIp,
  BindZoneRecord,
  createServerDnsZone,
  deleteBindZoneRecord,
  DnsZoneSummary,
  DomainSite,
  getBindZoneRecords,
  getIpv6StackStatus,
  getServerHostname,
  Ipv6StackStatus,
  NetworkDnsReport,
  removeServerNetplanIp,
  saveBindZoneRecord,
  scanServerNetworkDns,
  setIpv6StackEnabled,
  setServerHostname,
  ServerProfile,
} from "@/lib/tauri-bridge";

interface NetworkDnsPanelProps {
  activeServer: ServerProfile | null;
  discoveredDomains?: DomainSite[];
  onLog?: (step: string, line: string, isError?: boolean) => void;
  onAskAiCopilot?: (prompt: string, context?: string) => void;
}

export default function NetworkDnsPanel({
  activeServer,
  discoveredDomains = [],
  onLog,
  onAskAiCopilot,
}: NetworkDnsPanelProps) {
  const [report, setReport] = useState<NetworkDnsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNetplanYaml, setShowNetplanYaml] = useState(false);

  // Add Secondary Netplan IP Form
  const [showAddIp, setShowAddIp] = useState(false);
  const [selectedIface, setSelectedIface] = useState("");
  const [cidrIp, setCidrIp] = useState("");
  const [applyingIp, setApplyingIp] = useState(false);
  const [removingIp, setRemovingIp] = useState<string | null>(null);

  // Server Hostname State
  const [serverHostname, setServerHostnameState] = useState("");
  const [hostnameInput, setHostnameInput] = useState("");
  const [syncPostfixHn, setSyncPostfixHn] = useState(true);
  const [savingHostname, setSavingHostname] = useState(false);

  async function refreshHostname() {
    if (!activeServer) return;
    try {
      const hn = await getServerHostname({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setServerHostnameState(hn);
      setHostnameInput(hn);
    } catch {}
  }

  async function handleSaveHostname(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !hostnameInput.trim()) return;
    setSavingHostname(true);
    setError(null);
    try {
      const msg = await setServerHostname({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        newHostname: hostnameInput.trim(),
        syncPostfixMyhostname: syncPostfixHn,
      });
      onLog?.("network", msg, false);
      await refreshHostname();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingHostname(false);
    }
  }

  // IPv6 Stack & Address State
  const [ipv6Status, setIpv6Status] = useState<Ipv6StackStatus | null>(null);
  const [togglingIpv6, setTogglingIpv6] = useState(false);
  const [keepPostfixIpv4, setKeepPostfixIpv4] = useState(true);
  const [newIpv6Cidr, setNewIpv6Cidr] = useState("");
  const [addingIpv6, setAddingIpv6] = useState(false);

  async function refreshIpv6() {
    if (!activeServer) return;
    try {
      const st = await getIpv6StackStatus({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setIpv6Status(st);
    } catch {
      // non-fatal
    }
  }

  async function handleToggleIpv6(targetEnabled: boolean) {
    if (!activeServer) return;
    setTogglingIpv6(true);
    setError(null);
    try {
      const msg = await setIpv6StackEnabled({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        enabled: targetEnabled,
        keepPostfixIpv4Only: keepPostfixIpv4,
      });
      onLog?.("network", msg, false);
      await refreshIpv6();
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingIpv6(false);
    }
  }

  async function handleAddIpv6Address(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !newIpv6Cidr.trim()) return;
    const targetIface = selectedIface || report?.interfaces[0]?.iface || "eth0";
    setAddingIpv6(true);
    setError(null);
    try {
      const msg = await addServerNetplanIpv6({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        iface: targetIface,
        ipv6Cidr: newIpv6Cidr.trim(),
      });
      onLog?.("network", msg, false);
      setNewIpv6Cidr("");
      await refreshIpv6();
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingIpv6(false);
    }
  }


  // BIND9 Zone Record Editor Modal State
  const [editingZone, setEditingZone] = useState<DnsZoneSummary | null>(null);
  const [zoneRecords, setZoneRecords] = useState<BindZoneRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [recFormOpen, setRecFormOpen] = useState(false);
  const [editRecId, setEditRecId] = useState<number | null>(null);
  const [recName, setRecName] = useState("mail");
  const [recType, setRecType] = useState("A");
  const [recTtl, setRecTtl] = useState("3600");
  const [recPriority, setRecPriority] = useState("10");
  const [recValue, setRecValue] = useState("");
  const [savingRec, setSavingRec] = useState(false);

  async function openZoneEditor(z: DnsZoneSummary) {
    if (!activeServer) return;
    setEditingZone(z);
    setRecFormOpen(false);
    setLoadingRecords(true);
    setError(null);
    try {
      const recs = await getBindZoneRecords({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        zoneFile: z.zone_file,
      });
      setZoneRecords(recs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingRecords(false);
    }
  }

  function startNewBindRecord(presetName = "", presetType = "A", presetVal = "") {
    setEditRecId(null);
    setRecName(presetName);
    setRecType(presetType);
    setRecTtl("3600");
    setRecPriority("10");
    setRecValue(presetVal || report?.primary_public_ip || activeServer?.host || "");
    setRecFormOpen(true);
  }

  function startEditBindRecord(r: BindZoneRecord) {
    setEditRecId(r.id);
    setRecName(r.name);
    setRecType(r.recordType);
    setRecTtl(r.ttl || "3600");
    setRecPriority(String(r.priority ?? 10));
    setRecValue(r.value);
    setRecFormOpen(true);
  }

  async function handleSaveBindRecord(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !editingZone || !recName.trim() || !recValue.trim()) return;
    setSavingRec(true);
    setError(null);
    try {
      const msg = await saveBindZoneRecord({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: editingZone.domain,
        zoneFile: editingZone.zone_file,
        recordId: editRecId,
        name: recName,
        ttl: recTtl,
        recordType: recType,
        priority: recType === "MX" ? Number(recPriority) : null,
        value: recValue,
      });
      onLog?.("network", msg, false);
      setRecFormOpen(false);
      await openZoneEditor(editingZone);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRec(false);
    }
  }

  async function handleDeleteBindRecord(r: BindZoneRecord) {
    if (!activeServer || !editingZone) return;
    setSavingRec(true);
    setError(null);
    try {
      const msg = await deleteBindZoneRecord({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: editingZone.domain,
        zoneFile: editingZone.zone_file,
        recordId: r.id,
      });
      onLog?.("network", msg, false);
      await openZoneEditor(editingZone);
      await handleScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRec(false);
    }
  }

  // Create DNS Zone Form
  const [showAddZone, setShowAddZone] = useState(false);
  const [zoneDomain, setZoneDomain] = useState("");
  const [zoneTargetIp, setZoneTargetIp] = useState("");
  const [enableMailMx, setEnableMailMx] = useState(false);
  const [creatingZone, setCreatingZone] = useState(false);

  // Bind Domain -> Dedicated IP Form
  const [bindDomain, setBindDomain] = useState("");
  const [bindIp, setBindIp] = useState("");
  const [syncDnsOnBind, setSyncDnsOnBind] = useState(true);
  const [bindingDomain, setBindingDomain] = useState(false);

  async function handleScan() {
    if (!activeServer) return;
    setLoading(true);
    setError(null);
    try {
      const res = await scanServerNetworkDns({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
      });
      setReport(res);
      refreshIpv6();
      refreshHostname();
      if (res.interfaces.length > 0 && !selectedIface) {
        setSelectedIface(res.interfaces[0].iface);
      }
      if (res.primary_public_ip) {
        if (!zoneTargetIp) setZoneTargetIp(res.primary_public_ip);
        if (!bindIp) setBindIp(res.primary_public_ip);
      }
      if (discoveredDomains.length > 0 && !bindDomain) {
        setBindDomain(discoveredDomains[0].primary_domain);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleAddNetplanIp(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !selectedIface.trim() || !cidrIp.trim()) return;
    setApplyingIp(true);
    setError(null);
    try {
      const msg = await addServerNetplanIp({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        iface: selectedIface.trim(),
        cidr_ip: cidrIp.trim(),
      });
      onLog?.("network", msg, false);
      setCidrIp("");
      setShowAddIp(false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("network-error", msg, true);
    } finally {
      setApplyingIp(false);
    }
  }

  async function handleRemoveIp(targetCidr: string) {
    if (!activeServer || !report) return;
    setRemovingIp(targetCidr);
    setError(null);
    try {
      const msg = await removeServerNetplanIp({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        cidr_ip: targetCidr,
        primary_ip: report.primary_public_ip || activeServer.host,
      });
      onLog?.("network", msg, false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("network-error", msg, true);
    } finally {
      setRemovingIp(null);
    }
  }

  async function handleCreateZone(e: React.FormEvent) {
    e.preventDefault();
    if (!activeServer || !zoneDomain.trim() || !zoneTargetIp.trim()) return;
    setCreatingZone(true);
    setError(null);
    try {
      const msg = await createServerDnsZone({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: zoneDomain.trim().toLowerCase(),
        target_ip: zoneTargetIp.trim(),
        enable_mail_mx: enableMailMx,
      });
      onLog?.("dns", msg, false);
      setZoneDomain("");
      setEnableMailMx(false);
      setShowAddZone(false);
      await handleScan();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("dns-error", msg, true);
    } finally {
      setCreatingZone(false);
    }
  }

  async function handleBindDomainToIp(e: React.FormEvent) {
    e.preventDefault();
    const targetDomain = bindDomain || discoveredDomains[0]?.primary_domain || "";
    const targetAddr = bindIp || allAvailableIpv4[0] || "";
    if (!activeServer || !targetDomain || !targetAddr) return;

    setBindingDomain(true);
    setError(null);
    try {
      const msg = await assignDomainToIp({
        host: activeServer.host,
        port: activeServer.port,
        username: activeServer.username,
        key_id: activeServer.key_id,
        domain: targetDomain,
        target_ip: targetAddr,
        update_dns: syncDnsOnBind,
      });
      onLog?.("network", msg, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onLog?.("network-error", msg, true);
    } finally {
      setBindingDomain(false);
    }
  }

  const allAvailableIpv4: string[] = report
    ? Array.from(
        new Set([
          ...(report.primary_public_ip ? [report.primary_public_ip] : []),
          ...report.interfaces.flatMap((i) =>
            i.ipv4_addresses.map((cidr) => cidr.split("/")[0])
          ),
        ])
      )
    : [];

  return (
    <section className="rounded-xl border border-cyan-500/25 bg-[#0b1224]/80 p-5 shadow-[0_0_30px_rgba(6,182,212,0.06)] space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/15 pb-4">
        <div>
          <h2 className="text-sm font-mono font-bold uppercase tracking-widest text-cyan-400">
            IP Addresses, Gateway, Netplan &amp; DNS Server
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Manage server IPs, Netplan configs, BIND9 DNS zones, and bind domains to dedicated IP addresses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAddIp((v) => !v);
              setShowAddZone(false);
            }}
            disabled={!activeServer || !report}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-mono text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showAddIp ? "CANCEL IP" : "+ ADD NETPLAN IP"}
          </button>

          <button
            type="button"
            onClick={() => {
              setShowAddZone((v) => !v);
              setShowAddIp(false);
            }}
            disabled={!activeServer || !report}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-mono text-cyan-300 hover:border-cyan-400/50 disabled:opacity-40 cursor-pointer"
          >
            {showAddZone ? "CANCEL DNS" : "+ NEW DNS ZONE"}
          </button>

          <button
            type="button"
            onClick={handleScan}
            disabled={!activeServer || loading}
            className="rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-4 py-2 text-xs font-mono font-bold uppercase tracking-wider text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
          >
            {loading ? "Probing..." : report ? "Refresh Network" : "Scan IPs & DNS"}
          </button>
        </div>
      </div>

      {/* Add Netplan IP Form */}
      {showAddIp && report && (
        <form
          onSubmit={handleAddNetplanIp}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono uppercase text-cyan-300">
              Bind Additional IPv4 via Netplan Drop-In
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              Auto-backs up existing YAML &amp; validates via netplan generate
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Network Interface
              </label>
              <select
                value={selectedIface}
                onChange={(e) => setSelectedIface(e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              >
                {report.interfaces.map((inf) => (
                  <option key={inf.iface} value={inf.iface}>
                    {inf.iface}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                IPv4 Address with CIDR Mask (e.g. 74.91.31.43/32)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={cidrIp}
                  onChange={(e) => setCidrIp(e.target.value)}
                  placeholder="74.91.31.43/32"
                  className="flex-1 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={applyingIp || !cidrIp.includes("/")}
                  className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
                >
                  {applyingIp ? "Applying..." : "Apply IP"}
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Create DNS Zone Form */}
      {showAddZone && report && (
        <form
          onSubmit={handleCreateZone}
          className="rounded-lg border border-cyan-500/30 bg-[#050811] p-4 space-y-3"
        >
          <div className="text-xs font-mono uppercase text-cyan-300">
            Create Authoritative DNS Zone (BIND9)
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Domain Name
              </label>
              <input
                type="text"
                value={zoneDomain}
                onChange={(e) => setZoneDomain(e.target.value)}
                placeholder="example.com"
                className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">
                Target Server IPv4
              </label>
              {allAvailableIpv4.length > 0 ? (
                <select
                  value={zoneTargetIp}
                  onChange={(e) => setZoneTargetIp(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                >
                  {allAvailableIpv4.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={zoneTargetIp}
                  onChange={(e) => setZoneTargetIp(e.target.value)}
                  placeholder="192.0.2.10"
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                />
              )}
            </div>

            <div className="flex items-end pb-1">
              <label className="inline-flex items-center gap-2 font-mono text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableMailMx}
                  onChange={(e) => setEnableMailMx(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                />
                Include Mail MX &amp; SPF records
              </label>
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="font-mono text-[11px] text-slate-500">
              Creates SOA, NS1/NS2, @, and www A-records + validates via named-checkzone
            </span>
            <button
              type="submit"
              disabled={creatingZone || !zoneDomain.includes(".") || !zoneTargetIp.trim()}
              className="rounded border border-cyan-400/60 bg-cyan-500/25 px-4 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/35 disabled:opacity-40 cursor-pointer"
            >
              {creatingZone ? "Building Zone..." : "Create DNS Zone"}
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
          Click <span className="text-cyan-300">Scan IPs &amp; DNS</span> to inspect network interfaces, gateway settings, Netplan configs, and DNS zones.
        </div>
      )}

      {report && (
        <>
          {/* Summary Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5">
              <div className="text-[10px] font-mono uppercase text-slate-400">
                Primary Outbound IPv4
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-cyan-300">
                {report.primary_public_ip || "Unknown"}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                {report.interfaces.length} active interface(s)
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5">
              <div className="text-[10px] font-mono uppercase text-slate-400">
                Netplan Config Files
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-200">
                {report.netplan_files.length} YAML File(s)
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                {report.netplan_files.join(", ") || "None found"}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5">
              <div className="text-[10px] font-mono uppercase text-slate-400">
                BIND9 DNS Daemon
              </div>
              <div
                className={`mt-1 font-mono text-sm font-bold ${
                  report.bind_running
                    ? "text-emerald-400"
                    : report.bind_installed
                    ? "text-amber-300"
                    : "text-slate-400"
                }`}
              >
                {report.bind_running
                  ? `Active (${report.dns_zones.length} Zones)`
                  : report.bind_installed
                  ? "Installed (Stopped)"
                  : "Not Installed"}
              </div>
            </div>
          </div>

          {/* Domain -> Dedicated IP Assignment Bar */}
          <form
            onSubmit={handleBindDomainToIp}
            className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-cyan-300">
                Bind Domain → Dedicated Server IP
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                Updates Nginx listen directives &amp; syncs BIND9 A-records
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-center">
              <div className="sm:col-span-4">
                {discoveredDomains.length > 0 ? (
                  <select
                    value={bindDomain || discoveredDomains[0].primary_domain}
                    onChange={(e) => setBindDomain(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                  >
                    {discoveredDomains.map((d) => (
                      <option key={d.primary_domain} value={d.primary_domain}>
                        {d.primary_domain}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={bindDomain}
                    onChange={(e) => setBindDomain(e.target.value)}
                    placeholder="domain.com (or scan Domains tab first)"
                    className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                  />
                )}
              </div>

              <div className="sm:col-span-3">
                <select
                  value={bindIp || allAvailableIpv4[0] || ""}
                  onChange={(e) => setBindIp(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 font-mono text-xs text-cyan-100 focus:border-cyan-400 focus:outline-none"
                >
                  {allAvailableIpv4.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncDnsOnBind}
                    onChange={(e) => setSyncDnsOnBind(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-cyan-400"
                  />
                  Sync BIND9 DNS Zone
                </label>
              </div>

              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={bindingDomain || allAvailableIpv4.length === 0}
                  className="w-full rounded border border-cyan-400/50 bg-cyan-500/20 py-1.5 font-mono text-xs font-bold uppercase text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 cursor-pointer"
                >
                  {bindingDomain ? "Binding..." : "Bind IP"}
                </button>
              </div>
            </div>
          </form>

          {/* Interfaces & DNS Zones Grid */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Active Interfaces & Bound IPs with Safe Remove */}
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-2.5">
              <h3 className="font-mono text-xs uppercase tracking-wider text-slate-300">
                Network Interfaces &amp; Assigned IPs
              </h3>
              <div className="space-y-2">
                {report.interfaces.map((inf) => (
                  <div
                    key={inf.iface}
                    className="rounded border border-slate-800/80 bg-[#090f1d] p-2.5 font-mono text-xs space-y-2"
                  >
                    <div className="font-bold text-cyan-300">{inf.iface}</div>
                    <div className="space-y-1.5">
                      {inf.ipv4_addresses.map((cidr) => {
                        const bare = cidr.split("/")[0];
                        const isPrimary =
                          bare === report.primary_public_ip ||
                          bare === activeServer?.host;
                        return (
                          <div
                            key={cidr}
                            className="flex items-center justify-between rounded bg-slate-900/90 px-2.5 py-1 text-[11px]"
                          >
                            <span className="text-slate-200">IPv4: {cidr}</span>
                            {isPrimary ? (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                PRIMARY LOCKED
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={removingIp === cidr}
                                onClick={() => handleRemoveIp(cidr)}
                                className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/25 disabled:opacity-40 cursor-pointer"
                              >
                                {removingIp === cidr ? "Removing..." : "Remove"}
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {inf.ipv6_addresses.map((ip) => (
                        <div
                          key={ip}
                          className="rounded bg-slate-900/50 px-2.5 py-1 text-[11px] text-slate-400"
                        >
                          IPv6: {ip}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Active DNS Zones */}
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3.5 space-y-2.5">
              <h3 className="font-mono text-xs uppercase tracking-wider text-slate-300">
                Authoritative DNS Zones ({report.dns_zones.length})
              </h3>
              {report.dns_zones.length === 0 ? (
                <p className="font-mono text-xs text-slate-500 py-2">
                  No local BIND9 zones configured yet. Click <span className="text-cyan-300">+ NEW DNS ZONE</span> above if you host DNS directly on this server.
                </p>
              ) : (
                <div className="divide-y divide-slate-800/80">
                  {report.dns_zones.map((z) => (
                    <div
                      key={z.domain}
                      className="py-2 flex items-center justify-between font-mono text-xs"
                    >
                      <div>
                        <div className="font-bold text-cyan-300">{z.domain}</div>
                        <div className="text-[10px] text-slate-500">{z.zone_file}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                          {z.record_count} records
                        </span>
                        <button
                          type="button"
                          onClick={() => openZoneEditor(z)}
                          className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                        >
                          Edit Zone
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Server FQDN Hostname Editor (hostnamectl + Postfix myhostname) */}
          <form
            onSubmit={handleSaveHostname}
            className="rounded-lg border border-slate-800 bg-[#060a15] p-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs"
          >
            <div>
              <div className="font-bold uppercase tracking-wider text-cyan-300">
                Server FQDN Hostname (rDNS / Mail HELO Identity)
              </div>
              <div className="text-[11px] text-slate-400">
                Current: <strong className="text-white">{serverHostname || "Click Refresh Network"}</strong> (must match your VPS PTR record for clean email delivery)
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-cyan-200 cursor-pointer mr-2">
                <input
                  type="checkbox"
                  checked={syncPostfixHn}
                  onChange={(e) => setSyncPostfixHn(e.target.checked)}
                />
                Sync Postfix myhostname
              </label>
              <input
                type="text"
                value={hostnameInput}
                onChange={(e) => setHostnameInput(e.target.value)}
                placeholder="yourdomain.com"
                className="w-52 rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1 text-white"
              />
              <button
                type="submit"
                disabled={savingHostname || !hostnameInput.trim()}
                className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 cursor-pointer"
              >
                {savingHostname ? "Updating..." : "Update Hostname"}
              </button>
            </div>
          </form>

          {/* IPv6 Stack Control & Dual-Stack Address Manager */}
          {ipv6Status && (
            <div className="rounded-lg border border-indigo-500/30 bg-[#060a15] p-4 space-y-3 font-mono text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold uppercase tracking-wider text-indigo-300">
                    IPv6 Stack Control &amp; Netplan Dual-Stack Manager
                  </h3>
                  <p className="mt-0.5 font-sans text-[11px] text-slate-400">
                    Cleanly enable/disable kernel IPv6 (prevents WebRTC ICE &amp; outbound mail PTR issues) or append dedicated /64 or /128 IPv6 addresses without overwriting your gateway.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-2.5 py-1 text-[11px] font-bold ${
                      ipv6Status.ipv6Enabled
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    IPv6: {ipv6Status.ipv6Enabled ? "ENABLED" : "DISABLED"}
                  </span>
                  <button
                    type="button"
                    disabled={togglingIpv6}
                    onClick={() => handleToggleIpv6(!ipv6Status.ipv6Enabled)}
                    className={`rounded px-3 py-1 font-bold cursor-pointer ${
                      ipv6Status.ipv6Enabled
                        ? "border border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                        : "bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                    }`}
                  >
                    {togglingIpv6
                      ? "Applying..."
                      : ipv6Status.ipv6Enabled
                      ? "Disable IPv6 Stack"
                      : "Enable IPv6 Stack"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 border-t border-slate-800 pt-2.5">
                <span>
                  Gateway: <strong className="text-slate-200">{ipv6Status.defaultIpv6Gateway}</strong> &bull; Postfix:{" "}
                  <strong className="text-cyan-300">{ipv6Status.postfixInetProtocols}</strong>
                </span>
                <label className="inline-flex items-center gap-1.5 text-cyan-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keepPostfixIpv4}
                    onChange={(e) => setKeepPostfixIpv4(e.target.checked)}
                  />
                  Keep Postfix IPv4-only (prevents Gmail/Outlook IPv6 PTR rejections)
                </label>
              </div>

              {ipv6Status.ipv6Enabled && (
                <form onSubmit={handleAddIpv6Address} className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={newIpv6Cidr}
                    onChange={(e) => setNewIpv6Cidr(e.target.value)}
                    placeholder="Add IPv6 CIDR (e.g. 2604:a880:4:1d0::2/64)"
                    className="flex-1 min-w-60 rounded border border-slate-700 bg-[#090f1d] px-3 py-1.5 text-white"
                  />
                  <button
                    type="submit"
                    disabled={addingIpv6 || !newIpv6Cidr.trim()}
                    className="rounded border border-indigo-400/50 bg-indigo-500/20 px-3 py-1.5 font-bold text-indigo-200 hover:bg-indigo-500/30 disabled:opacity-40 cursor-pointer"
                  >
                    {addingIpv6 ? "Adding..." : "+ Add IPv6 to Netplan"}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Collapsible Netplan YAML Preview */}
          {report.netplan_preview && (
            <div className="rounded-lg border border-slate-800 bg-[#060a15] p-3">
              <button
                type="button"
                onClick={() => setShowNetplanYaml((v) => !v)}
                className="flex w-full items-center justify-between font-mono text-xs text-slate-300 hover:text-cyan-300 cursor-pointer"
              >
                <span>Inspect Active Netplan YAML Configuration (Includes Gateway &amp; Routes)</span>
                <span>{showNetplanYaml ? "▲ HIDE" : "▼ EXPAND"}</span>
              </button>
              {showNetplanYaml && (
                <pre className="mt-3 max-h-56 overflow-y-auto rounded bg-[#04070f] p-3 font-mono text-[11px] text-slate-300">
                  {report.netplan_preview}
                </pre>
              )}
            </div>
          )}
        </>
      )}
      {/* BIND9 Zone Record Editor Modal */}
      {editingZone && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-2xl border border-cyan-500/40 bg-[#080e1d] p-6 shadow-2xl space-y-4 my-8 font-mono text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-cyan-300">
                  BIND9 DNS Zone Editor: {editingZone.domain}
                </h3>
                <p className="text-[11px] text-slate-500">{editingZone.zone_file}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onAskAiCopilot && (
                  <button
                    type="button"
                    onClick={() => {
                      const z = editingZone;
                      const recs = zoneRecords;
                      setEditingZone(null);
                      onAskAiCopilot(
                        `Audit my BIND9 DNS zone records for "${z.domain}" (Server IP: ${report?.primary_public_ip || activeServer?.host}). Check for missing mail A records (like mail.${z.domain}), MX, SPF, DKIM, and DMARC records:`,
                        JSON.stringify(recs, null, 2)
                      );
                    }}
                    className="rounded bg-cyan-500 px-3 py-1 font-bold text-slate-950 hover:bg-cyan-400"
                  >
                    AI Co-Pilot: Audit Zone
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => startNewBindRecord("mail", "A", report?.primary_public_ip || activeServer?.host || "")}
                  className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/25"
                >
                  + Add mail A Record
                </button>
                <button
                  type="button"
                  onClick={() => startNewBindRecord()}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-cyan-200 hover:bg-cyan-500/25"
                >
                  + Add Record
                </button>
                <button
                  type="button"
                  onClick={() => setEditingZone(null)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  Close
                </button>
              </div>
            </div>

            {recFormOpen && (
              <form
                onSubmit={handleSaveBindRecord}
                className="rounded-lg border border-cyan-500/30 bg-[#050914] p-3.5 space-y-2.5"
              >
                <div className="font-bold text-cyan-300">
                  {editRecId !== null ? "Edit DNS Record" : "Add DNS Record (Auto-bumps SOA & validates named-checkzone)"}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                  <select
                    value={recType}
                    onChange={(e) => setRecType(e.target.value)}
                    className="rounded border border-slate-700 bg-[#090f1d] px-2 py-1.5 text-white"
                  >
                    <option value="A">A</option>
                    <option value="AAAA">AAAA</option>
                    <option value="CNAME">CNAME</option>
                    <option value="MX">MX</option>
                    <option value="TXT">TXT</option>
                    <option value="NS">NS</option>
                    <option value="SRV">SRV</option>
                  </select>
                  <input
                    type="text"
                    required
                    value={recName}
                    onChange={(e) => setRecName(e.target.value)}
                    placeholder="Host (@, mail, www, _dmarc)"
                    className="rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-white"
                  />
                  {recType === "MX" && (
                    <input
                      type="number"
                      value={recPriority}
                      onChange={(e) => setRecPriority(e.target.value)}
                      placeholder="10"
                      className="rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-white"
                    />
                  )}
                  <input
                    type="text"
                    required
                    value={recValue}
                    onChange={(e) => setRecValue(e.target.value)}
                    placeholder="Value (IP, hostname., or TXT)"
                    className={`${recType === "MX" ? "sm:col-span-2" : "sm:col-span-3"} rounded border border-slate-700 bg-[#090f1d] px-2.5 py-1.5 text-white`}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setRecFormOpen(false)}
                    className="rounded border border-slate-700 px-3 py-1 text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingRec}
                    className="rounded bg-cyan-500 px-4 py-1 font-bold text-slate-950"
                  >
                    {savingRec ? "Saving & Reloading..." : "Save & Reload BIND9"}
                  </button>
                </div>
              </form>
            )}

            {loadingRecords ? (
              <div className="py-6 text-center text-cyan-300 animate-pulse">
                Loading BIND9 zone records...
              </div>
            ) : (
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/80 rounded border border-slate-800 bg-[#050914] px-3">
                {zoneRecords.map((r) => (
                  <div key={r.id} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="inline-block w-14 font-bold text-cyan-300">{r.recordType}</span>
                      <span className="font-bold text-white mr-2">{r.name}</span>
                      {r.priority !== null && (
                        <span className="text-amber-300 mr-1.5">[{r.priority}]</span>
                      )}
                      <span className="text-slate-300 break-all">{r.value}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditBindRecord(r)}
                        className="rounded border border-slate-700 px-2 py-0.5 text-cyan-300 hover:border-cyan-400"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={savingRec}
                        onClick={() => handleDeleteBindRecord(r)}
                        className="rounded border border-rose-500/40 px-2 py-0.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        Del
                      </button>
                    </div>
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
