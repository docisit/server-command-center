use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseEntry {
    pub engine: String, // "postgresql" | "mariadb"
    pub name: String,
    pub owner: String,
    pub size: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseUserEntry {
    pub engine: String, // "postgresql" | "mariadb"
    pub username: String,
    pub host_or_attrs: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineStatus {
    pub installed: bool,
    pub running: bool,
    pub version: String,
    pub bind_scope: String, // "localhost" | "public" | "unknown"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseInventoryReport {
    pub postgres: EngineStatus,
    pub mariadb: EngineStatus,
    pub databases: Vec<DatabaseEntry>,
    pub db_users: Vec<DatabaseUserEntry>,
}

/// Non-destructive probe for PostgreSQL and MariaDB/MySQL status, databases, and users.
pub fn build_database_probe_command() -> &'static str {
    r#"
    echo "===PG_STATUS==="
    if command -v psql >/dev/null 2>&1; then
        pg_ver=$(psql --version 2>/dev/null | head -n 1)
        if systemctl is-active --quiet postgresql 2>/dev/null || pgrep -x postgres >/dev/null 2>&1; then
            pg_run="ACTIVE"
        else
            pg_run="INACTIVE"
        fi
        if ss -tlnH 2>/dev/null | grep -E ':5432\b' | grep -qvE '127\.0\.0\.1:|\[::1\]:'; then
            pg_bind="public"
        else
            pg_bind="localhost"
        fi
        echo "INSTALLED|yes|$pg_run|$pg_ver|$pg_bind"
    else
        echo "INSTALLED|no|INACTIVE|Not Installed|unknown"
    fi

    echo "===PG_DATA==="
    if command -v psql >/dev/null 2>&1 && (systemctl is-active --quiet postgresql 2>/dev/null || pgrep -x postgres >/dev/null 2>&1); then
        sudo -n -u postgres psql -At -F '|' -c "SELECT d.datname, pg_catalog.pg_get_userbyid(d.datdba), pg_size_pretty(pg_database_size(d.datname)) FROM pg_catalog.pg_database d WHERE d.datistemplate = false AND d.datname != 'postgres' ORDER BY d.datname;" 2>/dev/null | sed 's/^/PGDB|/' || true
        sudo -n -u postgres psql -At -F '|' -c "SELECT rolname, CASE WHEN rolsuper THEN 'SUPERUSER' ELSE 'STANDARD' END FROM pg_roles WHERE rolcanlogin = true ORDER BY rolname;" 2>/dev/null | sed 's/^/PGUSER|/' || true
    fi

    echo "===MY_STATUS==="
    if command -v mysql >/dev/null 2>&1 || command -v mariadb >/dev/null 2>&1; then
        my_ver=$(mysql --version 2>/dev/null | head -n 1)
        if systemctl is-active --quiet mariadb 2>/dev/null || systemctl is-active --quiet mysql 2>/dev/null || pgrep -x mariadbd >/dev/null 2>&1 || pgrep -x mysqld >/dev/null 2>&1; then
            my_run="ACTIVE"
        else
            my_run="INACTIVE"
        fi
        if ss -tlnH 2>/dev/null | grep -E ':3306\b' | grep -qvE '127\.0\.0\.1:|\[::1\]:'; then
            my_bind="public"
        else
            my_bind="localhost"
        fi
        echo "INSTALLED|yes|$my_run|$my_ver|$my_bind"
    else
        echo "INSTALLED|no|INACTIVE|Not Installed|unknown"
    fi

    echo "===MY_DATA==="
    if command -v mysql >/dev/null 2>&1 && (systemctl is-active --quiet mariadb 2>/dev/null || systemctl is-active --quiet mysql 2>/dev/null || pgrep -x mariadbd >/dev/null 2>&1 || pgrep -x mysqld >/dev/null 2>&1); then
        sudo -n mysql -N -B -e "SELECT table_schema, 'mariadb', CONCAT(ROUND(SUM(data_length + index_length) / 1024 / 1024, 2), ' MB') FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','performance_schema','mysql','sys') GROUP BY table_schema UNION SELECT schema_name, 'mariadb', '0.00 MB' FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','mysql','sys') AND schema_name NOT IN (SELECT DISTINCT table_schema FROM information_schema.tables);" 2>/dev/null | tr '\t' '|' | sed 's/^/MYDB|/' || true
        sudo -n mysql -N -B -e "SELECT User, Host FROM mysql.user WHERE User != '' AND User NOT IN ('mariadb.sys','mysql.infoschema','mysql.session','mysql.sys') ORDER BY User;" 2>/dev/null | tr '\t' '|' | sed 's/^/MYUSER|/' || true
    fi
    echo "===END_DB_PROBE==="
    "#
}

pub fn parse_database_probe_output(stdout: &str) -> DatabaseInventoryReport {
    let pg_status_sec = extract_between(stdout, "===PG_STATUS===", "===PG_DATA===");
    let pg_data_sec = extract_between(stdout, "===PG_DATA===", "===MY_STATUS===");
    let my_status_sec = extract_between(stdout, "===MY_STATUS===", "===MY_DATA===");
    let my_data_sec = extract_between(stdout, "===MY_DATA===", "===END_DB_PROBE===");

    let postgres = parse_engine_line(&pg_status_sec);
    let mariadb = parse_engine_line(&my_status_sec);

    let mut databases: Vec<DatabaseEntry> = Vec::new();
    let mut db_users: Vec<DatabaseUserEntry> = Vec::new();

    for line in pg_data_sec.lines() {
        if let Some(rest) = line.strip_prefix("PGDB|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 3 {
                databases.push(DatabaseEntry {
                    engine: "postgresql".into(),
                    name: p[0].trim().into(),
                    owner: p[1].trim().into(),
                    size: p[2].trim().into(),
                });
            }
        } else if let Some(rest) = line.strip_prefix("PGUSER|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                db_users.push(DatabaseUserEntry {
                    engine: "postgresql".into(),
                    username: p[0].trim().into(),
                    host_or_attrs: p[1].trim().into(),
                });
            }
        }
    }

    for line in my_data_sec.lines() {
        if let Some(rest) = line.strip_prefix("MYDB|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 3 {
                databases.push(DatabaseEntry {
                    engine: "mariadb".into(),
                    name: p[0].trim().into(),
                    owner: p[1].trim().into(),
                    size: p[2].trim().into(),
                });
            }
        } else if let Some(rest) = line.strip_prefix("MYUSER|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 2 {
                db_users.push(DatabaseUserEntry {
                    engine: "mariadb".into(),
                    username: p[0].trim().into(),
                    host_or_attrs: format!("@{}", p[1].trim()),
                });
            }
        }
    }

    DatabaseInventoryReport {
        postgres,
        mariadb,
        databases,
        db_users,
    }
}

