use serde_json::Value;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

fn resolve_engine_dir() -> Result<PathBuf, String> {
    let mut candidate_engine_dirs: Vec<PathBuf> = Vec::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidate_engine_dirs.push(exe_dir.join("_up_").join("engine"));
            candidate_engine_dirs.push(exe_dir.join("engine"));

            if let Some(usr_dir) = exe_dir.parent() {
                let lib_dir = usr_dir.join("lib");
                if let Ok(entries) = std::fs::read_dir(&lib_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        candidate_engine_dirs.push(p.join("_up_").join("engine"));
                        candidate_engine_dirs.push(p.join("engine"));
                    }
                }
                candidate_engine_dirs.push(usr_dir.join("Resources").join("_up_").join("engine"));
                candidate_engine_dirs.push(usr_dir.join("Resources").join("engine"));
            }
        }
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(project_root) = manifest_dir.parent() {
        candidate_engine_dirs.push(project_root.join("engine"));
    }

    candidate_engine_dirs
        .into_iter()
        .find(|d| d.join("ai_tools_manifest.json").exists() || d.join("cli.py").exists())
        .ok_or_else(|| "Could not locate bundled engine resources directory".to_string())
}

fn resolve_engine_command() -> Result<(PathBuf, Vec<String>), String> {
    let engine_dir = resolve_engine_dir()?;
    let engine_dir_str = engine_dir.to_string_lossy().to_string();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let sidecar_name = if cfg!(target_os = "windows") {
                "scc-engine.exe"
            } else {
                "scc-engine"
            };
            let sidecar_path = exe_dir.join(sidecar_name);
            if sidecar_path.exists() {
                return Ok((
                    sidecar_path,
                    vec!["--engine-dir".to_string(), engine_dir_str],
                ));
            }
        }
    }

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

    Ok((
        python_bin,
        vec![
            cli_script.to_string_lossy().to_string(),
            "--engine-dir".to_string(),
            engine_dir_str,
        ],
    ))
}

#[tauri::command]
pub async fn run_engine_action(payload: Value) -> Result<Value, String> {
    let (bin, args) = resolve_engine_command()?;

    let mut child = Command::new(&bin)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn engine ({}): {}", bin.display(), e))?;

    if let Some(mut stdin) = child.stdin.take() {
        let json_bytes = serde_json::to_vec(&payload)
            .map_err(|e| format!("Failed to serialize payload: {}", e))?;
        stdin
            .write_all(&json_bytes)
            .map_err(|e| format!("Failed to write to engine stdin: {}", e))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting on engine: {}", e))?;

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
