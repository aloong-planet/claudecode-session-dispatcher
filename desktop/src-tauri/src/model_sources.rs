//! Where the worker settings card's model choices come from: the owner's user-level Claude Code settings, and the
//! model gateway's model list (session-workspace::US-004/AC-09, session-workspace::US-004/AC-10; docs/adr/0013).
//!
//! The gateway is asked through `/usr/bin/curl`, which takes its request on standard input, so the token is in no
//! process's argument list.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::tools::LoginEnvironment;

const CURL: &str = "/usr/bin/curl";
/// What of a helper's or the gateway's output is read.
const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
/// How much of a helper's error text is kept.
const TEXT_LIMIT: usize = 300;
const STATUS_MARK: &str = "\n__SESSION_WORKSPACE_HTTP__";
/// How long after its deadline a request is stopped by force, once curl's own time limit has not stopped it.
const GRACE: Duration = Duration::from_millis(300);

/// The settings of `~/.claude/settings.json` that the model choices use, each absent when the file does not hold it in
/// its form (session-workspace.md, "Claude Code's model settings").
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct UserSettings {
    /// The entries of `env` whose values are texts.
    pub env: BTreeMap<String, String>,
    pub api_key_helper: Option<String>,
    /// The `modelPicker` object: its rows and `replaceBuiltInOptions`.
    pub model_picker: Option<(Vec<PickerRow>, bool)>,
    pub available_models: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PickerRow {
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Reads the settings file at `path`; a file that cannot be read, is not JSON or is not an object holds none.
pub fn read_user_settings(path: &Path) -> UserSettings {
    let Ok(bytes) = std::fs::read(path) else {
        return UserSettings::default();
    };
    let Ok(Value::Object(object)) = serde_json::from_slice::<Value>(&bytes) else {
        return UserSettings::default();
    };
    let env = match object.get("env") {
        Some(Value::Object(entries)) => entries
            .iter()
            .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string())))
            .collect(),
        _ => BTreeMap::new(),
    };
    let api_key_helper = match object.get("apiKeyHelper") {
        Some(Value::String(command)) if !command.trim().is_empty() => Some(command.clone()),
        _ => None,
    };
    let model_picker = match object.get("modelPicker") {
        Some(Value::Object(picker)) => {
            let rows = match picker.get("options") {
                Some(Value::Array(options)) => options
                    .iter()
                    .filter_map(|option| {
                        let option = option.as_object()?;
                        Some(PickerRow {
                            model: option.get("model")?.as_str()?.to_string(),
                            label: option
                                .get("label")
                                .and_then(Value::as_str)
                                .map(str::to_string),
                        })
                    })
                    .collect(),
                _ => Vec::new(),
            };
            let replace = picker.get("replaceBuiltInOptions") == Some(&Value::Bool(true));
            Some((rows, replace))
        }
        _ => None,
    };
    let available_models = match object.get("availableModels") {
        Some(Value::Array(models)) => models
            .iter()
            .map(|model| model.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>(),
        _ => None,
    };
    UserSettings {
        env,
        api_key_helper,
        model_picker,
        available_models,
    }
}

impl UserSettings {
    /// The environment the model choices take their variables from: the owner's login shell's, over which the settings'
    /// `env` takes precedence.
    pub fn effective_environment(&self, login: &LoginEnvironment) -> BTreeMap<String, String> {
        let mut environment = login.clone();
        environment.extend(self.env.clone());
        environment
    }
}

