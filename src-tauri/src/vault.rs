use keyring::Entry;
use rand_core::OsRng;
use serde::{Deserialize, Serialize};
use ssh_key::{Algorithm, LineEnding, PrivateKey};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const KEYCHAIN_SERVICE: &str = "com.servercommandcenter.ssh";

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ServerProfile {
    pub id: String,
    pub label: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub key_id: String,
    pub public_key: String,
}

/// Resolves the OS-appropriate app data path (e.g. ~/.local/share/... or %APPDATA%/...)
fn profiles_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to locate app data directory: {e}"))?;

    if !dir.exists() {
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;
    }

    Ok(dir.join("profiles.json"))
}

/// Loads all saved server profiles from local JSON storage (contains NO private keys)
#[tauri::command]
pub fn list_profiles(app: AppHandle) -> Result<Vec<ServerProfile>, String> {
    let path = profiles_file_path(&app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }

    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read profiles.json: {e}"))?;

    serde_json::from_str(&raw)
        .map_err(|e| format!("Failed to parse profiles.json: {e}"))
}

/// Generates a new Ed25519 SSH keypair, stores the private key in the OS Keychain,
/// and saves the server profile metadata locally.
#[tauri::command]
pub fn create_profile_with_key(
    app: AppHandle,
    label: String,
    host: String,
    port: u16,
    username: String,
) -> Result<ServerProfile, String> {
    // 1. Generate a fresh Ed25519 keypair using OS cryptographic randomness
    let private_key = PrivateKey::random(&mut OsRng, Algorithm::Ed25519)
        .map_err(|e| format!("Ed25519 key generation failed: {e}"))?;

    let public_key_openssh = private_key
        .public_key()
        .to_openssh()
        .map_err(|e| format!("Public key encoding failed: {e}"))?;

    let private_key_pem = private_key
        .to_openssh(LineEnding::LF)
        .map_err(|e| format!("Private key encoding failed: {e}"))?;

    // 2. Store the private key securely inside the OS Keychain / Credential Manager
    let key_id = format!("key_{}", Uuid::new_v4());
    let keyring_entry = Entry::new(KEYCHAIN_SERVICE, &key_id)
        .map_err(|e| format!("OS Keychain entry init failed: {e}"))?;

    keyring_entry
        .set_password(&private_key_pem)
        .map_err(|e| format!("Failed to write private key to OS Keychain: {e}"))?;

    // 3. Save non-sensitive profile metadata to profiles.json
    let profile = ServerProfile {
        id: Uuid::new_v4().to_string(),
        label,
        host,
        port,
        username,
        key_id,
        public_key: public_key_openssh,
    };

    let mut profiles = list_profiles(app.clone())?;
    profiles.push(profile.clone());

    let path = profiles_file_path(&app)?;
    let serialized = serde_json::to_string_pretty(&profiles)
        .map_err(|e| format!("Failed to serialize profiles: {e}"))?;

    fs::write(&path, serialized)
        .map_err(|e| format!("Failed to save profiles.json: {e}"))?;

    Ok(profile)
}

/// Deletes a server profile and purges its private key from the OS Keychain
#[tauri::command]
pub fn delete_profile(app: AppHandle, id: String) -> Result<(), String> {
    let mut profiles = list_profiles(app.clone())?;

    if let Some(target) = profiles.iter().find(|p| p.id == id) {
        if let Ok(entry) = Entry::new(KEYCHAIN_SERVICE, &target.key_id) {
            let _ = entry.delete_credential();
        }
    }

    profiles.retain(|p| p.id != id);

    let path = profiles_file_path(&app)?;
    let serialized = serde_json::to_string_pretty(&profiles)
        .map_err(|e| format!("Failed to serialize profiles: {e}"))?;

    fs::write(&path, serialized)
        .map_err(|e| format!("Failed to update profiles.json: {e}"))?;

    Ok(())
}

/// Internal helper (not exposed to frontend!) for russh to fetch the private key in memory
pub fn load_private_key_from_vault(key_id: &str) -> Result<String, String> {
    let entry = Entry::new(KEYCHAIN_SERVICE, key_id)
        .map_err(|e| format!("Keychain lookup failed: {e}"))?;

    entry
        .get_password()
        .map_err(|e| format!("Private key not found in OS Keychain: {e}"))
}

const AI_KEY_SERVICE: &str = "server-command-center-ai-keys";

#[tauri::command]
pub fn save_ai_api_key(provider: String, api_key: String) -> Result<(), String> {
    let clean_prov = provider.trim().to_lowercase();
    if !matches!(clean_prov.as_str(), "openai" | "anthropic" | "gemini") {
        return Err("Provider must be openai, anthropic, or gemini.".into());
    }
    let trimmed_key = api_key.trim();
    if trimmed_key.is_empty() {
        return Err("API key cannot be empty.".into());
    }
    let entry = keyring::Entry::new(AI_KEY_SERVICE, &clean_prov)
        .map_err(|e| format!("Keyring init error: {e}"))?;
    entry
        .set_password(trimmed_key)
        .map_err(|e| format!("Failed to store AI key in OS Keychain: {e}"))
}

#[tauri::command]
pub fn get_ai_api_key(provider: String) -> Result<Option<String>, String> {
    let clean_prov = provider.trim().to_lowercase();
    if !matches!(clean_prov.as_str(), "openai" | "anthropic" | "gemini") {
        return Ok(None);
    }
    let entry = keyring::Entry::new(AI_KEY_SERVICE, &clean_prov)
        .map_err(|e| format!("Keyring init error: {e}"))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read AI key from OS Keychain: {e}")),
    }
}

#[tauri::command]
pub fn delete_ai_api_key(provider: String) -> Result<(), String> {
    let clean_prov = provider.trim().to_lowercase();
    let entry = keyring::Entry::new(AI_KEY_SERVICE, &clean_prov)
        .map_err(|e| format!("Keyring init error: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete AI key from OS Keychain: {e}")),
    }
}
