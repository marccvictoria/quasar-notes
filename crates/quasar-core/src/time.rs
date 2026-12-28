//! The little date arithmetic this crate needs. Times are Unix milliseconds in UTC.

use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const DAY_MS: i64 = 86_400_000;

pub(crate) fn now_ms() -> i64 {
    to_ms(SystemTime::now())
}

/// Times before 1970 or too far ahead to store become the nearest one that fits.
pub(crate) fn to_ms(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(since) => i64::try_from(since.as_millis()).unwrap_or(i64::MAX),
        Err(_) => 0,
    }
}

/// Formats a time for a file name, like `2026-12-19T14-30-00Z`. Colons aren't allowed on Windows.
pub(crate) fn stamp(ms: i64) -> String {
    let (year, month, day) = civil(ms.div_euclid(DAY_MS));
    let seconds = ms.rem_euclid(DAY_MS) / 1000;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}-{:02}-{:02}Z",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

/// Formats a time as other programs expect it, like `2026-12-19T14:30:00Z`.
pub(crate) fn iso(ms: i64) -> String {
    let stamp = stamp(ms);
    match stamp.split_once('T') {
        Some((day, time)) => format!("{day}T{}", time.replace('-', ":")),
        None => stamp,
    }
}

/// Reads a time written by [`stamp`].
pub(crate) fn from_stamp(text: &str) -> Option<i64> {
    let shape = |(i, b): (usize, u8)| match i {
        4 | 7 | 13 | 16 => b == b'-',
        10 => b == b'T',
        19 => b == b'Z',
        _ => b.is_ascii_digit(),
    };
    if text.len() != 20 || !text.bytes().enumerate().all(shape) {
        return None;
    }
    let part = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let days = days(part(0, 4)?, part(5, 7)?, part(8, 10)?);
    let ms = (days * 86_400 + part(11, 13)? * 3600 + part(14, 16)? * 60 + part(17, 19)?) * 1000;
    // Rejects dates that don't exist, such as the 31st of February.
    (stamp(ms) == text).then_some(ms)
}

/// Days since 1970 for a date written as `YYYY-MM-DD`. Nothing if there is no such day.
pub(crate) fn day_number(date: &str) -> Option<i64> {
    from_stamp(&format!("{date}T00-00-00Z")).map(|ms| ms / DAY_MS)
}

/// Year, month and day for a number of days since 1970 (Howard Hinnant's `civil_from_days`).
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, doy - (153 * mp + 2) / 5 + 1)
}

fn days(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps_round_trip() {
        assert_eq!(stamp(0), "1970-01-01T00-00-00Z");
        assert_eq!(stamp(1_709_210_096_000), "2024-02-29T12-34-56Z");
        for ms in (0..4_102_444_800_000).step_by(86_400_000 * 13 + 12_345_000) {
            assert_eq!(from_stamp(&stamp(ms)), Some(ms / 1000 * 1000));
        }
    }

    #[test]
    fn rejects_other_text() {
        for text in [
            "",
            "2026-02-31T00-00-00Z",
            "2026-12-19T25-00-00Z",
            "2026-12-19 14-30-00Z",
            "+026-12-19T14-30-00Z",
            "20é6-12-19T14-30-0Z",
        ] {
            assert_eq!(from_stamp(text), None, "{text}");
        }
    }
}
