//! Only a native menu action can initiate removal. Never accept paths or a
//! deletion choice from a webview.
use super::{exit_save, AppData};
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSControlStateValueOff, NSControlStateValueOn,
    NSModalPanelWindowLevel,
};
use objc2_foundation::{NSBundle, NSFileManager, NSString, NSURL};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const NOT_INSTALLED: &str =
    "실행 중인 쑤첩 앱을 확인할 수 없어요. 설치한 .app에서 다시 시도해 주세요.";
const INVALID_DATA: &str = "쑤첩의 데이터 폴더를 확인할 수 없어 제거를 중단했어요.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Choice {
    AppOnly,
    WithData,
}

fn confirm(mtm: MainThreadMarker) -> Option<Choice> {
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("쑤첩을 제거하시겠어요?"));
    alert.setInformativeText(&NSString::from_str(
        "쑤첩 앱을 휴지통으로 옮겨요. 메모와 설정을 남겨 두면 다시 설치할 때 그대로 사용할 수 있어요.",
    ));
    alert.setShowsSuppressionButton(true);
    let checkbox = alert.suppressionButton()?;
    checkbox.setTitle(&NSString::from_str("모든 메모와 설정도 휴지통으로 이동"));
    checkbox.setState(NSControlStateValueOff);

    let remove = alert.addButtonWithTitle(&NSString::from_str("쑤첩 제거"));
    remove.setKeyEquivalent(&NSString::from_str(""));
    if objc2::available!(macos = 11.0) {
        remove.setHasDestructiveAction(true);
    }
    let cancel = alert.addButtonWithTitle(&NSString::from_str("취소"));
    cancel.setKeyEquivalent(&NSString::from_str("\u{1b}"));
    alert.window().setLevel(NSModalPanelWindowLevel);
    if alert.runModal() != NSAlertFirstButtonReturn {
        return None;
    }
    Some(if checkbox.state() == NSControlStateValueOn {
        Choice::WithData
    } else {
        Choice::AppOnly
    })
}

fn message(mtm: MainThreadMarker, detail: &str) {
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("쑤첩 제거"));
    alert.setInformativeText(&NSString::from_str(detail));
    alert.addButtonWithTitle(&NSString::from_str("확인"));
    alert.window().setLevel(NSModalPanelWindowLevel);
    alert.runModal();
}

struct Targets {
    bundle: PathBuf,
    data: PathBuf,
}

fn real_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

impl Targets {
    fn current(app: &AppHandle) -> Result<Self, &'static str> {
        let bundle = NSBundle::mainBundle();
        let id = &app.config().identifier;
        if !bundle
            .bundleIdentifier()
            .is_some_and(|name| name.to_string() == *id)
        {
            return Err(NOT_INSTALLED);
        }
        let path = bundle.bundleURL().to_file_path().ok_or(NOT_INSTALLED)?;
        let exe = std::env::current_exe().map_err(|_| NOT_INSTALLED)?;
        if path.extension().is_none_or(|ext| ext != "app")
            || exe.parent() != Some(path.join("Contents/MacOS").as_path())
            || !real_directory(&path)
        {
            return Err(NOT_INSTALLED);
        }
        let data = app.path().app_data_dir().map_err(|_| INVALID_DATA)?;
        if data.file_name().is_none_or(|name| name != id.as_str())
            || data.starts_with(&path)
            || path.starts_with(&data)
        {
            return Err(INVALID_DATA);
        }
        Ok(Self { bundle: path, data })
    }
}

fn trash(path: &Path) -> Result<(), ()> {
    let url = NSURL::from_directory_path(path).ok_or(())?;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|_| ())
}

#[derive(Debug, PartialEq, Eq)]
enum Removed {
    Complete,
    AppButDataRemains,
}

fn remove(
    targets: &Targets,
    choice: Choice,
    db: &AppData,
    move_to_trash: impl Fn(&Path) -> Result<(), ()>,
) -> Result<Removed, &'static str> {
    if choice == Choice::WithData && !real_directory(&targets.data) {
        return Err(INVALID_DATA);
    }
    let mut connection = db.0.lock().map_err(|_| INVALID_DATA)?;
    // An unreadable disk image or missing permissions must never cost the user their notes.
    move_to_trash(&targets.bundle)
        .map_err(|_| "앱을 휴지통으로 옮기지 못했어요. 설치 위치와 권한을 확인해 주세요. 메모와 설정은 그대로예요.")?;
    drop(connection.take());
    if choice == Choice::WithData && move_to_trash(&targets.data).is_err() {
        return Ok(Removed::AppButDataRemains);
    }
    Ok(Removed::Complete)
}

