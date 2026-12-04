//! Links in a session's output that the owner opens in the default browser.

use std::process::{Command, Stdio};

/// `url` when it is a web link, the only kind the app opens (session-workspace::REQ-003/AC-01); none for any other
/// scheme, such as `file:` or `javascript:`, and for text that is not one link.
pub fn web_link(url: &str) -> Option<&str> {
    let scheme = url.split_once("://")?.0;
    let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    let one_link = !url.chars().any(|c| c.is_whitespace() || c.is_control());
    (web && one_link).then_some(url)
}

/// Opens a web link in the default browser.
pub fn open(url: &str) -> Result<(), String> {
    let url = web_link(url).ok_or_else(|| format!("not a web link: {url}"))?;
    let status = Command::new("/usr/bin/open")
        .arg(url)
        .stdin(Stdio::null())
        .status()
        .map_err(|error| format!("open could not run: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open failed for {url}"))
    }
}
