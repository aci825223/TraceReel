use clap::{Parser, Subcommand};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::str::FromStr;
use tracereel_core::adapters::{discover_all_sessions, load_session_by_agent};
use tracereel_core::causal::build_causal_graph;
use tracereel_core::export::{RedactionOptions, export_interactive_html_to_file};
use tracereel_core::snapshot::CasStore;
use tracereel_core::watcher::run_core_benchmark;
use tracereel_core::{AgentKind, EventKind};

#[derive(Parser)]
#[command(
    name = "tracereel",
    version,
    about = "TraceReel CLI — Flight Recorder, Causal Timeline & Selective Undo for AI Coding Agents"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Discover local sessions across Codex, OpenCode, T3 Code/Antigravity, and Claude Code.
    Discover {
        #[arg(long, default_value_t = 50)]
        limit_per_agent: usize,
        #[arg(long)]
        json: bool,
    },
    /// Inspect a session's normalized timeline and causal graph.
    Inspect {
        /// Agent kind: codex | opencode | t3code | claude_code
        #[arg(long)]
        agent: String,
        /// Session ID (or omit to inspect the latest session for this agent)
        #[arg(long)]
        session_id: Option<String>,
        #[arg(long, default_value_t = 25)]
        events: usize,
    },
    /// Capture a BLAKE3 + Zstd CAS baseline snapshot of a workspace directory.
    Snapshot {
        #[arg(default_value = ".")]
        workspace: PathBuf,
        #[arg(long)]
        store: Option<PathBuf>,
    },
    /// Run CAS burst latency, storage savings, and Selective Undo + TOCTOU stress benchmarks.
    Bench {
        #[arg(long, default_value_t = 500)]
        iterations: usize,
    },
    /// Export a redacted standalone interactive HTML replay report for a session.
    Export {
        #[arg(long)]
        agent: String,
        #[arg(long)]
        session_id: Option<String>,
        #[arg(long)]
        output: PathBuf,
    },
}

