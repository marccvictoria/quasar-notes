//! Serves the pages of interactive blocks and the libraries they can import.
//!
//! Blocks have their own address because an inline (`srcdoc`) frame inherits the app's
//! policy, which forbids the scripts blocks are made of.

use tauri::http::{Method, Request, Response, StatusCode, header};

use crate::guard::Running;

/// A page is at `quasar-sandbox://localhost/run/…`, or `http://quasar-sandbox.localhost/run/…`
/// on Windows.
pub const SCHEME: &str = "quasar-sandbox";

#[cfg(not(any(windows, target_os = "android")))]
const LIBRARIES: &str = "quasar-sandbox://localhost/lib/";
#[cfg(any(windows, target_os = "android"))]
const LIBRARIES: &str = "http://quasar-sandbox.localhost/lib/";

/// Built from `sandbox/` by `npm run build:sandbox`.
macro_rules! library {
    ($name:literal, $type:literal) => {
        (
            $name,
            $type,
            include_str!(concat!("../../../sandbox/dist/", $name)),
        )
    };
}
const FILES: &[(&str, &str, &str)] = &[
    library!("frame.js", "text/javascript"),
    library!("base.css", "text/css"),
    library!("quasar.js", "text/javascript"),
    library!("d3.js", "text/javascript"),
    library!("plotly.js", "text/javascript"),
    library!("three.js", "text/javascript"),
];

/// Shown if a frame loads its page twice, such as after the editor moved it.
const GONE: &str =
    "<!doctype html><script>parent.postMessage({ quasar: true, type: 'gone' }, '*')</script>";

/// `sandbox` repeats the iframe attribute, so a page stays isolated however it is loaded.
/// `connect-src` is left to `default-src 'none'`, which blocks every network request.
fn policy() -> String {
    format!(
        "default-src 'none'; \
         script-src 'unsafe-inline' data: blob: {LIBRARIES}; \
         style-src 'unsafe-inline' {LIBRARIES}; \
         img-src data: blob:; \
         media-src data: blob:; \
         font-src data:; \
         worker-src blob:; \
         base-uri 'none'; \
         form-action 'none'; \
         sandbox allow-scripts"
    )
}

/// Answers with a block's page, once, or with a library.
pub fn respond(running: &Running, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = request.uri().path();
    if request.method() != Method::GET {
        return answer(StatusCode::NOT_FOUND, "text/plain", Vec::new());
    }
    if let Some(run) = path.strip_prefix("/run/") {
        let page = running.take_page(run).unwrap_or_else(|| GONE.to_owned());
        return answer(StatusCode::OK, "text/html; charset=utf-8", page.into());
    }
    match path
        .strip_prefix("/lib/")
        .and_then(|name| FILES.iter().find(|(known, ..)| *known == name))
    {
        Some((_, kind, text)) => answer(StatusCode::OK, kind, text.as_bytes().to_vec()),
        None => answer(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
    }
}

fn answer(status: StatusCode, kind: &'static str, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    for (name, value) in [
        (header::CONTENT_TYPE, kind),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-store"),
        // A block's page has no origin of its own, so importing a library is always
        // cross-origin. Libraries hold nothing private.
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
    ] {
        headers.insert(name, header::HeaderValue::from_static(value));
    }
    if let Ok(policy) = header::HeaderValue::from_str(&policy()) {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    } else {
        // Can't happen, and must not mean a page without a policy.
        *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
        response.body_mut().clear();
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(running: &Running, uri: &str) -> Response<Vec<u8>> {
        respond(
            running,
            &Request::builder().uri(uri).body(Vec::new()).unwrap(),
        )
    }

    #[test]
    fn everything_comes_with_a_closed_policy() {
        let running = Running::default();
        for path in ["run/x", "lib/d3.js", "nothing"] {
            let response = get(&running, &format!("quasar-sandbox://localhost/{path}"));
            let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap();
            assert!(policy.starts_with("default-src 'none';"));
            assert!(policy.ends_with("sandbox allow-scripts"));
            for opening in [
                "connect-src",
                "frame-src",
                "allow-same-origin",
                "unsafe-eval",
                "https:",
                "*",
            ] {
                assert!(!policy.contains(opening), "policy contains {opening}");
            }
        }
    }

    #[test]
    fn serves_libraries_and_nothing_else() {
        let running = Running::default();
        for (name, ..) in FILES {
            let response = get(&running, &format!("quasar-sandbox://localhost/lib/{name}"));
            assert_eq!(response.status(), StatusCode::OK);
            assert!(!response.body().is_empty());
        }
        for path in [
            "/",
            "/lib/",
            "/lib/../Cargo.toml",
            "/%2e%2e/secret",
            "/frame.js",
        ] {
            let response = get(&running, &format!("quasar-sandbox://localhost{path}"));
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
            assert!(response.body().is_empty());
        }
    }

    #[test]
    fn rejects_other_methods() {
        let request = Request::builder()
            .method(Method::POST)
            .uri("quasar-sandbox://localhost/lib/d3.js")
            .body(Vec::new())
            .unwrap();
        let response = respond(&Running::default(), &request);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
