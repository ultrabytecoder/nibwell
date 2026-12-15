//! Whole-disk walker for the search index: exclude lists, file eligibility,
//! and per-file content reading.
//!
//! The walk is single-threaded and never follows symlinks. Per-entry I/O
//! errors (EACCES, deleted files, …) are counted, never fatal.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

/// Hard-coded directory-name excludes, matched case-insensitively anywhere
/// in the tree (stored pre-lowercased).
pub const EXCLUDED_DIR_NAMES: &[&str] = &[
    // Build / dependency / VCS directories
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    "venv",
    "env",
    "vendor",
    // Excluded even when `include_hidden` is on (same precedence as the
    // file tree's IGNORED_DIRS vs show_hidden).
    ".git",
    ".svelte-kit",
    ".cache",
    // macOS
    "library",
    "pods",
    "deriveddata",
    // Windows
    "windows",
    "$recycle.bin",
    "system volume information",
    "package cache",
];

/// Platform-specific path prefixes that must never be walked.
/// On Linux these include the virtual filesystems (e.g. `/proc`), whose
/// reads can block indefinitely — they are pruned before being entered.
pub fn excluded_path_prefixes() -> Vec<String> {
    let mut prefixes = vec![
        "/proc".to_string(),
        "/sys".to_string(),
        "/dev".to_string(),
        "/run".to_string(),
    ];
    #[cfg(target_os = "linux")]
    prefixes.push("/snap".to_string());
    #[cfg(target_os = "macos")]
    {
        prefixes.push("/System".to_string());
        prefixes.push("/private/var/vm".to_string());
        prefixes.push("/Volumes".to_string());
    }
    prefixes
}

/// `path == prefix` or `path` starts with `prefix` + separator.
/// Boundary-aware: `/devfoo` is NOT under `/dev`.
fn is_under_prefix(path: &str, prefix: &str) -> bool {
    path == prefix || path.starts_with(&format!("{prefix}/"))
}

/// Build the set of excluded directory names (lowercased) for O(1) lookup:
/// the hard-coded list merged with the user's `search_exclude_dirs`.
pub fn build_excluded_names(extra: &[String]) -> HashSet<String> {
    let mut set: HashSet<String> = EXCLUDED_DIR_NAMES.iter().map(|s| s.to_string()).collect();
    for name in extra {
        let trimmed = name.trim().to_lowercase();
        if !trimmed.is_empty() {
            set.insert(trimmed);
        }
    }
    set
}

/// Configuration for one scan pass.
pub struct ScanConfig {
    /// Walk roots: `/` on Unix, drive roots on Windows.
    pub roots: Vec<PathBuf>,
    /// The index directory — never walked into (self-indexing guard).
    pub index_dir: PathBuf,
    /// Files larger than this (bytes) are skipped.
    pub max_size_bytes: u64,
    /// Include hidden (dot-) directories when true.
    pub include_hidden: bool,
    /// Additional directory names to exclude (from settings).
    pub extra_excludes: Vec<String>,
    /// Pseudo-filesystem prefixes to prune. Computed ONCE per scan (see
    /// [`excluded_path_prefixes`]) so the per-directory check stays cheap.
    pub path_prefixes: Vec<String>,
}

/// Why an eligible-extension file was not indexed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    /// Exceeded the size cap.
    Size,
    /// Not valid UTF-8.
    NonUtf8,
    /// Binary content (NUL byte in the first 8,000 bytes).
    Binary,
}

/// The outcome of checking one file's eligibility and, if eligible, reading it.
///
/// The variants keep the scan's counters honest: ineligibility is counted per
/// reason, I/O failures are counted as errors, and non-target files (the
/// overwhelming majority of entries on a whole-disk walk) are simply not
/// counted.
#[derive(Debug, Clone)]
pub enum ReadOutcome {
    /// Readable and eligible: (content with BOM stripped, size in bytes,
    /// mtime in milliseconds since the Unix epoch).
    Eligible {
        content: String,
        size: u64,
        mtime: i64,
    },
    /// Extension is not `.md`/`.txt` — not counted anywhere.
    NotTarget,
    /// Skipped for a specific reason (counted per reason).
    Skipped(SkipReason),
    /// I/O failure reading the file (counted as an error).
    Io,
}

