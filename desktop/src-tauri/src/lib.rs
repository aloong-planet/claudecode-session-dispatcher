pub mod activity;
mod app;
pub mod board_socket;
pub mod command_line;
pub mod conversation;
pub mod conversation_record;
pub mod dispatcher;
#[cfg(any(test, feature = "e2e"))]
mod e2e;
pub mod folder;
pub mod frontend_log;
pub mod group;
pub mod group_command;
pub mod hibernation;
pub mod hibernation_settings;
pub mod keeper;
pub mod known_projects;
pub mod links;
pub mod model_sources;
pub mod offline;
pub mod plugin;
pub mod process;
pub mod project;
pub mod removal;
pub mod restore;
pub mod seen_record;
pub mod settings;
pub mod snapshot;
pub mod staged_file;
pub mod status;
pub mod task_board;
pub mod terminal;
pub mod tmux;
pub mod tools;
pub mod transcript;
pub mod turn_end;
pub mod utc;
pub mod worker_settings;
pub mod workspace_file;

pub fn run() {
    // docs/specs/session-workspace.md, the failure-mode row "The owner starts the app while it is running". Registered
    // first: plugins start in the order they are registered, before any window or the setup below, so a second start
    // ends before it touches the board socket or any file. The plugin goes by the app's identifier; the test build has
    // one of its checkout's own (desktop/e2e/support/build.ts).
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            eprintln!("A second start of the app ended; this one goes on.");
            // The test build's window stays hidden.
            #[cfg(not(feature = "e2e"))]
            {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            #[cfg(feature = "e2e")]
            let _ = app;
        }));
    #[cfg(feature = "e2e")]
    let builder = builder
        .plugin(tauri_plugin_wdio_webdriver::init())
        .plugin(e2e::frames_from_a_timer());
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            use tauri::Manager;
            #[cfg(feature = "e2e")]
            e2e::start_quietly(app);
            let plugin_dir = app::plugin_dir(app.handle())?;
            app.manage(app::AppState::new(plugin_dir, app::socket()?)?);
            app::listen_for_board_messages(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app::check_tools,
            app::workspace_snapshot,
            app::session_seen,
            app::read_task_board,
            app::known_projects,
            app::resolve_folder,
            app::start_dispatcher,
            app::start_standalone,
            app::select_session,
            app::show_command_line,
            app::typed_in_command_line,
            app::leave_command_line,
            app::terminal_input,
            app::terminal_resize,
            app::open_link,
            app::restore,
            app::remove_session,
            app::worker_settings,
            app::hibernation_settings,
            app::save_settings,
            app::model_settings,
            app::gateway_models,
            app::log_frontend_error,
        ])
        .build(tauri::generate_context!())
        .expect("the workspace window could not start")
        .run(|handle, event| {
            // session-workspace.md, the failure-mode row "The app is quit while a restore runs or waits"
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                if let Some(state) = handle.try_state::<app::AppState>() {
                    state.stop_restoring();
                }
            }
        });
}
