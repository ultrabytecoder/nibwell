# Nibwell

Cross-platform Markdown WYSIWYG editor built with [Tauri v2](https://tauri.app)
(Rust backend) + [SvelteKit](https://svelte.dev) 5 + TypeScript.

The file panel is a full-filesystem tree browser (lazy enumeration, virtualized,
live updates via a debounced filesystem watcher that tracks expanded folders).

## Requirements (Linux)

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev build-essential
```

See <https://tauri.app/start/prerequisites/> for macOS/Windows.

## Development

```sh
npm install
npm run tauri dev
```

## Checks

```sh
npm run check        # svelte-check (TS + Svelte)
npm run lint         # eslint (flat config, svelte + TS)
npm run format:check # prettier
npm run test         # vitest (frontend unit tests)
cargo test           # run in src-tauri (Rust unit tests)
cargo clippy -- -D warnings
```

## Known limitations

- **BOM is dropped on save.** Plain-text files are read as a UTF-8 string and
  written back as UTF-8; a leading UTF-8 BOM (`EF BB BF`) is not preserved.
  Line endings are preserved (CRLF files are normalized to LF in the editor and
  restored to CRLF on save), and file permission bits (e.g. the executable bit
  of a `.sh` script) are preserved, but the BOM is lost after the first save.
  This is a documented v1 limitation.
- **Binary / non-UTF-8 files are not editable.** Such files are detected on read
  (`NotText` / `Encoding`) and shown as "Preview not available" rather than a
  text editor.

## Layout

```
src/lib/ipc/        typed IPC wrappers (commands + events) + shared types
src/lib/stores/     Svelte 5 runes stores (file tree)
src/lib/components/ FileTree, TreeToolbar (… Editor later)
src/lib/utils/      virtualization helper
src/routes/         SPA page (sidebar + editor pane)
src-tauri/src/      tree.rs (enumeration), watcher.rs (notify + debounce),
                    commands/fs.rs (IPC), state.rs, errors.rs, types.rs
plans/              implementation progress
```
