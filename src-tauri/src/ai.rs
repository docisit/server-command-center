use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaStatus {
    pub reachable: bool,
    pub endpoint: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatRequest {
    pub provider: String, // "ollama" | "openai" | "anthropic" | "gemini"
    pub model: String,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub user_prompt: String,
    pub server_context: Option<String>,
    /// Two-stage sequential "double-chain" pipeline (Ollama only): Stage 1 triage model
    /// extracts a Triage Digest, VRAM is cleared, Stage 2 primary model plans on the digest.
    #[serde(alias = "doubleChain")]
    pub double_chain: Option<bool>,
    /// Stage 1 triage model for double-chain mode (default: qwen2.5:3b).
    #[serde(alias = "triageModel")]
    pub triage_model: Option<String>,
    /// Server host id for scoping active environment facts (SQLite `facts.host_id`).
    /// None = global facts only.
    #[serde(alias = "hostId")]
    pub host_id: Option<i64>,
    /// Optional copilot session id, used for scoping observation memory.
    #[serde(alias = "sessionId")]
    pub session_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatResponse {
    pub provider: String,
    pub model: String,
    pub reply: String,
}

const BASE_SYSTEM_PROMPT: &str = "You are the embedded AI Co-Pilot inside Server Command Center, a local-first Linux server administration desktop app. Be concise, practical, and security-conscious. Explain Linux, Nginx, SSL, firewall, database, and listening-socket details in plain language for novice users while providing exact, safe CLI commands or config snippets for experienced admins. Never suggest destructive commands without warning. When an attacker or client IP must be referenced, only ever use the exact IPv4/IPv6 address observed verbatim in the provided logs or user prompt (placeholder convention: <ATTACKER_IP_FROM_LOG>); never invent or reuse example IPs. Note: Recent sudo entries for user sysadmin running nginx -T, openssl x509, ufw, fail2ban-client, or ss are normal read-only telemetry probes from Server Command Center itself—do not flag them as attacks unless they originate from an unknown user or IP.";

/// Embedded copy of engine/ai_tools_manifest.json so packaged builds always carry the tool schemas.
const EMBEDDED_TOOLS_MANIFEST: &str = include_str!("../../engine/ai_tools_manifest.json");

/// Loads the Python engine tool manifest: prefers the live repo file (so manifest edits apply
/// without recompiling in dev) and falls back to the embedded copy for packaged builds.
fn load_tools_manifest() -> String {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir.parent() {
        let live_path = root.join("engine").join("ai_tools_manifest.json");
        if let Ok(contents) = std::fs::read_to_string(&live_path) {
            if !contents.trim().is_empty() {
                return contents;
            }
        }
    }
    EMBEDDED_TOOLS_MANIFEST.to_string()
}

/// Builds the system prompt injected into every provider: base persona + compact engine tool
/// manifest + strict emission rules for [SCC_ENGINE_ACTION] JSON payloads.
const ENGINE_ACTION_PROTOCOL: &str = "ENGINE ACTION PROTOCOL (PLAN-DIFF-APPROVE):\n\
- When the user asks for firewall rule changes, firewall installs, DNS/PTR or mail deliverability audits, SMTP smarthost relays, staging site clones, portable site pack backups, backup archive inspection, or WireGuard server/peer setup, choose exactly ONE tool from the manifest above and emit its JSON payload wrapped in [SCC_ENGINE_ACTION]...[/SCC_ENGINE_ACTION] tags.\n\
- Example: [SCC_ENGINE_ACTION]{\"action\":\"firewall.execution_plan\",\"backend\":\"ufw\",\"operation\":\"add\",\"rule\":{\"port\":443,\"protocol\":\"tcp\",\"action\":\"allow\"}}[/SCC_ENGINE_ACTION]\n\
- The payload MUST be a single valid JSON object using the exact action name and parameter names shown in the manifest. Never wrap it in markdown code fences.\n\
- Emit at most one [SCC_ENGINE_ACTION] block per requested operation, and never invent actions outside the manifest.\n\
- The desktop app renders every payload as an interactive Plan-Diff-Approve card and the human approves it before anything runs on the server. Never claim an action has already executed.\n\
- Keep SMTP passwords and VPN keys only inside the JSON payload, never in prose.\n\
- NEVER emit a ban_ip or ufw rule with an IP address unless that exact IPv4/IPv6 address appears verbatim in the provided logs or user prompt. Never invent or copy example IPs.";

fn allowed_tool_prefixes(user_prompt: &str) -> Option<&'static [&'static str]> {
    let q = user_prompt.to_lowercase();
    if q.contains("audit users") || q.contains("user") && q.contains("quota") || q.contains("sshd") || q.contains("fail2ban") {
        Some(&["firewall.", "security."])
    } else if q.contains("postfix") || q.contains("dovecot") || q.contains("smarthost") || q.contains("dkim") || q.contains("webmail") || q.contains("mail") {
        Some(&["diagnostics.", "firewall."])
    } else if q.contains("wireguard") || q.contains("vpn") || q.contains("ufw") || q.contains("firewall") {
        Some(&["network.", "firewall.", "security."])
    } else if q.contains("migrat") || q.contains("staging") || q.contains("backup") || q.contains("archive") {
        Some(&["migrator."])
    } else {
        None
    }
}

fn filter_manifest_for_prompt(raw_manifest: &str, user_prompt: &str) -> String {
    let Ok(mut val) = serde_json::from_str::<Value>(raw_manifest) else {
        return raw_manifest.to_string();
    };
    if let Some(prefixes) = allowed_tool_prefixes(user_prompt) {
        if let Some(tools) = val.get_mut("tools").and_then(|t| t.as_array_mut()) {
            tools.retain(|tool| {
                tool.get("action")
                    .and_then(|a| a.as_str())
                    .map(|name| prefixes.iter().any(|p| name.starts_with(p)))
                    .unwrap_or(false)
            });
        }
    }
    serde_json::to_string(&val).unwrap_or_else(|_| raw_manifest.to_string())
}

fn build_system_prompt(facts_json: &str, user_prompt: &str) -> String {
    let raw_manifest = load_tools_manifest();
    let compact_manifest = filter_manifest_for_prompt(&raw_manifest, user_prompt);

    format!(
        "{base}\n\n\
=== ACTIVE ENVIRONMENT FACTS (authoritative; never contradict these) ===\n{facts}\n\
=== END ACTIVE ENVIRONMENT FACTS ===\n\n\
=== ENGINE TOOL MANIFEST (Python engine actions, strict JSON) ===\n{manifest}\n\
=== END ENGINE TOOL MANIFEST ===\n\n\
{protocol}",
        base = BASE_SYSTEM_PROMPT,
        facts = facts_json,
        manifest = compact_manifest,
        protocol = ENGINE_ACTION_PROTOCOL,
    )
}

async fn fetch_active_facts(host_id: Option<i64>) -> String {
    let payload = json!({
        "action": "memory.active_facts",
        "host_id": host_id,
    });
    match crate::engine::run_engine_action(payload).await {
        Ok(data) => serde_json::to_string_pretty(&data["facts"]).unwrap_or_else(|_| "[]".into()),
        Err(_) => "[]".into(),
    }
}

/// Emits a progress line for the two-stage "double-chain" pipeline (step `ai-chain`),
/// surfaced in the UI status indicator and the page terminal.
fn emit_ai_chain(app: Option<&tauri::AppHandle>, line: impl Into<String>) {
    if let Some(handle) = app {
        crate::ssh::emit_log(handle, "ai-chain", line.into(), false);
    }
}

/// Calls our Python CPU RAG retriever (`rag.retrieve`) to fetch the top 2 matching
/// playbooks from `engine/app_knowledge_base.json` with zero GPU/VRAM overhead.
async fn fetch_rag_playbooks(
    app: Option<&tauri::AppHandle>,
    query: &str,
    triage_digest: &str,
) -> String {
    let payload = json!({
        "action": "rag.retrieve",
        "query": query,
        "triage_digest": triage_digest,
        "top_k": 2
    });

    match crate::engine::run_engine_action(payload).await {
        Ok(data) => {
            if let Some(matches) = data["matches"].as_array() {
                if matches.is_empty() {
                    return String::new();
                }
                let titles: Vec<&str> = matches
                    .iter()
                    .filter_map(|m| m["title"].as_str())
                    .collect();
                emit_ai_chain(
                    app,
                    format!("RAG retriever matched {} playbook(s): {}", matches.len(), titles.join(" | ")),
                );
                serde_json::to_string_pretty(&matches).unwrap_or_default()
            } else {
                String::new()
            }
        }
        Err(e) => {
            emit_ai_chain(app, format!("RAG retriever skipped: {e}"));
            String::new()
        }
    }
}

/// Deterministic log pre-scrubber output: stats + scrubbed text.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreprocessedLog {
    pub original_lines: usize,
    pub output_lines: usize,
    pub scrubbed: String,
}

