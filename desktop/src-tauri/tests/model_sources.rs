//! The sources of the worker settings card's model choices: the user settings of Claude Code, the gateway's address and
//! credentials, and the request for the gateway's models (session-workspace::US-004/AC-09, session-workspace::US-004/AC-10).
//!
//! Gaps:
//! - That the token is in no process's argument list is not driven: the request goes to curl on standard input by
//!   construction, and a test cannot read the argument lists of a process that ends in milliseconds.
//! - A gateway at an https address is not driven: no test server speaks TLS; curl does.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use session_workspace::model_sources::{
    self, GatewayFailure, GatewayModel, PickerRow, UserSettings, gateway_base_url, model_settings,
    read_user_settings, request_headers,
};

fn fetch_models(
    settings: &UserSettings,
    env: &BTreeMap<String, String>,
    budget: Duration,
) -> Result<Vec<GatewayModel>, GatewayFailure> {
    model_sources::fetch_models(settings, env, budget, |_| {})
}

fn models_from_body(body: &str) -> Option<Vec<GatewayModel>> {
    model_sources::models_from_body(body.as_bytes())
}

fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

fn read(json: &str) -> UserSettings {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    fs::write(&path, json).unwrap();
    read_user_settings(&path)
}

fn row(model: &str, label: Option<&str>) -> PickerRow {
    PickerRow {
        model: model.into(),
        label: label.map(str::to_string),
    }
}

// session-workspace::US-004/AC-09, "Claude Code's model settings": a file shaped like the owner's own, with the keys
// the card does not read around the ones it does, and rows that carry a `description` beside `model` and `label`
#[test]
fn a_user_settings_file_gives_its_env_picker_rows_and_helper_among_keys_the_card_does_not_read() {
    let settings = read(
        r#"{
          "cleanupPeriodDays": 30,
          "env": {
            "ANTHROPIC_BASE_URL": "http://127.0.0.1:3425",
            "ANTHROPIC_AUTH_TOKEN": "magpie",
            "ANTHROPIC_DEFAULT_SONNET_MODEL": "claude-sonnet-5-5[1m]",
            "CLAUDE_CODE_MAX_CONTEXT_TOKENS": "272000",
            "A_NUMBER": 5
          },
          "permissions": {"allow": [], "defaultMode": "auto"},
          "model": "codex/gpt-6.2-astra",
          "apiKeyHelper": "cat ~/.magpie-token",
          "modelPicker": {"options": [
            {"model": "auto/claude-sonnet-5-5[1m]", "label": "Claude Sonnet 5.5 · routing group", "description": "via magpie"},
            {"model": "claude-haiku-5-5"}
          ]},
          "modelSettings": {"claude-opus-5-5": {"x": 1}},
          "hooks": {}
        }"#,
    );
    assert_eq!(
        settings.env,
        env(&[
            ("ANTHROPIC_BASE_URL", "http://127.0.0.1:3425"),
            ("ANTHROPIC_AUTH_TOKEN", "magpie"),
            ("ANTHROPIC_DEFAULT_SONNET_MODEL", "claude-sonnet-5-5[1m]"),
            ("CLAUDE_CODE_MAX_CONTEXT_TOKENS", "272000"),
        ])
    );
    assert_eq!(
        settings.api_key_helper.as_deref(),
        Some("cat ~/.magpie-token")
    );
    assert_eq!(
        settings.model_picker,
        Some((
            vec![
                row(
                    "auto/claude-sonnet-5-5[1m]",
                    Some("Claude Sonnet 5.5 · routing group")
                ),
                row("claude-haiku-5-5", None)
            ],
            false
        ))
    );
    assert_eq!(settings.available_models, None);
}

