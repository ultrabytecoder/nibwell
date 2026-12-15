//! Directory enumeration for the file tree.

use crate::errors::{AppError, AppResult};
use crate::types::TreeNode;
use std::path::{Path, PathBuf};

/// Directories that are never shown in the tree.
const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".svelte-kit",
    ".git",
    "__pycache__",
];

/// True when an entry should be hidden from the tree.
pub fn is_ignored(name: &str) -> bool {
    name.starts_with('.') || IGNORED_DIRS.contains(&name)
}

/// Enumerate a single directory level. Folders come first, then files,
/// each group sorted case-insensitively by name. With `show_hidden` the
/// dotfiles are included (junk dirs from `IGNORED_DIRS` stay hidden).
pub fn enumerate_dir(path: &Path, show_hidden: bool) -> AppResult<Vec<TreeNode>> {
    if !path.exists() {
        return Err(AppError::NotFound(path.display().to_string()));
    }
    if !path.is_dir() {
        return Err(AppError::NotADirectory(path.display().to_string()));
    }

    let mut entries: Vec<TreeNode> = Vec::new();
    for entry in std::fs::read_dir(path)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let ignored = if show_hidden {
            IGNORED_DIRS.contains(&name.as_str())
        } else {
            is_ignored(&name)
        };
        if ignored {
            continue;
        }
        let file_type = entry.file_type()?;
        entries.push(TreeNode {
            path: entry.path(),
            name,
            is_dir: file_type.is_dir(),
            children: None,
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

/// Top-level filesystem roots for the tree panel.
/// Linux/macOS: `/`; Windows: existing drive letters (A:\ .. Z:\).
pub fn fs_roots() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        (b'A'..=b'Z')
            .filter_map(|c| {
                let p = PathBuf::from(format!("{}:\\", c as char));
                p.exists().then_some(p)
            })
            .collect()
    }
    #[cfg(not(windows))]
    {
        vec![PathBuf::from("/")]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn empty_dir_returns_empty() {
        let dir = tempdir().unwrap();
        assert!(enumerate_dir(dir.path(), false).unwrap().is_empty());
    }

    #[test]
    fn folders_first_then_alpha() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("b.md"), "").unwrap();
        fs::create_dir(dir.path().join("zeta")).unwrap();
        fs::write(dir.path().join("a.md"), "").unwrap();
        fs::create_dir(dir.path().join("Alpha")).unwrap();

        let nodes = enumerate_dir(dir.path(), false).unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["Alpha", "zeta", "a.md", "b.md"]);
        assert!(nodes.iter().all(|n| n.children.is_none()));
    }

    #[test]
    fn ignores_hidden_and_ignored_dirs() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::create_dir(dir.path().join("node_modules")).unwrap();
        fs::write(dir.path().join(".DS_Store"), "").unwrap();
        fs::write(dir.path().join("keep.md"), "").unwrap();

        let nodes = enumerate_dir(dir.path(), false).unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["keep.md"]);

        // show_hidden reveals dotfiles but keeps junk dirs hidden
        // (`.git` is in IGNORED_DIRS and stays invisible); files sort
        // alphabetically (dirs would come first, but none are visible).
        let nodes = enumerate_dir(dir.path(), true).unwrap();
        let names: Vec<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec![".DS_Store", "keep.md"]);
    }

    #[test]
    fn missing_path_is_not_found() {
        let err = enumerate_dir(Path::new("/nonexistent-nibwell-test"), false).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }
}
