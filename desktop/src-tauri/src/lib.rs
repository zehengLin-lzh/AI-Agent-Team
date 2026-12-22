//! Desktop shell: a window for the UI, plus a supervisor that starts the
//! Python backend when the app opens and stops it when the app quits.

mod backend;

use std::sync::Arc;

use backend::{BackendInfo, Progress, Supervisor};
use tauri::{Manager, RunEvent, State};

/// Where the backend is and the token to reach it. Waits while it starts.
#[tauri::command]
async fn backend_info(supervisor: State<'_, Arc<Supervisor>>) -> Result<BackendInfo, String> {
    let supervisor = supervisor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.wait())
        .await
        .map_err(|e| e.to_string())?
}

/// How far start-up has got, for the start-up screen. Answers at once.
#[tauri::command]
fn backend_progress(supervisor: State<'_, Arc<Supervisor>>) -> Progress {
    supervisor.progress()
}

/// Stop the backend (if any) and start it again, e.g. after a failed start.
#[tauri::command]
async fn restart_backend(supervisor: State<'_, Arc<Supervisor>>) -> Result<BackendInfo, String> {
    let supervisor = supervisor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        supervisor.stop();
        supervisor.start();
        supervisor.wait()
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let paths = app.path();
            let supervisor = Arc::new(Supervisor::new(
                paths.app_log_dir()?.join("backend.log"),
                paths.resource_dir().ok(),
                paths.app_data_dir()?,
                app.package_info().version.to_string(),
            ));
            supervisor.start();
            app.manage(supervisor);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![backend_info, backend_progress, restart_backend])
        .build(tauri::generate_context!())
        .expect("failed to build the app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Arc<Supervisor>>().stop();
            }
        });
}
