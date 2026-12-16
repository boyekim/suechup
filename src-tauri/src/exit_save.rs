//! Keep the three editors read-only while an update or uninstall is in progress.
use super::{PendingExit, QuitState};
use std::{
    collections::HashSet,
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::{sync::oneshot, time::timeout};

const PANES: [&str; 3] = ["todo", "inbox", "notes"];

pub struct SaveRequest {
    id: u32,
    pending: HashSet<&'static str>,
    done: Option<oneshot::Sender<bool>>,
}

impl SaveRequest {
    fn new(id: u32) -> (Self, oneshot::Receiver<bool>) {
        let (done, result) = oneshot::channel();
        (
            Self {
                id,
                pending: PANES.into_iter().collect(),
                done: Some(done),
            },
            result,
        )
    }

    fn acknowledge(&mut self, id: u32, pane: &str, saved: bool) {
        if id != self.id || !self.pending.remove(pane) {
            return;
        }
        if !saved || self.pending.is_empty() {
            if let Some(done) = self.done.take() {
                let _ = done.send(saved);
            }
        }
    }
}

#[tauri::command]
pub fn acknowledge_exit(window: WebviewWindow, state: State<'_, QuitState>, id: u32, saved: bool) {
    if let Ok(mut pending) = state.0.lock() {
        if let Some(PendingExit::Saving(request)) = pending.as_mut() {
            request.acknowledge(id, window.label(), saved);
        }
    }
}

/// Leave the editors locked on success. Call cancel if the operation fails.
pub async fn prepare(app: &AppHandle) -> Result<u32, &'static str> {
    static NEXT_ID: AtomicU32 = AtomicU32::new(1);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let state = app.state::<QuitState>();
    let (request, result) = SaveRequest::new(id);
    {
        let mut pending = state
            .0
            .lock()
            .map_err(|_| "종료 상태를 확인하지 못했어요.")?;
        if pending.is_some() {
            return Err("다른 작업이 진행 중이에요. 잠시 후 다시 시도해 주세요.");
        }
        *pending = Some(PendingExit::Saving(request));
    }

    if app.emit("suechup:prepare-exit", id).is_ok()
        && matches!(timeout(Duration::from_secs(15), result).await, Ok(Ok(true)))
    {
        Ok(id)
    } else {
        cancel(app, id);
        Err("세 포스트잇의 저장을 확인하지 못해 작업을 멈췄어요. 메모를 확인한 뒤 다시 시도해 주세요.")
    }
}

pub fn cancel(app: &AppHandle, id: u32) {
    if let Ok(mut pending) = app.state::<QuitState>().0.lock() {
        if matches!(pending.as_ref(), Some(PendingExit::Saving(request)) if request.id == id) {
            *pending = None;
        }
    }
    let _ = app.emit("suechup:cancel-exit", id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_all_three_distinct_windows_in_the_current_attempt() {
        let (mut request, mut result) = SaveRequest::new(2);
        for pane in ["todo", "todo", "inbox", "unknown"] {
            request.acknowledge(2, pane, true);
        }
        request.acknowledge(1, "notes", true);
        assert!(result.try_recv().is_err());
        request.acknowledge(2, "notes", true);
        assert!(result.try_recv().unwrap());
    }

    #[test]
    fn save_failure_aborts_even_if_other_windows_succeed() {
        let (mut request, mut result) = SaveRequest::new(1);
        request.acknowledge(1, "inbox", false);
        request.acknowledge(1, "todo", true);
        request.acknowledge(1, "notes", true);
        assert!(!result.try_recv().unwrap());
    }
}