fn ascii_digit_run(b: &[u8]) -> usize {
    b.iter().take_while(|c| c.is_ascii_digit()).count()
}

fn starts_with_month_abbrev(b: &[u8]) -> bool {
    b.len() >= 3
        && matches!(
            &b[..3],
            b"Jan"
                | b"Feb"
                | b"Mar"
                | b"Apr"
                | b"May"
                | b"Jun"
                | b"Jul"
                | b"Aug"
                | b"Sep"
                | b"Oct"
                | b"Nov"
                | b"Dec"
        )
}

/// Returns the byte index right after a leading ISO-8601 timestamp
/// (`YYYY-MM-DD[T ]HH:MM:SS[.fff][Z|±HH:MM|±HHMM]`), or None.
fn skip_iso_timestamp(b: &[u8]) -> Option<usize> {
    if b.len() < 19 {
        return None;
    }
    if ascii_digit_run(&b[0..4]) != 4 || b[4] != b'-' || ascii_digit_run(&b[5..7]) != 2 {
        return None;
    }
    if b[7] != b'-' || ascii_digit_run(&b[8..10]) != 2 || (b[10] != b'T' && b[10] != b' ') {
        return None;
    }
    if ascii_digit_run(&b[11..13]) != 2 || b[13] != b':' {
        return None;
    }
    if ascii_digit_run(&b[14..16]) != 2 || b[16] != b':' || ascii_digit_run(&b[17..19]) != 2 {
        return None;
    }
    let mut i = 19;
    if i < b.len() && b[i] == b'.' {
        let frac = ascii_digit_run(&b[i + 1..]);
        if frac > 0 {
            i += 1 + frac;
        }
    }
    if i < b.len() && (b[i] == b'Z' || b[i] == b'z') {
        i += 1;
    } else if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        let mut j = i + 1;
        if ascii_digit_run(&b[j.min(b.len())..]) >= 2 {
            j += 2;
            if j < b.len() && b[j] == b':' {
                j += 1;
            }
            if ascii_digit_run(&b[j.min(b.len())..]) >= 2 {
                i = j + 2;
            }
        }
    }
    Some(i)
}