/// True if a walkdir entry (a directory) should be pruned from the walk.
/// Never returns true for files — file eligibility is decided by
/// [`check_eligible_and_read`].
pub fn should_skip_dir(
    entry: &walkdir::DirEntry,
    config: &ScanConfig,
    excluded_names: &HashSet<String>,
) -> bool {
    let file_type = entry.file_type();
    if !file_type.is_dir() {
        return false;
    }

    let path = entry.path();

    // Never walk into the index directory itself.
    if path.starts_with(&config.index_dir) {
        return true;
    }

    // Platform pseudo-filesystem prefixes (checked before entering).
    // Computed once per scan in `config.path_prefixes`.
    let path_str = path.to_string_lossy();
    for prefix in &config.path_prefixes {
        if is_under_prefix(&path_str, prefix) {
            return true;
        }
    }

    let name = entry.file_name().to_string_lossy().to_lowercase();

    // Hard-coded + user-configured name excludes.
    if excluded_names.contains(&name) {
        return true;
    }

    // Hidden (dot) directories, unless enabled.
    if !config.include_hidden && name.starts_with('.') {
        return true;
    }

    false
}

/// Flatten all roots into a single filtered walk iterator (symlinks are not
/// followed; excluded directories are pruned with their subtrees).
pub fn walk_all<'a>(
    config: &'a ScanConfig,
    excluded_names: &'a HashSet<String>,
) -> impl Iterator<Item = walkdir::Result<walkdir::DirEntry>> + 'a {
    config.roots.iter().flat_map(move |root| {
        WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(move |entry| !should_skip_dir(entry, config, excluded_names))
    })
}

