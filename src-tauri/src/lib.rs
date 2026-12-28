mod database;
#[cfg(any(target_os = "macos", feature = "release-updater"))]
mod exit_save;
#[cfg(target_os = "macos")]
mod uninstall;
#[cfg(feature = "release-updater")]
mod updates;

use database::{Database, Document, Geometry};
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
use std::{collections::HashSet, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};

// Uninstall closes SQLite before moving the data directory. Late window
// events must not reopen the database at the original location.
struct AppData(Mutex<Option<Database>>);

impl AppData {
    fn access<T>(
        &self,
        action: impl FnOnce(&mut Database) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut db = self.0.lock().map_err(|error| error.to_string())?;
        action(db.as_mut().ok_or("메모 저장소가 닫혔어요.")?)
    }
}

#[derive(Default)]
struct QuitState(Mutex<Option<PendingExit>>);

enum PendingExit {
    Quit(HashSet<String>),
    #[cfg(any(target_os = "macos", feature = "release-updater"))]
    Saving(exit_save::SaveRequest),
}

#[tauri::command]
async fn load_note(
    window: WebviewWindow,
    state: State<'_, AppData>,
    initial_text: String,
) -> Result<Document, String> {
    state.access(|db| db.load(window.label(), &initial_text))
}

#[tauri::command]
async fn save_note(
    window: WebviewWindow,
    state: State<'_, AppData>,
    text: String,
    expected_revision: i64,
) -> Result<Document, String> {
    state.access(|db| db.save(window.label(), &text, expected_revision))
}

#[tauri::command]
async fn transfer_line(
    window: WebviewWindow,
    state: State<'_, AppData>,
    source_revision: i64,
    destination_revision: i64,
    line_from_utf16: usize,
) -> Result<Vec<Document>, String> {
    state.access(|db| {
        db.transfer(
            window.label(),
            source_revision,
            destination_revision,
            line_from_utf16,
        )
    })
}

fn remember(window: &WebviewWindow, state: &AppData) -> Result<(), String> {
    let position = window.outer_position().map_err(|error| error.to_string())?;
    let size = window.inner_size().map_err(|error| error.to_string())?;
    state.access(|db| {
        db.save_geometry(
            window.label(),
            &Geometry {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            },
        )
    })
}

#[tauri::command]
async fn remember_window(window: WebviewWindow, state: State<'_, AppData>) -> Result<(), String> {
    remember(&window, &state)
}

#[tauri::command]
async fn window_pinned(window: WebviewWindow, state: State<'_, AppData>) -> Result<bool, String> {
    state.access(|db| db.pinned(window.label()))
}

#[tauri::command]
async fn window_color(
    window: WebviewWindow,
    state: State<'_, AppData>,
) -> Result<Option<String>, String> {
    state.access(|db| db.color(window.label()))
}

// Match the backing window while the editor loads or resizes.
fn apply_window_color(window: &WebviewWindow, color: &str) {
    if let Ok(background) = color.parse() {
        let _ = window.set_background_color(Some(background));
    }
}

#[tauri::command]
async fn set_window_color(
    window: WebviewWindow,
    state: State<'_, AppData>,
    color: String,
) -> Result<(), String> {
    state.access(|db| db.set_color(window.label(), &color))?;
    apply_window_color(&window, &color);
    Ok(())
}

#[cfg(target_os = "macos")]
fn space_behavior(
    mut behavior: NSWindowCollectionBehavior,
    pinned: bool,
) -> NSWindowCollectionBehavior {
    // AppKit treats these two Space policies as mutually exclusive.
    behavior.set(NSWindowCollectionBehavior::CanJoinAllSpaces, pinned);
    behavior.set(NSWindowCollectionBehavior::MoveToActiveSpace, !pinned);
    behavior
}

fn apply_window_pin(window: &WebviewWindow, pinned: bool) -> tauri::Result<()> {
    window.set_always_on_top(pinned)?;
    #[cfg(target_os = "macos")]
    window.with_webview(move |webview| {
        // SAFETY: Tauri keeps the NSWindow alive on the main thread for this callback.
        let native = unsafe { &*webview.ns_window().cast::<NSWindow>() };
        native.setCollectionBehavior(space_behavior(native.collectionBehavior(), pinned));
    })?;
    Ok(())
}

#[tauri::command]
async fn toggle_window_pin(
    window: WebviewWindow,
    state: State<'_, AppData>,
) -> Result<bool, String> {
    let pinned = !state.access(|db| db.pinned(window.label()))?;
    apply_window_pin(&window, pinned).map_err(|error| error.to_string())?;
    state.access(|db| db.set_pinned(window.label(), pinned))?;
    Ok(pinned)
}

