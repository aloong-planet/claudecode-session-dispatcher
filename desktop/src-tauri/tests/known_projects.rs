//! The projects that Claude Code's and Codex's configuration list (session-workspace-creation::US-001/AC-09 to
//! session-workspace-creation::US-001/AC-12, "Known projects").
//!
//! The fixtures follow the owner's real files as observed with Claude Code 2.1.327 and Codex CLI 0.170.0, not what the
//! spec says of them: `~/.claude.json` is a large object whose `projects` is one key among the owner's account,
//! credentials and MCP servers, a project's value is an object of its own, and a key may hold spaces and non-ASCII
//! characters; `~/.codex/config.toml` holds many tables besides `[projects."<path>"]`, which has `trust_level` only;
//! `history.jsonl` has one object per line with the prompt and its pasted contents beside `timestamp` and `project`.
//!
//! Gap: the default temporary folder `/var/folders` is not driven, as a folder cannot be made there on every machine;
//! `/tmp` drives the same code.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use session_workspace::known_projects::{KnownProject, Locations, Source, list};

/// A home folder holding the three files, and folders for them to list.
struct Machine {
    home: tempfile::TempDir,
}

impl Machine {
    fn new() -> Machine {
        Machine {
            home: tempfile::tempdir().unwrap(),
        }
    }

    fn home(&self) -> &Path {
        self.home.path()
    }

    /// The locations of the files, with the system's temporary folders not left out: the test folders are in one.
    fn locations(&self) -> Locations {
        let mut locations = Locations::in_home(self.home());
        locations.temporary = Vec::new();
        locations
    }

    /// A folder `relative` to the home folder, made with its parents; returns its path as a configuration lists it.
    fn folder(&self, relative: &str) -> String {
        let path = self.home().join(relative);
        fs::create_dir_all(&path).unwrap();
        path.to_str().unwrap().to_string()
    }

    fn claude_lists<S: AsRef<str>>(&self, paths: &[S]) {
        write(&self.locations().claude_config, claude_config(paths));
    }

    fn codex_lists<S: AsRef<str>>(&self, paths: &[S]) {
        write(&self.locations().codex_config, codex_config(paths));
    }

    fn history(&self, lines: &[String]) {
        write(&self.locations().claude_history, lines.join("\n") + "\n");
    }
}