/// Returns the byte index right after a leading BSD syslog timestamp
/// (`Dec 26 21:17:04` / `Dec  6 21:17:04`), or None.
fn skip_bsd_syslog_timestamp(b: &[u8]) -> Option<usize> {
    if b.len() < 15 || !starts_with_month_abbrev(b) || b[3] != b' ' {
        return None;
    }
    let mut i = 4;
    while i < b.len() && b[i] == b' ' {
        i += 1;
    }
    let day = ascii_digit_run(&b[i..]);
    if day == 0 || day > 2 {
        return None;
    }
    i += day;
    if i >= b.len() || b[i] != b' ' {
        return None;
    }
    while i < b.len() && b[i] == b' ' {
        i += 1;
    }
    if i + 8 > b.len() {
        return None;
    }
    if ascii_digit_run(&b[i..i + 2]) != 2 || b[i + 2] != b':' {
        return None;
    }
    if ascii_digit_run(&b[i + 3..i + 5]) != 2 || b[i + 5] != b':' {
        return None;
    }
    if ascii_digit_run(&b[i + 6..i + 8]) != 2 {
        return None;
    }
    Some(i + 8)
}

/// Parses a leading `daemon[123]:` / `daemon:` prefix.
/// Returns `(daemon_name_without_pid, rest_after_colon_trimmed)`.
fn split_daemon_prefix(s: &str) -> Option<(String, &str)> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len()
        && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'_' | b'-' | b'.' | b'/'))
    {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let name = s[..i].to_string();
    let mut j = i;
    if j < b.len() && b[j] == b'[' {
        if let Some(close_rel) = s[j..].find(']') {
            let inside = &s[j + 1..j + close_rel];
            if !inside.is_empty() && inside.bytes().all(|c| c.is_ascii_digit()) {
                j += close_rel + 1;
            }
        }
    }
    if j < b.len() && b[j] == b':' {
        return Some((name, s[j + 1..].trim_start()));
    }
    None
}

/// Strips a leading kernel/dmesg uptime bracket like `[ 1234.567890]` after a daemon prefix.
fn strip_uptime_bracket(s: &str) -> &str {
    let t = s.trim_start();
    if let Some(rest) = t.strip_prefix('[') {
        if let Some(close) = rest.find(']') {
            let inner = rest[..close].trim();
            if !inner.is_empty()
                && inner.contains('.')
                && inner.chars().all(|c| c.is_ascii_digit() || c == '.')
            {
                return rest[close + 1..].trim_start();
            }
        }
    }
    t
}

/// Normalizes one log line: strips leading syslog/ISO timestamps, hostnames and daemon
/// `[pid]` brackets (e.g. `Dec 26 21:17:04 web01 sshd[12345]: msg` -> `sshd: msg`).
/// Non-log lines (no timestamp, no `daemon[pid]:`) are returned trimmed but otherwise intact.
fn normalize_log_line(raw: &str) -> String {
    let line = raw.trim();
    if line.is_empty() {
        return String::new();
    }
    let b = line.as_bytes();

    // 1. Strip a leading timestamp (ISO-8601 or BSD syslog).
    let (after_ts, had_ts) = if let Some(i) = skip_iso_timestamp(b) {
        (line[i..].trim_start(), true)
    } else if let Some(i) = skip_bsd_syslog_timestamp(b) {
        (line[i..].trim_start(), true)
    } else {
        (line, false)
    };

    if had_ts {
        // "host daemon[pid]: msg" -> "daemon: msg"
        if let Some((_host, remainder)) = after_ts.split_once(char::is_whitespace) {
            let rem = remainder.trim_start();
            if let Some((daemon, rest)) = split_daemon_prefix(rem) {
                let rest = strip_uptime_bracket(rest);
                return format!("{daemon}: {rest}");
            }
        }
        // "daemon[pid]: msg" directly after the timestamp
        if let Some((daemon, rest)) = split_daemon_prefix(after_ts) {
            let rest = strip_uptime_bracket(rest);
            return format!("{daemon}: {rest}");
        }
        return after_ts.to_string();
    }

    // No timestamp: only collapse an explicit `daemon[pid]:` (pid bracket required) so
    // ordinary context lines like "Active Server: foo" are never altered.
    if let Some((daemon, rest)) = split_daemon_prefix(after_ts) {
        let prefix_len = after_ts.len().saturating_sub(rest.len());
        if after_ts.get(..prefix_len).unwrap_or("").contains('[') {
            let rest = strip_uptime_bracket(rest);
            return format!("{daemon}: {rest}");
        }
    }
    // "host daemon[pid]: msg" without a timestamp (same pid-bracket requirement).
    if let Some((_host, remainder)) = after_ts.split_once(char::is_whitespace) {
        let rem = remainder.trim_start();
        if let Some((daemon, rest)) = split_daemon_prefix(rem) {
            let prefix_len = rem.len().saturating_sub(rest.len());
            if rem.get(..prefix_len).unwrap_or("").contains('[') {
                let rest = strip_uptime_bracket(rest);
                return format!("{daemon}: {rest}");
            }
        }
    }
    after_ts.to_string()
}

