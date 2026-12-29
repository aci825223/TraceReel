use crate::error::{Result, TraceReelError};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::{DirEntry, WalkDir};

const ZSTD_LEVEL: i32 = 3;
pub const DEFAULT_MAX_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MiB

pub const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".tracereel",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".turbo",
    ".gradle",
    "__pycache__",
    ".venv",
    "venv",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlobMeta {
    pub hash: String,
    pub raw_bytes: u64,
    pub compressed_bytes: u64,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotEntry {
    pub relative_path: String,
    pub blake3: String,
    pub size_bytes: u64,
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotManifest {
    pub snapshot_id: String,
    pub workspace_root: String,
    pub created_at_ms: i64,
    pub files: BTreeMap<String, SnapshotEntry>,
    pub stats: SnapshotStats,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotStats {
    pub file_count: usize,
    pub skipped_count: usize,
    pub raw_bytes_total: u64,
    pub stored_bytes_delta: u64,
    pub deduplicated_files: usize,
}

/// BLAKE3 + Zstd Content-Addressed Storage (CAS) engine.
/// Never touches `.git`; stores all objects in `<root>/blobs/<h[0..2]>/<h[2..4]>/<hash>.zst`.
#[derive(Debug, Clone)]
pub struct CasStore {
    root: PathBuf,
    max_file_bytes: u64,
}

impl CasStore {
    pub fn open(root: impl AsRef<Path>) -> Result<Self> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(root.join("blobs").join(".tmp"))?;
        fs::create_dir_all(root.join("manifests"))?;
        fs::create_dir_all(root.join("transactions"))?;
        Ok(Self {
            root,
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn blob_path(&self, hash: &str) -> PathBuf {
        let p1 = &hash[..2.min(hash.len())];
        let p2 = &hash[2.min(hash.len())..4.min(hash.len())];
        self.root
            .join("blobs")
            .join(p1)
            .join(p2)
            .join(format!("{hash}.zst"))
    }

    /// Store raw bytes in CAS atomically. Identical content is deduplicated by BLAKE3 hash.
    pub fn put_bytes(&self, data: &[u8]) -> Result<BlobMeta> {
        let hash = blake3::hash(data).to_hex().to_string();
        let target = self.blob_path(&hash);
        if target.exists() {
            let compressed_bytes = fs::metadata(&target)?.len();
            return Ok(BlobMeta {
                hash,
                raw_bytes: data.len() as u64,
                compressed_bytes,
                deduplicated: true,
            });
        }

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }

        let compressed = zstd::bulk::compress(data, ZSTD_LEVEL)?;
        let tmp_path = self
            .root
            .join("blobs")
            .join(".tmp")
            .join(format!("{}.tmp", Uuid::new_v4()));

        {
            let mut file = fs::File::create(&tmp_path)?;
            file.write_all(&compressed)?;
            file.sync_all()?;
        }

        // Handle benign race if another writer committed the same hash first.
        if let Err(err) = fs::rename(&tmp_path, &target) {
            if target.exists() {
                let _ = fs::remove_file(&tmp_path);
            } else {
                let _ = fs::remove_file(&tmp_path);
                return Err(err.into());
            }
        }

        Ok(BlobMeta {
            hash,
            raw_bytes: data.len() as u64,
            compressed_bytes: compressed.len() as u64,
            deduplicated: false,
        })
    }

    /// Read and decompress raw bytes for a given BLAKE3 hash.
    pub fn get_bytes(&self, hash: &str) -> Result<Vec<u8>> {
        let target = self.blob_path(hash);
        if !target.exists() {
            return Err(TraceReelError::BlobNotFound {
                hash: hash.to_string(),
            });
        }
        let compressed = fs::read(&target)?;
        let decoded = zstd::stream::decode_all(compressed.as_slice())?;
        Ok(decoded)
    }

    pub fn get_utf8(&self, hash: &str) -> Result<String> {
        let bytes = self.get_bytes(hash)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    /// Capture a baseline snapshot of all protected files in a workspace directory.
    pub fn capture_workspace(&self, workspace_root: impl AsRef<Path>) -> Result<SnapshotManifest> {
        let workspace_root = workspace_root.as_ref();
        let snapshot_id = Uuid::new_v4().to_string();
        let created_at_ms = chrono::Utc::now().timestamp_millis();

        let mut files = BTreeMap::new();
        let mut stats = SnapshotStats::default();

        let cas_root_canon = fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let walker = WalkDir::new(workspace_root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|entry| {
                if is_ignored_entry(entry) {
                    return false;
                }
                if entry.file_type().is_dir() {
                    if let Ok(canon) = fs::canonicalize(entry.path()) {
                        if canon == cas_root_canon {
                            return false;
                        }
                    }
                }
                true
            });

        for entry_res in walker {
            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => {
                    stats.skipped_count += 1;
                    continue;
                }
            };

            if !entry.file_type().is_file() {
                continue;
            }

            let path = entry.path();
            if is_sensitive_file(path) {
                stats.skipped_count += 1;
                continue;
            }

            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => {
                    stats.skipped_count += 1;
                    continue;
                }
            };

            if meta.len() > self.max_file_bytes {
                stats.skipped_count += 1;
                continue;
            }

            let bytes = match fs::read(path) {
                Ok(b) => b,
                Err(_) => {
                    stats.skipped_count += 1;
                    continue;
                }
            };

            let rel = path
                .strip_prefix(workspace_root)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");

            let is_binary = looks_binary(&bytes);
            let blob = self.put_bytes(&bytes)?;

            stats.file_count += 1;
            stats.raw_bytes_total += blob.raw_bytes;
            if blob.deduplicated {
                stats.deduplicated_files += 1;
            } else {
                stats.stored_bytes_delta += blob.compressed_bytes;
            }

            files.insert(
                rel.clone(),
                SnapshotEntry {
                    relative_path: rel,
                    blake3: blob.hash,
                    size_bytes: blob.raw_bytes,
                    is_binary,
                },
            );
        }

        let manifest = SnapshotManifest {
            snapshot_id: snapshot_id.clone(),
            workspace_root: workspace_root.to_string_lossy().to_string(),
            created_at_ms,
            files,
            stats,
        };

        let manifest_path = self
            .root
            .join("manifests")
            .join(format!("{snapshot_id}.json"));
        fs::write(manifest_path, serde_json::to_vec_pretty(&manifest)?)?;

        Ok(manifest)
    }
}

fn is_ignored_entry(entry: &DirEntry) -> bool {
    if entry.depth() == 0 {
        return false;
    }
    if entry.file_type().is_dir() {
        if let Some(name) = entry.file_name().to_str() {
            return IGNORED_DIRS.contains(&name);
        }
    }
    false
}

pub fn is_sensitive_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    name == ".env" || name.starts_with(".env.") || name.ends_with(".pem") || name.ends_with(".key")
}

pub fn is_ignored_relative_path(rel_path: &str) -> bool {
    let norm = rel_path.replace('\\', "/");
    for seg in norm.split('/') {
        if IGNORED_DIRS.contains(&seg) || seg.starts_with(".tracereel-tmp-") || seg.starts_with(".tracereel-old-") {
            return true;
        }
    }
    false
}

pub fn looks_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    sample.contains(&0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn cas_deduplicates_and_roundtrips_bytes() {
        let dir = TempDir::new().unwrap();
        let store = CasStore::open(dir.path().join(".tracereel")).unwrap();

        let payload = b"fn main() { println!(\"hello tracereel\"); }\n".repeat(20);
        let first = store.put_bytes(&payload).unwrap();
        assert!(!first.deduplicated);
        assert!(first.compressed_bytes < first.raw_bytes);

        let second = store.put_bytes(&payload).unwrap();
        assert!(second.deduplicated);
        assert_eq!(first.hash, second.hash);

        let restored = store.get_bytes(&first.hash).unwrap();
        assert_eq!(restored, payload);
    }

    #[test]
    fn capture_workspace_skips_git_env_and_dedups_second_capture() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("repo");
        fs::create_dir_all(ws.join(".git")).unwrap();
        fs::create_dir_all(ws.join("src")).unwrap();
        fs::write(ws.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(ws.join(".env"), "SECRET=123\n").unwrap();
        fs::write(ws.join("src/lib.rs"), "pub fn answer() -> u32 { 42 }\n").unwrap();

        let store = CasStore::open(dir.path().join(".tracereel")).unwrap();
        let m1 = store.capture_workspace(&ws).unwrap();
        assert_eq!(m1.stats.file_count, 1);
        assert!(m1.files.contains_key("src/lib.rs"));
        assert!(!m1.files.contains_key(".env"));

        let m2 = store.capture_workspace(&ws).unwrap();
        assert_eq!(m2.stats.file_count, 1);
        assert_eq!(m2.stats.deduplicated_files, 1);
        assert_eq!(m2.stats.stored_bytes_delta, 0);
    }
}
