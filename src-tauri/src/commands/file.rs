//! File reading commands and image import helpers.

use crate::errors::{AppError, AppResult};
use crate::types::{FileContent, FileMeta};
use std::path::{Component, Path, PathBuf};

/// A NUL byte in the leading window marks the file as binary.
const BINARY_WINDOW: usize = 8000;

fn is_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_WINDOW).any(|&b| b == 0)
}

/// Read a text file. Rejects binary files and files that are not valid UTF-8.
#[tauri::command]
pub fn read_file(path: String) -> AppResult<FileContent> {
    let path = PathBuf::from(path);
    let label = path.display().to_string();
    let meta = path
        .metadata()
        .map_err(|_| AppError::NotFound(label.clone()))?;
    if !meta.is_file() {
        return Err(AppError::NotFound(label.clone()));
    }
    let bytes = std::fs::read(&path)?;

    if is_binary(&bytes) {
        return Err(AppError::NotText(label.clone()));
    }

    // Strip a UTF-8 BOM if present.
    let payload = bytes
        .strip_prefix(&[0xEF, 0xBB, 0xBF])
        .unwrap_or(&bytes[..]);
    let content = match std::str::from_utf8(payload) {
        Ok(s) => s.to_string(),
        Err(_) => return Err(AppError::Encoding(label)),
    };

    let modified = meta
        .modified()
        .ok()
        .and_then(|t| {
            let ms = t
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .and_then(|d| i64::try_from(d.as_millis()).ok())?;
            chrono::DateTime::from_timestamp_millis(ms).map(|dt| dt.to_rfc3339())
        })
        .unwrap_or_default();

    Ok(FileContent {
        content,
        encoding: "utf-8".into(),
        metadata: FileMeta {
            size: meta.len(),
            modified,
        },
    })
}

/// Read a file as raw bytes (used to copy imported images).
#[tauri::command]
pub fn read_file_bytes(path: String) -> AppResult<Vec<u8>> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err(AppError::NotFound(path));
    }
    Ok(std::fs::read(p)?)
}

/// Write image bytes to `{dir}/{uuid}.{ext}` and return the bare filename
/// (the document-relative path to store in Markdown). Shared by
/// `save_image` and `save_clipboard_image` so naming and extension
/// sanitization stay identical.
fn write_image_file(dir: &Path, data: &[u8], ext: &str) -> AppResult<String> {
    let clean: String = ext
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let ext = if clean.is_empty() { "png" } else { clean.as_str() };
    let name = format!("{}.{}", uuid::Uuid::new_v4(), ext);
    std::fs::write(dir.join(&name), data)?;
    Ok(name)
}

/// Save image bytes to `{base_dir}/{uuid}.{ext}` (next to the document, no
/// subfolder) and return the document-relative path to store in Markdown.
#[tauri::command]
pub fn save_image(base_dir: String, data: Vec<u8>, ext: String) -> AppResult<String> {
    let base = PathBuf::from(&base_dir);
    if !base.is_dir() {
        return Err(AppError::NotFound(base_dir));
    }
    write_image_file(&base, &data, &ext)
}

/// Encode raw RGBA pixels (row-major, `width * height * 4` bytes) as PNG.
/// Pure function — no I/O, no clipboard — so it is unit-testable without a
/// display server.
fn encode_rgba_to_png(rgba: &[u8], width: u32, height: u32) -> AppResult<Vec<u8>> {
    let img = image::RgbaImage::from_raw(width, height, rgba.to_vec()).ok_or_else(|| {
        AppError::Io(format!(
            "RGBA buffer size {} does not match width×height×4 ({}×{}×4 = {})",
            rgba.len(),
            width,
            height,
            width as usize * height as usize * 4
        ))
    })?;
    let mut buf = Vec::new();
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut std::io::Cursor::new(&mut buf), image::ImageFormat::Png)
        .map_err(|e| AppError::Io(format!("PNG encode failed: {e}")))?;
    Ok(buf)
}

