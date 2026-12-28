use super::exit_save;
use semver::Version;
use std::{fs, path::Path, time::Duration};
use tauri::{menu::MenuItem, AppHandle, Manager, Wry};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::{sync::Mutex, time::sleep};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const CHECK: &str = "업데이트 확인…";
const TITLE: &str = "쑤첩 새 버전이 나왔어요";
const UPDATE_NOW: &str = "지금 업데이트";
const LATER: &str = "하루 뒤에";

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

    let _ = menu.set_text("업데이트 대기 중…");
    let mut message = format!(
        "쑤첩 v{} → v{}\n\n업데이트하면 메모를 저장하고 앱을 다시 시작해요.",
        update.current_version, update.version
    );
    if let Some(notes) = update.body.as_deref().filter(|s| !s.trim().is_empty()) {
        message.push_str("\n\n");
        message.extend(notes.chars().take(500));
    }
    if !confirm_update(app, message).await? {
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

#[cfg(target_os = "macos")]
async fn confirm_update(_app: &AppHandle, message: String) -> Result<bool, &'static str> {
    use objc2_core_foundation::{
        kCFUserNotificationCancelResponse, kCFUserNotificationDefaultResponse,
        kCFUserNotificationNoteAlertLevel, CFBundle, CFString, CFUserNotification,
    };
    const FAILED: &str = "업데이트 안내를 표시하지 못했어요.";

    // Tauri's macOS dialog uses this same blocking API but omits the icon URL.
    tauri::async_runtime::spawn_blocking(move || {
        let icon = CFBundle::main_bundle().and_then(|bundle| {
            let file = bundle
                .value_for_info_dictionary_key(Some(&CFString::from_str("CFBundleIconFile")))?;
            bundle.resource_url(Some(file.downcast_ref::<CFString>()?), None, None)
        });
        let mut response = kCFUserNotificationCancelResponse;
        // SAFETY: Only optional fields are null. All strings, the icon and the
        // writable response remain valid until the synchronous call returns.
        let status = unsafe {
            CFUserNotification::display_alert(
                0.0,
                kCFUserNotificationNoteAlertLevel,
                icon.as_deref(),
                None,
                None,
                Some(&CFString::from_str(TITLE)),
                Some(&CFString::from_str(&message)),
                Some(&CFString::from_str(UPDATE_NOW)),
                Some(&CFString::from_str(LATER)),
                None,
                &mut response,
            )
        };
        if status != 0 {
            return Err(FAILED);
        }
        Ok(response == kCFUserNotificationDefaultResponse)
    })
    .await
    .map_err(|_| FAILED)?
}

#[cfg(not(target_os = "macos"))]
async fn confirm_update(app: &AppHandle, message: String) -> Result<bool, &'static str> {
    use tauri_plugin_dialog::MessageDialogButtons;
    let (answer, response) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(TITLE)
        .buttons(MessageDialogButtons::OkCancelCustom(
            UPDATE_NOW.into(),
            LATER.into(),
        ))
        .show(move |ok| {
            let _ = answer.send(ok);
        });
    Ok(response.await.unwrap_or(false))
}

async fn install(app: &AppHandle, update: Update, bytes: Vec<u8>) -> Result<(), &'static str> {
    let id = exit_save::prepare(app).await?;
    if update.install(bytes).is_err() {
        exit_save::cancel(app, id);
        return Err("업데이트를 설치하지 못했어요. 현재 버전을 계속 사용해 주세요.");
    }
    app.request_restart();
    Ok(())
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
}
