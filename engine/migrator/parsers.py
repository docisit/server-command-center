import os
import tarfile
import zipfile
from .schemas import SourcePanel, SccSiteManifest, SiteRuntime

def _list_archive_members(archive_path: str) -> list[str]:
    if not os.path.exists(archive_path):
        raise FileNotFoundError(f"Archive not found: {archive_path}")

    if zipfile.is_zipfile(archive_path):
        with zipfile.ZipFile(archive_path, "r") as zf:
            return zf.namelist()
    elif tarfile.is_tarfile(archive_path):
        with tarfile.open(archive_path, "r:*") as tf:
            return tf.getnames()
    else:
        raise ValueError("Unsupported archive format. Expected .tar.gz, .tgz, or .zip")

def inspect_backup_archive(archive_path: str, target_domain: str) -> dict:
    """
    Detects whether an archive came from cPanel, Plesk, Virtualmin, or SCC,
    and locates the web root and SQL dumps inside it.
    """
    members = _list_archive_members(archive_path)
    joined = "\n".join(members)

    panel = SourcePanel.UNKNOWN
    web_root = ""
    sql_dumps = []

    if "manifest.json" in members:
        panel = SourcePanel.SCC
        web_root = "files/"
    elif "cp/" in joined or "homedir/public_html" in joined:
        panel = SourcePanel.CPANEL
        web_root = next((m for m in members if m.endswith("homedir/public_html")), "homedir/public_html")
    elif "backup_info_" in joined or "httpdocs/" in joined:
        panel = SourcePanel.PLESK
        web_root = next((m for m in members if m.endswith("httpdocs")), "httpdocs")
    elif "virtualmin" in joined or "public_html/" in joined:
        panel = SourcePanel.VIRTUALMIN
        web_root = next((m for m in members if m.endswith("public_html")), "public_html")

    for m in members:
        if m.endswith(".sql") or m.endswith(".sql.gz"):
            sql_dumps.append(m)

    parts = target_domain.split(".")
    is_sub = len(parts) > 2
    parent = ".".join(parts[-2:]) if is_sub else None

    manifest = SccSiteManifest(
        domain=target_domain,
        is_subdomain=is_sub,
        parent_domain=parent,
        source_panel=panel,
        runtime=SiteRuntime.PHP,
        web_root_relpath=web_root,
        db_engine="mysql" if sql_dumps else None,
        db_dump_relpath=sql_dumps[0] if sql_dumps else None,
    )

    return {
        "detected_panel": panel.value,
        "total_files": len(members),
        "detected_web_root": web_root,
        "detected_sql_dumps": sql_dumps,
        "normalized_manifest": manifest.model_dump(),
    }