/// Deterministic log pre-scrubber run before any log context is sent to an AI model.
/// - strips syslog/ISO timestamps, hostnames and daemon `[pid]` brackets
/// - collapses identical normalized lines into `[xN] line` (e.g.
///   `[x42] kernel: [UFW BLOCK] IN=eth0 SRC=203.0.113.9 DPT=25`)
/// - preserves every unique IP, port and error string (only timestamps/host/PID are dropped)
pub fn preprocess_log_context(raw: &str) -> PreprocessedLog {
    use std::collections::HashMap;

    const MAX_UNIQUE_LINES: usize = 400;

    let mut original_lines = 0usize;
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, usize> = HashMap::new();

    for line in raw.lines() {
        if line.trim().is_empty() {
            continue;
        }
        original_lines += 1;
        let norm = normalize_log_line(line);
        if norm.is_empty() {
            continue;
        }
        if let Some(count) = counts.get_mut(&norm) {
            *count += 1;
        } else {
            order.push(norm.clone());
            counts.insert(norm, 1);
        }
    }

    let mut out: Vec<String> = Vec::new();
    let mut omitted = 0usize;
    for (idx, norm) in order.iter().enumerate() {
        if idx >= MAX_UNIQUE_LINES {
            omitted += 1;
            continue;
        }
        let count = counts.get(norm).copied().unwrap_or(1);
        if count > 1 {
            out.push(format!("[x{}] {}", count, norm));
        } else {
            out.push(norm.clone());
        }
    }
    if omitted > 0 {
        out.push(format!(
            "... [{} more unique lines omitted by pre-scrubber]",
            omitted
        ));
    }

    PreprocessedLog {
        original_lines,
        output_lines: out.len(),
        scrubbed: out.join("\n"),
    }
}

const DEFAULT_TRIAGE_MODEL: &str = "qwen2.5:3b";

const STAGE1_TRIAGE_SYSTEM_PROMPT: &str = "You are Stage 1 (Log Stripper & Fact Extractor) of a two-stage offline sysadmin pipeline. Read the pre-scrubbed log context and the user question, then output ONLY a tight factual Triage Digest in this exact shape:\nVERBATIM_IPS: <comma-separated IPv4/IPv6 addresses copied character-for-character from the logs, or NONE>\nPORTS: <exact port numbers seen in the logs, or NONE>\nSERVICES: <affected daemons/services such as postfix, dovecot, nginx, ufw, fail2ban, or NONE>\nERRORS: <exact error strings quoted from the logs, or NONE>\nKEY_FACTS: <up to 5 short factual bullets>\nRules: never invent facts; never invent, guess, or reuse example/placeholder IPs (RFC 5737 ranges 203.0.113.*, 198.51.100.*, 192.0.2.* are forbidden unless they literally appear in the logs); never output <ATTACKER_IP_FROM_LOG>; no shell commands; no JSON action blocks; no recommendations; plain text only.";

/// Sends a non-streaming chat request to local Ollama. `keep_alive` maps to Ollama's
/// `keep_alive` field (0 = unload the model from GPU VRAM immediately after replying).
async fn call_ollama_chat(
    client: &Client,
    base: &str,
    model: &str,
    messages: &[(&str, &str)],
    keep_alive: Option<i64>,
) -> Result<String, String> {
    let url = format!("{}/api/chat", base.trim_end_matches('/'));
    let msgs: Vec<Value> = messages
        .iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();
    let mut payload = json!({
        "model": model,
        "stream": false,
        "messages": msgs
    });
    if let Some(ka) = keep_alive {
        payload["keep_alive"] = json!(ka);
    }

    let mut attempt = 0;
    let res = loop {
        attempt += 1;
        match client
            .post(&url)
            .timeout(std::time::Duration::from_secs(180))
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) => break resp,
            Err(_e) if attempt < 2 => {
                tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
                continue;
            }
            Err(e) => return Err(format!("Could not reach Ollama at {base}: {e}")),
        }
    };

    if !res.status().is_success() {
        let status = res.status();
        let txt = res.text().await.unwrap_or_default();
        return Err(format!("Ollama error ({status}): {txt}"));
    }

    let data: Value = res
        .json()
        .await
        .map_err(|e| format!("Failed to parse Ollama response: {e}"))?;

    Ok(data["message"]["content"]
        .as_str()
        .unwrap_or("No response returned from Ollama.")
        .to_string())
}

