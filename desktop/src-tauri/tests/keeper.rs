//! The keeper the app keeps running in its tmux server (session-workspace-idle-stop::REQ-004), run here by a stand-in
//! for Node on a private server of the test's own.
//!
//! That the app sees to its keeper as it starts and at each refresh of the sidebar, and that the real keeper runs from
//! the app's copy of the plugin, is a case of the end-to-end suite (desktop/e2e/session-workspace.e2e.ts).

mod common;

use std::fs;
use std::time::Duration;

use std::path::Path;

use common::{TestWorkspace, no_sessions, wait_for, write_executable};
use session_workspace::dispatcher::{started, worker_panes};
use session_workspace::keeper::{
    KeeperCommand, Launch, OPTION, Running, identity, launch, running,
};

const WAIT: Duration = Duration::from_secs(10);

fn keeper(id: &str, identity: &str) -> Running {
    Running {
        id: id.into(),
        identity: identity.into(),
    }
}

// session-workspace-idle-stop::REQ-004/AC-01
#[test]
fn one_keeper_of_the_apps_identity_is_kept_and_every_other_ended_or_one_started() {
    let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
    let ours = "0.2.0+00112233aabbccdd";
    let cases = [
        (
            "none",
            vec![],
            Launch {
                end: vec![],
                start: true,
            },
        ),
        (
            "the same identity",
            vec![keeper("$1", ours)],
            Launch {
                end: vec![],
                start: false,
            },
        ),
        (
            "the same version from other plugin files",
            vec![keeper("$1", "0.2.0+99887766aabbccdd")],
            Launch {
                end: ids(&["$1"]),
                start: true,
            },
        ),
        (
            "one of another version",
            vec![keeper("$1", "0.1.0+00112233aabbccdd")],
            Launch {
                end: ids(&["$1"]),
                start: true,
            },
        ),
        (
            "one an app holding only its version started",
            vec![keeper("$1", "0.2.0")],
            Launch {
                end: ids(&["$1"]),
                start: true,
            },
        ),
        (
            "another listed before ours",
            vec![keeper("$1", "0.1.0"), keeper("$2", ours)],
            Launch {
                end: ids(&["$1"]),
                start: false,
            },
        ),
        (
            "two of ours and another",
            vec![
                keeper("$1", ours),
                keeper("$2", "0.3.0+00112233aabbccdd"),
                keeper("$3", ours),
            ],
            Launch {
                end: ids(&["$2", "$3"]),
                start: false,
            },
        ),
    ];
    for (what, keepers, expected) in cases {
        assert_eq!(launch(&keepers, Some(ours)), expected, "{what}");
    }
    // An identity the app could not compute: the keepers are left as they are, and none is started.
    for keepers in [vec![], vec![keeper("$1", "0.1.0"), keeper("$2", ours)]] {
        assert_eq!(launch(&keepers, None), Launch::default(), "{keepers:?}");
    }
}

/// A copy of the plugin as the app ships it: `plugin/` with the keeper's sources in `src/` beside it, one of them
/// importing a file of the plugin.
fn plugin_copy(root: &Path) -> std::path::PathBuf {
    fs::create_dir_all(root.join("plugin").join("hooks")).unwrap();
    fs::write(root.join("plugin").join("mod.ts"), "export {};\n").unwrap();
    // A plugin file imported in each of the forms TypeScript allows.
    fs::write(
        root.join("plugin").join("hooks").join("rule.ts"),
        "import { single } from './single.ts';\nexport * from\n  `./template.ts`;\nconst later = await import (\"./dynamic.ts\");\nexport const rule = 1;\n",
    )
    .unwrap();
    for name in ["single.ts", "template.ts", "dynamic.ts"] {
        fs::write(root.join("plugin").join("hooks").join(name), "export {};\n").unwrap();
    }
    fs::create_dir_all(root.join("src").join("adapters")).unwrap();
    fs::write(
        root.join("src").join("keeper-command.ts"),
        "import { Keeper } from \"./keeper.ts\";\n",
    )
    .unwrap();
    fs::write(
        root.join("src").join("keeper.ts"),
        "import { rule } from \"../plugin/hooks/rule.ts\";\nexport class Keeper {}\n",
    )
    .unwrap();
    fs::write(
        root.join("src").join("adapters").join("tmux.ts"),
        "export const tmux = 1;\n",
    )
    .unwrap();
    root.join("plugin")
}