fn parse_engine_line(section: &str) -> EngineStatus {
    for line in section.lines() {
        if let Some(rest) = line.strip_prefix("INSTALLED|") {
            let p: Vec<&str> = rest.split('|').collect();
            if p.len() == 4 {
                return EngineStatus {
                    installed: p[0].trim() == "yes",
                    running: p[1].trim() == "ACTIVE",
                    version: p[2].trim().to_string(),
                    bind_scope: p[3].trim().to_string(),
                };
            }
        }
    }
    EngineStatus {
        installed: false,
        running: false,
        version: "Unknown".into(),
        bind_scope: "unknown".into(),
    }
}

fn extract_between(text: &str, start: &str, end: &str) -> String {
    let s_idx = text.find(start).map(|i| i + start.len()).unwrap_or(0);
    let e_idx = text[s_idx..].find(end).map(|i| s_idx + i).unwrap_or(text.len());
    text[s_idx..e_idx].to_string()
}

fn validate_identifier(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 48
        || !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        || !name.chars().next().unwrap().is_ascii_lowercase()
    {
        return Err(
            "Use lowercase letters, numbers, and underscores only (starting with a letter)."
                .into(),
        );
    }
    Ok(())
}

/// Builds a safe command to install PostgreSQL or MariaDB on Ubuntu/Debian or RHEL/Rocky.
pub fn build_install_db_engine_command(engine: &str) -> Result<&'static str, String> {
    match engine {
        "postgresql" => Ok(r#"
            set -e
            if command -v apt-get >/dev/null 2>&1; then
                sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
                sudo DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-contrib
                sudo systemctl enable --now postgresql
            elif command -v dnf >/dev/null 2>&1; then
                sudo dnf install -y postgresql-server postgresql-contrib
                sudo postgresql-setup --initdb || true
                sudo systemctl enable --now postgresql
            else
                echo "Unsupported package manager" && exit 1
            fi
        "#),
        "mariadb" => Ok(r#"
            set -e
            if command -v apt-get >/dev/null 2>&1; then
                sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
                sudo DEBIAN_FRONTEND=noninteractive apt-get install -y mariadb-server
                sudo systemctl enable --now mariadb
            elif command -v dnf >/dev/null 2>&1; then
                sudo dnf install -y mariadb-server
                sudo systemctl enable --now mariadb
            else
                echo "Unsupported package manager" && exit 1
            fi
        "#),
        _ => Err("Unknown database engine. Choose `postgresql` or `mariadb`.".into()),
    }
}

/// Creates a new database and dedicated localhost user with full privileges on that DB.
pub fn build_create_db_and_user_command(
    engine: &str,
    db_name: &str,
    db_user: &str,
    db_password: &str,
) -> Result<String, String> {
    validate_identifier(db_name)?;
    validate_identifier(db_user)?;

    if db_password.len() < 8
        || db_password.contains('\'')
        || db_password.contains('"')
        || db_password.contains('\\')
        || db_password.contains('\n')
    {
        return Err(
            "Password must be at least 8 characters and cannot contain quotes, backslashes, or newlines."
                .into(),
        );
    }

    match engine {
        "postgresql" => Ok(format!(
            r#"
            set -e
            sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
   IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '{db_user}') THEN
      CREATE ROLE {db_user} LOGIN PASSWORD '{db_password}';
   ELSE
      ALTER ROLE {db_user} WITH PASSWORD '{db_password}';
   END IF;
END
$$;
SQL
            if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='{db_name}'" | grep -q 1; then
                sudo -u postgres createdb -O {db_user} {db_name}
            fi
            sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE {db_name} TO {db_user};"
            echo "PG_PROVISIONED:{db_name}:{db_user}"
            "#
        )),
        "mariadb" => Ok(format!(
            r#"
            set -e
            sudo mysql -e "CREATE DATABASE IF NOT EXISTS \`{db_name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
            sudo mysql -e "CREATE USER IF NOT EXISTS '{db_user}'@'localhost' IDENTIFIED BY '{db_password}';"
            sudo mysql -e "ALTER USER '{db_user}'@'localhost' IDENTIFIED BY '{db_password}';"
            sudo mysql -e "GRANT ALL PRIVILEGES ON \`{db_name}\`.* TO '{db_user}'@'localhost';"
            sudo mysql -e "FLUSH PRIVILEGES;"
            echo "MY_PROVISIONED:{db_name}:{db_user}"
            "#
        )),
        _ => Err("Unsupported database engine.".into()),
    }
}