fn finish(app: &AppHandle, choice: Choice, saved: Result<u32, &'static str>) {
    let mtm = MainThreadMarker::new().expect("Tauri main thread");
    let id = match saved {
        Ok(id) => id,
        Err(reason) => return message(mtm, reason),
    };
    let result = Targets::current(app)
        .and_then(|targets| remove(&targets, choice, &app.state::<AppData>(), trash));
    match result {
        Err(reason) => {
            exit_save::cancel(app, id);
            message(mtm, reason);
        }
        Ok(removed) => {
            if removed == Removed::AppButDataRemains {
                message(
                    mtm,
                    "앱만 휴지통으로 옮겼어요. 메모와 설정을 옮기지 못해 이 Mac에 남아 있어요.",
                );
            }
            app.exit(0);
        }
    }
}

pub fn request(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let mtm = MainThreadMarker::new().expect("Tauri main thread");
        if let Err(reason) = Targets::current(&handle) {
            message(mtm, reason);
            return;
        }
        let Some(choice) = confirm(mtm) else { return };
        tauri::async_runtime::spawn(async move {
            let saved = exit_save::prepare(&handle).await;
            let app = handle.clone();
            if handle
                .run_on_main_thread(move || finish(&app, choice, saved))
                .is_err()
            {
                if let Ok(id) = saved {
                    exit_save::cancel(&handle, id);
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use std::{os::unix::fs::symlink, sync::Mutex};
    use tempfile::{tempdir, TempDir};

    fn setup() -> (TempDir, Targets, AppData) {
        let root = tempdir().unwrap();
        let targets = Targets {
            bundle: root.path().join("Test.app"),
            data: root.path().join("test.data"),
        };
        fs::create_dir(&targets.bundle).unwrap();
        fs::create_dir(&targets.data).unwrap();
        let db = Database::open(&targets.data.join("suechup.sqlite3")).unwrap();
        db.load("notes", "보관할 메모").unwrap();
        db.set_pinned("notes", true).unwrap();
        (root, targets, AppData(Mutex::new(Some(db))))
    }

    #[test]
    fn app_only_preserves_notes_and_preferences_for_reinstall() {
        let (_root, targets, db) = setup();
        let result = remove(&targets, Choice::AppOnly, &db, |path| {
            assert_eq!(path, targets.bundle);
            fs::rename(path, path.with_extension("trashed")).map_err(|_| ())
        });
        assert_eq!(result, Ok(Removed::Complete));
        assert!(!targets.bundle.exists());
        let reopened = Database::open(&targets.data.join("suechup.sqlite3")).unwrap();
        assert_eq!(reopened.load("notes", "").unwrap().text, "보관할 메모");
        assert!(reopened.pinned("notes").unwrap());
    }

    #[test]
    fn removing_both_moves_the_whole_store_after_the_app_and_closes_sqlite() {
        let (root, targets, db) = setup();
        let trash = root.path().join("trash");
        fs::create_dir(&trash).unwrap();
        let result = remove(&targets, Choice::WithData, &db, |path| {
            if path == targets.data {
                assert!(!targets.bundle.exists());
                assert!(!path.join("suechup.sqlite3-wal").exists());
            }
            fs::rename(path, trash.join(path.file_name().unwrap())).map_err(|_| ())
        });
        assert_eq!(result, Ok(Removed::Complete));
        assert!(!targets.data.exists());
        assert!(db.access(|db| db.load("notes", "")).is_err());
        let recovered = Database::open(&trash.join("test.data/suechup.sqlite3")).unwrap();
        assert_eq!(recovered.load("notes", "").unwrap().text, "보관할 메모");
    }

    #[test]
    fn app_failure_keeps_the_database_open_and_never_attempts_data_removal() {
        let (_root, targets, db) = setup();
        let result = remove(&targets, Choice::WithData, &db, |path| {
            assert_eq!(path, targets.bundle);
            Err(())
        });
        assert!(result.is_err());
        assert_eq!(
            db.access(|db| db.load("notes", "")).unwrap().text,
            "보관할 메모"
        );
    }

    #[test]
    fn reports_partial_failure_without_deleting_data() {
        let (_root, targets, db) = setup();
        let result = remove(&targets, Choice::WithData, &db, |path| {
            if path == targets.bundle {
                Ok(())
            } else {
                Err(())
            }
        });
        assert_eq!(result, Ok(Removed::AppButDataRemains));
        assert!(targets.data.join("suechup.sqlite3").exists());
    }

    #[test]
    fn never_trashes_a_linked_data_directory() {
        let (root, mut targets, db) = setup();
        let link = root.path().join("redirect");
        symlink(&targets.data, &link).unwrap();
        targets.data = link;
        assert_eq!(
            remove(&targets, Choice::WithData, &db, |_| panic!(
                "unexpected move"
            )),
            Err(INVALID_DATA)
        );
    }
}