/// Map arboard errors to AppError, preserving the "no image on the
/// clipboard" case (`ContentNotAvailable` — empty clipboard or text-only)
/// so the frontend can distinguish it from a real clipboard failure.
fn map_arboard_error(e: arboard::Error) -> AppError {
    match e {
        arboard::Error::ContentNotAvailable => AppError::ClipboardNoImage,
        arboard::Error::ClipboardNotSupported => {
            AppError::Io("Clipboard not supported on this platform".into())
        }
        arboard::Error::ClipboardOccupied => {
            AppError::Io("Clipboard is locked by another process".into())
        }
        arboard::Error::ConversionFailure => {
            AppError::Io("Clipboard image format conversion failed".into())
        }
        arboard::Error::Unknown { description } => AppError::Io(description),
        // `arboard::Error` is `#[non_exhaustive]` — future variants map to a
        // generic failure rather than "no image".
        _ => AppError::Io("Clipboard image read failed".into()),
    }
}

/// Read the image currently on the OS clipboard, encode it as PNG, save it
/// to `{base_dir}/{uuid}.png` (next to the document), and return the
/// document-relative filename.
///
/// Uses `arboard` directly (not the clipboard-manager plugin wrapper) so the
/// `ContentNotAvailable` error variant survives for precise frontend toasts
/// — the plugin collapses arboard errors into a string.
///
/// The clipboard read runs entirely in a `spawn_blocking` task: arboard must
/// not be called on the Tauri main thread (deadlock risk on Linux), and the
/// `arboard::Clipboard` is created and dropped inside the closure so it
/// never crosses a thread boundary. No pixel data crosses IPC — only the
/// resulting filename is returned.
#[tauri::command]
pub async fn save_clipboard_image(base_dir: String) -> AppResult<String> {
    let base = PathBuf::from(&base_dir);
    if !base.is_dir() {
        return Err(AppError::NotFound(base_dir));
    }
    let png = tauri::async_runtime::spawn_blocking(move || -> AppResult<Vec<u8>> {
        let mut cb = arboard::Clipboard::new().map_err(map_arboard_error)?;
        let img = cb.get_image().map_err(map_arboard_error)?;
        let rgba: Vec<u8> = img.bytes.to_vec();
        encode_rgba_to_png(&rgba, img.width as u32, img.height as u32)
    })
    .await
    .map_err(|e| AppError::Io(format!("Task join error: {e}")))??;
    write_image_file(&base, &png, "png")
}

/// Collapse `.`/`..` components without touching the filesystem.
fn normalize(p: &Path) -> PathBuf {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                if matches!(stack.last(), Some(Component::Normal(_))) {
                    stack.pop();
                }
                // `..` at the root is a no-op (cannot go higher).
            }
            Component::CurDir => {}
            other => stack.push(other),
        }
    }
    stack.iter().fold(PathBuf::new(), |mut acc, c| {
        acc.push(c.as_os_str());
        acc
    })
}

/// Containment check for the resolved path. On Windows filesystems are
/// case-insensitive, but `Path::starts_with` compares components
/// case-sensitively — a markdown-relative path like `..\DOCS\x.png` from
/// base `C:\Docs` would be rejected even though it stays inside. Fold the
/// case before comparing (non-Windows filesystems are case-sensitive, so
/// no folding there).
fn is_inside(base: &Path, joined: &Path) -> bool {
    #[cfg(windows)]
    {
        let fold = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
        fold(joined).starts_with(fold(base))
    }
    #[cfg(not(windows))]
    {
        joined.starts_with(base)
    }
}