// session-workspace::US-004/AC-09, "Claude Code's model settings": a setting of another form is read as absent, and so
// is every setting of a file that cannot be read or is not a JSON object
#[test]
fn a_setting_of_another_form_is_absent_and_so_is_each_setting_of_a_file_that_is_not_an_object() {
    for unreadable in ["{", "[]", "\"text\"", "null", ""] {
        assert_eq!(read(unreadable), UserSettings::default(), "{unreadable:?}");
    }
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(
        read_user_settings(&dir.path().join("none.json")),
        UserSettings::default()
    );
    fs::create_dir(dir.path().join("folder.json")).unwrap();
    assert_eq!(
        read_user_settings(&dir.path().join("folder.json")),
        UserSettings::default()
    );

    let settings = read(
        r#"{"env": ["A=1"], "apiKeyHelper": 5, "modelPicker": "all", "availableModels": ["opus", 5]}"#,
    );
    assert_eq!(settings, UserSettings::default());
    assert_eq!(read(r#"{"apiKeyHelper": "  "}"#).api_key_helper, None);

    // A malformed picker cannot replace the built-in options.
    assert_eq!(
        read(r#"{"modelPicker": {"options": "x", "replaceBuiltInOptions": "true"}}"#).model_picker,
        None
    );
    assert_eq!(
        read(r#"{"modelPicker":{"replaceBuiltInOptions":true}}"#).model_picker,
        None
    );
    for invalid in [
        r#"{"options":[{"model":"ok"},{}],"replaceBuiltInOptions":true}"#,
        r#"{"options":[{"model":"ok","label":7}],"replaceBuiltInOptions":true}"#,
        r#"{"options":[],"replaceBuiltInOptions":"true"}"#,
    ] {
        assert_eq!(
            read(&format!(r#"{{"modelPicker":{invalid}}}"#)).model_picker,
            None
        );
    }
    // An empty availableModels is a list that was set.
    assert_eq!(
        read(r#"{"availableModels": []}"#).available_models,
        Some(vec![])
    );
}

// session-workspace::US-004/AC-09, "The model gateway's models": the settings' env takes precedence over the login shell's
#[test]
fn the_settings_env_takes_precedence_over_the_login_shells_environment() {
    let settings =
        read(r#"{"env": {"ANTHROPIC_BASE_URL": "http://settings", "ONLY_SETTINGS": "s"}}"#);
    let login = env(&[("ANTHROPIC_BASE_URL", "http://login"), ("ONLY_LOGIN", "l")]);
    assert_eq!(
        settings.effective_environment(&login),
        env(&[
            ("ANTHROPIC_BASE_URL", "http://settings"),
            ("ONLY_SETTINGS", "s"),
            ("ONLY_LOGIN", "l")
        ])
    );
}

// session-workspace::US-004/AC-09, "Claude Code's model settings"; session-workspace::US-004/AC-10
#[test]
fn the_model_settings_name_the_family_models_the_custom_option_the_rows_and_whether_a_gateway_is_set()
 {
    let settings = read(
        r#"{"modelPicker": {"options": [{"model": "row-a", "label": "Row A"}], "replaceBuiltInOptions": true},
            "availableModels": ["opus"]}"#,
    );
    let shown = serde_json::to_value(model_settings(
        &settings,
        &env(&[
            ("ANTHROPIC_DEFAULT_OPUS_MODEL", "claude-opus-5-5[1m]"),
            ("ANTHROPIC_DEFAULT_HAIKU_MODEL", "  "),
            ("ANTHROPIC_CUSTOM_MODEL_OPTION", "my-model"),
            ("ANTHROPIC_CUSTOM_MODEL_OPTION_NAME", "My model"),
            ("ANTHROPIC_BASE_URL", "http://127.0.0.1:3425/"),
        ]),
    ))
    .unwrap();
    assert_eq!(
        shown,
        serde_json::json!({
            "families": {"opus": "claude-opus-5-5[1m]"},
            "customOption": {"model": "my-model", "name": "My model"},
            "pickerRows": [{"model": "row-a", "label": "Row A"}],
            "replaceBuiltInOptions": true,
            "availableModels": ["opus"],
            "gateway": true
        })
    );
    let bare = serde_json::to_value(model_settings(&UserSettings::default(), &env(&[]))).unwrap();
    assert_eq!(
        bare,
        serde_json::json!({"families": {}, "pickerRows": [], "replaceBuiltInOptions": false, "gateway": false})
    );
}

// session-workspace::US-004/AC-09, "The model gateway's models": a gateway is set while ANTHROPIC_BASE_URL is set and
// its host is neither anthropic.com nor a name under it
#[test]
fn a_gateway_is_a_base_url_whose_host_is_not_anthropics() {
    let base = |url: &str| gateway_base_url(&env(&[("ANTHROPIC_BASE_URL", url)]));
    assert_eq!(
        base("http://127.0.0.1:3425"),
        Some("http://127.0.0.1:3425".into())
    );
    assert_eq!(
        base("http://127.0.0.1:3425///"),
        Some("http://127.0.0.1:3425".into())
    );
    assert_eq!(
        base("https://gw.example.com/anthropic/"),
        Some("https://gw.example.com/anthropic".into())
    );
    for anthropic in [
        "https://api.anthropic.com",
        "https://anthropic.com/",
        "https://API.Anthropic.COM.:443/v1",
        "https://user:pw@api.anthropic.com",
    ] {
        assert_eq!(base(anthropic), None, "{anthropic}");
    }
    for gateway in [
        "https://anthropic.com.evil.io",
        "https://evilanthropic.com",
        "https://api.anthropic.com@evil.io/x",
        "https://evil.io/?u=api.anthropic.com",
        "https://[::1]:8080",
    ] {
        assert!(base(gateway).is_some(), "{gateway}");
    }
    assert_eq!(base(""), None);
    assert_eq!(base("   "), None);
    assert_eq!(gateway_base_url(&env(&[])), None);
}

// session-workspace::US-004/AC-10, "The model gateway's models": the request's headers
#[test]
fn the_request_carries_the_version_the_token_the_key_and_the_custom_headers_which_replace_a_header_of_the_same_name()
 {
    let headers = |pairs: &[(&str, &str)], helper: Option<&str>| {
        request_headers(&env(pairs), helper).unwrap()
    };
    let version = ("anthropic-version".to_string(), "2023-06-01".to_string());
    let pair = |name: &str, value: &str| (name.to_string(), value.to_string());

    assert_eq!(headers(&[], None), vec![version.clone()]);
    assert_eq!(
        headers(&[("ANTHROPIC_AUTH_TOKEN", "magpie")], None),
        vec![version.clone(), pair("Authorization", "Bearer magpie")]
    );
    assert_eq!(
        headers(&[("ANTHROPIC_API_KEY", "key")], None),
        vec![version.clone(), pair("x-api-key", "key")]
    );
    // Without a token or a key, the helper's output, trimmed, is both.
    assert_eq!(
        headers(&[], Some(" from-helper \n")),
        vec![
            version.clone(),
            pair("Authorization", "Bearer from-helper"),
            pair("x-api-key", "from-helper")
        ]
    );
    // A token and a key of the environment come before the helper's output.
    assert_eq!(
        headers(&[("ANTHROPIC_AUTH_TOKEN", "t")], Some("h")),
        vec![
            version.clone(),
            pair("Authorization", "Bearer t"),
            pair("x-api-key", "h")
        ]
    );
    assert_eq!(headers(&[], Some("  ")), vec![version.clone()]);
    // Custom headers: a line without a colon or with a name that is no header name is left out, and a header of the
    // same name, whatever its case, is replaced.
    assert_eq!(
        headers(
            &[
                ("ANTHROPIC_AUTH_TOKEN", "t"),
                (
                    "ANTHROPIC_CUSTOM_HEADERS",
                    "Anthropic-Version: 2024-01-01\nX-Route: a: b\nno colon here\nbad name: x\n: x\nauthorization: Bearer other\n"
                ),
            ],
            None
        ),
        vec![
            pair("Anthropic-Version", "2024-01-01"),
            pair("X-Route", "a: b"),
            pair("authorization", "Bearer other"),
        ]
    );
}

// session-workspace::US-004/AC-10: a header value with a line break would make a second header
#[test]
fn a_credential_with_a_line_break_makes_no_request() {
    let failure =
        request_headers(&env(&[("ANTHROPIC_AUTH_TOKEN", "x\r\nX-Evil: 1")]), None).unwrap_err();
    assert!(
        matches!(failure, GatewayFailure::Connect { .. }),
        "{failure:?}"
    );
    let failure = request_headers(&env(&[]), Some("a\nX-Evil: 1")).unwrap_err();
    assert!(
        matches!(failure, GatewayFailure::Connect { .. }),
        "{failure:?}"
    );
}

// session-workspace::US-004/AC-10, "The model gateway's models": the list as Magpie answers it, with fields besides
// `id` and `display_name`
#[test]
fn a_model_list_gives_the_text_ids_with_their_display_names_and_ignores_other_fields() {
    let body = r#"{"data":[
        {"id":"auto/claude-sonnet-5-5","display_name":"Claude Sonnet 5.5","object":"model","owned_by":"claude","pricing":{"prompt":"0.000002"},"reasoning_levels":["low"]},
        {"id":"codex/gpt-6.2-astra","owned_by":"codex"},
        {"id":"x"}
    ],"object":"list"}"#;
    assert_eq!(
        models_from_body(body),
        Some(vec![
            GatewayModel {
                id: "auto/claude-sonnet-5-5".into(),
                display_name: Some("Claude Sonnet 5.5".into())
            },
            GatewayModel {
                id: "codex/gpt-6.2-astra".into(),
                display_name: None
            },
            GatewayModel {
                id: "x".into(),
                display_name: None
            },
        ])
    );
    assert_eq!(models_from_body(r#"{"data":[]}"#), Some(vec![]));
    for not_a_list in [
        "",
        "<html>",
        "[]",
        r#"[[{"id":"a"}]]"#,
        r#"{"data":[["a"]]}"#,
        r#"{"models":[]}"#,
        r#"{"data":{}}"#,
        r#"{"data":"x"}"#,
        r#"{"data":[{"id":"ok"},{"id":7}]}"#,
        r#"{"data":[{}]}"#,
        r#"{"data":[null]}"#,
        r#"{"data":[{"id":"ok","display_name":7}]}"#,
        "null",
    ] {
        assert_eq!(models_from_body(not_a_list), None, "{not_a_list:?}");
    }
    // The read boundary may fall inside a multibyte character, including an ignored string.
    let body = "{\"metadata\":\"模型\",\"data\":[]}".as_bytes();
    let split = body.iter().position(|b| !b.is_ascii()).unwrap() + 1;
    assert_eq!(
        model_sources::models_from_body(body[..split].chain(&body[split..])),
        Some(vec![])
    );
    for invalid in [
        b"{\"metadata\":\"\xff\",\"data\":[{\"id\":\"a\"}]}".as_slice(),
        b"{\"data\":[{\"id\":\"a\",\"extra\":\"\xff\"}]}",
    ] {
        assert_eq!(model_sources::models_from_body(invalid), None);
    }
}

// session-workspace::US-004/AC-10: the shapes the window reads (desktop/src/backend.ts: GatewayFailure, GatewayModel)
#[test]
fn a_failure_and_a_model_reach_the_window_in_the_shapes_it_reads() {
    let shown = |failure: GatewayFailure| serde_json::to_value(failure).unwrap();
    assert_eq!(
        shown(GatewayFailure::Helper {
            text: "no token".into()
        }),
        serde_json::json!({"kind": "helper", "text": "no token"})
    );
    assert_eq!(
        shown(GatewayFailure::Timeout),
        serde_json::json!({"kind": "timeout"})
    );
    assert_eq!(
        shown(GatewayFailure::Connect {
            text: "refused".into()
        }),
        serde_json::json!({"kind": "connect", "text": "refused"})
    );
    assert_eq!(
        shown(GatewayFailure::Status { status: 401 }),
        serde_json::json!({"kind": "status", "status": 401})
    );
    assert_eq!(
        shown(GatewayFailure::NotList),
        serde_json::json!({"kind": "notList"})
    );
    assert_eq!(
        serde_json::to_value([
            GatewayModel {
                id: "a/b".into(),
                display_name: Some("A B".into())
            },
            GatewayModel {
                id: "c".into(),
                display_name: None
            },
        ])
        .unwrap(),
        serde_json::json!([{"id": "a/b", "displayName": "A B"}, {"id": "c"}])
    );
}

/// A gateway on a loopback port that accepts one connection, reads its request and answers it with `answer`.
struct Stub {
    base: String,
    requests: mpsc::Receiver<String>,
}

fn serve(answer: impl FnOnce(&mut TcpStream) + Send + 'static) -> Stub {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (sender, requests) = mpsc::channel();
    thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let mut request = Vec::new();
        let mut chunk = [0u8; 1024];
        while !request.windows(4).any(|window| window == b"\r\n\r\n") {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => request.extend_from_slice(&chunk[..read]),
            }
        }
        let _ = sender.send(String::from_utf8_lossy(&request).into_owned());
        answer(&mut stream);
    });
    Stub { base, requests }
}

fn reply(status: &'static str, body: String) -> impl FnOnce(&mut TcpStream) + Send + 'static {
    move |stream| {
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
}

fn magpie_list() -> String {
    r#"{"data":[{"id":"auto/claude-sonnet-5-5","display_name":"Claude Sonnet 5.5","owned_by":"claude"},{"id":"codex/gpt-6.2-astra","display_name":"GPT 6.2 Astra","owned_by":"codex"}],"object":"list"}"#.to_string()
}

/// The settings and environment for a gateway at `base`; `NO_PROXY` keeps a proxy of the machine out of the test.
fn gateway_env(base: &str, more: &[(&str, &str)]) -> BTreeMap<String, String> {
    let mut environment = env(&[
        ("ANTHROPIC_BASE_URL", base),
        ("NO_PROXY", "*"),
        ("no_proxy", "*"),
    ]);
    environment.extend(env(more));
    environment
}

const BUDGET: Duration = Duration::from_secs(3);

#[test]
fn an_invalid_gateway_or_an_expired_budget_is_reported_before_running_the_helper() {
    let settings = read(r#"{"apiKeyHelper":"exit 1"}"#);
    for address in ["ftp://localhost", "http://localhost/a\nb", "missing-scheme"] {
        assert!(
            matches!(
                fetch_models(&settings, &gateway_env(address, &[]), BUDGET),
                Err(GatewayFailure::Connect { .. })
            ),
            "{address:?}"
        );
    }
    assert_eq!(
        fetch_models(
            &settings,
            &gateway_env("http://localhost", &[]),
            Duration::ZERO
        ),
        Err(GatewayFailure::Timeout)
    );
}

// session-workspace::US-004/AC-10
#[test]
fn the_gateway_is_asked_for_its_models_with_the_headers_the_spec_names_and_its_list_is_given() {
    let stub = serve(reply("200 OK", magpie_list()));
    let environment = gateway_env(
        &format!("{}//", stub.base),
        &[
            ("ANTHROPIC_AUTH_TOKEN", "magpie"),
            ("ANTHROPIC_CUSTOM_HEADERS", "X-Route: a\nx-api-key: custom"),
        ],
    );

    let models = fetch_models(&UserSettings::default(), &environment, BUDGET).unwrap();

    assert_eq!(
        models,
        vec![
            GatewayModel {
                id: "auto/claude-sonnet-5-5".into(),
                display_name: Some("Claude Sonnet 5.5".into())
            },
            GatewayModel {
                id: "codex/gpt-6.2-astra".into(),
                display_name: Some("GPT 6.2 Astra".into())
            },
        ]
    );
    let request = stub.requests.recv_timeout(Duration::from_secs(5)).unwrap();
    let lines: Vec<&str> = request.lines().collect();
    assert_eq!(lines[0], "GET /v1/models?limit=1000 HTTP/1.1");
    for header in [
        "anthropic-version: 2023-06-01",
        "Authorization: Bearer magpie",
        "X-Route: a",
        "x-api-key: custom",
    ] {
        assert!(lines.contains(&header), "{header} in {lines:?}");
    }
}

// session-workspace::US-004/AC-10: no token, no key and no helper send no credential
#[test]
fn an_anonymous_gateway_gets_no_credentials_and_can_return_models_after_large_metadata() {
    let body = format!(
        r#"{{"metadata":"{}","data":[{{"id":"sample/one"}}]}}"#,
        "x".repeat(4 * 1024 * 1024)
    );
    let stub = serve(reply("200 OK", body));
    let models = fetch_models(
        &UserSettings::default(),
        &gateway_env(&stub.base, &[]),
        BUDGET,
    )
    .unwrap();
    assert_eq!(
        models,
        vec![GatewayModel {
            id: "sample/one".into(),
            display_name: None
        }]
    );
    let request = stub
        .requests
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .to_lowercase();
    assert!(
        !request.contains("authorization") && !request.contains("x-api-key"),
        "{request}"
    );
}

// session-workspace::US-004/AC-10 (the answers that are not a list)
#[test]
fn an_answer_other_than_200_is_its_status_a_redirect_is_not_followed_and_a_body_that_is_no_list_is_refused()
 {
    let status = |status: &'static str, body: &str| {
        let stub = serve(reply(status, body.to_string()));
        fetch_models(
            &UserSettings::default(),
            &gateway_env(&stub.base, &[]),
            BUDGET,
        )
        .unwrap_err()
    };
    assert_eq!(
        status("401 Unauthorized", "{\"error\":\"no\"}"),
        GatewayFailure::Status { status: 401 }
    );
    assert_eq!(
        status("500 Internal Server Error", ""),
        GatewayFailure::Status { status: 500 }
    );
    // A 200 with a body that is no list.
    assert_eq!(
        status("200 OK", "<html>login</html>"),
        GatewayFailure::NotList
    );
    assert_eq!(status("200 OK", r#"{"data":{}}"#), GatewayFailure::NotList);

    // A redirect to a port nothing listens on: followed, it would be a failure to connect, not the 302.
    let nothing = TcpListener::bind("127.0.0.1:0").unwrap();
    let elsewhere = format!("http://{}/models", nothing.local_addr().unwrap());
    drop(nothing);
    let stub = serve(move |stream| {
        let _ = write!(
            stream,
            "HTTP/1.1 302 Found\r\nLocation: {elsewhere}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    });
    assert_eq!(
        fetch_models(
            &UserSettings::default(),
            &gateway_env(&stub.base, &[]),
            BUDGET
        )
        .unwrap_err(),
        GatewayFailure::Status { status: 302 }
    );
}

// session-workspace::US-004/AC-10
#[test]
fn a_gateway_that_cannot_be_reached_gives_curls_own_message_and_one_that_does_not_answer_times_out()
{
    let nothing = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", nothing.local_addr().unwrap());
    drop(nothing);
    let failure =
        fetch_models(&UserSettings::default(), &gateway_env(&base, &[]), BUDGET).unwrap_err();
    let GatewayFailure::Connect { text } = failure else {
        panic!("{failure:?}")
    };
    assert!(
        !text.is_empty() && !text.starts_with("curl:") && !text.starts_with('('),
        "{text}"
    );

    let stub = serve(|_stream| thread::sleep(Duration::from_secs(5)));
    let started = Instant::now();
    let failure = fetch_models(
        &UserSettings::default(),
        &gateway_env(&stub.base, &[]),
        Duration::from_millis(600),
    )
    .unwrap_err();
    assert_eq!(failure, GatewayFailure::Timeout);
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
}

// session-workspace::US-004/AC-10: a token with a quote and a backslash reaches the gateway as it is
#[test]
fn a_token_with_a_quote_and_a_backslash_is_sent_unchanged() {
    let stub = serve(reply("200 OK", magpie_list()));
    let token = r#"a"b\c d"#;
    fetch_models(
        &UserSettings::default(),
        &gateway_env(&stub.base, &[("ANTHROPIC_AUTH_TOKEN", token)]),
        BUDGET,
    )
    .unwrap();
    let request = stub.requests.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        request
            .lines()
            .any(|line| line == format!("Authorization: Bearer {token}")),
        "{request}"
    );
}

// session-workspace::US-004/AC-10, "The model gateway's models": the helper stands in for a token or a key
#[test]
fn the_helper_runs_with_the_environment_and_its_output_is_the_token_and_the_key() {
    let stub = serve(reply("200 OK", magpie_list()));
    // Cargo sets this variable in the test process. It is absent from the effective login environment.
    assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
    let settings = read(
        r#"{"apiKeyHelper": "test -z \"${CARGO_MANIFEST_DIR+x}\" || exit 7; echo \"$HELPER_PREFIX-token\"; echo ignored-noise >&2"}"#,
    );
    let environment = gateway_env(&stub.base, &[("HELPER_PREFIX", "from-env")]);
    let phases = std::cell::RefCell::new(Vec::new());
    model_sources::fetch_models(&settings, &environment, BUDGET, |running| {
        phases.borrow_mut().push(running);
    })
    .unwrap();
    assert_eq!(phases.into_inner(), [true, false]);

    let request = stub.requests.recv_timeout(Duration::from_secs(5)).unwrap();
    let lines: Vec<&str> = request.lines().collect();
    assert!(
        lines.contains(&"Authorization: Bearer from-env-token"),
        "{lines:?}"
    );
    assert!(lines.contains(&"x-api-key: from-env-token"), "{lines:?}");
}

// session-workspace::US-004/AC-10: a helper is run only while a token or a key is missing
#[test]
fn the_helper_is_not_run_while_a_token_and_a_key_are_both_set() {
    let stub = serve(reply("200 OK", magpie_list()));
    let settings = read(r#"{"apiKeyHelper": "exit 1"}"#);
    let environment = gateway_env(
        &stub.base,
        &[("ANTHROPIC_AUTH_TOKEN", "t"), ("ANTHROPIC_API_KEY", "k")],
    );
    assert!(fetch_models(&settings, &environment, BUDGET).is_ok());
}

// session-workspace::US-004/AC-10: no request is made after a helper failed, and the failure names the helper's error
#[test]
fn a_helper_that_fails_or_does_not_finish_fails_the_request_before_any_is_made() {
    // A gateway that nothing listens on: a request made would be a failure to connect.
    let nothing = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", nothing.local_addr().unwrap());
    drop(nothing);
    let environment = gateway_env(&base, &[]);

    let failing = read(r#"{"apiKeyHelper": "echo 'no token in the keychain' >&2; exit 3"}"#);
    assert_eq!(
        fetch_models(&failing, &environment, BUDGET).unwrap_err(),
        GatewayFailure::Helper {
            text: "no token in the keychain".into()
        }
    );
    let silent = read(r#"{"apiKeyHelper": "exit 4"}"#);
    let GatewayFailure::Helper { text } = fetch_models(&silent, &environment, BUDGET).unwrap_err()
    else {
        panic!("not a helper failure")
    };
    assert!(text.contains('4'), "{text}");

    let started = Instant::now();
    let hanging = read(r#"{"apiKeyHelper": "sleep 30"}"#);
    assert_eq!(
        fetch_models(&hanging, &environment, Duration::from_millis(500)).unwrap_err(),
        GatewayFailure::Helper {
            text: "3 秒内没有结束".into()
        }
    );
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
}

// session-workspace::US-004/AC-10: without a gateway, nothing is requested
#[test]
fn without_a_gateway_nothing_is_requested_and_no_model_is_given() {
    let settings = read(r#"{"apiKeyHelper": "exit 1"}"#);
    assert_eq!(fetch_models(&settings, &env(&[]), BUDGET), Ok(vec![]));
    let anthropic = env(&[("ANTHROPIC_BASE_URL", "https://api.anthropic.com")]);
    assert_eq!(fetch_models(&settings, &anthropic, BUDGET), Ok(vec![]));
}
