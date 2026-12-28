//! Plays a video in the window.
//!
//! YouTube refuses to play inside a page that doesn't say where it is, and the app's own pages
//! have no address it accepts. So the player sits in a small page of its own, served to this
//! computer only. The app's policy names that page and never YouTube: every address it names
//! is one a block's frame could move to, and take data along.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::commands::{CommandError, CommandResult};
use crate::youtube::{VideoId, host};

const PATIENCE: Duration = Duration::from_secs(3);
const LONGEST_REQUEST: usize = 8 * 1024;
const MOST_AT_ONCE: usize = 8;

/// Passes the player's position on to the window, and the moment to play back to it. Only
/// numbers get through, whatever YouTube's page says.
const RELAY: &str = r"
const frame = document.querySelector('iframe');
const youtube = new URL(frame.src).origin;
const say = message => frame.contentWindow.postMessage(JSON.stringify(message), youtube);
const isTime = value => typeof value === 'number' && value >= 0 && value < 1e7;
const play = time => {
  say({ event: 'command', func: 'seekTo', args: [time, true] });
  say({ event: 'command', func: 'playVideo', args: [] });
};
// The player starts to talk once it has been greeted, which it may be too busy to hear at first.
const greeting = setInterval(() => say({ event: 'listening', id: 1, channel: 'widget' }), 250);
addEventListener('message', event => {
  if (event.source === parent) {
    const time = event.data && event.data.seek;
    if (isTime(time)) play(time);
  } else if (event.source === frame.contentWindow && event.origin === youtube) {
    let time;
    try {
      time = JSON.parse(event.data).info.currentTime;
    } catch {
      return;
    }
    if (!isTime(time)) return;
    clearInterval(greeting);
    parent.postMessage({ time }, '*');
  }
});
";

#[derive(Debug)]
struct Playing {
    /// Can't be guessed, so nothing else on this computer can find the page.
    token: String,
    /// Marks the page's own script as the only one that may run.
    nonce: String,
    video: VideoId,
    /// Where to begin, in seconds.
    start: u32,
}

/// The player's page and the server behind it.
#[derive(Debug, Default)]
pub struct Player {
    port: Option<u16>,
    playing: Arc<Mutex<Option<Playing>>>,
}

impl Player {
    /// Takes a port for as long as the app runs, because the window's policy has to name it
    /// from the start. Between videos it answers nothing.
    pub fn start() -> Self {
        let playing = Arc::default();
        match Self::listen(&playing) {
            Ok(port) => Self {
                port: Some(port),
                playing,
            },
            Err(error) => {
                tracing::error!(%error, "videos can't play in the window");
                Self::default()
            }
        }
    }

    fn listen(playing: &Arc<Mutex<Option<Playing>>>) -> std::io::Result<u16> {
        let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = server.local_addr()?.port();
        let playing = Arc::clone(playing);
        let busy = Arc::new(AtomicUsize::new(0));
        std::thread::Builder::new()
            .name("player".to_owned())
            .spawn(move || {
                for visitor in server.incoming().flatten() {
                    if busy.fetch_add(1, Ordering::Relaxed) >= MOST_AT_ONCE {
                        busy.fetch_sub(1, Ordering::Relaxed);
                        continue;
                    }
                    let (playing, done) = (Arc::clone(&playing), Arc::clone(&busy));
                    // The web view opens connections it doesn't use. They must not block others.
                    let started = std::thread::Builder::new().spawn(move || {
                        let _ = answer(visitor, port, &playing);
                        done.fetch_sub(1, Ordering::Relaxed);
                    });
                    if started.is_err() {
                        busy.fetch_sub(1, Ordering::Relaxed);
                    }
                }
            })?;
        Ok(port)
    }

    /// The server's address, for the window's policy.
    pub fn origin(&self) -> Option<String> {
        self.port.map(|port| format!("http://127.0.0.1:{port}"))
    }

    /// Gets the page ready and returns its address. `start` is in seconds.
    pub fn play(&self, video: VideoId, start: u32) -> CommandResult<String> {
        let origin = self
            .origin()
            .ok_or_else(|| CommandError::new("no_player", "the player has no port"))?;
        let [token, nonce] = [secret()?, secret()?];
        let address = format!("{origin}/{token}");
        *self.playing.lock().unwrap_or_else(PoisonError::into_inner) = Some(Playing {
            token,
            nonce,
            video,
            start,
        });
        Ok(address)
    }

    pub fn stop(&self) {
        *self.playing.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

fn secret() -> CommandResult<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|error| CommandError::new("no_player", error))?;
    Ok(format!("{:032x}", u128::from_ne_bytes(bytes)))
}