/// What the card takes from Claude Code's model settings, as the window gets it.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSettings {
    families: Families,
    #[serde(skip_serializing_if = "Option::is_none")]
    custom_option: Option<CustomOption>,
    picker_rows: Vec<PickerRow>,
    replace_built_in_options: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    available_models: Option<Vec<String>>,
    gateway: bool,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct Families {
    #[serde(skip_serializing_if = "Option::is_none")]
    fable: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    opus: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sonnet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    haiku: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CustomOption {
    model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

/// A variable that is set to something.
fn variable(environment: &BTreeMap<String, String>, name: &str) -> Option<String> {
    environment
        .get(name)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// The model choices' settings from `settings` and `environment` (`UserSettings::effective_environment`).
pub fn model_settings(
    settings: &UserSettings,
    environment: &BTreeMap<String, String>,
) -> ModelSettings {
    let (picker_rows, replace_built_in_options) =
        settings.model_picker.clone().unwrap_or((Vec::new(), false));
    ModelSettings {
        families: Families {
            fable: variable(environment, "ANTHROPIC_DEFAULT_FABLE_MODEL"),
            opus: variable(environment, "ANTHROPIC_DEFAULT_OPUS_MODEL"),
            sonnet: variable(environment, "ANTHROPIC_DEFAULT_SONNET_MODEL"),
            haiku: variable(environment, "ANTHROPIC_DEFAULT_HAIKU_MODEL"),
        },
        custom_option: variable(environment, "ANTHROPIC_CUSTOM_MODEL_OPTION").map(|model| {
            CustomOption {
                model,
                name: variable(environment, "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME"),
            }
        }),
        picker_rows,
        replace_built_in_options,
        available_models: settings.available_models.clone(),
        gateway: gateway_base_url(environment).is_some(),
    }
}

/// `ANTHROPIC_BASE_URL` without its trailing slashes while a model gateway is set: it is set, and its host is neither
/// `anthropic.com` nor a name under it.
pub fn gateway_base_url(environment: &BTreeMap<String, String>) -> Option<String> {
    let url = variable(environment, "ANTHROPIC_BASE_URL")?;
    if let Ok(parsed) = tauri::Url::parse(&url)
        && let Some(host) = parsed.host_str().map(|host| host.trim_end_matches('.'))
        && (host == "anthropic.com" || host.ends_with(".anthropic.com"))
    {
        return None;
    }
    Some(url.trim_end_matches('/').to_string())
}

/// Builds the HTTP endpoint before consulting the credential helper.
fn models_endpoint(base: &str) -> Result<String, GatewayFailure> {
    let invalid = || GatewayFailure::Connect {
        text: "模型网关地址无效".into(),
    };
    if base.chars().any(char::is_control) {
        return Err(invalid());
    }
    let mut url = tauri::Url::parse(base).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    url.path_segments_mut()
        .map_err(|_| invalid())?
        .pop_if_empty()
        .extend(["v1", "models"]);
    url.set_query(Some("limit=1000"));
    Ok(url.into())
}

/// A model the gateway lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayModel {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

/// Why the gateway's models could not be had (session-workspace::US-004/AC-10); the window words it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GatewayFailure {
    Helper { text: String },
    Timeout,
    Connect { text: String },
    Status { status: u16 },
    NotList,
}

/// The headers of the request for the models: `helper_output` is the trimmed output of the settings' `apiKeyHelper`,
/// run when a token or a key is missing from `environment`.
pub fn request_headers(
    environment: &BTreeMap<String, String>,
    helper_output: Option<&str>,
) -> Result<Vec<(String, String)>, GatewayFailure> {
    let helper_output = helper_output.map(str::trim).filter(|text| !text.is_empty());
    let mut headers = vec![("anthropic-version".to_string(), "2023-06-01".to_string())];
    if let Some(token) =
        variable(environment, "ANTHROPIC_AUTH_TOKEN").or_else(|| helper_output.map(str::to_string))
    {
        headers.push(("Authorization".to_string(), format!("Bearer {token}")));
    }
    if let Some(key) =
        variable(environment, "ANTHROPIC_API_KEY").or_else(|| helper_output.map(str::to_string))
    {
        headers.push(("x-api-key".to_string(), key));
    }
    if let Some(custom) = environment.get("ANTHROPIC_CUSTOM_HEADERS") {
        for line in custom.lines() {
            let Some((name, value)) = line.split_once(':') else {
                continue;
            };
            let (name, value) = (name.trim(), value.trim());
            if name.is_empty() || !name.bytes().all(is_header_name_byte) {
                continue;
            }
            headers.retain(|(held, _)| !held.eq_ignore_ascii_case(name));
            headers.push((name.to_string(), value.to_string()));
        }
    }
    if headers
        .iter()
        .any(|(_, value)| value.chars().any(char::is_control))
    {
        return Err(GatewayFailure::Connect {
            text: "请求头含换行或控制字符".to_string(),
        });
    }
    Ok(headers)
}

fn is_header_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

/// The models of a gateway's answer: `data`'s objects with a text `id`; none when the answer is not a JSON object with
/// a `data` array.
pub fn models_from_body(body: &str) -> Option<Vec<GatewayModel>> {
    let value: Value = serde_json::from_str(body).ok()?;
    let data = value.as_object()?.get("data")?.as_array()?;
    data.iter()
        .map(|entry| {
            let entry = entry.as_object()?;
            Some(GatewayModel {
                id: entry.get("id")?.as_str()?.to_string(),
                display_name: match entry.get("display_name") {
                    Some(value) => Some(value.as_str()?.to_string()),
                    None => None,
                },
            })
        })
        .collect()
}

/// Requests the gateway's models, giving up `budget` from now. `environment` is
/// `UserSettings::effective_environment`; a process it starts has it over the app's own.
pub fn fetch_models(
    settings: &UserSettings,
    environment: &BTreeMap<String, String>,
    budget: Duration,
) -> Result<Vec<GatewayModel>, GatewayFailure> {
    let deadline = Instant::now() + budget;
    let Some(base) = gateway_base_url(environment) else {
        return Ok(Vec::new());
    };
    if Instant::now() >= deadline {
        return Err(GatewayFailure::Timeout);
    }
    let url = models_endpoint(&base)?;
    let missing_credential = variable(environment, "ANTHROPIC_AUTH_TOKEN").is_none()
        || variable(environment, "ANTHROPIC_API_KEY").is_none();
    let helper_output = match (&settings.api_key_helper, missing_credential) {
        (Some(command), true) => Some(run_helper(command, environment, deadline)?),
        _ => None,
    };
    let headers = request_headers(environment, helper_output.as_deref())?;
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(GatewayFailure::Timeout);
    }
    let config = curl_config(&url, &headers, left);
    let mut command = Command::new(CURL);
    command.args(["-q", "-K", "-"]).envs(environment);
    let finished = match run(command, Some(config.into_bytes()), deadline + GRACE) {
        Ok(finished) => finished,
        Err(RunError::TimedOut) => return Err(GatewayFailure::Timeout),
        Err(RunError::Spawn(text)) => return Err(GatewayFailure::Connect { text }),
    };
    match finished.status.code() {
        Some(0) => {}
        Some(28) => return Err(GatewayFailure::Timeout),
        code => {
            return Err(GatewayFailure::Connect {
                text: curl_error_text(&finished.stderr, code),
            });
        }
    }
    let stdout = String::from_utf8_lossy(&finished.stdout);
    let Some((body, status)) = stdout.rsplit_once(STATUS_MARK) else {
        return Err(GatewayFailure::NotList);
    };
    match status.trim().parse::<u16>() {
        Ok(200) => {}
        Ok(status) => return Err(GatewayFailure::Status { status }),
        Err(_) => return Err(GatewayFailure::NotList),
    }
    models_from_body(body).ok_or(GatewayFailure::NotList)
}

/// Runs the settings' `apiKeyHelper` as `/bin/sh -c` would, and gives its output, trimmed.
fn run_helper(
    command: &str,
    environment: &BTreeMap<String, String>,
    deadline: Instant,
) -> Result<String, GatewayFailure> {
    let helper = |text: String| GatewayFailure::Helper { text };
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", command]).envs(environment);
    let finished = match run(shell, None, deadline) {
        Ok(finished) => finished,
        Err(RunError::TimedOut) => return Err(helper("3 秒内没有结束".to_string())),
        Err(RunError::Spawn(text)) => return Err(helper(text)),
    };
    if !finished.status.success() {
        let stderr = String::from_utf8_lossy(&finished.stderr);
        let text = stderr.trim();
        return Err(helper(if text.is_empty() {
            finished.status.to_string()
        } else {
            limited(text)
        }));
    }
    Ok(String::from_utf8_lossy(&finished.stdout).trim().to_string())
}

fn limited(text: &str) -> String {
    if text.chars().count() <= TEXT_LIMIT {
        return text.to_string();
    }
    let mut kept: String = text.chars().take(TEXT_LIMIT).collect();
    kept.push('…');
    kept
}

/// curl's own message, without its `curl: (N) ` lead.
fn curl_error_text(stderr: &[u8], code: Option<i32>) -> String {
    let stderr = String::from_utf8_lossy(stderr);
    let line = stderr.lines().rfind(|line| !line.trim().is_empty());
    match line {
        Some(line) => {
            let line = line.trim();
            let line = line.strip_prefix("curl: ").unwrap_or(line);
            let line = match line
                .strip_prefix('(')
                .and_then(|rest| rest.split_once(") "))
            {
                Some((_, message)) => message,
                None => line,
            };
            limited(line)
        }
        None => match code {
            Some(code) => format!("curl 退出码 {code}"),
            None => "curl 被信号终止".to_string(),
        },
    }
}

/// curl's configuration for the request: read from standard input, so that no header is in an argument list.
fn curl_config(url: &str, headers: &[(String, String)], time: Duration) -> String {
    let quoted = |text: &str| format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""));
    let mut config = String::from("silent\nshow-error\ngloboff\n");
    config.push_str(&format!("max-time = \"{:.3}\"\n", time.as_secs_f64()));
    config.push_str(&format!("url = {}\n", quoted(url)));
    for (name, value) in headers {
        config.push_str(&format!(
            "header = {}\n",
            quoted(&format!("{name}: {value}"))
        ));
    }
    config.push_str(&format!(
        "write-out = {}\n",
        quoted(&format!("{STATUS_MARK}%{{http_code}}")).replace('\n', "\\n")
    ));
    config
}

