//! Atomic (tmp + rename) file-write helpers shared by the write command and
//! the filesystem watcher.
//!
//! `write_file` saves through a temp file that is renamed into place. At the
//! OS level that makes a plain "write" look like a *rename of the target
//! path* to filesystem watchers. The watcher uses `is_own_atomic_save` to
//! recognize its own saves so they are reported as modifications instead of
//! external renames (an external rename would mark the open tab as moved).

use std::path::{Path, PathBuf};

/// Suffix of atomic-save temp file names.
pub const TMP_SUFFIX: &str = ".nibwell-tmp";

/// The temp file name used by `write_file` when saving `target`.
pub fn tmp_path_for(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    target.with_file_name(format!(".{name}{TMP_SUFFIX}"))
}

/// True when `path` is one of our atomic-save temp files (named
/// `.{name}.nibwell-tmp`): an internal scratch file the frontend should
/// never see.
pub fn is_tmp_file(path: &Path) -> bool {
    path.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
        n.starts_with('.') && n.ends_with(TMP_SUFFIX) && n.len() > TMP_SUFFIX.len() + 1
    })
}

/// True when `old` is the temp file our own `write_file` creates for `new`
/// (same directory, named `.{new's name}.nibwell-tmp`), i.e. the rename
/// `old -> new` is the app's own atomic save, not an external rename of
/// `new`.
pub fn is_own_atomic_save(old: &Path, new: &Path) -> bool {
    tmp_path_for(new) == old
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tmp_path_pattern() {
        let t = PathBuf::from("/docs/notes.md");
        assert_eq!(
            tmp_path_for(&t),
            PathBuf::from("/docs/.notes.md.nibwell-tmp")
        );
    }

    #[test]
    fn recognizes_own_save() {
        let new = PathBuf::from("/docs/notes.md");
        let old = tmp_path_for(&new);
        assert!(is_own_atomic_save(&old, &new));
    }

    #[test]
    fn rejects_other_renames() {
        let new = PathBuf::from("/docs/notes.md");
        // A different source file renamed onto the target.
        assert!(!is_own_atomic_save(&PathBuf::from("/docs/other.md"), &new));
        // Same file "renamed" onto itself (a backend artifact).
        assert!(!is_own_atomic_save(&new, &new));
        // The tmp file of a *different* target in the same directory.
        assert!(!is_own_atomic_save(
            &PathBuf::from("/docs/.other.md.nibwell-tmp"),
            &new
        ));
    }

    #[test]
    fn tmp_file_detection() {
        assert!(is_tmp_file(&PathBuf::from("/docs/.notes.md.nibwell-tmp")));
        assert!(is_tmp_file(&PathBuf::from("/docs/.a.nibwell-tmp")));
        // A regular file, even with the suffix words in it, is not a tmp file.
        assert!(!is_tmp_file(&PathBuf::from("/docs/notes.md")));
        assert!(!is_tmp_file(&PathBuf::from("/docs/.nibwell-tmp")));
        // Not hidden → not our tmp naming.
        assert!(!is_tmp_file(&PathBuf::from("/docs/notes.nibwell-tmp")));
    }
}
