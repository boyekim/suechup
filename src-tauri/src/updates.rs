use super::{PendingExit, QuitState};
use semver::Version;
use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};
use tauri::{menu::MenuItem, AppHandle, Emitter, Manager, State, WebviewWindow, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::{
    sync::{oneshot, Mutex},
    time::{sleep, timeout},
};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const CHECK: &str = "업데이트 확인…";
const PANES: [&str; 3] = ["todo", "inbox", "notes"];

struct CheckMenu(Mutex<MenuItem<Wry>>);

pub fn setup(app: &tauri::App) -> tauri::Result<MenuItem<Wry>> {
    app.handle().plugin(tauri_plugin_dialog::init())?;
    app.handle()
        .plugin(tauri_plugin_updater::Builder::new().build())?;
    let menu = MenuItem::with_id(app, "check-updates", CHECK, true, None::<&str>)?;
    app.manage(CheckMenu(Mutex::new(menu.clone())));
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        sleep(Duration::from_secs(10)).await;
        loop {
            check(&handle, false);
            sleep(DAY).await;
        }
    });
    Ok(menu)
}

pub fn check(app: &AppHandle, manual: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<CheckMenu>();
        let Ok(menu) = state.0.try_lock() else { return };
        let _ = menu.set_enabled(false);
        let _ = menu.set_text("업데이트 확인 중…");
        if let Err(message) = run(&app, manual, &menu).await {
            app.dialog()
                .message(message)
                .title("쑤첩 업데이트")
                .show(|_| {});
        }
        let _ = menu.set_text(CHECK);
        let _ = menu.set_enabled(true);
    });
}

fn newer_stable(current: &Version, next: &Version) -> bool {
    next.pre.is_empty() && next.build.is_empty() && next.cmp_precedence(current).is_gt()
}

fn deferred(path: &Path, version: &str) -> bool {
    fs::read_to_string(path).is_ok_and(|v| v == version)
        && fs::metadata(path)
            .and_then(|m| m.modified())
            .is_ok_and(|when| when.elapsed().is_ok_and(|age| age < DAY))
}

async fn run(app: &AppHandle, manual: bool, menu: &MenuItem<Wry>) -> Result<(), &'static str> {
    let updater = app
        .updater_builder()
        .version_comparator(|current, release| newer_stable(&current, &release.version))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "업데이트 설정을 확인하지 못했어요.")?;
    let mut update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) if manual => {
            app.dialog()
                .message(format!(
                    "최신 버전을 사용하고 있어요. (v{})",
                    app.package_info().version
                ))
                .title("쑤첩 업데이트")
                .show(|_| {});
            return Ok(());
        }
        Err(_) if manual => return Err("새 버전을 확인하지 못했어요. 잠시 후 다시 시도해 주세요."),
        _ => return Ok(()), // An offline launch should stay quiet.
    };
    let path = app
        .path()
        .app_data_dir()
        .map_err(|_| "설정 폴더를 찾지 못했어요.")?
        .join("deferred-update");
    if !manual && deferred(&path, &update.version) {
        return Ok(());
    }
    let expected = format!(
        "https://github.com/boyekim/suechup/releases/download/v{}/",
        update.version
    );
    if !update.download_url.as_str().starts_with(&expected) {
        return Err("공식 업데이트 파일을 찾지 못했어요.");
    }

    let (answer, response) = oneshot::channel();
    let _ = menu.set_text("업데이트 대기 중…");
    let mut message = format!(
        "쑤첩 v{} → v{}\n\n업데이트하면 메모를 저장하고 앱을 다시 시작해요.",
        update.current_version, update.version
    );
    if let Some(notes) = update.body.as_deref().filter(|s| !s.trim().is_empty()) {
        message.push_str("\n\n");
        message.extend(notes.chars().take(500));
    }
    app.dialog()
        .message(message)
        .title("쑤첩 새 버전이 나왔어요")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "지금 업데이트".into(),
            "하루 뒤에".into(),
        ))
        .show(move |ok| {
            let _ = answer.send(ok);
        });
    if !response.await.unwrap_or(false) {
        let _ = fs::write(path, &update.version);
        return Ok(());
    }

    // Tauri verifies the signature and signed version before we lock any editor.
    let _ = menu.set_text("업데이트 다운로드 중…");
    update.timeout = Some(Duration::from_secs(180));
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|_| {
        "업데이트를 받거나 서명을 확인하지 못했어요. 현재 버전을 계속 사용해 주세요."
    })?;
    let _ = menu.set_text("메모 저장 및 설치 중…");
    install(app, update, bytes).await
}

// Windows can exit directly inside install(). All three editors, including hidden
// windows, must stay read-only from the save acknowledgement until restart.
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
pub fn acknowledge_update(
    window: WebviewWindow,
    state: State<'_, QuitState>,
    id: u32,
    saved: bool,
) {
    if let Ok(mut pending) = state.0.lock() {
        if let Some(PendingExit::Update(request)) = pending.as_mut() {
            request.acknowledge(id, window.label(), saved);
        }
    }
}

async fn install(app: &AppHandle, update: Update, bytes: Vec<u8>) -> Result<(), &'static str> {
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
            return Ok(());
        }
        *pending = Some(PendingExit::Update(request));
    }

    let all_saved = app.emit("suechup:prepare-update", id).is_ok()
        && matches!(timeout(Duration::from_secs(15), result).await, Ok(Ok(true)));
    let error = if !all_saved {
        "모든 포스트잇의 저장을 확인하지 못해 업데이트를 멈췄어요. 메모를 확인한 뒤 다시 시도해 주세요."
    } else if update.install(bytes).is_err() {
        "업데이트를 설치하지 못했어요. 잠시 후 다시 시도해 주세요."
    } else {
        app.request_restart();
        return Ok(());
    };
    if let Ok(mut pending) = state.0.lock() {
        *pending = None;
    }
    let _ = app.emit("suechup:cancel-update", id);
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompts_only_for_higher_stable_versions() {
        let current = Version::new(1, 2, 3);
        for next in ["1.2.3", "1.2.2", "2.0.0-beta.1", "1.2.3+build", "1.3.0+dev"] {
            assert!(!newer_stable(&current, &next.parse().unwrap()));
        }
        assert!(newer_stable(&current, &Version::new(1, 2, 10)));
    }

    #[test]
    fn later_only_defers_that_version() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("later");
        assert!(!deferred(&file, "1.0.0"));
        fs::write(&file, "1.0.0").unwrap();
        assert!(deferred(&file, "1.0.0"));
        assert!(!deferred(&file, "1.0.1"));
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - DAY)
            .unwrap();
        assert!(!deferred(&file, "1.0.0"));
    }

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