struct Finished {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

enum RunError {
    Spawn(String),
    TimedOut,
}

/// Runs `command` with `stdin` as its input, in a process group of its own, and gives its output, or stops it and what it
/// started at `deadline`.
fn run(
    mut command: Command,
    stdin: Option<Vec<u8>>,
    deadline: Instant,
) -> Result<Finished, RunError> {
    command
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = command
        .spawn()
        .map_err(|error| RunError::Spawn(error.to_string()))?;
    let group = child.id() as libc::pid_t;
    let stop_group = || {
        // SAFETY: kill(2) with the negated id of the process group the child leads; no memory is shared.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    };
    if let Some(bytes) = stdin
        && let Some(mut pipe) = child.stdin.take()
    {
        thread::spawn(move || {
            let _ = pipe.write_all(&bytes);
        });
    }
    let (sender, receiver) = mpsc::channel();
    for (is_stdout, stream) in [
        (
            true,
            child
                .stdout
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
        ),
        (
            false,
            child
                .stderr
                .take()
                .map(|s| Box::new(s) as Box<dyn Read + Send>),
        ),
    ] {
        let Some(stream) = stream else { continue };
        let sender = sender.clone();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stream.take(OUTPUT_LIMIT).read_to_end(&mut bytes);
            let _ = sender.send((is_stdout, bytes));
        });
    }
    drop(sender);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                stop_group();
                let _ = child.wait();
                return Err(RunError::TimedOut);
            }
            Err(error) => {
                stop_group();
                return Err(RunError::Spawn(error.to_string()));
            }
        }
    };
    // Whatever the child left running would keep the pipes open.
    stop_group();
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    for _ in 0..2 {
        match receiver.recv_timeout(Duration::from_secs(1)) {
            Ok((true, bytes)) => stdout = bytes,
            Ok((false, bytes)) => stderr = bytes,
            Err(_) => break,
        }
    }
    Ok(Finished {
        status,
        stdout,
        stderr,
    })
}
