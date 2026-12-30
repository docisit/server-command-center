from .schemas import SccSiteManifest

def build_pack_command(
    manifest: SccSiteManifest,
    site_dir: str,
    nginx_conf_path: str,
    output_dir: str = "/tmp/scc_backups"
) -> dict:
    """
    Builds a remote shell command to package an isolated domain/subdomain
    (web root + DB dump + Nginx config + manifest.json) into a portable archive.
    """
    safe_name = manifest.domain.replace(".", "_")
    work_dir = f"{output_dir}/stage_{safe_name}"
    archive_path = f"{output_dir}/{manifest.domain}.scc.tar.gz"
    manifest_json = manifest.model_dump_json(indent=2).replace("'", "'\\''")

    cmds = [
        f"mkdir -p {work_dir}/files",
        f"printf '%s' '{manifest_json}' > {work_dir}/manifest.json",
        f"cp -a {site_dir}/. {work_dir}/files/",
        f"cp {nginx_conf_path} {work_dir}/nginx.conf 2>/dev/null || true",
    ]

    if manifest.db_name and manifest.db_engine in ("mysql", "mariadb"):
        cmds.append(f"mysqldump --single-transaction {manifest.db_name} > {work_dir}/database.sql")
    elif manifest.db_name and manifest.db_engine == "postgres":
        cmds.append(f"pg_dump {manifest.db_name} > {work_dir}/database.sql")

    cmds.extend([
        f"tar -czf {archive_path} -C {work_dir} .",
        f"rm -rf {work_dir}",
        f"echo {archive_path}",
    ])

    return {
        "domain": manifest.domain,
        "archive_path": archive_path,
        "execution_script": " && ".join(cmds),
    }

def build_staging_clone_plan(
    source_domain: str,
    source_dir: str,
    staging_domain: str,
    staging_dir: str,
    db_name: str | None = None
) -> dict:
    """
    Generates a Plan-Diff-Approve command sequence to clone a live domain/subdomain
    into an isolated staging subdomain (e.g., example.com).
    """
    staging_db = f"{db_name}_staging" if db_name else None
    cmds = [
        f"mkdir -p {staging_dir}",
        f"rsync -a --delete {source_dir}/ {staging_dir}/",
    ]

    if db_name and staging_db:
        cmds.extend([
            f"mysql -e 'CREATE DATABASE IF NOT EXISTS `{staging_db}`;'",
            f"mysqldump --single-transaction {db_name} | mysql {staging_db}",
        ])

    return {
        "summary": f"Clone {source_domain} -> {staging_domain} (Isolated Staging)",
        "staging_domain": staging_domain,
        "staging_dir": staging_dir,
        "staging_db": staging_db,
        "preview_commands": cmds,
        "wrapped_execution_script": " && ".join(cmds),
    }

def build_restore_command(
    archive_path: str,
    domain: str,
    target_site_dir: str,
    target_nginx_path: str,
    db_name: str | None = None,
    db_engine: str | None = None,
) -> dict:
    """
    Generates a Plan-Diff-Approve command sequence to unpack an .scc.tar.gz
    archive on a destination fleet server, restore its database, deploy its
    Nginx config, and reload Nginx safely.
    """
    safe_name = domain.replace(".", "_")
    extract_dir = f"/tmp/scc_restore_{safe_name}"

    cmds = [
        f"rm -rf {extract_dir} && mkdir -p {extract_dir} {target_site_dir}",
        f"tar -xzf {archive_path} -C {extract_dir}",
        f"rsync -a --delete {extract_dir}/files/ {target_site_dir}/",
        f"chown -R www-data:www-data {target_site_dir}",
    ]

    if db_name and db_engine in ("mysql", "mariadb"):
        cmds.extend([
            f"if [ -f {extract_dir}/database.sql ]; then mysql -e 'CREATE DATABASE IF NOT EXISTS `{db_name}`;' && mysql {db_name} < {extract_dir}/database.sql; fi",
        ])
    elif db_name and db_engine == "postgres":
        cmds.extend([
            f"if [ -f {extract_dir}/database.sql ]; then su - postgres -c \"psql -tc \\\"SELECT 1 FROM pg_database WHERE datname = '{db_name}'\\\" | grep -q 1 || createdb {db_name}\" && su - postgres -c \"psql -d {db_name} -f {extract_dir}/database.sql\"; fi",
        ])

    symlink_path = target_nginx_path.replace("/sites-available/", "/sites-enabled/")
    cmds.extend([
        f"if [ -f {extract_dir}/nginx.conf ]; then cp {extract_dir}/nginx.conf {target_nginx_path} && ln -sf {target_nginx_path} {symlink_path}; fi",
        "nginx -t && systemctl reload nginx",
        f"rm -rf {extract_dir} {archive_path}",
    ])

    return {
        "domain": domain,
        "summary": f"Restore {domain} into {target_site_dir} & reload Nginx",
        "preview_commands": cmds,
        "wrapped_execution_script": " && ".join(cmds),
    }
