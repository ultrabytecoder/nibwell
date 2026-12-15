//! Application errors returned to the frontend over IPC.

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum AppError {
    #[error("not found: {0}")]
    NotFound(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("not a directory: {0}")]
    NotADirectory(String),
    #[error("io error: {0}")]
    Io(String),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("watcher error: {0}")]
    Watch(String),
    #[error("not a text file: {0}")]
    NotText(String),
    #[error("unsupported encoding (not valid UTF-8): {0}")]
    Encoding(String),
    #[error("updater error: {0}")]
    Update(String),
    #[error("search error: {0}")]
    Search(String),
    #[error("no terminal emulator found: {0}")]
    NoTerminal(String),
    /// The system clipboard does not contain an image (empty or text-only).
    /// The frontend maps this to a precise toast / silent abort, unlike the
    /// other variants which indicate a real failure.
    #[error("no image on the clipboard")]
    ClipboardNoImage,
    #[error("plugin error: {0}")]
    Plugin(String),
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        match e.kind() {
            std::io::ErrorKind::NotFound => AppError::NotFound(e.to_string()),
            std::io::ErrorKind::PermissionDenied => AppError::PermissionDenied(e.to_string()),
            _ => AppError::Io(e.to_string()),
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;
