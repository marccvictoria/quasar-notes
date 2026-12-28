//! The titles and pictures of videos, from YouTube.
//!
//! The window may not use the network, so this is the only code that does. It talks to two
//! fixed addresses, only about a video the user added, and sends nothing but its ID.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use ureq::Agent;

use crate::commands::{CommandError, CommandResult};

const TIMEOUT: Duration = Duration::from_secs(10);
const LARGEST_ANSWER: u64 = 64 * 1024;
const LARGEST_PICTURE: u64 = 2 * 1024 * 1024;

/// What YouTube says about a video.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct VideoDetails {
    title: String,
    by: String,
}

#[derive(Deserialize)]
struct Answer {
    title: String,
    author_name: Option<String>,
}

/// An ID in the form YouTube uses, so it can go into an address as it is.
#[derive(Clone, Debug)]
pub struct VideoId(String);

impl VideoId {
    pub fn new(id: String) -> CommandResult<Self> {
        let valid = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
        if id.len() == 11 && id.bytes().all(valid) {
            Ok(Self(id))
        } else {
            Err(CommandError::new("invalid_video", "not a video's ID"))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Where to find YouTube's services. Tests put a server of their own in its place.
pub fn host(usual: &'static str) -> String {
    #[cfg(feature = "e2e")]
    if let Ok(own) = std::env::var("QUASAR_E2E_YOUTUBE") {
        return own;
    }
    usual.to_owned()
}

fn get(address: &str, largest: u64) -> CommandResult<Vec<u8>> {
    let agent: Agent = Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        // It could lead anywhere.
        .max_redirects(0)
        .user_agent("Mozilla/5.0")
        .build()
        .into();
    agent
        .get(address)
        .call()
        .and_then(|mut answer| answer.body_mut().with_config().limit(largest).read_to_vec())
        .map_err(|error| CommandError::new("no_connection", error))
}

pub fn details(video: &VideoId) -> CommandResult<VideoDetails> {
    let address = format!(
        "{}/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D{}",
        host("https://www.youtube.com"),
        video.as_str()
    );
    let answer: Answer = serde_json::from_slice(&get(&address, LARGEST_ANSWER)?)
        .map_err(|error| CommandError::new("no_connection", error))?;
    Ok(VideoDetails {
        title: answer.title,
        by: answer.author_name.unwrap_or_else(|| "YouTube".to_owned()),
    })
}

/// A video's picture, as a JPEG.
pub fn picture(video: &VideoId) -> CommandResult<Vec<u8>> {
    let address = format!(
        "{}/vi/{}/hqdefault.jpg",
        host("https://i.ytimg.com"),
        video.as_str()
    );
    get(&address, LARGEST_PICTURE)
}

#[cfg(test)]
mod tests {
    use super::VideoId;

    #[test]
    fn only_ids_get_into_addresses() {
        assert!(VideoId::new("WUvTyaaNkzM".to_owned()).is_ok());
        for id in [
            "",
            "short",
            "WUvTyaaNkz/",
            "WUvTyaaNkz\"",
            "WUvTyaaNkzMM",
            "WUvTyaaNké",
        ] {
            assert!(VideoId::new(id.to_owned()).is_err(), "{id}");
        }
    }
}