/// Resolve a Markdown-relative path against `base_dir`. Rejects absolute
/// paths and anything that resolves outside of `base_dir`.
#[tauri::command]
pub fn resolve_image_path(base_dir: String, relative: String) -> AppResult<String> {
    let base_raw = PathBuf::from(&base_dir);
    let rel_raw = PathBuf::from(&relative);
    if rel_raw.is_absolute() {
        return Err(AppError::InvalidPath(relative));
    }
    let base = normalize(&base_raw);
    let joined = normalize(&base.join(&rel_raw));
    if !is_inside(&base, &joined) {
        return Err(AppError::InvalidPath(format!(
            "'{relative}' resolves outside of '{base_dir}'"
        )));
    }
    Ok(joined.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_valid_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        std::fs::write(&p, "# Hello\n\n* world").unwrap();
        let c = read_file(p.display().to_string()).unwrap();
        assert_eq!(c.content, "# Hello\n\n* world");
        assert_eq!(c.encoding, "utf-8");
        assert!(c.metadata.size > 0);
    }

    #[test]
    fn strips_bom() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("bom.md");
        std::fs::write(&p, [0xEF, 0xBB, 0xBF, b'x']).unwrap();
        let c = read_file(p.display().to_string()).unwrap();
        assert_eq!(c.content, "x");
    }

    #[test]
    fn empty_file_is_ok() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("empty.md");
        std::fs::write(&p, b"").unwrap();
        let c = read_file(p.display().to_string()).unwrap();
        assert!(c.content.is_empty());
        assert_eq!(c.metadata.size, 0);
    }

    #[test]
    fn missing_file_is_not_found() {
        let err = read_file("/nonexistent-nibwell-file.md".into()).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn binary_file_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("bin.dat");
        std::fs::write(&p, b"abc\x00def").unwrap();
        let err = read_file(p.display().to_string()).unwrap_err();
        assert!(matches!(err, AppError::NotText(_)));
    }

    #[test]
    fn invalid_utf8_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("latin1.md");
        // 0xC3 starts a 2-byte UTF-8 sequence, 0x28 is not a valid continuation byte.
        std::fs::write(&p, [0xC3, 0x28]).unwrap();
        let err = read_file(p.display().to_string()).unwrap_err();
        assert!(matches!(err, AppError::Encoding(_)));
    }

    #[test]
    fn read_file_bytes_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("img.png");
        let bytes: Vec<u8> = vec![0x89, 0x50, 0x4E, 0x47, 0x00, 0x01, 0x02];
        std::fs::write(&p, &bytes).unwrap();
        let out = read_file_bytes(p.display().to_string()).unwrap();
        assert_eq!(out, bytes);
    }

    #[test]
    fn read_file_bytes_missing_is_not_found() {
        let err = read_file_bytes("/nonexistent-nibwell-img.png".into()).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn save_image_writes_file_in_doc_dir_and_returns_relative_path() {
        let dir = tempfile::tempdir().unwrap();
        let rel = save_image(
            dir.path().display().to_string(),
            vec![1, 2, 3],
            "PNG".into(),
        )
        .unwrap();
        // Bare filename — the file lives directly in the doc dir, not in
        // an `assets/` subfolder.
        assert!(!rel.contains('/'), "relative path must not contain '/', got {rel}");
        assert!(rel.ends_with(".png"), "extension must be lowercased, got {rel}");
        let abs = dir.path().join(&rel);
        assert!(abs.is_file(), "image file must exist at {abs:?}");
        assert_eq!(std::fs::read(&abs).unwrap(), vec![1, 2, 3]);
        // No `assets` subdirectory must be created; exactly one file exists.
        let entries: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            !entries.iter().any(|e| e == "assets"),
            "no assets/ dir should be created, got {entries:?}"
        );
        assert_eq!(
            entries.len(),
            1,
            "exactly one file should exist, got {entries:?}"
        );
    }

    #[test]
    fn save_image_sanitizes_extension_and_defaults_empty() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().display().to_string();
        let r1 = save_image(base.clone(), vec![1], "..weird..ext".into()).unwrap();
        assert!(r1.ends_with(".weirdext"), "got {r1}");
        let r2 = save_image(base, vec![1], "".into()).unwrap();
        assert!(r2.ends_with(".png"), "got {r2}");
    }

    #[test]
    fn save_image_missing_base_fails() {
        let err =
            save_image("/nonexistent-nibwell-base".into(), vec![1], "png".into()).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn write_image_file_writes_and_returns_filename() {
        let dir = tempfile::tempdir().unwrap();
        let name = write_image_file(dir.path(), &[1, 2, 3], "png").unwrap();
        assert!(name.ends_with(".png"), "got {name}");
        assert!(name.len() > 4, "name must carry a UUID, got {name}");
        let abs = dir.path().join(&name);
        assert!(abs.is_file());
        assert_eq!(std::fs::read(&abs).unwrap(), vec![1, 2, 3]);
    }

    #[test]
    fn write_image_file_sanitizes_extension() {
        let dir = tempfile::tempdir().unwrap();
        let name = write_image_file(dir.path(), &[0], "..weird..ext").unwrap();
        assert!(name.ends_with(".weirdext"), "got {name}");
    }

    #[test]
    fn write_image_file_defaults_empty_extension_to_png() {
        let dir = tempfile::tempdir().unwrap();
        let name = write_image_file(dir.path(), &[0], "").unwrap();
        assert!(name.ends_with(".png"), "got {name}");
    }

    #[test]
    fn encode_rgba_to_png_produces_valid_png() {
        use image::GenericImageView;
        // 2×2 image, all red pixels.
        let rgba = vec![
            255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255,
        ];
        let png = encode_rgba_to_png(&rgba, 2, 2).unwrap();
        assert_eq!(
            &png[..8],
            &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
            "PNG magic bytes"
        );
        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap();
        assert_eq!(decoded.width(), 2);
        assert_eq!(decoded.height(), 2);
        let px = decoded.get_pixel(1, 1);
        assert_eq!((px[0], px[1], px[2], px[3]), (255, 0, 0, 255));
    }

    #[test]
    fn encode_rgba_to_png_rejects_size_mismatch() {
        let rgba = vec![0u8; 8]; // claims 2×2 (needs 16 bytes)
        let err = encode_rgba_to_png(&rgba, 2, 2).unwrap_err();
        assert!(matches!(err, AppError::Io(_)));
    }

    #[test]
    fn map_arboard_content_not_available() {
        let err = map_arboard_error(arboard::Error::ContentNotAvailable);
        assert!(matches!(err, AppError::ClipboardNoImage));
    }

    #[test]
    fn map_arboard_other_errors_become_io() {
        let err = map_arboard_error(arboard::Error::ClipboardOccupied);
        assert!(matches!(err, AppError::Io(_)));
        let err = map_arboard_error(arboard::Error::Unknown {
            description: "test".into(),
        });
        assert!(matches!(err, AppError::Io(s) if s == "test"));
    }

    #[test]
    fn save_clipboard_image_missing_base_fails_without_touching_clipboard() {
        // The base-dir check happens before the clipboard read, so this test
        // works without a display server.
        let rt = tokio::runtime::Runtime::new().unwrap();
        let err = rt
            .block_on(save_clipboard_image("/nonexistent-nibwell-dir".into()))
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    #[ignore = "requires a display server and an image on the clipboard"]
    fn save_clipboard_image_reads_and_saves() {
        let dir = tempfile::tempdir().unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let name = rt
            .block_on(save_clipboard_image(dir.path().display().to_string()))
            .unwrap();
        assert!(name.ends_with(".png"), "got {name}");
        assert!(dir.path().join(&name).is_file());
    }

    #[test]
    fn resolve_image_path_joins_and_normalizes() {
        let r = resolve_image_path("/docs".into(), "assets/x.png".into()).unwrap();
        assert_eq!(r, "/docs/assets/x.png");
        let r = resolve_image_path("/docs".into(), "a/../x.png".into()).unwrap();
        assert_eq!(r, "/docs/x.png");
        let r = resolve_image_path("/a/b".into(), "img/../img/x.png".into()).unwrap();
        assert_eq!(r, "/a/b/img/x.png");
    }

    #[test]
    fn resolve_image_path_stays_inside_base() {
        // Collapsing `sub/../` keeps the result inside the base.
        let r = resolve_image_path("/a/b".into(), "sub/../x.png".into()).unwrap();
        assert_eq!(r, "/a/b/x.png");
        // A single `..` from the base itself points outside → error.
        let err = resolve_image_path("/a/b/c".into(), "../x.png".into());
        assert!(matches!(err, Err(AppError::InvalidPath(_))));
    }

    #[test]
    #[cfg(windows)]
    fn resolve_image_path_case_insensitive_on_windows() {
        // Windows filesystems are case-insensitive, so `..\DOCS\x.png` from
        // base `C:\Docs` stays inside the base and must not be rejected.
        let r = resolve_image_path("C:\\Docs".into(), "..\\DOCS\\x.png".into()).unwrap();
        assert_eq!(r, "C:\\DOCS\\x.png");
    }

    #[test]
    fn resolve_image_path_rejects_escape() {
        let err = resolve_image_path("/docs".into(), "../outside.png".into());
        assert!(matches!(err, Err(AppError::InvalidPath(_))));
        let err = resolve_image_path("docs".into(), "../../x.png".into());
        assert!(matches!(err, Err(AppError::InvalidPath(_))));
    }

    #[test]
    fn resolve_image_path_rejects_absolute() {
        #[cfg(windows)]
        let abs = "C:\\img.png";
        #[cfg(not(windows))]
        let abs = "/etc/passwd";
        let err = resolve_image_path("/docs".into(), abs.to_string());
        assert!(matches!(err, Err(AppError::InvalidPath(_))));
    }
}