fn write(path: &Path, content: impl AsRef<[u8]>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

/// `~/.claude.json` as it is: the projects among the account, the credentials and more.
fn claude_config<S: AsRef<str>>(paths: &[S]) -> String {
    let projects: serde_json::Map<String, Value> = paths
        .iter()
        .map(|path| {
            (
                path.as_ref().to_string(),
                json!({
                    "allowedTools": [],
                    "mcpContextUris": [],
                    "mcpServers": {},
                    "enabledMcpjsonServers": [],
                    "hasTrustDialogAccepted": true,
                    "projectOnboardingSeenCount": 4,
                    "lastCost": 1.8,
                    "lastSessionId": "6f1d2c1e-93b0-4f4e-a1c6-0f7c2e0f1b11",
                }),
            )
        })
        .collect();
    json!({
        "numStartups": 412,
        "installMethod": "native",
        "userID": "9c0a7e1b5d0b4b7aa4cfa3a0a4a5a3d2",
        "oauthAccount": {
            "accountUuid": "0b7f2f3e-5f51-4c47-8a54-6a4d3f6d7b11",
            "emailAddress": "owner@example.com",
            "organizationName": "Owner's Organization",
        },
        "mcpServers": {
            "docs": {
                "type": "http",
                "url": "https://mcp.example.com/docs",
                "headers": { "Authorization": "Bearer secret-token" },
            },
        },
        "projects": projects,
        "githubRepoPaths": {},
    })
    .to_string()
}

/// `~/.codex/config.toml` as it is: the project tables among the model and its tool servers.
fn codex_config<S: AsRef<str>>(paths: &[S]) -> String {
    let mut text = String::from(
        "model = \"gpt-5\"\nmodel_reasoning_effort = \"high\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\n\
         args = [\"-y\", \"docs-mcp\"]\n\n[notice]\nhide_full_access_warning = true\n",
    );
    for path in paths {
        let path = path.as_ref();
        text.push_str(&format!(
            "\n[projects.\"{path}\"]\ntrust_level = \"trusted\"\n"
        ));
    }
    text
}

/// A line of `history.jsonl`.
fn typed_in(path: &str, timestamp: u64) -> String {
    json!({
        "display": "fix the failing build",
        "pastedContents": {},
        "timestamp": timestamp,
        "project": path,
    })
    .to_string()
}

fn paths(rows: &[KnownProject]) -> Vec<&str> {
    rows.iter().map(|row| row.path.as_str()).collect()
}

fn names(rows: &[KnownProject]) -> Vec<&str> {
    rows.iter().map(|row| row.name.as_str()).collect()
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_project_that_either_tool_lists_is_one_row_with_the_tools_that_list_it() {
    let machine = Machine::new();
    let atlas = machine.folder("atlas");
    let notes = machine.folder("my notes 项目");
    let sketches = machine.folder("sketches");
    machine.claude_lists(&[&atlas, &notes]);
    machine.codex_lists(&[&notes, &sketches]);

    let rows = list(&machine.locations());

    assert_eq!(
        rows,
        vec![
            KnownProject {
                name: "atlas".into(),
                display: "~/atlas".into(),
                path: atlas,
                sources: vec![Source::Claude],
            },
            KnownProject {
                name: "my notes 项目".into(),
                display: "~/my notes 项目".into(),
                path: notes,
                sources: vec![Source::Claude, Source::Codex],
            },
            KnownProject {
                name: "sketches".into(),
                display: "~/sketches".into(),
                path: sketches,
                sources: vec![Source::Codex],
            },
        ]
    );
}

// session-workspace-creation::US-001/AC-10
#[test]
fn two_paths_that_are_one_folder_once_links_are_resolved_make_one_row_with_claude_codes_path() {
    for (claude_lists_the_link, expected_name) in [(false, "atlas"), (true, "shortcut")] {
        let machine = Machine::new();
        let real = machine.folder("work/atlas");
        let link = machine.home().join("shortcut");
        symlink(&real, &link).unwrap();
        let link = link.to_str().unwrap().to_string();
        let (claude, codex) = if claude_lists_the_link {
            (&link, &real)
        } else {
            (&real, &link)
        };
        machine.claude_lists(&[claude]);
        machine.codex_lists(&[codex]);

        let rows = list(&machine.locations());

        assert_eq!(
            paths(&rows),
            vec![claude.as_str()],
            "Claude Code lists {claude}"
        );
        assert_eq!(names(&rows), vec![expected_name]);
        assert_eq!(rows[0].sources, vec![Source::Claude, Source::Codex]);
    }
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_path_that_is_not_a_folder_on_disk_is_not_listed() {
    let machine = Machine::new();
    let atlas = machine.folder("atlas");
    let file = machine.home().join("notes.txt");
    fs::write(&file, "not a folder").unwrap();
    let dangling = machine.home().join("dangling");
    symlink(machine.home().join("gone"), &dangling).unwrap();
    let not_listed = [
        machine.home().join("gone"),
        file,
        dangling,
        // `src` is a folder of the package the tests run in, so a path read against that folder would be one.
        PathBuf::from("src"),
        PathBuf::from(""),
    ];
    let not_listed: Vec<&str> = not_listed
        .iter()
        .map(|path| path.to_str().unwrap())
        .collect();
    machine.claude_lists(&[&[atlas.as_str()], not_listed.as_slice()].concat());
    machine.codex_lists(&not_listed);

    let rows = list(&machine.locations());

    assert_eq!(paths(&rows), vec![atlas.as_str()]);
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_project_in_a_temporary_folder_is_not_listed_by_either_spelling_of_its_path() {
    let machine = Machine::new();
    let temporary = tempfile::tempdir_in("/tmp").unwrap();
    let scratch = temporary.path().join("scratch");
    fs::create_dir(&scratch).unwrap();
    // `/tmp/…` as written and `/private/tmp/…` as macOS resolves it, one folder.
    let resolved = fs::canonicalize(&scratch).unwrap();
    machine.claude_lists(&[&scratch, &resolved].map(|path| path.to_str().unwrap().to_string()));

    // With the folders that are temporary on macOS left out as the app does, nothing is left; with none left out, the
    // folder is one row, so that it is the temporary folders that took it out.
    let by_default = list(&Locations::in_home(machine.home()));
    let none_left_out = list(&machine.locations());

    assert_eq!(by_default, Vec::new());
    assert_eq!(none_left_out.len(), 1);
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_project_that_is_a_link_to_a_folder_in_a_temporary_folder_is_not_listed() {
    let machine = Machine::new();
    let temporary = tempfile::tempdir_in("/tmp").unwrap();
    let scratch = temporary.path().join("scratch");
    fs::create_dir(&scratch).unwrap();
    let link = machine.home().join("shortcut");
    symlink(&scratch, &link).unwrap();
    machine.claude_lists(&[link.to_str().unwrap()]);
    // The home folder of the test is itself in a temporary folder on macOS, so the one that is left out is named here.
    let mut left_out = machine.locations();
    left_out.temporary = vec![PathBuf::from("/tmp")];

    assert_eq!(list(&left_out), Vec::new());
    assert_eq!(list(&machine.locations()).len(), 1);
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_folder_is_under_a_temporary_folder_by_its_path_not_by_the_start_of_its_name() {
    let machine = Machine::new();
    let inside = machine.folder("scratch/atlas");
    let beside = machine.folder("scratch-notes");
    machine.claude_lists(&[&inside, &beside]);
    let mut locations = machine.locations();
    locations.temporary = vec![machine.home().join("scratch")];

    let rows = list(&locations);

    assert_eq!(paths(&rows), vec![beside.as_str()]);
}

/// What a configuration file can be in place of the one holding projects.
enum Spoil {
    Missing,
    Text(&'static str),
    Bytes(&'static [u8]),
    Folder,
}

impl Spoil {
    fn apply(&self, file: &Path) {
        match self {
            Spoil::Missing => {}
            Spoil::Text(text) => write(file, text),
            Spoil::Bytes(bytes) => write(file, bytes),
            Spoil::Folder => fs::create_dir_all(file).unwrap(),
        }
    }
}

// session-workspace-creation::US-001/AC-10
#[test]
fn a_file_that_is_missing_or_not_understood_lists_nothing_and_the_other_tools_projects_stay() {
    let claude_files = [
        ("missing", Spoil::Missing),
        ("not JSON", Spoil::Text("{ \"projects\": {")),
        ("a JSON list", Spoil::Text("[\"/a\"]")),
        (
            "projects as a list",
            Spoil::Text("{ \"projects\": [\"/a\"] }"),
        ),
        ("projects as text", Spoil::Text("{ \"projects\": \"/a\" }")),
        ("not text", Spoil::Bytes(&[0xff, 0xfe, 0x00])),
        ("a folder", Spoil::Folder),
    ];
    let codex_files = [
        ("missing", Spoil::Missing),
        ("not TOML", Spoil::Text("[projects.\"/a\"")),
        ("projects as text", Spoil::Text("projects = \"/a\"\n")),
        ("projects as a list", Spoil::Text("projects = [\"/a\"]\n")),
        ("not text", Spoil::Bytes(&[0xff, 0xfe, 0x00])),
        ("a folder", Spoil::Folder),
    ];
    for (what, spoil) in &claude_files {
        let machine = Machine::new();
        let kept = machine.folder("kept");
        machine.codex_lists(&[&kept]);
        spoil.apply(&machine.locations().claude_config);

        let rows = list(&machine.locations());

        assert_eq!(
            paths(&rows),
            vec![kept.as_str()],
            "Claude Code's file is {what}"
        );
        assert_eq!(
            rows[0].sources,
            vec![Source::Codex],
            "Claude Code's file is {what}"
        );
    }
    for (what, spoil) in &codex_files {
        let machine = Machine::new();
        let kept = machine.folder("kept");
        machine.claude_lists(&[&kept]);
        spoil.apply(&machine.locations().codex_config);

        let rows = list(&machine.locations());

        assert_eq!(paths(&rows), vec![kept.as_str()], "Codex's file is {what}");
        assert_eq!(
            rows[0].sources,
            vec![Source::Claude],
            "Codex's file is {what}"
        );
    }
}

// session-workspace-creation::US-001/AC-11
#[test]
fn rows_with_a_last_input_time_come_first_newest_first_and_the_rest_follow_by_name() {
    let machine = Machine::new();
    let alpha = machine.folder("alpha");
    let bravo = machine.folder("bravo");
    let charlie = machine.folder("charlie");
    let delta = machine.folder("delta");
    let echo = machine.folder("echo");
    let foxtrot = machine.folder("foxtrot");
    let delta_link = machine.home().join("delta-link");
    symlink(&delta, &delta_link).unwrap();
    let foxtrot_link = machine.home().join("foxtrot-link");
    symlink(&foxtrot, &foxtrot_link).unwrap();
    let (delta_link, foxtrot_link) = (
        delta_link.to_str().unwrap().to_string(),
        foxtrot_link.to_str().unwrap().to_string(),
    );
    machine.claude_lists(&[&alpha, &bravo, &charlie, &delta, &foxtrot]);
    // Codex's own path for foxtrot is a link to it, and its only echo.
    machine.codex_lists(&[&foxtrot_link, &echo]);
    machine.history(&[
        typed_in(&bravo, 100),
        typed_in(&bravo, 300),
        typed_in(&bravo, 200),
        typed_in(&charlie, 500),
        typed_in(&echo, 400),
        // delta is typed in through a link, and foxtrot under both of its paths.
        typed_in(&delta_link, 600),
        typed_in(&foxtrot, 250),
        typed_in(&foxtrot_link, 350),
    ]);

    let rows = list(&machine.locations());

    assert_eq!(
        names(&rows),
        vec!["delta", "charlie", "echo", "foxtrot", "bravo", "alpha"]
    );
}

// session-workspace-creation::US-001/AC-11
#[test]
fn rows_alike_in_time_are_ordered_by_folder_name_ignoring_case_and_then_by_path() {
    let machine = Machine::new();
    let first_atlas = machine.folder("play/atlas");
    let second_atlas = machine.folder("work/atlas");
    let beta = machine.folder("Beta");
    let alpha = machine.folder("alpha");
    let zulu = machine.folder("Zulu");
    machine.claude_lists(&[&zulu, &second_atlas, &beta, &first_atlas, &alpha]);

    let without_times = list(&machine.locations());

    assert_eq!(
        paths(&without_times),
        vec![
            alpha.as_str(),
            first_atlas.as_str(),
            second_atlas.as_str(),
            beta.as_str(),
            zulu.as_str()
        ]
    );

    machine.history(&[typed_in(&zulu, 100), typed_in(&beta, 100)]);

    let with_equal_times = list(&machine.locations());

    assert_eq!(
        paths(&with_equal_times),
        vec![
            beta.as_str(),
            zulu.as_str(),
            alpha.as_str(),
            first_atlas.as_str(),
            second_atlas.as_str()
        ]
    );
}

// session-workspace-creation::US-001/AC-11
#[test]
fn a_history_line_that_is_not_understood_is_skipped() {
    let machine = Machine::new();
    let alpha = machine.folder("alpha");
    let bravo = machine.folder("bravo");
    let charlie = machine.folder("charlie");
    machine.claude_lists(&[&alpha, &bravo, &charlie]);
    let lines: Vec<Vec<u8>> = vec![
        b"not json at all".to_vec(),
        b"".to_vec(),
        // No time, a time that is text, a negative one, a folder that is not text, a line that is not a record.
        json!({ "display": "x", "project": alpha })
            .to_string()
            .into_bytes(),
        json!({ "timestamp": "900", "project": alpha })
            .to_string()
            .into_bytes(),
        json!({ "timestamp": -5, "project": alpha })
            .to_string()
            .into_bytes(),
        json!({ "timestamp": 900, "project": 7 })
            .to_string()
            .into_bytes(),
        b"[1, 2]".to_vec(),
        typed_in(&bravo, 300).into_bytes(),
        typed_in(&alpha, 100).into_bytes(),
    ];
    write(&machine.locations().claude_history, lines.join(&b'\n'));

    let rows = list(&machine.locations());

    // Without the lines that are skipped alpha has the least time and charlie none; read as times, they put alpha first.
    assert_eq!(names(&rows), vec!["bravo", "alpha", "charlie"]);
}

// session-workspace-creation::US-001/AC-11
#[test]
fn a_history_that_does_not_exist_or_cannot_be_read_gives_no_times() {
    for what in ["does not exist", "is a folder"] {
        let machine = Machine::new();
        let bravo = machine.folder("bravo");
        let alpha = machine.folder("alpha");
        machine.claude_lists(&[&bravo, &alpha]);
        if what == "is a folder" {
            fs::create_dir_all(&machine.locations().claude_history).unwrap();
        }

        let rows = list(&machine.locations());

        assert_eq!(names(&rows), vec!["alpha", "bravo"], "the history {what}");
    }
}

// session-workspace-creation::US-001/AC-09
#[test]
fn the_window_gets_each_project_as_name_path_display_and_sources_and_nothing_of_the_files_besides()
{
    let machine = Machine::new();
    let atlas = machine.folder("atlas");
    let elsewhere = tempfile::tempdir().unwrap();
    let outside = elsewhere.path().join("scratch pad");
    fs::create_dir(&outside).unwrap();
    let home = machine.home().to_str().unwrap().to_string();
    let outside = outside.to_str().unwrap().to_string();
    machine.claude_lists(&[&atlas, &home]);
    machine.codex_lists(&[&atlas, &outside]);

    let rows = list(&machine.locations());

    // The names of the temporary folders are not known; each row is found by its path.
    let mut sent = serde_json::to_value(&rows)
        .unwrap()
        .as_array()
        .unwrap()
        .clone();
    sent.sort_by_key(|row| row["path"].as_str().unwrap().to_string());
    let mut expected = vec![
        json!({
            "name": machine.home().file_name().unwrap().to_str().unwrap(),
            "path": home,
            "display": "~",
            "sources": ["claude"],
        }),
        json!({ "name": "atlas", "path": atlas, "display": "~/atlas", "sources": ["claude", "codex"] }),
        json!({ "name": "scratch pad", "path": outside, "display": outside, "sources": ["codex"] }),
    ];
    expected.sort_by_key(|row| row["path"].as_str().unwrap().to_string());
    assert_eq!(sent, expected);
}