/// VRAM clear gate: polls Ollama's `GET /api/ps` (up to 5 s) until `triage_model` is no
/// longer loaded. Returns `true` when unloaded, `false` when the poll times out or the
/// endpoint is unavailable (caller then waits an 800 ms fallback before Stage 2).
async fn wait_for_ollama_unload(client: &Client, base: &str, triage_model: &str) -> bool {
    let url = format!("{}/api/ps", base.trim_end_matches('/'));
    let target = triage_model.trim().to_lowercase();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);

    loop {
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let body: Value = resp.json().await.unwrap_or(json!({}));
                let still_loaded = body["models"]
                    .as_array()
                    .map(|arr| {
                        arr.iter().any(|m| {
                            let name = m["name"]
                                .as_str()
                                .or_else(|| m["model"].as_str())
                                .unwrap_or("")
                                .to_lowercase();
                            !name.is_empty()
                                && (name == target
                                    || name == format!("{target}:latest")
                                    || name.starts_with(&format!("{target}:"))
                                    || target.starts_with(&format!("{name}:"))
                                    || name.ends_with(&format!("/{target}")))
                        })
                    })
                    .unwrap_or(false);
                if !still_loaded {
                    return true;
                }
            }
            _ => {
                // /api/ps unreachable or errored — let the caller take the 800 ms fallback.
                return false;
            }
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
}

/// Sequential two-stage "double-chain" pipeline for local Ollama on 6 GB VRAM GPUs:
///   Stage 1 — small triage model reads only the pre-scrubbed logs and emits a factual
///             Triage Digest, with `keep_alive: 0` so Ollama evicts it from VRAM immediately.
///   Gate    — emit progress on `ai-chain`, poll `ollama ps` (/api/ps) up to 5 s for the
///             unload, with an 800 ms fallback if the poll times out or is unavailable.
///   Stage 2 — the primary heavyweight model receives ONLY the Triage Digest + user question
///             (never the raw logs) with the full tool manifest system prompt.
async fn dispatch_stage2_provider(
    client: &Client,
    req: &AiChatRequest,
    system_prompt: &str,
    user_message: &str,
) -> Result<AiChatResponse, String> {
    match req.provider.as_str() {
        "ollama" => {
            let base = req
                .endpoint
                .clone()
                .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
                .trim_end_matches('/')
                .to_string();
            let model = if req.model.trim().is_empty() {
                "gemma2:9b".to_string()
            } else {
                req.model.trim().to_string()
            };

            let reply = call_ollama_chat(
                client,
                &base,
                &model,
                &[
                    ("system", system_prompt),
                    ("user", user_message),
                ],
                None,
            )
            .await?;

            Ok(AiChatResponse {
                provider: "ollama".into(),
                model,
                reply,
            })
        }

        "openai" => {
            let api_key = req
                .api_key
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "OpenAI API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "gpt-4o-mini".to_string()
            } else {
                req.model.trim().to_string()
            };

            let payload = json!({
                "model": model,
                "max_tokens": 1500,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_message }
                ]
            });
            let res = client
                .post("https://openai.com")
                .bearer_auth(api_key.trim())
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("OpenAI request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("OpenAI API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse OpenAI response: {e}"))?;

            let reply = data["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("No reply from OpenAI.")
                .to_string();

            Ok(AiChatResponse {
                provider: "openai".into(),
                model,
                reply,
            })
        }

        "anthropic" => {
            let api_key = req
                .api_key
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "Anthropic API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "claude-sonnet-4-20250514".to_string()
            } else {
                req.model.trim().to_string()
            };

            let payload = json!({
                "model": model,
                "max_tokens": 1500,
                "system": system_prompt,
                "messages": [
                    { "role": "user", "content": user_message }
                ]
            });

            let res = client
                .post("https://anthropic.com")
                .header("x-api-key", api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Anthropic request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("Anthropic API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse Anthropic response: {e}"))?;

            let reply = data["content"][0]["text"]
                .as_str()
                .unwrap_or("No reply from Anthropic.")
                .to_string();

            Ok(AiChatResponse {
                provider: "anthropic".into(),
                model,
                reply,
            })
        }

        "gemini" => {
            let api_key = req
                .api_key
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "Gemini API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "gemini-2.5-flash".to_string()
            } else {
                req.model.trim().to_string()
            };

            let url = format!(
                "https://googleapis.com{}:generateContent?key={}",
                model,
                api_key.trim()
            );

            let payload = json!({
                "system_instruction": {
                    "parts": [{ "text": system_prompt }]
                },
                "contents": [
                    {
                        "parts": [{ "text": user_message }]
                    }
                ]
            });

            let res = client
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Gemini request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("Gemini API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse Gemini response: {e}"))?;

            let reply = data["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("No reply from Gemini.")
                .to_string();

            Ok(AiChatResponse {
                provider: "gemini".into(),
                model,
                reply,
            })
        }

        _ => Err("Unsupported AI provider. Use ollama, openai, anthropic, or gemini.".into()),
    }
}