#[tauri::command]
async fn window_ready(window: WebviewWindow, state: State<'_, QuitState>) -> Result<(), String> {
    if matches!(
        *state.0.lock().map_err(|error| error.to_string())?,
        Some(PendingExit::Quit(_))
    ) {
        window
            .emit_to(window.label(), "suechup:quit", ())
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn acknowledge_quit(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, QuitState>,
) -> Result<(), String> {
    let finished = {
        let mut pending = state.0.lock().map_err(|error| error.to_string())?;
        if let Some(PendingExit::Quit(labels)) = pending.as_mut() {
            labels.insert(window.label().to_string());
            labels.len() >= 3
        } else {
            false
        }
    };
    if finished {
        app.exit(0);
    }
    Ok(())
}

fn show_all(app: &AppHandle) {
    for window in app.webview_windows().values() {
        let _ = window.show();
    }
    if let Some(window) = app.get_webview_window("todo") {
        let _ = window.set_focus();
    }
}

fn request_quit(app: &AppHandle) {
    if let Ok(mut pending) = app.state::<QuitState>().0.lock() {
        #[cfg(any(target_os = "macos", feature = "release-updater"))]
        if matches!(*pending, Some(PendingExit::Saving(_))) {
            return;
        }
        *pending = Some(PendingExit::Quit(HashSet::new()));
    }
    let _ = app.emit("suechup:quit", ());
}

#[cfg(target_os = "macos")]
fn set_dock_icon() {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSAutoresizingMaskOptions, NSImage, NSImageView};
    use objc2_foundation::NSData;

    // macOS 26 adds a glass background to the bundle icon. Draw the original
    // transparent artwork directly in the running app's Dock tile.
    if !objc2::available!(macos = 26.0) {
        return;
    }
    let mtm = MainThreadMarker::new().expect("Tauri main thread");
    let data = NSData::with_bytes(include_bytes!("../icons/icon.png"));
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        return;
    };
    let tile = NSApplication::sharedApplication(mtm).dockTile();
    let view = NSImageView::imageViewWithImage(&image, mtm);
    view.setFrameSize(tile.size());
    view.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    tile.setContentView(Some(&view));
    tile.display();
}

#[cfg(target_os = "macos")]
fn menu_bar_icon(retina: bool) -> Result<tray_icon::Icon, tray_icon::BadIcon> {
    // Tauri's Image drops PNG density. Keep both templates at 18 points.
    let (image, scale) = if retina {
        (tauri::include_image!("icons/SuechupTemplate@2x.png"), 2.0)
    } else {
        (tauri::include_image!("icons/SuechupTemplate.png"), 1.0)
    };
    tray_icon::Icon::from_rgba_with_scale(
        image.rgba().to_vec(),
        image.width(),
        image.height(),
        scale,
    )
}

