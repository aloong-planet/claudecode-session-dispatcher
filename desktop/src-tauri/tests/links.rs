//! Which links in a session's output the app opens.

use session_workspace::links::web_link;

// session-workspace::REQ-003/AC-01
#[test]
fn only_web_links_are_opened() {
    for url in [
        "https://github.com/aloong-planet/ui/pull/12",
        "http://localhost:1420/",
        "HTTPS://EXAMPLE.COM",
    ] {
        assert_eq!(web_link(url), Some(url), "{url}");
    }
    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "mailto:owner@example.com",
        "ftp://example.com",
        "https://a b",
        "/Users/owner/notes.md",
    ] {
        assert_eq!(web_link(url), None, "{url}");
    }
}
