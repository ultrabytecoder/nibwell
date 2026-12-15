//! IPC payload types shared with the frontend.
//! Mirror: `src/lib/ipc/types.ts`.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// A single file-tree entry. `children == None` means "not enumerated yet".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub path: PathBuf,
    pub name: String,
    pub is_dir: bool,
    pub children: Option<Vec<TreeNode>>,
}

/// A debounced filesystem change event.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEvent {
    pub path: PathBuf,
    pub kind: FsEventKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FsEventKind {
    Created,
    Modified,
    Removed,
    Renamed,
}

/// Metadata about a file on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub size: u64,
    /// Last modification time, ISO 8601 (UTC).
    pub modified: String,
}

/// Content of a text file read from disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: String,
    pub encoding: String,
    pub metadata: FileMeta,
}

/// How a file matched in a global search.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SearchMatchKind {
    /// A query term matched the file name (exact word or prefix).
    Name,
    /// A query term matched a directory-name segment of the path.
    Path,
    /// A query term matched the file content only.
    Content,
}

/// One global-search result.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// Absolute path to the file.
    pub path: PathBuf,
    /// File name (last path component).
    pub name: String,
    /// How the file matched.
    pub match_kind: SearchMatchKind,
    /// Snippet text (content matches only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    /// Line number of the first match, 1-based (content matches only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// File size in bytes.
    pub size: u64,
    /// Last modification time, ISO 8601 (UTC).
    pub modified: String,
}