async fn run_double_chain(
    app: Option<&tauri::AppHandle>,
    client: &Client,
    req: &AiChatRequest,
    system_prompt: &str,
    scrubbed_context: Option<&str>,
) -> Result<AiChatResponse, String> {
    let base = req
        .endpoint
        .clone()
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
        .trim_end_matches('/')
        .to_string();
    let is_hybrid_cloud = req.provider != "ollama";
    let primary_model = if req.model.trim().is_empty() {
        "gemma2:9b".to_string()
    } else {
        req.model.trim().to_string()
    };
    let triage_model = req
        .triage_model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or(DEFAULT_TRIAGE_MODEL)
        .to_string();

    emit_ai_chain(
        app,
        format!(
            "Stage 1/3 — local triage model {} compressing pre-scrubbed logs into a Triage Digest...",
            triage_model
        ),
    );

    let stage1_user = format!(
        "Pre-scrubbed server logs/context:\n{}\n\nUser question:\n{}",
        scrubbed_context.unwrap_or("(no server log context attached)"),
        req.user_prompt.trim()
    );

    let stage1_res = call_ollama_chat(
        client,
        &base,
        &triage_model,
        &[
            ("system", STAGE1_TRIAGE_SYSTEM_PROMPT),
            ("user", stage1_user.as_str()),
        ],
        Some(0),
    )
    .await;

    let (digest, stage1_succeeded) = match stage1_res {
        Ok(raw) if !raw.trim().is_empty() => {
            let trimmed = raw.trim().to_string();
            emit_ai_chain(
                app,
                format!(
                    "Stage 1 complete — Triage Digest ready ({} chars); raw logs withheld from Stage 2.",
                    trimmed.len()
                ),
            );
            (trimmed, true)
        }
        Ok(_) | Err(_) if is_hybrid_cloud => {
            emit_ai_chain(
                app,
                "Stage 1 fallback — local Ollama unreachable; passing pre-scrubbed context directly to cloud Stage 2.",
            );
            (
                scrubbed_context
                    .unwrap_or("(no server log context attached)")
                    .to_string(),
                false,
            )
        }
        Err(e) => return Err(format!("Stage 1 triage model {triage_model} failed: {e}")),
        Ok(_) => return Err("Stage 1 triage model returned an empty Triage Digest.".into()),
    };

    if stage1_succeeded && !is_hybrid_cloud {
        emit_ai_chain(
            app,
            format!("VRAM clear gate — waiting for {triage_model} to unload from GPU..."),
        );
        if wait_for_ollama_unload(client, &base, &triage_model).await {
            emit_ai_chain(
                app,
                "VRAM clear gate passed — Stage 1 unloaded, GPU VRAM is free for Stage 2.",
            );
        } else {
            emit_ai_chain(
                app,
                "VRAM clear gate — Stage 1 still listed in ollama ps (or poll unavailable); waiting 800ms fallback before Stage 2.",
            );
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        }
    } else if stage1_succeeded && is_hybrid_cloud {
        emit_ai_chain(
            app,
            "Hybrid token-saver gate — skipping local VRAM wait; sending compact Triage Digest to cloud Stage 2.",
        );
    }

    emit_ai_chain(
        app,
        format!(
            "Stage 2/3 — {} ({}) reasoning on the Triage Digest with the full tool manifest...",
            req.provider.to_uppercase(),
            primary_model
        ),
    );

    let is_config_audit = req.user_prompt.contains("ecosystem.config.js")
        || req.user_prompt.contains("Audit this PM2")
        || req.user_prompt.contains("=== KNOWLEDGE FOR THIS FILE")
        || req.user_prompt.contains("Review scheduled backups")
        || scrubbed_context
            .map(|c| c.contains("\"discoveredDomains\"") || c.contains("\"report\""))
            .unwrap_or(false);
    let raw_ctx_section = if is_config_audit {
        scrubbed_context
            .map(|c| format!("\n\n=== ATTACHED CONFIG / CONTEXT ===\n{}\n=== END ATTACHED CONFIG ===", c))
            .unwrap_or_default()
    } else {
        String::new()
    };
    let skip_rag = req.user_prompt.contains("=== KNOWLEDGE FOR THIS FILE");
    let rag_context = if skip_rag {
        emit_ai_chain(
            app,
            "Skipping RAG — file audit prompt already carries the config knowledge.",
        );
        String::new()
    } else {
        fetch_rag_playbooks(app, req.user_prompt.trim(), &digest).await
    };
    let rag_section = if rag_context.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n=== RELEVANT SCC APP PLAYBOOKS (RAG) ===\n{}\n=== END PLAYBOOKS ===",
            rag_context
        )
    };

    let stage2_user = format!(
        "=== STAGE 1 TRIAGE DIGEST (from deterministic pre-scrubbed logs) ===\n{}\n=== END TRIAGE DIGEST ==={}{}\n\nUser Question:\n{}\n\n\
        Ground every IP, port, and error you mention in the Triage Digest above. \
        Use the Relevant SCC App Playbooks when guiding the user through UI tabs or CLI steps. \
        If a playbook lists `do_not_flag` items, treat those as hard exclusions — do not report them as findings and do not recommend fixes for them. \
        If a playbook lists `uses_tools`, prefer those engine actions over inventing raw shell commands. \
        Only emit an [SCC_ENGINE_ACTION] block when an actual repair or configuration change is warranted or requested, and ONLY use exact action names from the tool manifest (never invent action names like 'review' or 'audit').",
        digest,
        raw_ctx_section,
        rag_section,
        req.user_prompt.trim()
    );

    let resp = dispatch_stage2_provider(client, req, system_prompt, stage2_user.as_str()).await?;
    emit_ai_chain(app, "Stage 3/3 — double-chain pipeline complete.");
    Ok(resp)
}

