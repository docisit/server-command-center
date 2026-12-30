use serde_json::Value;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn resolve_engine_paths() -> Result<(PathBuf, PathBuf), String> {
    let mut candidate_engine_dirs: Vec<PathBuf> = Vec::new();

    // 1. Packaged production bundle paths relative to current_exe()
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            // Windows / flat bundle layout
            candidate_engine_dirs.push(exe_dir.join("_up_").join("engine"));
            candidate_engine_dirs.push(exe_dir.join("engine"));

            // Linux .deb & .AppImage (/usr/bin/<exe> -> /usr/lib/<productName>/_up_/engine)
            if let Some(usr_dir) = exe_dir.parent() {
                let lib_dir = usr_dir.join("lib");
                if let Ok(entries) = std::fs::read_dir(&lib_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        candidate_engine_dirs.push(p.join("_up_").join("engine"));
                        candidate_engine_dirs.push(p.join("engine"));
                    }
                }
                // macOS .app bundle (Contents/MacOS/<exe> -> Contents/Resources/_up_/engine)
                candidate_engine_dirs.push(usr_dir.join("Resources").join("_up_").join("engine"));
                candidate_engine_dirs.push(usr_dir.join("Resources").join("engine"));
            }
        }
    }

    // 2. Development mode fallback (CARGO_MANIFEST_DIR/../engine)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(project_root) = manifest_dir.parent() {
        candidate_engine_dirs.push(project_root.join("engine"));
    }

    let engine_dir = candidate_engine_dirs
        .into_iter()
        .find(|d| d.join("cli.py").exists())
        .ok_or_else(|| "Could not locate bundled Python engine/cli.py".to_string())?;

    let cli_script = engine_dir.join("cli.py");

    let venv_python = if cfg!(target_os = "windows") {
        engine_dir.join("venv").join("Scripts").join("python.exe")
    } else {
        engine_dir.join("venv").join("bin").join("python")
    };

    let python_bin = if venv_python.exists() {
        venv_python
    } else if cfg!(target_os = "windows") {
        PathBuf::from("python")
    } else {
        PathBuf::from("python3")
    };

    Ok((python_bin, cli_script))
}

#[tauri::command]
pub async fn run_engine_action(payload: Value) -> Result<Value, String> {
    let (python_bin, cli_script) = resolve_engine_paths()?;

    let mut child = Command::new(&python_bin)
        .arg(&cli_script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn Python engine: {}", e))?;

    if let Some(mut stdin) = child.stdin.take() {
        let json_bytes = serde_json::to_vec(&payload)
            .map_err(|e| format!("Failed to serialize payload: {}", e))?;
        stdin
            .write_all(&json_bytes)
            .map_err(|e| format!("Failed to write to Python stdin: {}", e))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting on Python engine: {}", e))?;

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    let stderr_str = String::from_utf8_lossy(&output.stderr);

    if !output.status.success() {
        return Err(format!("Engine error: {} {}", stdout_str, stderr_str));
    }

    let parsed: Value = serde_json::from_str(&stdout_str)
        .map_err(|e| format!("Invalid JSON from engine: {} | Raw: {}", e, stdout_str))?;

    if parsed.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(parsed["data"].clone())
    } else {
        Err(parsed["error"]
            .as_str()
            .unwrap_or("Unknown engine error")
            .to_string())
    }
}
