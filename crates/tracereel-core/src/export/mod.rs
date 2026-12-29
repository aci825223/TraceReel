use crate::causal::CausalGraph;
use crate::error::Result;
use crate::model::{EventKind, TraceSession};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RedactionOptions {
    pub redact_secrets: bool,
    pub mask_home_paths: bool,
}

impl Default for RedactionOptions {
    fn default() -> Self {
        Self {
            redact_secrets: true,
            mask_home_paths: true,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RedactionStats {
    pub secrets_redacted: usize,
    pub paths_masked: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportHtmlResult {
    pub output_path: String,
    pub bytes_written: usize,
    pub event_count: usize,
    pub redaction: RedactionStats,
}

/// Scrub secrets (API keys, GitHub/Google/OpenAI/Anthropic/AWS/Slack tokens, JWTs, Bearer headers,
/// password/token assignments) and local user home paths from a string deterministically in O(N).
pub fn redact_text(input: &str, opts: &RedactionOptions, stats: &mut RedactionStats) -> String {
    let mut out = input.to_string();

    if opts.mask_home_paths {
        out = mask_home_dir_paths(&out, &mut stats.paths_masked);
    }

    if opts.redact_secrets {
        out = redact_known_token_prefixes(&out, &mut stats.secrets_redacted);
        out = redact_key_value_secrets(&out, &mut stats.secrets_redacted);
    }

    out
}

fn mask_home_dir_paths(input: &str, counter: &mut usize) -> String {
    let mut result = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        // Match C:\Users\<user>\ or C:/Users/<user>/ (case-insensitive)
        let rem = &input[i..];
        let win_match = if rem.len() >= 9 && rem.as_bytes()[1] == b':' {
            let after_drive = &rem.as_bytes()[2..];
            if after_drive.len() >= 7
                && (after_drive[..7].eq_ignore_ascii_case(b"\\users\\")
                    || after_drive[..7].eq_ignore_ascii_case(b"/users/"))
            {
                Some(9usize)
            } else {
                None
            }
        } else {
            None
        };

        let unix_match = if win_match.is_none() {
            if rem.starts_with("/Users/") {
                Some(7usize)
            } else if rem.starts_with("/home/") {
                Some(6usize)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(prefix_len) = win_match.or(unix_match) {
            let after_prefix = &rem[prefix_len..];
            // Consume username segment up to next slash or whitespace/quote
            let user_len = after_prefix
                .find(|c: char| matches!(c, '\\' | '/' | ' ' | '"' | '\'' | '\n' | '\r' | ',' | ')' | ']'))
                .unwrap_or(after_prefix.len());
            if user_len > 0 {
                let sep = after_prefix.as_bytes().get(user_len).copied();
                result.push('~');
                if sep == Some(b'\\') || sep == Some(b'/') {
                    result.push('/');
                    i += prefix_len + user_len + 1;
                } else {
                    i += prefix_len + user_len;
                }
                *counter += 1;
                continue;
            }
        }

        let ch = rem.chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }

    result
}

const SECRET_PREFIXES: &[&str] = &[
    "sk-ant-",
    "sk-proj-",
    "sk-",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "github_pat_",
    "AIza",
    "AKIA",
    "xoxb-",
    "xoxp-",
    "eyJhbGci",
];

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/' | b'+' | b'=')
}

fn redact_known_token_prefixes(input: &str, counter: &mut usize) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < input.len() {
        let rem = &input[i..];

        // Bearer <token> (UTF-8 safe byte-slice check!)
        if rem
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer "))
        {
            let after = &rem[7..];
            let tok_len = after
                .bytes()
                .take_while(|b| is_token_char(*b))
                .count();
            if tok_len >= 12 {
                out.push_str("Bearer [REDACTED_TOKEN]");
                *counter += 1;
                i += 7 + tok_len;
                continue;
            }
        }

        let mut matched_prefix = false;
        for prefix in SECRET_PREFIXES {
            if rem.starts_with(prefix) {
                let tok_len = rem
                    .bytes()
                    .take_while(|b| is_token_char(*b))
                    .count();
                if tok_len >= prefix.len() + 10 {
                    out.push_str("[REDACTED_SECRET]");
                    *counter += 1;
                    i += tok_len;
                    matched_prefix = true;
                    break;
                }
            }
        }
        if matched_prefix {
            continue;
        }

        let ch = rem.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

const SECRET_KV_KEYS: &[&str] = &[
    "api_key",
    "apikey",
    "access_token",
    "refresh_token",
    "client_secret",
    "password",
    "secret_key",
    "private_key",
];

fn redact_key_value_secrets(input: &str, counter: &mut usize) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut i = 0;

    while i < input.len() {
        let rem_lower = &lower[i..];
        let mut matched = false;

        for key in SECRET_KV_KEYS {
            if rem_lower.starts_with(key) {
                let after_key_idx = i + key.len();
                let tail = &input[after_key_idx..];
                // Skip optional quote, spaces, '=' or ':', spaces, optional quote
                let mut offset = 0usize;
                let tail_bytes = tail.as_bytes();
                if offset < tail_bytes.len() && (tail_bytes[offset] == b'"' || tail_bytes[offset] == b'\'') {
                    offset += 1;
                }
                while offset < tail_bytes.len() && tail_bytes[offset] == b' ' {
                    offset += 1;
                }
                if offset < tail_bytes.len() && (tail_bytes[offset] == b'=' || tail_bytes[offset] == b':') {
                    offset += 1;
                    while offset < tail_bytes.len() && tail_bytes[offset] == b' ' {
                        offset += 1;
                    }
                    let quote = if offset < tail_bytes.len()
                        && (tail_bytes[offset] == b'"' || tail_bytes[offset] == b'\'')
                    {
                        let q = tail_bytes[offset];
                        offset += 1;
                        Some(q)
                    } else {
                        None
                    };

                    let val_start = after_key_idx + offset;
                    let val_rem = &input[val_start..];
                    let val_len = val_rem
                        .bytes()
                        .take_while(|&b| {
                            if let Some(q) = quote {
                                b != q && b != b'\n' && b != b'\r'
                            } else {
                                !matches!(b, b' ' | b'\n' | b'\r' | b',' | b';' | b'}' | b')' | b'"' | b'\'')
                            }
                        })
                        .count();

                    let val_str = &val_rem[..val_len];
                    if val_len >= 6 && !val_str.starts_with("[REDACTED") {
                        out.push_str(&input[i..val_start]);
                        out.push_str("[REDACTED_SECRET]");
                        *counter += 1;
                        i = val_start + val_len;
                        matched = true;
                        break;
                    }
                }
            }
        }

        if matched {
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

pub fn redact_session_and_graph(
    session: &TraceSession,
    graph: &CausalGraph,
    opts: &RedactionOptions,
) -> (TraceSession, CausalGraph, RedactionStats) {
    let mut stats = RedactionStats::default();
    let mut s = session.clone();
    let mut g = graph.clone();

    if let Some(title) = s.summary.title.as_mut() {
        *title = redact_text(title, opts, &mut stats);
    }
    if let Some(ws) = s.summary.workspace_root.as_mut() {
        *ws = redact_text(ws, opts, &mut stats);
    }
    s.summary.source_locator = redact_text(&s.summary.source_locator, opts, &mut stats);

    for p in &mut g.touched_files {
        *p = redact_text(p, opts, &mut stats);
    }

    for ev in &mut s.events {
        match &mut ev.kind {
            EventKind::SessionMeta { cwd, .. } => {
                if let Some(c) = cwd.as_mut() {
                    *c = redact_text(c, opts, &mut stats);
                }
            }
            EventKind::UserPrompt { text_preview }
            | EventKind::AssistantMessage { text_preview } => {
                *text_preview = redact_text(text_preview, opts, &mut stats);
            }
            EventKind::Reasoning { summary_preview, .. } => {
                *summary_preview = redact_text(summary_preview, opts, &mut stats);
            }
            EventKind::ToolCall {
                arguments_preview,
                target_paths,
                ..
            } => {
                *arguments_preview = redact_text(arguments_preview, opts, &mut stats);
                for p in target_paths.iter_mut() {
                    *p = redact_text(p, opts, &mut stats);
                }
            }
            EventKind::ToolResult { output_preview, .. } => {
                *output_preview = redact_text(output_preview, opts, &mut stats);
            }
            EventKind::CommandExecution {
                command,
                output_preview,
                ..
            } => {
                *command = redact_text(command, opts, &mut stats);
                *output_preview = redact_text(output_preview, opts, &mut stats);
            }
            EventKind::FileDelta {
                path, unified_diff, ..
            } => {
                *path = redact_text(path, opts, &mut stats);
                if let Some(diff) = unified_diff.as_mut() {
                    *diff = redact_text(diff, opts, &mut stats);
                }
            }
            EventKind::Checkpoint { files, .. } => {
                for f in files.iter_mut() {
                    *f = redact_text(f, opts, &mut stats);
                }
            }
            EventKind::Error { message, .. } => {
                *message = redact_text(message, opts, &mut stats);
            }
            EventKind::TokenUsage { .. } | EventKind::SubagentSpawn { .. } => {}
        }
    }

    (s, g, stats)
}

#[derive(Serialize)]
struct EmbeddedReplayPayload<'a> {
    exported_at_iso: String,
    redaction: &'a RedactionStats,
    session: &'a TraceSession,
    causal_graph: &'a CausalGraph,
}

/// Generate a completely self-contained, offline-capable, redacted interactive HTML replay report.
pub fn render_interactive_html(
    session: &TraceSession,
    graph: &CausalGraph,
    opts: &RedactionOptions,
) -> Result<(String, RedactionStats)> {
    let (redacted_session, redacted_graph, stats) = redact_session_and_graph(session, graph, opts);
    let payload = EmbeddedReplayPayload {
        exported_at_iso: chrono::Utc::now().to_rfc3339(),
        redaction: &stats,
        session: &redacted_session,
        causal_graph: &redacted_graph,
    };

    // Safely neutralize `</script>` and HTML comment markers inside embedded JSON
    let json_raw = serde_json::to_string(&payload)?
        .replace("</", "<\\/")
        .replace("<!--", "<\\!--");

    let page_title = redacted_session
        .summary
        .title
        .as_deref()
        .unwrap_or("TraceReel Session Replay")
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");

    let html = STANDALONE_HTML_TEMPLATE
        .replace("__TRACEREEL_TITLE__", &page_title)
        .replace("__TRACEREEL_DATA__", &json_raw);

    Ok((html, stats))
}

pub fn export_interactive_html_to_file(
    session: &TraceSession,
    graph: &CausalGraph,
    opts: &RedactionOptions,
    output_path: impl AsRef<Path>,
) -> Result<ExportHtmlResult> {
    let (html, redaction) = render_interactive_html(session, graph, opts)?;
    let path = output_path.as_ref();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, html.as_bytes())?;

    Ok(ExportHtmlResult {
        output_path: path.to_string_lossy().to_string(),
        bytes_written: html.len(),
        event_count: session.events.len(),
        redaction,
    })
}

const STANDALONE_HTML_TEMPLATE: &str = r##"<!doctype html>
<html lang="zh-CN" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>__TRACEREEL_TITLE__ — TraceReel Replay</title>
<style>
  :root {
    --bg: #ffffff; --bg-panel: #f7f8fa; --bg-elev: #eef0f4; --border: #e4e6ec;
    --text: #111318; --text-sec: #525866; --text-ter: #868e9c;
    --accent: #4c5fd5; --lime: #16a34a; --lime-bg: rgba(22,163,74,.11);
    --rose: #e11d48; --rose-bg: rgba(225,29,72,.11);
    --orange: #ea580c; --purple: #9333ea; --cyan: #0891b2; --yellow: #ca8a04;
  }
  html.dark {
    --bg: #0c0d10; --bg-panel: #12141a; --bg-elev: #1b1e27; --border: #252834;
    --text: #f0f2f7; --text-sec: #9aa1b2; --text-ter: #676f82;
    --accent: #7484f2; --lime: #4ade80; --lime-bg: rgba(74,222,128,.12);
    --rose: #fb7185; --rose-bg: rgba(251,113,133,.13);
    --orange: #fb923c; --purple: #c084fc; --cyan: #22d3ee; --yellow: #facc15;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; overflow: hidden; }
  .mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .app { display: flex; flex-direction: column; height: 100vh; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 46px; padding: 0 16px; border-bottom: 1px solid var(--border); background: var(--bg-panel); }
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .logo { width: 24px; height: 24px; border-radius: 6px; background: var(--text); color: var(--bg); display: grid; place-items: center; font-weight: 700; font-size: 12px; flex-shrink: 0; }
  .title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .meta { font-size: 11px; color: var(--text-ter); white-space: nowrap; }
  .controls { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  button.btn { height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--border); background: transparent; color: var(--text-sec); font: 500 12px/1 inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
  button.btn:hover { background: var(--bg-elev); color: var(--text); }
  button.btn.primary { background: var(--text); color: var(--bg); border-color: var(--text); }
  button.btn.primary:hover { opacity: .88; }
  .transport { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 38px; padding: 0 14px; border-bottom: 1px solid var(--border); background: var(--bg); }
  .timeline-wrap { position: relative; border-bottom: 1px solid var(--border); background: var(--bg); flex-shrink: 0; cursor: crosshair; }
  canvas { display: block; width: 100%; }
  .tooltip { position: absolute; pointer-events: none; z-index: 10; max-width: 300px; background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; box-shadow: 0 8px 24px rgba(0,0,0,.22); display: none; }
  .split { display: grid; grid-template-columns: 1fr 1fr; flex: 1; min-height: 0; }
  .pane { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .pane + .pane { border-left: 1px solid var(--border); }
  .detail { height: 132px; flex-shrink: 0; padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--bg-panel); overflow: auto; }
  .subhead { height: 34px; flex-shrink: 0; padding: 0 14px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-sec); font-weight: 600; }
  .stream { flex: 1; overflow: auto; padding: 6px; }
  .row { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 8px; border-radius: 6px; cursor: pointer; font-size: 12px; color: var(--text-sec); }
  .row:hover { background: var(--bg-panel); color: var(--text); }
  .row.active { background: var(--bg-elev); color: var(--text); font-weight: 500; box-shadow: inset 2px 0 0 var(--text); }
  .dot { width: 6px; height: 6px; border-radius: 99px; flex-shrink: 0; }
  .row-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .diff-view { flex: 1; overflow: auto; padding: 8px 0; background: var(--bg); font-size: 12px; }
  .dline { display: flex; gap: 12px; padding: 1px 12px; white-space: pre; line-height: 1.5; }
  .dline.add { background: var(--lime-bg); color: var(--lime); }
  .dline.del { background: var(--rose-bg); color: var(--rose); }
  .dline.hunk { background: var(--bg-panel); color: var(--text-sec); margin: 4px 0; }
  .dnum { width: 34px; text-align: right; color: var(--text-ter); user-select: none; flex-shrink: 0; }
  .badge { font-size: 11px; padding: 2px 6px; border-radius: 5px; border: 1px solid var(--border); color: var(--text-sec); }
  @media (max-width: 900px) { .split { grid-template-columns: 1fr; } .pane + .pane { border-left: 0; border-top: 1px solid var(--border); } }
</style>
</head>
<body>
<div class="app">
  <header>
    <div class="brand">
      <div class="logo">TR</div>
      <div class="title" id="sessionTitle"></div>
      <span class="meta mono" id="sessionMeta"></span>
    </div>
    <div class="controls">
      <span class="badge mono" id="redactionBadge"></span>
      <button class="btn" id="btnLang">中 / EN</button>
      <button class="btn" id="btnTheme">Theme</button>
    </div>
  </header>

  <div class="transport">
    <div class="controls">
      <button class="btn" id="btnPrev">←</button>
      <button class="btn primary" id="btnPlay">Play</button>
      <button class="btn" id="btnNext">→</button>
      <button class="btn mono" id="btnSpeed">1x</button>
      <button class="btn" id="btnNextErr">Next Error</button>
      <button class="btn" id="btnNextFile">Next File</button>
    </div>
    <div class="controls">
      <span class="meta mono" id="frameInfo"></span>
      <button class="btn" id="btnZoomOut">−</button>
      <span class="meta mono" id="zoomInfo">1.0x</span>
      <button class="btn" id="btnZoomIn">+</button>
    </div>
  </div>

  <div class="timeline-wrap" id="timelineWrap">
    <canvas id="timeline" height="158"></canvas>
    <div class="tooltip" id="tooltip"></div>
  </div>

  <div class="split">
    <div class="pane">
      <div class="detail" id="detailBox"></div>
      <div class="subhead"><span id="streamTitle">Causal Event Stream</span><span class="mono" id="streamCount"></span></div>
      <div class="stream" id="streamList"></div>
    </div>
    <div class="pane">
      <div class="subhead"><span class="mono" id="diffHeader">Workspace Diff</span><span class="mono" id="diffMeta"></span></div>
      <div class="diff-view mono" id="diffView"></div>
    </div>
  </div>
</div>

<script id="tracereel-payload" type="application/json">__TRACEREEL_DATA__</script>
<script>
(() => {
  const DATA = JSON.parse(document.getElementById("tracereel-payload").textContent);
  const events = DATA.session.events || [];
  const graph = DATA.causal_graph || { edges: [], touched_files: [], error_count: 0, tool_call_count: 0 };
  const summary = DATA.session.summary || {};

  let lang = (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
  let active = Math.max(0, events.findIndex(e => e.kind && e.kind.type === "file_delta"));
  if (active < 0) active = 0;
  let playing = false, speedIdx = 0, zoom = 1, panX = 0, scrubbing = false;
  const SPEEDS = [1, 2, 5];
  const LEFT = 122, RULER = 26, TRACK = 44;

  const I18N = {
    zh: { play: "播放", pause: "暂停", err: "下一报错", file: "下一改动", stream: "因果事件流", diff: "工作区 Diff", tracks: ["叙事与思考", "工具与 Token", "工作区文件"], timeline: "时间轴", frame: (a,b)=>`帧 ${a} / ${b}`, redacted: (s,p)=>`已脱敏 ${s} 密钥 · ${p} 路径` },
    en: { play: "Play", pause: "Pause", err: "Next Error", file: "Next File", stream: "Causal Event Stream", diff: "Workspace Diff", tracks: ["Narrative", "Tools & Tokens", "Files"], timeline: "TIMELINE", frame: (a,b)=>`Frame ${a} / ${b}`, redacted: (s,p)=>`Redacted ${s} secrets · ${p} paths` },
  };

  const idToIdx = new Map();
  events.forEach((e, i) => idToIdx.set(e.id, i));

  function trackOf(k) {
    if (!k) return 0;
    if (["user_prompt","assistant_message","reasoning","error"].includes(k.type)) return 0;
    if (["file_delta","checkpoint","session_meta"].includes(k.type)) return 2;
    return 1;
  }
  function colorVar(k) {
    if (!k) return "--text-sec";
    switch (k.type) {
      case "user_prompt": return "--text";
      case "assistant_message": return "--cyan";
      case "reasoning": case "checkpoint": case "subagent_spawn": return "--purple";
      case "error": return "--rose";
      case "tool_result": return k.is_error ? "--rose" : "--text-ter";
      case "command_execution": return (k.exit_code && k.exit_code !== 0) ? "--rose" : "--orange";
      case "file_delta": return k.change_kind === "deleted" ? "--rose" : "--lime";
      case "token_usage": return "--yellow";
      default: return "--text-sec";
    }
  }
  function headline(ev) {
    const k = ev.kind || {};
    switch (k.type) {
      case "user_prompt": case "assistant_message": return k.text_preview || "";
      case "reasoning": return k.summary_preview || "(reasoning)";
      case "tool_call": return `${k.tool_name} ${(k.target_paths && k.target_paths[0]) || ""}`;
      case "tool_result": return `${k.tool_name || "tool"} [${k.status}] ${k.output_preview || ""}`;
      case "command_execution": return `$ ${k.command || ""}`;
      case "file_delta": return `${(k.change_kind || "").toUpperCase()} ${k.path || ""}`;
      case "error": return k.message || "Error";
      case "checkpoint": return `Checkpoint ${k.checkpoint_id || ""}`;
      default: return k.type || "";
    }
  }
  function isErr(ev) {
    const k = ev.kind || {};
    return k.type === "error" || (k.type === "tool_result" && k.is_error) || (k.type === "command_execution" && k.exit_code && k.exit_code !== 0);
  }

  const canvas = document.getElementById("timeline");
  const ctx = canvas.getContext("2d");
  const wrap = document.getElementById("timelineWrap");
  const tooltip = document.getElementById("tooltip");

  function cs(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  function renderCanvas() {
    const w = wrap.clientWidth || 900;
    const h = RULER + TRACK * 3 + 4;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.height = h + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const usable = Math.max(200, w - LEFT - 24);
    const contentW = usable * zoom;
    const maxPan = Math.max(0, contentW - usable);
    panX = Math.min(Math.max(0, panX), maxPan);
    const xOf = (i) => events.length <= 1 ? LEFT + 24 : LEFT + 16 + (i / (events.length - 1)) * (contentW - 32) - panX;

    ctx.fillStyle = cs("--bg"); ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = cs("--bg-panel"); ctx.fillRect(0, 0, w, RULER);
    for (let t = 0; t < 3; t++) {
      const y = RULER + t * TRACK;
      ctx.strokeStyle = cs("--border"); ctx.beginPath(); ctx.moveTo(0, y + .5); ctx.lineTo(w, y + .5); ctx.stroke();
    }

    ctx.save(); ctx.beginPath(); ctx.rect(LEFT, 0, w - LEFT, h); ctx.clip();

    // Causal arcs for active event
    const actEv = events[active];
    if (actEv) {
      const ax = xOf(active), ay = RULER + trackOf(actEv.kind) * TRACK + TRACK / 2;
      const linked = (graph.edges || []).filter(e => e.from_event_id === actEv.id || e.to_event_id === actEv.id).slice(0, 14);
      for (const edge of linked) {
        const isOut = edge.from_event_id === actEv.id;
        const oid = isOut ? edge.to_event_id : edge.from_event_id;
        const oi = idToIdx.get(oid);
        if (oi == null) continue;
        const ox = xOf(oi), oy = RULER + trackOf(events[oi].kind) * TRACK + TRACK / 2;
        ctx.save();
        ctx.strokeStyle = isOut ? cs("--lime") : cs("--accent");
        ctx.globalAlpha = 0.6; ctx.lineWidth = 1.25;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo((ax + ox) / 2, Math.min(ay, oy) - 20, ox, oy); ctx.stroke();
        ctx.restore();
      }
    }

    // Event bars
    const bw = Math.min(7, Math.max(2.5, (events.length > 1 ? (contentW - 32) / (events.length - 1) : 10) * 0.45));
    for (let i = 0; i < events.length; i++) {
      const x = xOf(i);
      if (x < LEFT - 12 || x > w + 12) continue;
      const ev = events[i];
      const cy = RULER + trackOf(ev.kind) * TRACK + TRACK / 2;
      const bh = ev.kind.type === "file_delta" || ev.kind.type === "user_prompt" || ev.kind.type === "error" ? 22 : 14;
      ctx.fillStyle = cs(colorVar(ev.kind));
      ctx.globalAlpha = i === active ? 1 : 0.78;
      ctx.fillRect(x - bw / 2, cy - bh / 2, bw, bh);
      if (i === active) {
        ctx.strokeStyle = cs("--text"); ctx.lineWidth = 1.5;
        ctx.strokeRect(x - bw / 2 - 2, cy - bh / 2 - 2, bw + 4, bh + 4);
      }
    }
    ctx.globalAlpha = 1;

    // Playhead
    if (events.length > 0) {
      const px = xOf(active);
      ctx.strokeStyle = cs("--text"); ctx.lineWidth = 1.25;
      ctx.beginPath(); ctx.moveTo(px + .5, RULER - 8); ctx.lineTo(px + .5, h); ctx.stroke();
    }
    ctx.restore();

    // Left gutter
    ctx.fillStyle = cs("--bg-panel"); ctx.fillRect(0, RULER, LEFT, h - RULER);
    ctx.strokeStyle = cs("--border"); ctx.beginPath(); ctx.moveTo(LEFT + .5, 0); ctx.lineTo(LEFT + .5, h); ctx.stroke();
    ctx.fillStyle = cs("--text-ter"); ctx.font = "600 10px sans-serif"; ctx.textBaseline = "middle";
    ctx.fillText(I18N[lang].timeline, 12, RULER / 2);
    ctx.fillStyle = cs("--text-sec"); ctx.font = "500 11px sans-serif";
    I18N[lang].tracks.forEach((lbl, idx) => {
      ctx.fillText(lbl, 14, RULER + idx * TRACK + TRACK / 2);
    });
  }

  function renderInspector() {
    const t = I18N[lang];
    document.getElementById("sessionTitle").textContent = summary.title || "TraceReel Replay";
    document.getElementById("sessionMeta").textContent = `${summary.agent || ""} · ${summary.model || ""} · ${events.length} events · ${graph.edges.length} causal edges`;
    document.getElementById("redactionBadge").textContent = t.redacted(DATA.redaction.secrets_redacted || 0, DATA.redaction.paths_masked || 0);
    document.getElementById("btnPlay").textContent = playing ? t.pause : t.play;
    document.getElementById("btnNextErr").textContent = t.err;
    document.getElementById("btnNextFile").textContent = t.file;
    document.getElementById("streamTitle").textContent = t.stream;
    document.getElementById("streamCount").textContent = `${events.length}`;
    document.getElementById("frameInfo").textContent = events.length ? t.frame(active + 1, events.length) : "0 / 0";
    document.getElementById("zoomInfo").textContent = zoom.toFixed(1) + "x";

    const ev = events[active];
    const box = document.getElementById("detailBox");
    if (ev) {
      box.innerHTML = `<div class="mono" style="font-size:11px;color:var(--text-ter);margin-bottom:6px">#${ev.seq} · ${(ev.kind.type || "").toUpperCase()} · ${ev.confidence}</div><div style="white-space:pre-wrap;word-break:break-word">${escapeHtml(headline(ev))}</div>`;
    }

    // Nearest FileDelta diff
    let delta = null;
    for (let i = active; i >= 0; i--) {
      if (events[i].kind && events[i].kind.type === "file_delta") { delta = events[i]; break; }
    }
    if (!delta) delta = events.find(e => e.kind && e.kind.type === "file_delta");
    const diffView = document.getElementById("diffView");
    if (delta && delta.kind.unified_diff) {
      document.getElementById("diffHeader").textContent = delta.kind.path;
      document.getElementById("diffMeta").textContent = `#${delta.seq} · ${delta.kind.change_kind}`;
      const lines = delta.kind.unified_diff.split(/\r?\n/).slice(0, 350);
      diffView.innerHTML = lines.map((ln, idx) => {
        const cls = ln.startsWith("+") && !ln.startsWith("+++") ? "add" : ln.startsWith("-") && !ln.startsWith("---") ? "del" : ln.startsWith("@@") ? "hunk" : "";
        return `<div class="dline ${cls}"><span class="dnum">${idx + 1}</span><span>${escapeHtml(ln)}</span></div>`;
      }).join("");
    } else {
      document.getElementById("diffHeader").textContent = t.diff;
      document.getElementById("diffMeta").textContent = "";
      diffView.innerHTML = `<div style="padding:24px;color:var(--text-ter);text-align:center">No embedded file diff at this step.</div>`;
    }

    document.querySelectorAll(".row.active").forEach(el => el.classList.remove("active"));
    const rowEl = document.getElementById("row-" + active);
    if (rowEl) { rowEl.classList.add("active"); rowEl.scrollIntoView({ block: "nearest" }); }
    renderCanvas();
  }

  function escapeHtml(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }

  // Build stream list once
  const list = document.getElementById("streamList");
  const frag = document.createDocumentFragment();
  events.forEach((ev, idx) => {
    const div = document.createElement("div");
    div.className = "row";
    div.id = "row-" + idx;
    div.innerHTML = `<span class="mono" style="width:38px;color:var(--text-ter)">#${ev.seq}</span><span class="dot" style="background:var(${colorVar(ev.kind)})"></span><span class="row-text">${escapeHtml(headline(ev))}</span>`;
    div.onclick = () => { playing = false; active = idx; renderInspector(); };
    frag.appendChild(div);
  });
  list.appendChild(frag);

  function xToIdx(clientX) {
    const rect = canvas.getBoundingClientRect();
    const usable = Math.max(200, rect.width - LEFT - 24);
    const contentW = usable * zoom;
    const rel = clientX - rect.left - (LEFT + 16) + panX;
    const frac = Math.min(1, Math.max(0, rel / Math.max(1, contentW - 32)));
    return Math.round(frac * Math.max(0, events.length - 1));
  }
  canvas.addEventListener("pointerdown", e => { scrubbing = true; playing = false; active = xToIdx(e.clientX); renderInspector(); });
  window.addEventListener("pointerup", () => { scrubbing = false; });
  canvas.addEventListener("pointermove", e => {
    const idx = xToIdx(e.clientX);
    if (scrubbing) { active = idx; renderInspector(); }
    const ev = events[idx];
    if (ev && e.offsetX >= LEFT) {
      tooltip.style.display = "block";
      tooltip.style.left = Math.min(wrap.clientWidth - 310, Math.max(LEFT + 8, e.offsetX + 12)) + "px";
      tooltip.style.top = "8px";
      tooltip.innerHTML = `<div class="mono" style="font-size:11px;color:var(--text-ter)">#${ev.seq} · ${ev.kind.type}</div><div style="font-size:12px;margin-top:2px">${escapeHtml(headline(ev).slice(0, 100))}</div>`;
    } else tooltip.style.display = "none";
  });
  canvas.addEventListener("pointerleave", () => { tooltip.style.display = "none"; });

  let playTimer = null;
  function syncTimer() {
    if (playTimer) clearInterval(playTimer);
    if (!playing) return;
    playTimer = setInterval(() => {
      if (active >= events.length - 1) { playing = false; syncTimer(); renderInspector(); return; }
      active += 1; renderInspector();
    }, Math.max(60, Math.round(380 / SPEEDS[speedIdx])));
  }

  document.getElementById("btnPlay").onclick = () => { playing = !playing; syncTimer(); renderInspector(); };
  document.getElementById("btnPrev").onclick = () => { playing = false; syncTimer(); active = Math.max(0, active - 1); renderInspector(); };
  document.getElementById("btnNext").onclick = () => { playing = false; syncTimer(); active = Math.min(events.length - 1, active + 1); renderInspector(); };
  document.getElementById("btnSpeed").onclick = () => { speedIdx = (speedIdx + 1) % SPEEDS.length; document.getElementById("btnSpeed").textContent = SPEEDS[speedIdx] + "x"; syncTimer(); };
  document.getElementById("btnNextErr").onclick = () => { for (let o = 1; o <= events.length; o++) { const i = (active + o) % events.length; if (isErr(events[i])) { active = i; renderInspector(); break; } } };
  document.getElementById("btnNextFile").onclick = () => { for (let o = 1; o <= events.length; o++) { const i = (active + o) % events.length; if (events[i].kind.type === "file_delta") { active = i; renderInspector(); break; } } };
  document.getElementById("btnZoomIn").onclick = () => { zoom = Math.min(10, Number((zoom * 1.4).toFixed(2))); renderInspector(); };
  document.getElementById("btnZoomOut").onclick = () => { zoom = Math.max(1, Number((zoom / 1.4).toFixed(2))); renderInspector(); };
  document.getElementById("btnTheme").onclick = () => { document.documentElement.classList.toggle("dark"); renderCanvas(); };
  document.getElementById("btnLang").onclick = () => { lang = lang === "zh" ? "en" : "zh"; renderInspector(); };

  window.addEventListener("keydown", e => {
    if (e.code === "Space") { e.preventDefault(); playing = !playing; syncTimer(); renderInspector(); }
    else if (e.key === "ArrowLeft") { playing = false; syncTimer(); active = Math.max(0, active - 1); renderInspector(); }
    else if (e.key === "ArrowRight") { playing = false; syncTimer(); active = Math.min(events.length - 1, active + 1); renderInspector(); }
  });
  window.addEventListener("resize", renderCanvas);
  renderInspector();
})();
</script>
</body>
</html>
"##;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::causal::build_causal_graph;
    use crate::model::{AgentKind, AttributionConfidence, TokenUsage, TraceEvent, TraceSessionSummary};

    #[test]
    fn redacts_secrets_home_paths_and_script_breakout() {
        let session = TraceSession {
            summary: TraceSessionSummary {
                agent: AgentKind::ClaudeCode,
                session_id: "s-exp".to_string(),
                title: Some("寻找创新应用 Demo </script><script>alert(1)</script>".to_string()),
                workspace_root: Some("C:\\Users\\Administrator\\project".to_string()),
                model: Some("claude-opus".to_string()),
                started_at_ms: Some(1000),
                updated_at_ms: Some(2000),
                event_count_hint: Some(2),
                token_usage: TokenUsage::default(),
                source_locator: "C:\\Users\\Administrator\\.claude\\s.jsonl".to_string(),
            },
            events: vec![TraceEvent {
                id: "e1".to_string(),
                seq: 1,
                timestamp_ms: Some(1000),
                turn_id: None,
                parent_event_id: None,
                call_id: None,
                confidence: AttributionConfidence::High,
                kind: EventKind::CommandExecution {
                    command: "curl -H 'Authorization: Bearer mySuperSecretToken123456' -e api_key=sk-proj-abc1234567890xyz C:\\Users\\Administrator\\keys.txt".to_string(),
                    exit_code: Some(0),
                    output_preview: "ghp_1234567890abcdefghijklmno password=\"hunter2secret\"".to_string(),
                    duration_ms: Some(10),
                },
            }],
        };
        let graph = build_causal_graph(&session);
        let (html, stats) =
            render_interactive_html(&session, &graph, &RedactionOptions::default()).unwrap();

        assert!(stats.secrets_redacted >= 4, "stats={stats:?}");
        assert!(stats.paths_masked >= 2, "stats={stats:?}");
        assert!(!html.contains("mySuperSecretToken123456"));
        assert!(!html.contains("sk-proj-abc1234567890xyz"));
        assert!(!html.contains("ghp_1234567890abcdefghijklmno"));
        assert!(!html.contains("hunter2secret"));
        assert!(!html.contains("C:\\\\Users\\\\Administrator"));
        assert!(!html.contains("</script><script>alert(1)"));
    }
}
