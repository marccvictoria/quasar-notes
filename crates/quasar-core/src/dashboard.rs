//! The blocks on the dashboard. Lists, notes and dates in them are the user's own data, so
//! they are stored with the review history.

use serde::{Deserialize, Serialize};

/// One block.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Block {
    /// Tells blocks apart.
    pub id: String,
    /// How much of a row it takes.
    pub size: Size,
    /// The width the user dragged it to, in twelfths of a row. `size` is then the closest one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "types", ts(optional))]
    pub width: Option<u8>,
    /// The height the user dragged it to, in pixels. Only the constellation has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "types", ts(optional))]
    pub height: Option<u16>,
    /// What it shows.
    #[serde(flatten)]
    pub content: Content,
}

/// How much of a row a block takes: a third, half or all of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub enum Size {
    Small,
    Medium,
    Large,
}

/// What a block shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub enum Content {
    /// The notes and their links.
    Constellation,
    /// Reviews per day.
    Rhythm,
    /// Where today's cards come from.
    Due,
    /// The latest notes.
    Recent,
    /// Tasks to check off.
    #[allow(missing_docs)]
    Todo { title: String, tasks: Vec<Task> },
    /// A few lines of text.
    #[allow(missing_docs)]
    Text { text: String },
    /// Days until a date, given as `YYYY-MM-DD`. The date is empty until one is picked.
    #[allow(missing_docs)]
    Countdown { title: String, date: String },
}

/// A task in a list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub struct Task {
    pub id: String,
    pub text: String,
    pub done: bool,
}
