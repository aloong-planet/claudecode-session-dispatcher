//! The texts in which the app and the plugin write times.

use std::time::{Duration, UNIX_EPOCH};

use session_workspace::utc::{time_of, utc_time};

#[test]
fn times_are_written_in_utc_to_the_millisecond_and_read_back() {
    // The days since the epoch and the milliseconds of the day, as `date -u` has them: leap days, the end of a year and a
    // century without one among them.
    for (days, millis, text) in [
        (0, 0, "1970-01-01T00:00:00.000Z"),
        (11_016, 43_200_500, "2000-02-29T12:00:00.500Z"),
        (19_782, 86_399_999, "2024-02-29T23:59:59.999Z"),
        (20_796, 11_045_006, "2026-12-09T03:04:05.006Z"),
        (20_818, 86_399_001, "2026-12-31T23:59:59.001Z"),
        (47_541, 0, "2100-03-01T00:00:00.000Z"),
    ] {
        let time = UNIX_EPOCH + Duration::from_millis(days * 86_400_000 + millis);
        assert_eq!(utc_time(time), text);
        assert_eq!(time_of(text), Some(time), "{text}");
    }
}

#[test]
fn a_text_in_another_form_holds_no_time() {
    for text in [
        "",
        "yesterday",
        "2026-12-31T23:59:59Z",
        "2026-13-01T00:00:00.000Z",
        "2026-12-31T23:59:59.001+08:00",
    ] {
        assert_eq!(time_of(text), None, "{text}");
    }
}