#[cfg(not(target_os = "macos"))]
fn tray_icon() -> tauri::image::Image<'static> {
    let mut pixels = vec![0u8; 18 * 18 * 4];
    for y in 2..16 {
        for x in 3..15 {
            let border = x == 3 || x == 14 || y == 2 || y == 15;
            let spine = x == 6;
            let rule = x >= 9 && x <= 12 && (y == 6 || y == 9 || y == 12);
            if border || spine || rule {
                let i = (y * 18 + x) * 4;
                pixels[i + 3] = 255;
            }
        }
    }
    tauri::image::Image::new_owned(pixels, 18, 18)
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_all(app)
        }))
        .manage(QuitState::default())
        .invoke_handler(tauri::generate_handler![
            load_note,
            save_note,
            transfer_line,
            remember_window,
            window_pinned,
            window_color,
            set_window_color,
            toggle_window_pin,
            window_ready,
            acknowledge_quit,
            #[cfg(any(target_os = "macos", feature = "release-updater"))]
            exit_save::acknowledge_exit
        ])
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let database = Database::open(&directory.join("suechup.sqlite3"))?;
            let monitors = app.available_monitors()?;
            let primary = app.primary_monitor()?.or_else(|| monitors.first().cloned());
            for (label, width, height, y_offset) in [
                ("inbox", 330.0, 220.0, 0.0),
                ("notes", 330.0, 410.0, 234.0),
                ("todo", 350.0, 644.0, 0.0),
            ] {
                if let Some(window) = app.get_webview_window(label) {
                    let saved = database.geometry(label)?;
                    let saved = saved.filter(|geometry| {
                        monitors.iter().any(|monitor| {
                            let p = monitor.position();
                            let size = monitor.size();
                            geometry.x + (geometry.width as i32) > p.x + 80
                                && geometry.x < p.x + (size.width as i32) - 80
                                && geometry.y >= p.y
                                && geometry.y < p.y + (size.height as i32) - 40
                        })
                    });
                    if let Some(geometry) = saved {
                        window.set_size(PhysicalSize::new(geometry.width, geometry.height))?;
                        window.set_position(PhysicalPosition::new(geometry.x, geometry.y))?;
                    } else if let Some(monitor) = primary.as_ref() {
                        let scale = monitor.scale_factor();
                        let position = monitor.position();
                        let size = monitor.size();
                        let total_height =
                            644.0f64.min((size.height as f64 / scale - 120.0).max(440.0));
                        let height = if label == "todo" {
                            total_height
                        } else if label == "notes" {
                            total_height - 234.0
                        } else {
                            height
                        };
                        let left = position.x as f64 + size.width as f64 - 722.0 * scale;
                        let x = left + if label == "todo" { 346.0 * scale } else { 0.0 };
                        window.set_size(PhysicalSize::new(
                            (width * scale) as u32,
                            (height * scale) as u32,
                        ))?;
                        window.set_position(PhysicalPosition::new(
                            x as i32,
                            (position.y as f64 + (64.0 + y_offset) * scale) as i32,
                        ))?;
                    }
                    apply_window_pin(&window, database.pinned(label)?)?;
                    if let Ok(Some(color)) = database.color(label) {
                        apply_window_color(&window, &color);
                    }
                }
            }
            app.manage(AppData(Mutex::new(Some(database))));

            #[cfg(target_os = "macos")]
            use tauri::menu::Submenu;
            use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
            let show =
                MenuItem::with_id(app, "show-all", "모든 포스트잇 보기", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Suechup 종료", true, None::<&str>)?;
            let todo = MenuItem::with_id(app, "show-todo", "TODO 보기", true, None::<&str>)?;
            let inbox = MenuItem::with_id(app, "show-inbox", "INBOX 보기", true, None::<&str>)?;
            let notes = MenuItem::with_id(app, "show-notes", "NOTES 보기", true, None::<&str>)?;
            #[cfg(feature = "release-updater")]
            let check = updates::setup(app)?;
            #[cfg(target_os = "macos")]
            let uninstall = MenuItem::with_id(app, "uninstall", "쑤첩 제거…", true, None::<&str>)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &show,
                    &todo,
                    &inbox,
                    &notes,
                    &PredefinedMenuItem::separator(app)?,
                    #[cfg(feature = "release-updater")]
                    &check,
                    #[cfg(target_os = "macos")]
                    &uninstall,
                    #[cfg(target_os = "macos")]
                    &PredefinedMenuItem::separator(app)?,
                    &quit,
                ],
            )?;
            let tray = tauri::tray::TrayIconBuilder::new();
            #[cfg(not(target_os = "macos"))]
            let tray = tray.icon(tray_icon());
            let _tray = tray
                .tooltip("Suechup")
                .menu(&tray_menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show-all" => show_all(app),
                    #[cfg(feature = "release-updater")]
                    "check-updates" => updates::check(app, true),
                    "quit" => request_quit(app),
                    id if id.starts_with("show-") => {
                        if let Some(window) = app.get_webview_window(&id[5..]) {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    _ => {}
                })
                .build(app)?;
            #[cfg(target_os = "macos")]
            {
                set_dock_icon();
                let retina = monitors.iter().any(|screen| screen.scale_factor() > 1.0);
                let icon = menu_bar_icon(retina)?;
                _tray.with_inner_tray_icon(move |inner| inner.set_icon_templated(Some(icon)))??;

                let app_menu = Submenu::with_items(
                    app,
                    "Suechup",
                    true,
                    &[
                        &show,
                        #[cfg(feature = "release-updater")]
                        &check,
                        &uninstall,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::quit(app, None)?,
                    ],
                )?;
                let edit_menu = Submenu::with_items(
                    app,
                    "편집",
                    true,
                    &[
                        &PredefinedMenuItem::undo(app, None)?,
                        &PredefinedMenuItem::redo(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::cut(app, None)?,
                        &PredefinedMenuItem::copy(app, None)?,
                        &PredefinedMenuItem::paste(app, None)?,
                        &PredefinedMenuItem::select_all(app, None)?,
                    ],
                )?;
                app.set_menu(Menu::with_items(app, &[&app_menu, &edit_menu])?)?;
                app.on_menu_event(|app, event| {
                    if event.id.as_ref() == "uninstall" {
                        uninstall::request(app);
                    }
                    if event.id.as_ref() == "show-all" {
                        show_all(app);
                    }
                    #[cfg(feature = "release-updater")]
                    if event.id.as_ref() == "check-updates" {
                        updates::check(app, true);
                    }
                });
            }
            show_all(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit_to(window.label(), "suechup:hide-requested", ());
            }
        })
        .build(tauri::generate_context!())
        .expect("Suechup을 실행하지 못했습니다.");
    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { code, api, .. } if code.is_none() => {
            api.prevent_exit();
            request_quit(app);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => show_all(app),
        _ => {}
    });
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::{space_behavior, NSWindowCollectionBehavior as Behavior};

    #[test]
    fn pinning_and_unpinning_switch_space_policy_without_changing_other_flags() {
        let other = Behavior::FullScreenAuxiliary | Behavior::IgnoresCycle;
        let unpinned = space_behavior(other, false);
        assert_eq!(unpinned, other | Behavior::MoveToActiveSpace);
        let pinned = space_behavior(unpinned, true);
        assert_eq!(pinned, other | Behavior::CanJoinAllSpaces);
        assert_eq!(space_behavior(pinned, false), unpinned);
        assert_eq!(space_behavior(other, true), pinned);
    }
}
