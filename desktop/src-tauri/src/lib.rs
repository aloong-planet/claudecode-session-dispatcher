mod app;
pub mod dispatcher;
pub mod group;
pub mod links;
pub mod plugin;
pub mod project;
pub mod snapshot;
pub mod status;
pub mod terminal;
pub mod tmux;
pub mod tools;
pub mod transcript;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            let plugin_dir = app::plugin_dir(app.handle())?;
            app.manage(app::AppState::new(plugin_dir));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app::workspace_snapshot,
            app::resolve_folder,
            app::start_dispatcher,
            app::select_session,
            app::terminal_input,
            app::terminal_resize,
            app::open_link,
        ])
        .run(tauri::generate_context!())
        .expect("the workspace window could not start");
}
