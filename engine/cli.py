import sys
import json
import os
import sys
from pathlib import Path

# Resolve --engine-dir if passed by Rust sidecar launcher
if "--engine-dir" in sys.argv:
    idx = sys.argv.index("--engine-dir")
    if idx + 1 < len(sys.argv):
        engine_dir = str(Path(sys.argv[idx + 1]).resolve())
        os.environ["SCC_ENGINE_DIR"] = engine_dir
        if engine_dir not in sys.path:
            sys.path.insert(0, engine_dir)
from pydantic import ValidationError
from firewall.schemas import FirewallBackend, FirewallRule
from firewall.executor import generate_execution_plan
from migrator.schemas import SccSiteManifest
from migrator.parsers import inspect_backup_archive
from migrator.packager import build_pack_command, build_staging_clone_plan
from diagnostics.dns_mail import run_dns_mail_audit
from firewall.detector import get_detection_commands, build_install_plan, parse_detection_output
from diagnostics.smarthost import SmarthostConfig, build_smarthost_plan
from diagnostics.webmail import WebmailInstallConfig, build_webmail_plan
from diagnostics.dovecot_repair import (
    DovecotAuthRepairConfig,
    build_dovecot_auth_repair_plan,
)
from network.wireguard import (
    WireGuardServerInitConfig,
    WireGuardPeerConfig,
    build_wireguard_init_plan,
    build_wireguard_peer_plan,
)
from games.minecraft import (
    MinecraftInstallConfig,
    MinecraftControlConfig,
    build_minecraft_install_plan,
    build_minecraft_control_plan,
)
from migrator.packager import build_pack_command, build_staging_clone_plan, build_restore_command
from migrator.cloud_backup import (
    CloudBackupSetupConfig,
    CloudBackupSyncConfig,
    build_rclone_setup_plan,
    build_rclone_sync_plan,
)
from rag.retriever import (
    retrieve_relevant_knowledge,
    get_knowledge,
    resolve_by_path,
    resolve_by_command,
)
def main():
    try:
        raw_input = sys.stdin.read()
        if not raw_input.strip():
            raise ValueError("Empty JSON payload received")
        
        payload = json.loads(raw_input)
        action = payload.get("action")

        if action == "firewall.detect_commands":
            result = {"commands": get_detection_commands()}

        elif action == "firewall.install_plan":
            target = FirewallBackend(payload["target"])
            os_family = payload.get("os_family", "debian")
            ssh_port = int(payload.get("ssh_port", 22))
            result = {"commands": build_install_plan(target, os_family, ssh_port)}

        elif action == "firewall.execution_plan":
            backend = FirewallBackend(payload["backend"])
            operation = payload.get("operation", "add")
            rule = FirewallRule(**payload["rule"])
            result = generate_execution_plan(backend, rule, operation)

        elif action == "migrator.inspect_archive":
            result = inspect_backup_archive(
                archive_path=payload["archive_path"],
                target_domain=payload["target_domain"],
            )

        elif action == "migrator.pack_site":
            manifest = SccSiteManifest(**payload["manifest"])
            result = build_pack_command(
                manifest=manifest,
                site_dir=payload["site_dir"],
                nginx_conf_path=payload["nginx_conf_path"],
                output_dir=payload.get("output_dir", "/tmp/scc_backups"),
            )

        elif action == "migrator.staging_plan":
            result = build_staging_clone_plan(
                source_domain=payload["source_domain"],
                source_dir=payload["source_dir"],
                staging_domain=payload["staging_domain"],
                staging_dir=payload["staging_dir"],
                db_name=payload.get("db_name"),
            )

        elif action == "diagnostics.dns_mail":
            result = run_dns_mail_audit(
                domain=payload["domain"],
                server_ip=payload.get("server_ip", ""),
                mail_hostname=payload.get("mail_hostname"),
                dkim_selector=payload.get("dkim_selector", "default"),
            )

        elif action == "firewall.parse_detection":
            result = parse_detection_output(payload.get("raw_output", ""))

        elif action == "diagnostics.smarthost_plan":
            cfg = SmarthostConfig(**payload["config"])
            result = build_smarthost_plan(cfg)

        elif action == "diagnostics.webmail_plan":
            cfg = WebmailInstallConfig(**payload.get("config", payload))
            result = build_webmail_plan(cfg)

        elif action == "diagnostics.dovecot_auth_repair":
            cfg = DovecotAuthRepairConfig(**payload.get("config", payload))
            result = build_dovecot_auth_repair_plan(cfg)

        elif action == "games.mc_install_plan":
            cfg = MinecraftInstallConfig(**payload.get("config", payload))
            result = build_minecraft_install_plan(cfg)

        elif action == "games.mc_control_plan":
            cfg = MinecraftControlConfig(**payload.get("config", payload))
            result = build_minecraft_control_plan(cfg)

        elif action == "network.wg_init_plan":
            cfg = WireGuardServerInitConfig(**payload.get("config", {}))
            result = build_wireguard_init_plan(cfg)

        elif action == "network.wg_peer_plan":
            cfg = WireGuardPeerConfig(**payload["config"])
            result = build_wireguard_peer_plan(cfg)

        elif action == "migrator.restore_site":
            result = build_restore_command(
                archive_path=payload["archive_path"],
                domain=payload["domain"],
                target_site_dir=payload["target_site_dir"],
                target_nginx_path=payload["target_nginx_path"],
                db_name=payload.get("db_name"),
                db_engine=payload.get("db_engine"),
            )

        elif action == "migrator.cloud_backup_setup":
            cfg = CloudBackupSetupConfig(**payload.get("config", payload))
            result = build_rclone_setup_plan(cfg)

        elif action == "migrator.cloud_backup_sync":
            cfg = CloudBackupSyncConfig(**payload.get("config", payload))
            result = build_rclone_sync_plan(cfg)

        elif action == "rag.retrieve":
            result = retrieve_relevant_knowledge(
                query=payload.get("query", ""),
                triage_digest=payload.get("triage_digest", ""),
                top_k=int(payload.get("top_k", 2)),
            )

        elif action == "memory.get_knowledge":
            doc = get_knowledge(payload.get("stem", ""))
            if doc is None:
                result = {"doc": None, "note": f"unknown knowledge stem: {payload.get('stem', '')}"}
            else:
                result = {"doc": doc}

        elif action == "memory.resolve_path":
            result = {"stem": resolve_by_path(payload.get("path", ""))}

        elif action == "memory.resolve_command":
            result = {"stem": resolve_by_command(payload.get("cmd", ""))}

        elif action == "fixes.lookup":
            from memory.fixes_vault import lookup_fix
            result = lookup_fix(
                action=payload.get("target_action", ""),
                payload=payload.get("target_payload", {}),
                host_name=payload.get("host_name"),
            )

        elif action == "fixes.record_sandbox":
            from memory.fixes_vault import record_sandbox_attempt
            result = record_sandbox_attempt(
                action=payload.get("target_action", ""),
                payload=payload.get("target_payload", {}),
                summary=payload.get("summary", ""),
                passed=bool(payload.get("passed", False)),
                attempt=int(payload.get("attempt", 1)),
                failure_reason=payload.get("failure_reason", ""),
            )

        elif action == "fixes.decide":
            from memory.fixes_vault import record_operator_decision
            result = record_operator_decision(
                action=payload.get("target_action", ""),
                payload=payload.get("target_payload", {}),
                summary=payload.get("summary", ""),
                decision=payload.get("decision", "approve_low"),
                note=payload.get("note", ""),
                sandbox_verified=bool(payload.get("sandbox_verified", False)),
            )

        elif action == "memory.active_facts":
            from db import get_conn
            host_key = payload.get("host_id")
            host_name = payload.get("host_name")
            conn = get_conn()
            host_id = None
            if host_name:
                row = conn.execute("SELECT id FROM hosts WHERE name = ?", (host_name,)).fetchone()
                if row:
                    host_id = row["id"]
            elif host_key is not None:
                # accept either an integer or a numeric string
                try:
                    host_id = int(host_key)
                except (ValueError, TypeError):
                    row = conn.execute("SELECT id FROM hosts WHERE name = ?", (str(host_key),)).fetchone()
                    if row:
                        host_id = row["id"]
            rows = conn.execute(
                """SELECT subject, predicate, object, source, verified_at, host_id
                FROM facts
                WHERE active = 1 AND (host_id = ? OR host_id IS NULL)
                ORDER BY subject, predicate, host_id NULLS LAST""",
                (host_id,),
            ).fetchall()
            conn.close()
            seen: dict[tuple[str, str], dict] = {}
            for r in rows:
                key = (r["subject"], r["predicate"])
                row = dict(r)
                if key not in seen or (seen[key]["host_id"] is None and row["host_id"] is not None):
                    seen[key] = row
            result = {"facts": list(seen.values())}

        else:
            raise ValueError(f"Unknown engine action: {action}")

        print(json.dumps({"ok": True, "data": result}))

    except ValidationError as e:
        print(json.dumps({"ok": False, "error": "Schema validation failed", "details": e.errors()}))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)

if __name__ == "__main__":
    main()