/// Checks local Ollama availability and returns installed model tags.
pub async fn check_local_ollama(endpoint: Option<String>) -> OllamaStatus {
    let base = endpoint
        .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
        .trim_end_matches('/')
        .to_string();

    let url = format!("{}/api/tags", base);
    let client = match Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            return OllamaStatus {
                reachable: false,
                endpoint: base,
                models: vec![],
            }
        }
    };

    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let body: Value = resp.json().await.unwrap_or(json!({}));
            let models: Vec<String> = body["models"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();

            OllamaStatus {
                reachable: true,
                endpoint: base,
                models,
            }
        }
        _ => OllamaStatus {
            reachable: false,
            endpoint: base,
            models: vec![],
        },
    }
}

/// Routes a prompt to local Ollama or an external AI API (OpenAI, Anthropic, Gemini).
pub async fn run_ai_prompt(
    app: Option<&tauri::AppHandle>,
    req: AiChatRequest,
) -> Result<AiChatResponse, String> {
    let client = Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let facts_json = fetch_active_facts(req.host_id).await;
    let system_prompt = build_system_prompt(&facts_json, &req.user_prompt);

    // Deterministic log pre-scrubber: strips timestamps/hostnames/daemon PIDs and collapses
    // identical normalized lines into `[xN] ...` before any log context reaches a model.
    let scrubbed_context: Option<String> = req
        .server_context
        .as_deref()
        .map(str::trim)
        .filter(|ctx| !ctx.is_empty())
        .map(|ctx| {
            let pre = preprocess_log_context(ctx);
            if pre.original_lines > pre.output_lines && pre.original_lines > 0 {
                let saved =
                    100usize.saturating_sub(pre.output_lines * 100 / pre.original_lines.max(1));
                emit_ai_chain(
                    app,
                    format!(
                        "Log pre-scrubber: {} lines -> {} lines ({}% smaller) before model call.",
                        pre.original_lines, pre.output_lines, saved
                    ),
                );
            }
            pre.scrubbed
        });

    let full_user_message = match &scrubbed_context {
        Some(ctx) if !ctx.trim().is_empty() => format!(
            "=== LIVE SERVER CONTEXT (pre-scrubbed) ===\n{}\n===========================\n\nUser Question:\n{}",
            ctx.trim(),
            req.user_prompt.trim()
        ),
        _ => req.user_prompt.trim().to_string(),
    };

    // Sequential two-stage "double-chain" pipeline (local Ollama Stage 1 -> local Ollama or Cloud API Stage 2).
    if req.double_chain.unwrap_or(false) {
        return run_double_chain(
            app,
            &client,
            &req,
            &system_prompt,
            scrubbed_context.as_deref(),
        )
        .await;
    }

    match req.provider.as_str() {
        "ollama" => {
            let base = req
                .endpoint
                .clone()
                .unwrap_or_else(|| "http://127.0.0.1:11434".to_string())
                .trim_end_matches('/')
                .to_string();
            let model = if req.model.trim().is_empty() {
                "gemma2:9b".to_string()
            } else {
                req.model.trim().to_string()
            };

            let reply = call_ollama_chat(
                &client,
                &base,
                &model,
                &[
                    ("system", system_prompt.as_str()),
                    ("user", full_user_message.as_str()),
                ],
                None,
            )
            .await?;

            Ok(AiChatResponse {
                provider: "ollama".into(),
                model,
                reply,
            })
        }

        "openai" => {
            let api_key = req
                .api_key
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "OpenAI API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "gpt-4o-mini".to_string()
            } else {
                req.model.trim().to_string()
            };

            let payload = json!({
                "model": model,
                "max_tokens": 1500,
                "messages": [
                    { "role": "system", "content": system_prompt.as_str() },
                    { "role": "user", "content": full_user_message }
                ]
            });
            let res = client
                .post("https://api.openai.com/v1/chat/completions")
                .bearer_auth(api_key.trim())
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("OpenAI request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("OpenAI API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse OpenAI response: {e}"))?;

            let reply = data["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("No reply from OpenAI.")
                .to_string();

            Ok(AiChatResponse {
                provider: "openai".into(),
                model,
                reply,
            })
        }

        "anthropic" => {
            let api_key = req
                .api_key
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "Anthropic API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "claude-sonnet-4-20250514".to_string()
            } else {
                req.model.trim().to_string()
            };

            let payload = json!({
                "model": model,
                "max_tokens": 1500,
                "system": system_prompt.as_str(),
                "messages": [
                    { "role": "user", "content": full_user_message }
                ]
            });

            let res = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Anthropic request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("Anthropic API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse Anthropic response: {e}"))?;

            let reply = data["content"][0]["text"]
                .as_str()
                .unwrap_or("No reply from Anthropic.")
                .to_string();

            Ok(AiChatResponse {
                provider: "anthropic".into(),
                model,
                reply,
            })
        }

        "gemini" => {
            let api_key = req
                .api_key
                .filter(|k| !k.trim().is_empty())
                .ok_or_else(|| "Gemini API key is required.".to_string())?;
            let model = if req.model.trim().is_empty() {
                "gemini-2.5-flash".to_string()
            } else {
                req.model.trim().to_string()
            };

            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
                model,
                api_key.trim()
            );

            let payload = json!({
                "system_instruction": {
                    "parts": [{ "text": system_prompt.as_str() }]
                },
                "contents": [
                    {
                        "parts": [{ "text": full_user_message }]
                    }
                ]
            });

            let res = client
                .post(&url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Gemini request failed: {e}"))?;

            if !res.status().is_success() {
                let status = res.status();
                let txt = res.text().await.unwrap_or_default();
                return Err(format!("Gemini API error ({status}): {txt}"));
            }

            let data: Value = res
                .json()
                .await
                .map_err(|e| format!("Failed to parse Gemini response: {e}"))?;

            let reply = data["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("No reply from Gemini.")
                .to_string();

            Ok(AiChatResponse {
                provider: "gemini".into(),
                model,
                reply,
            })
        }

        _ => Err("Unsupported AI provider. Use ollama, openai, anthropic, or gemini.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preprocess_strips_timestamps_hostnames_pids_and_collapses_repeats() {
        let raw = "\
Dec 26 21:17:04 web01 sshd[12345]: Failed password for root from 203.0.113.9 port 22 ssh2
Dec 26 21:17:05 web01 sshd[12346]: Failed password for root from 203.0.113.9 port 22 ssh2
2026-12-26T21:17:06Z web01 kernel: [ 1234.567890] [UFW BLOCK] IN=eth0 SRC=198.51.100.7 DST=10.0.0.1 PROTO=TCP DPT=25
2026-12-26T21:17:07.123+00:00 web01 kernel: [ 1234.999999] [UFW BLOCK] IN=eth0 SRC=198.51.100.7 DST=10.0.0.1 PROTO=TCP DPT=25
Dec  6 21:17:08 web01 dovecot[777]: auth failed, rip=192.0.2.55
Active Server: web01 (root@203.0.113.9:22)
";
        let out = preprocess_log_context(raw);
        assert_eq!(out.original_lines, 6);
        assert!(out
            .scrubbed
            .contains("[x2] sshd: Failed password for root from 203.0.113.9 port 22 ssh2"));
        assert!(out.scrubbed.contains(
            "[x2] kernel: [UFW BLOCK] IN=eth0 SRC=198.51.100.7 DST=10.0.0.1 PROTO=TCP DPT=25"
        ));
        assert!(out
            .scrubbed
            .contains("dovecot: auth failed, rip=192.0.2.55"));
        assert!(out
            .scrubbed
            .contains("Active Server: web01 (root@203.0.113.9:22)"));
        assert!(!out.scrubbed.contains("Dec 26"));
        assert!(!out.scrubbed.contains("[12345]"));
        assert!(!out.scrubbed.contains("1234.567890"));
        assert_eq!(out.output_lines, 4);
    }

    #[test]
    fn preprocess_keeps_unique_ips_ports_and_error_strings() {
        let raw = "Dec 26 21:17:04 web01 sshd[1]: Failed password from 203.0.113.9 port 22\nDec 26 21:17:05 web01 sshd[2]: Failed password from 203.0.113.10 port 2222\n";
        let out = preprocess_log_context(raw);
        assert_eq!(out.output_lines, 2);
        assert!(out.scrubbed.contains("203.0.113.9 port 22"));
        assert!(out.scrubbed.contains("203.0.113.10 port 2222"));
    }
}
