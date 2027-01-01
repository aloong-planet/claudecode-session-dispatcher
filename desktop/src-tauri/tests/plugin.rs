//! The settings that the app gives a session: without the agent view (session-workspace-creation::US-001/AC-13) and, for
//! one loading the app's copy of the plugin, with the option values (session-workspace::CON-004). No user settings on
//! this Mac hold option values of the plugin (2026-12-04), so the fixtures take the form the README documents:
//! `options` of the entry `cc-session-pool@cc-session-pool` in `pluginConfigs`.

use session_workspace::plugin::session_settings;

fn installed(entry: &str) -> String {
    format!(
        r#"{{"model":"opus","pluginConfigs":{{"cc-session-pool@cc-session-pool":{entry},"other@market":{{"options":{{"x":1}}}}}}}}"#
    )
}

#[test]
fn the_values_stored_for_the_installed_plugin_are_given_under_the_inline_entry() {
    assert_eq!(
        session_settings(Some(&installed(
            r#"{"options":{"compact_self_min_input_tokens":400000}}"#
        ))),
        r#"{"disableAgentView":true,"pluginConfigs":{"cc-session-pool@inline":{"options":{"compact_self_min_input_tokens":400000}}}}"#
    );
}

#[test]
fn no_values_are_given_where_the_user_settings_hold_none() {
    for (what, settings) in [
        ("no user settings", None),
        (
            "user settings that are not JSON",
            Some("{ not json".to_string()),
        ),
        (
            "no entry of the plugin",
            Some(r#"{"pluginConfigs":{"other@market":{"options":{"x":1}}}}"#.to_string()),
        ),
        ("an entry without options", Some(installed("{}"))),
        (
            "an entry that holds no option value",
            Some(installed(r#"{"options":{}}"#)),
        ),
    ] {
        assert_eq!(
            session_settings(settings.as_deref()),
            r#"{"disableAgentView":true}"#,
            "{what}"
        );
    }
}
