use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdminProfileConfig {
    pub experience_level: String, // "novice" | "advanced"
    pub default_ai_provider: String, // "ollama" | "openai" | "anthropic" | "gemini"
    pub default_ollama_endpoint: String,
    pub default_ollama_model: String,
    pub sysadmin_notes: Vec<String>,
    pub optional_postgres_dsn: Option<String>,
}

impl Default for AdminProfileConfig {
    fn default() -> Self {
        Self {
            experience_level: "novice".to_string(),
            default_ai_provider: "ollama".to_string(),
            default_ollama_endpoint: "http://127.0.0.1:11434".to_string(),
            default_ollama_model: "qwen2.5-coder:7b".to_string(),
            sysadmin_notes: vec![
                "Isolate each site under its own Linux user home directory.".to_string(),
                "Keep PostgreSQL, MariaDB, and Redis bound strictly to 127.0.0.1.".to_string(),
            ],
            optional_postgres_dsn: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerStateSnapshot {
    pub profile_id: String,
    pub last_seen_at: String,
    pub os_summary: String,
    pub uptime: String,
    pub load_average: String,
    pub memory_summary: String,
    pub disk_summary: String,
    pub security_score: Option<u8>,
    pub domain_count: usize,
    pub last_ai_summary: Option<String>,
}

fn store_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    }
    Ok(dir)
}

pub fn load_admin_profile(app: &AppHandle) -> Result<AdminProfileConfig, String> {
    let path = store_dir(app)?.join("admin_profile.json");
    if !path.exists() {
        let default_cfg = AdminProfileConfig::default();
        let json = serde_json::to_string_pretty(&default_cfg)
            .map_err(|e| format!("Serialize error: {e}"))?;
        fs::write(&path, json).map_err(|e| format!("Write error: {e}"))?;
        return Ok(default_cfg);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Read error: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid admin_profile.json: {e}"))
}

pub fn save_admin_profile(app: &AppHandle, config: &AdminProfileConfig) -> Result<(), String> {
    let path = store_dir(app)?.join("admin_profile.json");
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Serialize error: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Write error: {e}"))
}

pub fn load_server_snapshots(
    app: &AppHandle,
) -> Result<HashMap<String, ServerStateSnapshot>, String> {
    let path = store_dir(app)?.join("server_snapshots.json");
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Read error: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Invalid server_snapshots.json: {e}"))
}

pub fn upsert_server_snapshot(
    app: &AppHandle,
    snapshot: ServerStateSnapshot,
) -> Result<(), String> {
    let mut map = load_server_snapshots(app)?;
    map.insert(snapshot.profile_id.clone(), snapshot);
    let path = store_dir(app)?.join("server_snapshots.json");
    let json =
        serde_json::to_string_pretty(&map).map_err(|e| format!("Serialize error: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Write error: {e}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditMemoryEntry {
    pub profile_id: String,
    pub recorded_at: String,
    pub category: String, // e.g., "security-audit", "firewall-f2b", "mail-dns"
    pub summary: String,
    pub details_json: String,
}

#[tauri::command]
pub fn load_audit_memory(
    app: AppHandle,
    profile_id: String,
) -> Result<Vec<AuditMemoryEntry>, String> {
    let path = store_dir(&app)?.join("audit_memory.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Read error: {e}"))?;
    let all: HashMap<String, Vec<AuditMemoryEntry>> =
        serde_json::from_str(&raw).unwrap_or_default();
    Ok(all.get(&profile_id).cloned().unwrap_or_default())
}

#[tauri::command]
pub fn append_audit_memory(
    app: AppHandle,
    entry: AuditMemoryEntry,
) -> Result<(), String> {
    let path = store_dir(&app)?.join("audit_memory.json");
    let mut all: HashMap<String, Vec<AuditMemoryEntry>> = if path.exists() {
        let raw = fs::read_to_string(&path).map_err(|e| format!("Read error: {e}"))?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        HashMap::new()
    };

    let list = all.entry(entry.profile_id.clone()).or_default();
    // Replace previous entry of the same category so memory stays crisp & current
    list.retain(|e| e.category != entry.category);
    list.insert(0, entry);
    if list.len() > 15 {
        list.truncate(15);
    }

    let json =
        serde_json::to_string_pretty(&all).map_err(|e| format!("Serialize error: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Write error: {e}"))
}