// session-workspace-idle-stop::REQ-004/AC-01, docs/specs/session-workspace-idle-stop.md "The keeper"
#[test]
fn the_keepers_identity_is_the_apps_version_with_a_fingerprint_that_changes_only_with_the_keepers_sources()
 {
    let dir = tempfile::tempdir().unwrap();
    let plugin = plugin_copy(dir.path());
    let first = identity(&plugin, "0.2.0").unwrap();
    let (version, fingerprint) = first.split_once('+').unwrap();
    assert_eq!(version, "0.2.0");
    assert_eq!(fingerprint.len(), 16, "{first}");
    assert!(
        fingerprint
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
        "{first}"
    );
    assert_eq!(
        identity(&plugin, "0.3.0").unwrap(),
        format!("0.3.0+{fingerprint}")
    );

    // What the keeper does not run from changes nothing: files that are not sources, and plugin files it does not import.
    fs::write(dir.path().join("src").join("keeper.log"), "a line").unwrap();
    fs::write(
        dir.path().join("src").join("adapters").join(".DS_Store"),
        "x",
    )
    .unwrap();
    fs::write(plugin.join("mod.ts"), "export const changed = 1;\n").unwrap();
    fs::write(dir.path().join("package.json"), "{}").unwrap();
    assert_eq!(identity(&plugin, "0.2.0").unwrap(), first);

    // Each edit of the keeper's sources changes it.
    let mut seen = vec![first.clone()];
    let edits: [(&str, &dyn Fn()); 7] = [
        ("a plugin file imported in single quotes edited", &|| {
            fs::write(
                dir.path().join("plugin").join("hooks").join("single.ts"),
                "export const a = 1;\n",
            )
            .unwrap()
        }),
        (
            "a plugin file imported on the next line in backquotes edited",
            &|| {
                fs::write(
                    dir.path().join("plugin").join("hooks").join("template.ts"),
                    "export const a = 1;\n",
                )
                .unwrap()
            },
        ),
        ("a plugin file imported at run time edited", &|| {
            fs::write(
                dir.path().join("plugin").join("hooks").join("dynamic.ts"),
                "export const a = 1;\n",
            )
            .unwrap()
        }),
        ("a plugin file a source imports edited", &|| {
            fs::write(
                dir.path().join("plugin").join("hooks").join("rule.ts"),
                "export const rule = 2;\n",
            )
            .unwrap()
        }),
        ("a source edited", &|| {
            fs::write(
                dir.path().join("src").join("keeper.ts"),
                "import { rule } from \"../plugin/hooks/rule.ts\";\nexport class Keeper { look() {} }\n",
            )
            .unwrap()
        }),
        ("a source in a folder below edited", &|| {
            fs::write(
                dir.path().join("src").join("adapters").join("tmux.ts"),
                "export const tmux = 2;\n",
            )
            .unwrap()
        }),
        ("a source added", &|| {
            fs::write(
                dir.path().join("src").join("adapters").join("clock.ts"),
                "export {};\n",
            )
            .unwrap()
        }),
    ];
    for (what, edit) in edits {
        edit();
        let now = identity(&plugin, "0.2.0").unwrap();
        assert!(!seen.contains(&now), "{what}: {now}");
        seen.push(now);
    }
}

// docs/specs/session-workspace-idle-stop.md, the failure-mode row "The app cannot compute the keeper's identity"
#[test]
fn the_keepers_identity_cannot_be_computed_without_its_sources() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("plugin")).unwrap();
    let missing = identity(&dir.path().join("plugin"), "0.2.0").unwrap_err();
    assert!(missing.contains("src"), "{missing}");

    // A source the keeper imports that leads out of the plugin's copy.
    let plugin = plugin_copy(&dir.path().join("copy"));
    fs::write(dir.path().join("outside.ts"), "export {};\n").unwrap();
    fs::write(
        dir.path().join("copy").join("src").join("keeper.ts"),
        "import \"../../outside.ts\";\n",
    )
    .unwrap();
    let refused = identity(&plugin, "0.2.0").unwrap_err();
    assert!(refused.contains("outside"), "{refused}");
}

/// Every module `src/keeper-command.ts` loads, by its path below the repository, or as named when it is no file of it.
/// Read apart from the app's own reading of imports: every string in any quote that starts with `./` or `../` is taken
/// as a module, and every other string that follows `from`, `import` or `import(` names one unless it is Node's.
fn keeper_modules() -> Vec<String> {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    let mut found: Vec<String> = Vec::new();
    let mut queue = vec![repository.join("src").join("keeper-command.ts")];
    while let Some(file) = queue.pop() {
        let text = fs::read_to_string(&file).unwrap();
        for quote in ['"', '\'', '`'] {
            let parts: Vec<&str> = text.split(quote).collect();
            for at in (1..parts.len()).step_by(2) {
                let name = parts[at];
                let before = parts[at - 1].trim_end();
                let relative = name.starts_with("./") || name.starts_with("../");
                let imported = ["from", "import", "import("]
                    .iter()
                    .any(|word| before.ends_with(word));
                if !relative && !(imported && !name.starts_with("node:")) {
                    continue;
                }
                let module = file.parent().unwrap().join(name).canonicalize();
                let shown = match &module {
                    Ok(path) if path.starts_with(&repository) => path
                        .strip_prefix(&repository)
                        .unwrap()
                        .display()
                        .to_string(),
                    _ => name.to_string(),
                };
                if !found.contains(&shown) {
                    found.push(shown);
                    if let Ok(path) = module {
                        queue.push(path);
                    }
                }
            }
        }
    }
    found
}

