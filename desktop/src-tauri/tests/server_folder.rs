//! Starting a dispatcher after the folder the app was started from is gone. The app's tmux server outlives the app and
//! keeps the folder it was started in; tmux then starts every new session in that missing folder, whichever folder it
//! is given. This test binary changes its own working directory, so it holds only this case.

mod common;

use std::fs;
use std::time::Duration;

use common::{TestWorkspace, no_sessions, wait_for};

// session-workspace-creation::US-001/AC-01, session-workspace::REQ-001/AC-01
#[test]
fn a_dispatcher_starts_in_its_folder_after_the_folder_the_app_was_started_from_is_gone() {
    let test = TestWorkspace::new(
        "#!/bin/sh\nout=\"$(dirname \"$0\")/../started-$2\"\n/bin/pwd -P > \"$out.tmp\"; mv \"$out.tmp\" \"$out\"\nexec cat\n",
    );
    let first = test.folder("first");
    let second = test.folder("second");
    let launched_from = tempfile::tempdir().unwrap();
    std::env::set_current_dir(launched_from.path()).unwrap();
    test.workspace
        .start_dispatcher(&first, "dispatcher", &no_sessions())
        .unwrap();
    std::env::set_current_dir("/").unwrap();
    launched_from.close().unwrap();

    test.workspace
        .start_dispatcher(&second, "dispatcher", &no_sessions())
        .unwrap();

    let started_in = wait_for(
        Duration::from_secs(10),
        "the second stand-in to start",
        || fs::read_to_string(test.dir.path().join("started-second.dispatcher")).ok(),
    );
    assert_eq!(started_in.trim_end(), second.to_str().unwrap());
}