/// Check whether a file is eligible for indexing and, if so, read it.
///
/// The extension check comes first (no syscall needed), then the size cap is
/// checked against metadata before any read. See [`ReadOutcome`] for how the
/// scan's counters treat each outcome.
pub fn check_eligible_and_read(path: &Path, config: &ScanConfig) -> ReadOutcome {
    // Extension check (case-insensitive).
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if ext != "md" && ext != "txt" {
        return ReadOutcome::NotTarget;
    }

    // Metadata: size cap is an O(1) check before any read.
    let meta = match path.metadata() {
        Ok(m) => m,
        Err(_) => return ReadOutcome::Io,
    };
    let size = meta.len();
    if size > config.max_size_bytes {
        return ReadOutcome::Skipped(SkipReason::Size);
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0);

    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(_) => return ReadOutcome::Io,
    };

    // Strip a UTF-8 BOM if present.
    let payload = bytes
        .strip_prefix(&[0xEF, 0xBB, 0xBF])
        .unwrap_or(&bytes[..]);

    // Binary heuristic: NUL byte in the first 8,000 bytes (same as file.rs).
    if payload.iter().take(8000).any(|&b| b == 0) {
        return ReadOutcome::Skipped(SkipReason::Binary);
    }

    // tantivy requires UTF-8.
    let content = match std::str::from_utf8(payload) {
        Ok(c) => c,
        Err(_) => return ReadOutcome::Skipped(SkipReason::NonUtf8),
    };

    ReadOutcome::Eligible {
        content: content.to_string(),
        size,
        mtime,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// Create a tempdir plus a NON-hidden walk root inside it. (tempfile's
    /// own directory is dot-prefixed and would be pruned by the hidden-dir
    /// rule, so tests walk a plain "root" subdir instead.)
    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(&root).unwrap();
        (dir, root)
    }

    fn cfg(root: &Path, max_size: u64) -> ScanConfig {
        ScanConfig {
            roots: vec![root.to_path_buf()],
            index_dir: root.join("__index_never_created__"),
            max_size_bytes: max_size,
            include_hidden: false,
            extra_excludes: Vec::new(),
            path_prefixes: excluded_path_prefixes(),
        }
    }

    fn written_files(_root: &Path, config: &ScanConfig) -> Vec<String> {
        let excluded = build_excluded_names(&config.extra_excludes);
        let mut out = Vec::new();
        for entry in walk_all(config, &excluded) {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.ends_with(".md") && !name.ends_with(".txt") {
                continue;
            }
            if matches!(
                check_eligible_and_read(entry.path(), config),
                ReadOutcome::Eligible { .. }
            ) {
                out.push(entry.path().to_string_lossy().into_owned());
            }
        }
        out.sort();
        out
    }

    #[test]
    fn walk_finds_md_and_txt_only() {
        let (_dir, root) = setup();
        fs::write(root.join("a.md"), "x").unwrap();
        fs::write(root.join("b.txt"), "x").unwrap();
        fs::write(root.join("c.log"), "x").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        let names: Vec<String> = files
            .iter()
            .map(|p| p.rsplit('/').next().unwrap_or(p).to_string())
            .collect();
        assert_eq!(names, vec!["a.md", "b.txt"]);
    }

    #[test]
    fn walk_excludes_build_dir_names() {
        let (_dir, root) = setup();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/x.md"), "x").unwrap();
        fs::create_dir_all(root.join("TARGET")).unwrap();
        fs::write(root.join("TARGET/x.md"), "x").unwrap();
        fs::write(root.join("keep.md"), "x").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("keep.md"));
    }

    #[test]
    fn walk_excludes_hidden_dirs_by_default() {
        let (_dir, root) = setup();
        fs::create_dir_all(root.join(".cache")).unwrap();
        fs::write(root.join(".cache/x.md"), "x").unwrap();
        fs::write(root.join("visible.md"), "x").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("visible.md"));
    }

    #[test]
    fn walk_includes_hidden_dirs_when_enabled() {
        let (_dir, root) = setup();
        fs::create_dir_all(root.join(".notes")).unwrap();
        fs::write(root.join(".notes/x.md"), "x").unwrap();
        fs::write(root.join("visible.md"), "x").unwrap();
        let mut config = cfg(&root, 1024);
        config.include_hidden = true;
        let files = written_files(&root, &config);
        assert_eq!(files.len(), 2);
    }

    #[test]
    fn junk_dirs_excluded_even_with_hidden() {
        // .git/.svelte-kit/.cache are excluded regardless of include_hidden
        // (same precedence as the file tree's IGNORED_DIRS vs show_hidden).
        let (_dir, root) = setup();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/notes.md"), "x").unwrap();
        fs::write(root.join("keep.md"), "x").unwrap();
        let mut config = cfg(&root, 1024);
        config.include_hidden = true;
        let files = written_files(&root, &config);
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("keep.md"));
    }

    #[test]
    fn walk_excludes_index_dir() {
        let (_dir, root) = setup();
        let index_dir = root.join("search-index");
        fs::create_dir_all(&index_dir).unwrap();
        fs::write(index_dir.join("note.md"), "x").unwrap();
        fs::write(root.join("real.md"), "x").unwrap();
        let config = ScanConfig {
            index_dir: index_dir.clone(),
            ..cfg(&root, 1024)
        };
        let files = written_files(&root, &config);
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("real.md"));
    }

    #[test]
    fn walk_extension_case_insensitive() {
        let (_dir, root) = setup();
        fs::write(root.join("FILE.MD"), "x").unwrap();
        fs::write(root.join("File.Txt"), "x").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 2);
    }

    #[test]
    fn walk_size_cap_skips_large_files() {
        let (_dir, root) = setup();
        fs::write(root.join("big.md"), vec![b'x'; 4096]).unwrap();
        fs::write(root.join("small.md"), "x").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("small.md"));
    }

    #[test]
    fn walk_non_utf8_skipped() {
        let (_dir, root) = setup();
        fs::write(root.join("bad.txt"), [0xC3u8, 0x28]).unwrap();
        fs::write(root.join("good.txt"), "ok").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("good.txt"));
    }

    #[test]
    fn walk_binary_skipped() {
        let (_dir, root) = setup();
        fs::write(root.join("bin.txt"), b"abc\x00def").unwrap();
        fs::write(root.join("text.txt"), "ok").unwrap();
        let files = written_files(&root, &cfg(&root, 1024));
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("text.txt"));
    }

    #[test]
    fn walk_empty_file_eligible() {
        let (_dir, root) = setup();
        fs::write(root.join("empty.md"), "").unwrap();
        let config = cfg(&root, 1024);
        let ReadOutcome::Eligible {
            content,
            size,
            mtime: _,
        } = check_eligible_and_read(&root.join("empty.md"), &config)
        else {
            panic!("empty .md file must be eligible");
        };
        assert_eq!(content, "");
        assert_eq!(size, 0);
    }

    #[test]
    fn walk_symlink_loop_terminates() {
        let (_dir, root) = setup();
        let inner = root.join("inner");
        fs::create_dir_all(&inner).unwrap();
        fs::write(inner.join("a.md"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&inner, inner.join("loop")).unwrap();
        let config = cfg(&root, 1024);
        let excluded = build_excluded_names(&config.extra_excludes);
        // Must terminate (follow_links(false) — symlinked dirs are not entered).
        let count = walk_all(&config, &excluded).count();
        assert!(count < 100);
    }

    #[cfg(unix)]
    #[test]
    fn walk_permission_denied_skipped() {
        use std::os::unix::fs::PermissionsExt;
        let (_dir, root) = setup();
        let locked = root.join("locked");
        fs::create_dir_all(&locked).unwrap();
        fs::write(locked.join("secret.md"), "x").unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        fs::write(root.join("open.md"), "x").unwrap();
        let config = cfg(&root, 1024);
        // Must not panic; the readable file is still found.
        let files = written_files(&root, &config);
        let _ = fs::set_permissions(&locked, fs::Permissions::from_mode(0o755));
        assert!(files.iter().any(|p| p.ends_with("open.md")));
    }

    #[test]
    fn walk_extra_excludes_applied() {
        let (_dir, root) = setup();
        fs::create_dir_all(root.join("Games")).unwrap();
        fs::write(root.join("Games/notes.md"), "x").unwrap();
        fs::write(root.join("keep.md"), "x").unwrap();
        let mut config = cfg(&root, 1024);
        config.extra_excludes = vec!["games".into()];
        let files = written_files(&root, &config);
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("keep.md"));
    }

    #[test]
    fn read_strips_bom() {
        let (_dir, root) = setup();
        let p = root.join("bom.md");
        fs::write(&p, [0xEF, 0xBB, 0xBF, b'#']).unwrap();
        let config = cfg(&root, 1024);
        let ReadOutcome::Eligible { content, .. } = check_eligible_and_read(&p, &config) else {
            panic!("BOM-prefixed .md file must be eligible");
        };
        assert_eq!(content, "#");
    }

    #[test]
    fn prefix_matching_is_boundary_aware() {
        // "/devfoo" must not be treated as under "/dev".
        assert!(!is_under_prefix("/devfoo", "/dev"));
        assert!(is_under_prefix("/dev", "/dev"));
        assert!(is_under_prefix("/dev/sda", "/dev"));
    }

    #[test]
    fn pseudo_fs_prefixes_are_excluded() {
        let prefixes = excluded_path_prefixes();
        // Virtual filesystems must never be walked (reads can block).
        for p in ["/proc", "/sys", "/dev", "/run"] {
            assert!(
                prefixes.iter().any(|x| x.as_str() == p),
                "missing prefix {p}"
            );
        }
        assert!(is_under_prefix("/proc/self", "/proc"));
        #[cfg(target_os = "linux")]
        assert!(prefixes.iter().any(|x| x.as_str() == "/snap"));
    }

    #[test]
    fn build_excluded_names_merges_and_normalizes() {
        let set = build_excluded_names(&["  Games  ".into(), "".into(), "games".into()]);
        assert!(set.contains("games"));
        assert!(set.contains("node_modules"));
        // Empties dropped, no "  games  " entry.
        assert!(!set.contains("  games  "));
    }
}