// docs/specs/session-workspace-idle-stop.md "The keeper": the keeper runs from files of the plugin's copy, which its
// identity fingerprints, and from Node's own modules; a package would be left out of the fingerprint.
#[test]
fn the_keeper_loads_only_files_of_the_plugins_copy() {
    let modules = keeper_modules();
    assert!(
        modules.contains(&"src/keeper.ts".to_string()),
        "{modules:?}"
    );
    let others: Vec<&String> = modules
        .iter()
        .filter(|module| !(module.starts_with("src/") || module.starts_with("plugin/")))
        .collect();
    assert_eq!(others, Vec::<&String>::new());
}

/// A stand-in for Node that records its arguments in `node-args` beside it, one per line, and waits.
const RECORDS_ITS_ARGUMENTS: &str = "#!/bin/sh\n{ for arg; do echo \"$arg\"; done; } > \"$(dirname \"$0\")/node-args.tmp\" && mv \"$(dirname \"$0\")/node-args.tmp\" \"$(dirname \"$0\")/node-args\"\nexec cat\n";

// session-workspace-idle-stop::REQ-004/AC-01, docs/specs/session-workspace-idle-stop.md "The keeper"
#[test]
fn the_app_starts_one_keeper_of_its_identity_from_its_plugin_replacing_one_of_another_and_starts_none_beside_it()
 {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let node = test.dir.path().join("node-bin").join("node");
    fs::create_dir(node.parent().unwrap()).unwrap();
    write_executable(&node, RECORDS_ITS_ARGUMENTS);
    // A keeper an app started from other plugin files.
    test.tmux
        .new_session(
            test.dir.path(),
            &[],
            &[(OPTION, "0.2.0+99887766aabbccdd")],
            &["/bin/sh".into(), "-c".into(), "exec cat".into()],
        )
        .unwrap();
    let command = KeeperCommand::new(node.clone(), &test.plugin.dir);

    command
        .keep_one(&test.tmux, Some("0.2.0+00112233aabbccdd"))
        .unwrap();

    let keepers = running(&test.tmux).unwrap();
    assert_eq!(keepers.len(), 1);
    assert_eq!(keepers[0].identity, "0.2.0+00112233aabbccdd");
    let arguments = wait_for(WAIT, "the keeper to record its arguments", || {
        fs::read_to_string(node.parent().unwrap().join("node-args")).ok()
    });
    let script = test.dir.path().join("src").join("keeper-command.ts");
    assert_eq!(
        arguments.lines().collect::<Vec<_>>(),
        [
            script.to_str().unwrap(),
            "--tmux",
            test.tmux_bin.to_str().unwrap(),
            "--socket",
            test.socket.as_str()
        ]
    );

    command
        .keep_one(&test.tmux, Some("0.2.0+00112233aabbccdd"))
        .unwrap();
    assert_eq!(running(&test.tmux).unwrap(), keepers);

    // Without an identity the running keeper is left as it is.
    command.keep_one(&test.tmux, None).unwrap();
    assert_eq!(running(&test.tmux).unwrap(), keepers);
}

// session-workspace-idle-stop::REQ-004/AC-02
#[test]
fn the_keepers_session_is_listed_as_no_dispatcher_standalone_session_or_worker() {
    let test = TestWorkspace::new("#!/bin/sh\nexec cat\n");
    let folder = test.folder("atlas");
    let dispatcher = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    let node = test.dir.path().join("node");
    write_executable(&node, "#!/bin/sh\nexec cat\n");

    KeeperCommand::new(node, &test.plugin.dir)
        .keep_one(&test.tmux, Some("0.2.0+00112233aabbccdd"))
        .unwrap();

    assert_eq!(running(&test.tmux).unwrap().len(), 1);
    let listed: Vec<String> = started(&test.tmux)
        .unwrap()
        .into_iter()
        .map(|session| session.id)
        .collect();
    assert_eq!(listed, [dispatcher]);
    assert_eq!(worker_panes(&test.tmux).unwrap(), []);
}