pub fn build_update_db_user_password_command(
    engine: &str,
    db_user: &str,
    new_password: &str,
) -> Result<String, String> {
    validate_identifier(db_user)?;
    if new_password.len() < 8
        || new_password.contains('\'')
        || new_password.contains('"')
        || new_password.contains('\\')
        || new_password.contains('\n')
    {
        return Err("Password must be at least 8 characters without quotes, backslashes, or newlines.".into());
    }

    match engine {
        "postgresql" => Ok(format!(
            r#"
            set -e
            sudo -u postgres psql -c "ALTER ROLE {db_user} WITH PASSWORD '{new_password}';"
            echo "PG_PASS_UPDATED:{db_user}"
            "#
        )),
        "mariadb" => Ok(format!(
            r#"
            set -e
            sudo mysql -e "ALTER USER '{db_user}'@'localhost' IDENTIFIED BY '{new_password}'; FLUSH PRIVILEGES;"
            echo "MY_PASS_UPDATED:{db_user}"
            "#
        )),
        _ => Err("Unsupported database engine.".into()),
    }
}

pub fn build_delete_database_command(engine: &str, db_name: &str) -> Result<String, String> {
    validate_identifier(db_name)?;
    if matches!(
        db_name,
        "postgres" | "template0" | "template1" | "mysql" | "sys" | "information_schema" | "performance_schema"
    ) {
        return Err("Safety lock: Cannot drop a system database.".into());
    }

    match engine {
        "postgresql" => Ok(format!(
            r#"
            set -e
            sudo -u postgres dropdb --if-exists "{db_name}"
            echo "PG_DB_DROPPED:{db_name}"
            "#
        )),
        "mariadb" => Ok(format!(
            r#"
            set -e
            sudo mysql -e "DROP DATABASE IF EXISTS \`{db_name}\`;"
            echo "MY_DB_DROPPED:{db_name}"
            "#
        )),
        _ => Err("Unsupported database engine.".into()),
    }
}
