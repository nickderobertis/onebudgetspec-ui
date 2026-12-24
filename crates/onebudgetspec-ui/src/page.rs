//! The built-in page: the explorer's built files, embedded when the binary was built.

use axum::Router;
use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};

include!(concat!(env!("OUT_DIR"), "/page.rs"));

/// What `/` answers when the binary was built before the page was. No committed test serves it:
/// that takes a second build of the binary, over a minute, for one constant; the install journeys
/// hold every released binary to not serving it.
const NOT_BUILT: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
<title>onebudgetspec explorer</title></head><body><main><h1>The page was not built</h1>\
<p>This onebudgetspec-ui was built without its page. The API answers under <a href=\"api/units\">\
api/</a>. Build the page with <code>bunx nx run explorer:build</code> and rebuild the binary to serve it.</p>\
</main></body></html>";

/// The routes serving the page: every file it holds, `/` its `index.html`.
pub(crate) fn router() -> Router {
    Router::new().fallback(file)
}

/// The file `uri` names, for GET and HEAD.
async fn file(method: Method, uri: Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return (StatusCode::METHOD_NOT_ALLOWED, "the page answers GET").into_response();
    }
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let found = FILES
        .iter()
        .find(|(name, _)| *name == path)
        .map(|(_, bytes)| *bytes);
    let body = match found {
        Some(bytes) => bytes.to_vec(),
        None if path == "index.html" => NOT_BUILT.as_bytes().to_vec(),
        None => return (StatusCode::NOT_FOUND, format!("no file {path}")).into_response(),
    };
    let caching = if path.starts_with("assets/") {
        // Vite names every asset by its content, so one never changes under its name.
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(kind(path))),
            (header::CACHE_CONTROL, HeaderValue::from_static(caching)),
        ],
        body,
    )
        .into_response()
}

/// The media type of `path`, by its extension.
fn kind(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::kind;

    #[test]
    fn each_file_is_served_as_its_kind() {
        let kinds = [
            ("index.html", "text/html; charset=utf-8"),
            ("assets/index.js", "text/javascript; charset=utf-8"),
            ("assets/index.css", "text/css; charset=utf-8"),
            ("assets/index.js.map", "application/json"),
            ("manifest.json", "application/json"),
            ("logo.svg", "image/svg+xml"),
            ("logo.png", "image/png"),
            ("favicon.ico", "image/x-icon"),
            ("font.woff2", "font/woff2"),
            ("LICENSE", "application/octet-stream"),
        ];
        for (path, expected) in kinds {
            assert_eq!(kind(path), expected, "{path}");
        }
    }
}