fn main() {
    let cli = Cli::parse();
    match cli.command {
        Commands::Discover {
            limit_per_agent,
            json,
        } => {
            let sessions = discover_all_sessions(Some(limit_per_agent));
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&sessions).unwrap_or_else(|_| "[]".into())
                );
                return;
            }

            let mut by_agent: BTreeMap<&'static str, usize> = BTreeMap::new();
            for s in &sessions {
                *by_agent.entry(s.agent.display_name()).or_insert(0) += 1;
            }

            println!("=== TraceReel Local Session Discovery ===");
            println!("Total discovered: {}", sessions.len());
            for (name, count) in &by_agent {
                println!("  - {:24} : {}", name, count);
            }
            println!("\nLatest 12 sessions across all agents:");
            for s in sessions.iter().take(12) {
                let title = s
                    .title
                    .as_deref()
                    .unwrap_or("(untitled)")
                    .replace('\n', " ");
                let model = s.model.as_deref().unwrap_or("-");
                let tokens = s.token_usage.total_tokens();
                println!(
                    "  [{:11}] {:36} | model={:18} | tokens={:8} | {}",
                    s.agent.as_str(),
                    &s.session_id[..s.session_id.len().min(36)],
                    &model[..model.len().min(18)],
                    tokens,
                    title.chars().take(48).collect::<String>()
                );
            }
        }
        Commands::Inspect {
            agent,
            session_id,
            events,
        } => {
            let kind = match AgentKind::from_str(&agent) {
                Ok(k) => k,
                Err(e) => {
                    eprintln!("Error: {e}");
                    std::process::exit(1);
                }
            };

            let target_id = match session_id {
                Some(id) => id,
                None => {
                    let list = discover_all_sessions(Some(20));
                    match list.into_iter().find(|s| s.agent == kind) {
                        Some(s) => s.session_id,
                        None => {
                            eprintln!("No sessions found for agent {}", kind.display_name());
                            std::process::exit(1);
                        }
                    }
                }
            };

            match load_session_by_agent(kind, &target_id) {
                Ok(session) => {
                    let graph = build_causal_graph(&session);
                    println!(
                        "=== Session [{}] {} ===",
                        session.summary.agent.display_name(),
                        session.summary.session_id
                    );
                    println!(
                        "Title     : {}",
                        session.summary.title.as_deref().unwrap_or("(untitled)")
                    );
                    println!(
                        "Workspace : {}",
                        session
                            .summary
                            .workspace_root
                            .as_deref()
                            .unwrap_or("(unknown)")
                    );
                    println!(
                        "Model     : {}",
                        session.summary.model.as_deref().unwrap_or("(unknown)")
                    );
                    println!(
                        "Timeline  : {} events | {} causal edges | {} tool calls | {} errors | {} touched files",
                        graph.node_count,
                        graph.edges.len(),
                        graph.tool_call_count,
                        graph.error_count,
                        graph.touched_files.len()
                    );
                    println!("\nFirst {} events:", events.min(session.events.len()));
                    for ev in session.events.iter().take(events) {
                        let desc = match &ev.kind {
                            EventKind::SessionMeta { cwd, model, .. } => {
                                format!("META cwd={cwd:?} model={model:?}")
                            }
                            EventKind::UserPrompt { text_preview } => {
                                format!("PROMPT {}", single_line(text_preview, 72))
                            }
                            EventKind::AssistantMessage { text_preview } => {
                                format!("ASST   {}", single_line(text_preview, 72))
                            }
                            EventKind::Reasoning {
                                summary_preview,
                                duration_ms,
                            } => format!(
                                "THINK  ({:?}ms) {}",
                                duration_ms,
                                single_line(summary_preview, 60)
                            ),
                            EventKind::ToolCall {
                                tool_name,
                                target_paths,
                                ..
                            } => format!("TOOL   {} paths={:?}", tool_name, target_paths),
                            EventKind::ToolResult {
                                status, is_error, ..
                            } => format!("RESULT status={} err={}", status, is_error),
                            EventKind::CommandExecution {
                                command, exit_code, ..
                            } => format!(
                                "CMD    (exit={:?}) {}",
                                exit_code,
                                single_line(command, 60)
                            ),
                            EventKind::FileDelta {
                                path, change_kind, ..
                            } => format!("FILE   {:?} {}", change_kind, path),
                            EventKind::TokenUsage { usage, .. } => {
                                format!("TOKENS total={}", usage.total_tokens())
                            }
                            EventKind::Checkpoint {
                                checkpoint_id,
                                files,
                            } => format!("CKPT   {} ({} files)", checkpoint_id, files.len()),
                            EventKind::SubagentSpawn {
                                role_or_title,
                                driver,
                                ..
                            } => format!("SUBAGT {:?} driver={:?}", role_or_title, driver),
                            EventKind::Error { message, .. } => {
                                format!("ERROR  {}", single_line(message, 72))
                            }
                        };
                        println!("  #{:04} [{:?}] {}", ev.seq, ev.confidence, desc);
                    }
                }
                Err(err) => {
                    eprintln!("Failed to load session: {err}");
                    std::process::exit(1);
                }
            }
        }
        Commands::Snapshot { workspace, store } => {
            let store_dir = store.unwrap_or_else(|| workspace.join(".tracereel"));
            match CasStore::open(&store_dir).and_then(|cas| cas.capture_workspace(&workspace)) {
                Ok(manifest) => {
                    let ratio = if manifest.stats.raw_bytes_total > 0 {
                        100.0
                            * (1.0
                                - (manifest.stats.stored_bytes_delta as f64
                                    / manifest.stats.raw_bytes_total as f64))
                    } else {
                        0.0
                    };
                    println!("=== TraceReel CAS Snapshot Captured ===");
                    println!("Snapshot ID  : {}", manifest.snapshot_id);
                    println!("Workspace    : {}", manifest.workspace_root);
                    println!("Files        : {} (skipped {})", manifest.stats.file_count, manifest.stats.skipped_count);
                    println!("Deduplicated : {} files", manifest.stats.deduplicated_files);
                    println!(
                        "Storage      : raw {} B -> delta {} B ({:.1}% saved)",
                        manifest.stats.raw_bytes_total,
                        manifest.stats.stored_bytes_delta,
                        ratio
                    );
                }
                Err(err) => {
                    eprintln!("Snapshot failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        Commands::Bench { iterations } => match run_core_benchmark(iterations) {
            Ok(report) => {
                println!("=== TraceReel Core Engine Benchmark ===");
                println!("Iterations          : {}", report.iterations);
                println!(
                    "CAS Storage Savings : {:.2}% (raw {} B -> stored {} B)",
                    report.storage_savings_pct,
                    report.total_raw_bytes,
                    report.total_stored_bytes
                );
                println!(
                    "Write Latency       : P50 = {:.2} ms | P95 = {:.2} ms",
                    report.p50_write_us as f64 / 1000.0,
                    report.p95_write_us as f64 / 1000.0
                );
                println!(
                    "Safety Stress Suite : SelectiveUndo {}/25 | TOCTOU Guard {}/25 | Undo-of-Undo {}/25",
                    report.selective_undo_passed,
                    report.toctou_blocks_passed,
                    report.undo_of_undo_passed
                );
            }
            Err(err) => {
                eprintln!("Benchmark failed: {err}");
                std::process::exit(1);
            }
        },
        Commands::Export {
            agent,
            session_id,
            output,
        } => {
            let kind = match AgentKind::from_str(&agent) {
                Ok(k) => k,
                Err(e) => {
                    eprintln!("Error: {e}");
                    std::process::exit(1);
                }
            };
            let target_id = match session_id {
                Some(id) => id,
                None => {
                    let list = discover_all_sessions(Some(20));
                    match list.into_iter().find(|s| s.agent == kind) {
                        Some(s) => s.session_id,
                        None => {
                            eprintln!("No sessions found for agent {}", kind.display_name());
                            std::process::exit(1);
                        }
                    }
                }
            };
            match load_session_by_agent(kind, &target_id).and_then(|session| {
                let graph = build_causal_graph(&session);
                export_interactive_html_to_file(
                    &session,
                    &graph,
                    &RedactionOptions::default(),
                    &output,
                )
            }) {
                Ok(res) => {
                    println!("=== TraceReel Interactive HTML Exported ===");
                    println!("Output    : {}", res.output_path);
                    println!("Size      : {} bytes ({} events)", res.bytes_written, res.event_count);
                    println!(
                        "Redaction : {} secrets scrubbed | {} home paths masked",
                        res.redaction.secrets_redacted, res.redaction.paths_masked
                    );
                }
                Err(err) => {
                    eprintln!("Export failed: {err}");
                    std::process::exit(1);
                }
            }
        }
    }
}

fn single_line(s: &str, max: usize) -> String {
    let flat = s.replace(['\r', '\n'], " ");
    flat.chars().take(max).collect()
}
