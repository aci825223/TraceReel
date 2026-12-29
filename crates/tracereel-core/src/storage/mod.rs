use crate::error::Result;
use crate::model::FileChangeKind;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapturedFileRevision {
    pub rev_id: String,
    pub workspace_root: String,
    pub relative_path: String,
    pub change_kind: FileChangeKind,
    pub before_hash: Option<String>,
    pub after_hash: Option<String>,
    pub size_bytes: u64,
    pub compressed_bytes: u64,
    pub deduplicated: bool,
    pub timestamp_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WatchStorageStats {
    pub total_revisions: usize,
    pub total_raw_bytes: u64,
    pub total_stored_bytes: u64,
    pub deduplicated_count: usize,
}

/// SQLite WAL metadata index for captured shadow snapshots and file revisions.
/// Lives in `<store_root>/index.sqlite` so it never pollutes `.git`.
pub struct TraceIndex {
    db_path: PathBuf,
    conn: Connection,
}

impl TraceIndex {
    pub fn open(store_root: impl AsRef<Path>) -> Result<Self> {
        let root = store_root.as_ref();
        fs::create_dir_all(root)?;
        let db_path = root.join("index.sqlite");
        let conn = Connection::open(&db_path)?;
        conn.busy_timeout(Duration::from_millis(3000))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             CREATE TABLE IF NOT EXISTS file_revisions (
                 rev_id TEXT PRIMARY KEY,
                 workspace_root TEXT NOT NULL,
                 relative_path TEXT NOT NULL,
                 change_kind TEXT NOT NULL,
                 before_hash TEXT,
                 after_hash TEXT,
                 size_bytes INTEGER NOT NULL,
                 compressed_bytes INTEGER NOT NULL,
                 deduplicated INTEGER NOT NULL,
                 timestamp_ms INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_revisions_ws_ts
                 ON file_revisions(workspace_root, timestamp_ms DESC);
             CREATE INDEX IF NOT EXISTS idx_revisions_ws_path_ts
                 ON file_revisions(workspace_root, relative_path, timestamp_ms DESC);",
        )?;
        Ok(Self { db_path, conn })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn record_revision(&self, rev: &CapturedFileRevision) -> Result<()> {
        let kind_str = match rev.change_kind {
            FileChangeKind::Created => "created",
            FileChangeKind::Modified => "modified",
            FileChangeKind::Deleted => "deleted",
            FileChangeKind::Renamed => "renamed",
        };
        self.conn.execute(
            "INSERT OR REPLACE INTO file_revisions (
                rev_id, workspace_root, relative_path, change_kind,
                before_hash, after_hash, size_bytes, compressed_bytes,
                deduplicated, timestamp_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                rev.rev_id,
                rev.workspace_root,
                rev.relative_path,
                kind_str,
                rev.before_hash,
                rev.after_hash,
                rev.size_bytes as i64,
                rev.compressed_bytes as i64,
                if rev.deduplicated { 1 } else { 0 },
                rev.timestamp_ms,
            ],
        )?;
        Ok(())
    }

    pub fn list_revisions(
        &self,
        workspace_root: &str,
        limit: usize,
    ) -> Result<Vec<CapturedFileRevision>> {
        let mut stmt = self.conn.prepare(
            "SELECT rev_id, workspace_root, relative_path, change_kind,
                    before_hash, after_hash, size_bytes, compressed_bytes,
                    deduplicated, timestamp_ms
             FROM file_revisions
             WHERE workspace_root = ?1
             ORDER BY timestamp_ms DESC, rowid DESC
             LIMIT ?2",
        )?;

        let rows = stmt.query_map(params![workspace_root, limit as i64], |row| {
            let kind_str: String = row.get(3)?;
            Ok(CapturedFileRevision {
                rev_id: row.get(0)?,
                workspace_root: row.get(1)?,
                relative_path: row.get(2)?,
                change_kind: parse_change_kind(&kind_str),
                before_hash: row.get(4)?,
                after_hash: row.get(5)?,
                size_bytes: row.get::<_, i64>(6)?.max(0) as u64,
                compressed_bytes: row.get::<_, i64>(7)?.max(0) as u64,
                deduplicated: row.get::<_, i64>(8)? != 0,
                timestamp_ms: row.get(9)?,
            })
        })?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_revision(&self, rev_id: &str) -> Result<Option<CapturedFileRevision>> {
        let mut stmt = self.conn.prepare(
            "SELECT rev_id, workspace_root, relative_path, change_kind,
                    before_hash, after_hash, size_bytes, compressed_bytes,
                    deduplicated, timestamp_ms
             FROM file_revisions
             WHERE rev_id = ?1",
        )?;
        let mut rows = stmt.query_map([rev_id], |row| {
            let kind_str: String = row.get(3)?;
            Ok(CapturedFileRevision {
                rev_id: row.get(0)?,
                workspace_root: row.get(1)?,
                relative_path: row.get(2)?,
                change_kind: parse_change_kind(&kind_str),
                before_hash: row.get(4)?,
                after_hash: row.get(5)?,
                size_bytes: row.get::<_, i64>(6)?.max(0) as u64,
                compressed_bytes: row.get::<_, i64>(7)?.max(0) as u64,
                deduplicated: row.get::<_, i64>(8)? != 0,
                timestamp_ms: row.get(9)?,
            })
        })?;
        match rows.next() {
            Some(r) => Ok(Some(r?)),
            None => Ok(None),
        }
    }

    pub fn storage_summary(&self, workspace_root: &str) -> Result<WatchStorageStats> {
        let mut stmt = self.conn.prepare(
            "SELECT COUNT(*),
                    COALESCE(SUM(size_bytes), 0),
                    COALESCE(SUM(CASE WHEN deduplicated = 0 THEN compressed_bytes ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN deduplicated = 1 THEN 1 ELSE 0 END), 0)
             FROM file_revisions
             WHERE workspace_root = ?1",
        )?;
        let stats = stmt.query_row([workspace_root], |row| {
            Ok(WatchStorageStats {
                total_revisions: row.get::<_, i64>(0)?.max(0) as usize,
                total_raw_bytes: row.get::<_, i64>(1)?.max(0) as u64,
                total_stored_bytes: row.get::<_, i64>(2)?.max(0) as u64,
                deduplicated_count: row.get::<_, i64>(3)?.max(0) as usize,
            })
        })?;
        Ok(stats)
    }
}

fn parse_change_kind(s: &str) -> FileChangeKind {
    match s {
        "created" => FileChangeKind::Created,
        "deleted" => FileChangeKind::Deleted,
        "renamed" => FileChangeKind::Renamed,
        _ => FileChangeKind::Modified,
    }
}