fn answer(
    mut visitor: TcpStream,
    port: u16,
    playing: &Mutex<Option<Playing>>,
) -> std::io::Result<()> {
    visitor.set_read_timeout(Some(PATIENCE))?;
    visitor.set_write_timeout(Some(PATIENCE))?;
    let mut request = Vec::new();
    let mut part = [0; 1024];
    while !request.windows(4).any(|end| end == b"\r\n\r\n") {
        let read = visitor.read(&mut part)?;
        if read == 0 || request.len() > LONGEST_REQUEST {
            return Ok(());
        }
        request.extend_from_slice(part.get(..read).unwrap_or_default());
    }
    let page = {
        let playing = playing.lock().unwrap_or_else(PoisonError::into_inner);
        playing
            .as_ref()
            .filter(|playing| asks_for(&request, port, &playing.token))
            .map(|playing| (page(playing, port), playing.nonce.clone()))
    };
    let response = match page {
        Some((page, nonce)) => format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: text/html; charset=utf-8\r\n\
             Content-Length: {}\r\n\
             Content-Security-Policy: default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; frame-src {}; base-uri 'none'; form-action 'none'\r\n\
             Referrer-Policy: strict-origin-when-cross-origin\r\n\
             X-Content-Type-Options: nosniff\r\n\
             Cache-Control: no-store\r\n\
             Connection: close\r\n\r\n{page}",
            page.len(),
            player_host(),
        ),
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
    };
    visitor.write_all(response.as_bytes())
}

/// The host is checked too, so a website that points its own name at this computer gets nothing.
fn asks_for(request: &[u8], port: u16, token: &str) -> bool {
    let text = String::from_utf8_lossy(request);
    let mut lines = text.split("\r\n");
    let first = lines.next().unwrap_or_default();
    let host = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("host").then(|| value.trim())
    });
    first == format!("GET /{token} HTTP/1.1") && host == Some(&format!("127.0.0.1:{port}"))
}

fn player_host() -> String {
    host("https://www.youtube-nocookie.com")
}

fn page(playing: &Playing, port: u16) -> String {
    // The origin tells YouTube's page who it may talk to.
    let (host, nonce) = (player_host(), &playing.nonce);
    let start = match playing.start {
        0 => String::new(),
        seconds => format!("&amp;start={seconds}"),
    };
    format!(
        "<!doctype html><meta charset=\"utf-8\"><title>Video</title>\
         <style>html,body,iframe{{margin:0;width:100%;height:100%;border:0;display:block;background:#000;overflow:hidden}}</style>\
         <iframe src=\"{host}/embed/{}?autoplay=1&amp;rel=0&amp;enablejsapi=1&amp;origin=http%3A%2F%2F127.0.0.1%3A{port}{start}\" allow=\"autoplay; encrypted-media; fullscreen; picture-in-picture\" allowfullscreen referrerpolicy=\"strict-origin-when-cross-origin\"></iframe>\
         <script nonce=\"{nonce}\">{RELAY}</script>",
        playing.video.as_str()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(address: &str, path: &str, host: Option<&str>) -> String {
        let at = address.strip_prefix("http://").unwrap();
        let mut stream = TcpStream::connect(at).unwrap();
        let host = host.unwrap_or(at);
        write!(stream, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).unwrap();
        text
    }

    #[test]
    fn serves_one_page_to_whoever_knows_its_address() {
        let player = Player::start();
        let origin = player.origin().unwrap();
        assert!(ask(&origin, "/", None).starts_with("HTTP/1.1 404"));

        let video = || VideoId::new("WUvTyaaNkzM".to_owned()).unwrap();
        let address = player.play(video(), 0).unwrap();
        let path = address.strip_prefix(&origin).unwrap().to_owned();
        let page = ask(&origin, &path, None);
        assert!(page.starts_with("HTTP/1.1 200"));
        assert!(page.contains("youtube-nocookie.com/embed/WUvTyaaNkzM?"));
        assert!(page.contains("default-src 'none'; script-src 'nonce-"));
        assert!(!page.contains("start="));

        assert!(ask(&origin, &path, Some("evil.example")).starts_with("HTTP/1.1 404"));
        assert!(ask(&origin, "/", None).starts_with("HTTP/1.1 404"));
        assert_ne!(player.play(video(), 0).unwrap(), address);
        assert!(ask(&origin, &path, None).starts_with("HTTP/1.1 404"));
        player.stop();
        assert!(ask(&origin, &path, None).starts_with("HTTP/1.1 404"));
    }
}
