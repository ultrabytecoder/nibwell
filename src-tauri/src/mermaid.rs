//! Mermaid preview + edit window state.
//!
//! The preview (`/mermaid-view`) renders one diagram in a child window. The
//! main window stores the current payload here and pushes it to the child
//! window via the `mermaid-updated` event; on mount the child pulls the
//! initial payload with [`get_mermaid_preview`] so no event can be missed
//! (a `listen` before the fetch would also work, but a fresh window cannot
//! be relied upon to have registered its listener before the main window
//! emits).
//!
//! The edit (`/mermaid-edit`) window shares the same race-free pattern with
//! its own singleton: the main window writes the source before spawning the
//! window and the child pulls it on mount with [`get_mermaid_edit`]. The
//! edit draft never leaves the child window — only the committed source
//! travels through this state.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::State;

/// Payload shown in the full-screen preview window.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MermaidPreviewPayload {
    pub source: String,
}

/// The singleton holding the currently previewed diagram.
#[derive(Default)]
pub struct MermaidPreviewState {
    current: Mutex<Option<MermaidPreviewPayload>>,
}

#[tauri::command]
pub fn set_mermaid_preview(
    state: State<'_, MermaidPreviewState>,
    source: String,
) -> Result<(), String> {
    let mut guard = state.current.lock();
    *guard = Some(MermaidPreviewPayload { source });
    Ok(())
}

/// The currently-previewed payload, or `None` if nothing has been opened yet.
#[tauri::command]
pub fn get_mermaid_preview(state: State<'_, MermaidPreviewState>) -> Option<MermaidPreviewPayload> {
    state.current.lock().clone()
}

/// Payload shown in the full-window mermaid edit window.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MermaidEditPayload {
    pub source: String,
}

/// The singleton holding the diagram being edited in the full-window edit
/// window. Replaced on every double-click / reload.
#[derive(Default)]
pub struct MermaidEditState {
    current: Mutex<Option<MermaidEditPayload>>,
}

#[tauri::command]
pub fn set_mermaid_edit(state: State<'_, MermaidEditState>, source: String) -> Result<(), String> {
    let mut guard = state.current.lock();
    *guard = Some(MermaidEditPayload { source });
    Ok(())
}

/// The currently-edited payload, or `None` if nothing has been opened yet.
#[tauri::command]
pub fn get_mermaid_edit(state: State<'_, MermaidEditState>) -> Option<MermaidEditPayload> {
    state.current.lock().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get_mermaid_preview_state(state: &MermaidPreviewState) -> Option<MermaidPreviewPayload> {
        state.current.lock().clone()
    }

    #[test]
    fn payload_round_trip() {
        let state = MermaidPreviewState::default();
        assert!(get_mermaid_preview_state(&state).is_none());

        {
            let mut guard = state.current.lock();
            *guard = Some(MermaidPreviewPayload {
                source: "graph TD\n    A --> B\n".to_string(),
            });
        }

        let payload = get_mermaid_preview_state(&state).expect("payload must be set");
        assert_eq!(payload.source, "graph TD\n    A --> B\n");
    }

    #[test]
    fn overwrite_replaces_previous_payload() {
        let state = MermaidPreviewState::default();
        {
            let mut guard = state.current.lock();
            *guard = Some(MermaidPreviewPayload {
                source: "graph TD\n    A --> B\n".to_string(),
            });
            *guard = Some(MermaidPreviewPayload {
                source: "sequenceDiagram\n    A->>B: hi\n".to_string(),
            });
        }

        let payload = get_mermaid_preview_state(&state).expect("payload must be set");
        assert_eq!(payload.source, "sequenceDiagram\n    A->>B: hi\n");
    }

    #[test]
    fn edit_payload_round_trip() {
        let state = MermaidEditState::default();
        assert!(state.current.lock().clone().is_none());

        {
            let mut guard = state.current.lock();
            *guard = Some(MermaidEditPayload {
                source: "graph TD\n    A --> B\n".to_string(),
            });
        }

        let payload = state.current.lock().clone().expect("payload must be set");
        assert_eq!(payload.source, "graph TD\n    A --> B\n");
    }

    #[test]
    fn edit_overwrite_replaces_previous_payload() {
        let state = MermaidEditState::default();
        {
            let mut guard = state.current.lock();
            *guard = Some(MermaidEditPayload {
                source: "graph TD\n    A --> B\n".to_string(),
            });
            *guard = Some(MermaidEditPayload {
                source: "sequenceDiagram\n    A->>B: hi\n".to_string(),
            });
        }

        let payload = state.current.lock().clone().expect("payload must be set");
        assert_eq!(payload.source, "sequenceDiagram\n    A->>B: hi\n");
    }
}
