// Google Drive sign-in for the desktop app, the way Google asks desktop apps to do it: the sign-in
// page opens in the person's own browser, and Google sends the answer back to a one-off address
// on this computer (http://127.0.0.1:<port>) that the app listens on for that sign-in only. All of
// it happens here: the web front end only ever gets access tokens, which last an hour, never the
// client's secret or the lasting sign-in (refresh token). That is kept in Windows Credential
// Manager, or on Linux in the Secret Service (GNOME Keyring, KWallet), never in a file. Without a
// keyring there, the sign-in lasts until VormCraft closes.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
/// Only files VormCraft made itself.
const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

/// VormCraft's desktop client at Google (id, secret), built in from the build machine (see build.rs).
fn client() -> Option<(&'static str, &'static str)> {
  option_env!("VORMCRAFT_GOOGLE_CLIENT_ID").zip(option_env!("VORMCRAFT_GOOGLE_CLIENT_SECRET"))
}

/// What the page gets: a token for an hour or so.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Pass {
  token: String,
  /// Seconds.
  expires_in: u64,
}

/// Why it failed, for the page to say in the person's language.
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(tag = "kind", content = "detail", rename_all = "lowercase")]
pub enum Failure {
  /// This copy was built without Google Drive.
  Unavailable,
  Unreachable,
  /// The answer was not for the sign-in that was started.
  Mismatch,
  /// Google's own reason, if it gave one.
  Refused(String),
  Other(String),
}

fn other(e: impl ToString) -> Failure {
  Failure::Other(e.to_string())
}

#[derive(serde::Deserialize, Default)]
struct TokenReply {
  access_token: Option<String>,
  expires_in: Option<u64>,
  refresh_token: Option<String>,
  error: Option<String>,
  error_description: Option<String>,
}

impl TokenReply {
  fn pass(&self) -> Option<Pass> {
    Some(Pass { token: self.access_token.clone()?, expires_in: self.expires_in.unwrap_or(3600) })
  }
}

fn form(fields: &[(&str, &str)]) -> String {
  url::form_urlencoded::Serializer::new(String::new()).extend_pairs(fields).finish()
}

/// Post a form to one of Google's sign-in addresses; errors come back as JSON too.
async fn post(url: &str, fields: &[(&str, &str)]) -> Result<TokenReply, Failure> {
  // The same TLS library the updater uses; already set up is fine. rustls calls ring deprecated
  // only because it has no post-quantum algorithms: changing it is for both at once (TODO.md).
  #[allow(deprecated)]
  let _ = rustls::crypto::ring::default_provider().install_default();
  let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(other)?;
  let sent = http.post(url).header("Content-Type", "application/x-www-form-urlencoded").body(form(fields)).send().await;
  let text = sent.map_err(|_| Failure::Unreachable)?.bytes().await.map_err(|_| Failure::Unreachable)?;
  Ok(serde_json::from_slice(&text).unwrap_or_default())
}

fn random<const N: usize>() -> Result<String, Failure> {
  let mut bytes = [0u8; N];
  getrandom::fill(&mut bytes).map_err(other)?;
  Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
  URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

/// Google's sign-in page for this sign-in. `hint`: the account to offer.
fn sign_in_page(client_id: &str, redirect: &str, challenge: &str, state: &str, choose_account: bool, hint: Option<&str>) -> String {
  let mut fields = vec![
    ("client_id", client_id),
    ("redirect_uri", redirect),
    ("response_type", "code"),
    ("scope", SCOPE),
    ("code_challenge", challenge),
    ("code_challenge_method", "S256"),
    ("state", state),
    ("access_type", "offline"),
    ("prompt", if choose_account { "select_account consent" } else { "consent" }),
  ];
  if let Some(h) = hint.filter(|h| !choose_account && !h.is_empty()) {
    fields.push(("login_hint", h));
  }
  format!("{AUTH_URL}?{}", form(&fields))
}

/// The code in Google's answer, if the answer is for this sign-in and allows it.
fn code_from(query: &str, state: &str) -> Result<String, Failure> {
  let get = |key: &str| url::form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
  if get("state").as_deref() != Some(state) {
    return Err(Failure::Mismatch);
  }
  match get("error") {
    Some(e) => Err(Failure::Refused(e)),
    None => get("code").ok_or(Failure::Mismatch),
  }
}

/// Whether this copy of VormCraft can use Google Drive.
#[tauri::command]
pub fn google_available() -> bool {
  client().is_some()
}

/// Each sign-in gets a number; starting another one ends the wait of the one before.
static SIGN_IN: AtomicU64 = AtomicU64::new(0);
const WAIT: Duration = Duration::from_secs(300);

/// Sign in: Google's page in the browser (with PKCE), then the answer swapped for tokens.
#[tauri::command]
pub async fn google_sign_in(app: tauri::AppHandle, choose_account: bool, hint: Option<String>) -> Result<Pass, Failure> {
  let (client_id, secret) = client().ok_or(Failure::Unavailable)?;
  let verifier = random::<48>()?;
  let state = random::<16>()?;
  let listener = TcpListener::bind("127.0.0.1:0").map_err(other)?;
  let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(other)?.port());
  let page = sign_in_page(client_id, &redirect, &challenge(&verifier), &state, choose_account, hint.as_deref());
  let id = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
  app.opener().open_url(page, None::<&str>).map_err(|e| Failure::Other(format!("The browser could not be opened: {e}")))?;
  let query = tauri::async_runtime::spawn_blocking(move || wait_for_reply(listener, id)).await.map_err(other)?.map_err(Failure::Other)?;
  if let Some(w) = app.get_webview_window("main") {
    let _ = w.unminimize();
    let _ = w.set_focus();
  }
  let code = code_from(&query, &state)?;
  let reply = post(
    TOKEN_URL,
    &[
      ("code", &code),
      ("client_id", client_id),
      ("client_secret", secret),
      ("redirect_uri", &redirect),
      ("grant_type", "authorization_code"),
      ("code_verifier", &verifier),
    ],
  )
  .await?;
  let pass = reply.pass().ok_or_else(|| Failure::Refused(reply.error_description.or(reply.error).unwrap_or_default()))?;
  if let Some(refresh) = reply.refresh_token {
    keep(refresh).await;
  }
  Ok(pass)
}

/// A new token from the kept sign-in, or none if there is none (or Google no longer accepts it).
#[tauri::command]
pub async fn google_renew() -> Result<Option<Pass>, Failure> {
  let Some(refresh) = kept().await else { return Ok(None) };
  let (client_id, secret) = client().ok_or(Failure::Unavailable)?;
  let reply = post(TOKEN_URL, &[("client_id", client_id), ("client_secret", secret), ("refresh_token", &refresh), ("grant_type", "refresh_token")]).await?;
  // Taken back (in the Google account's settings, say) or expired: sign in again.
  if reply.access_token.is_none() && reply.error.as_deref() == Some("invalid_grant") {
    forget().await;
  }
  Ok(reply.pass())
}

/// Disconnect: forget the sign-in on this computer and give the permission back to Google.
/// `token`: the page's own, for when no lasting sign-in is kept.
#[tauri::command]
pub async fn google_sign_out(token: Option<String>) {
  let token = kept().await.or(token);
  forget().await;
  if let Some(t) = token {
    let _ = post(REVOKE_URL, &[("token", &t)]).await;
  }
}

fn wait_for_reply(listener: TcpListener, id: u64) -> Result<String, String> {
  listener.set_nonblocking(true).map_err(|e| e.to_string())?;
  let deadline = Instant::now() + WAIT;
  loop {
    if SIGN_IN.load(Ordering::SeqCst) != id {
      return Err("Google sign-in was cancelled.".into());
    }
    if Instant::now() > deadline {
      return Err("Google sign-in took too long. Try again.".into());
    }
    match listener.accept() {
      Ok((mut stream, _)) => {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]);
        let target = request.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("");
        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("").to_string();
        let has = |key: &str| query.split('&').any(|p| p.starts_with(&format!("{key}=")));
        if !has("code") && !has("error") {
          // Something else asking (the browser's icon request, say).
          let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
          continue;
        }
        let page = reply_page(has("code"));
        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len()).as_bytes());
        return Ok(query);
      }
      Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
      Err(e) => return Err(e.to_string()),
    }
  }
}

fn reply_page(ok: bool) -> String {
  let (title, text) = if ok {
    ("Signed in", "VormCraft can now use your Google Drive. You can close this tab and go back to VormCraft.")
  } else {
    ("Not signed in", "Google Drive was not connected. You can close this tab and try again in VormCraft.")
  };
  format!(
    "<!doctype html><html><head><meta charset=\"utf-8\"><title>VormCraft: {title}</title></head>\
     <body style=\"font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#222\">\
     <h1 style=\"font-size:1.4rem\">{title}</h1><p>{text}</p></body></html>"
  )
}

fn token_entry() -> Result<keyring::Entry, String> {
  keyring::Entry::new("VormCraft", "google-drive").map_err(|e| e.to_string())
}

/// The lasting sign-in while the keyring cannot keep it.
static UNKEPT: Mutex<Option<String>> = Mutex::new(None);

fn unkept() -> std::sync::MutexGuard<'static, Option<String>> {
  UNKEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keyrings can wait for the person to unlock them, so they are asked away from the async threads.
async fn keyring_job<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
  tauri::async_runtime::spawn_blocking(job).await.map_err(|e| e.to_string())?
}

async fn kept() -> Option<String> {
  let saved = keyring_job(|| token_entry()?.get_password().map_err(|e| e.to_string())).await.ok();
  saved.or_else(|| unkept().clone())
}

async fn keep(token: String) {
  let copy = token.clone();
  let saved = keyring_job(move || token_entry()?.set_password(&copy).map_err(|e| e.to_string())).await;
  *unkept() = saved.is_err().then_some(token);
}

async fn forget() {
  *unkept() = None;
  let _ = keyring_job(|| token_entry()?.delete_credential().map_err(|e| e.to_string())).await;
}

#[cfg(test)]
mod tests {
  use super::*;

  fn fields(page: &str) -> std::collections::HashMap<String, String> {
    url::Url::parse(page).unwrap().query_pairs().into_owned().collect()
  }

  #[test]
  fn asks_google_for_drive_files_only_with_pkce() {
    // The example in RFC 7636.
    let c = challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    assert_eq!(c, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    let page = sign_in_page("id", "http://127.0.0.1:5555", &c, "s", false, Some("me@example.com"));
    assert!(page.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
    let f = fields(&page);
    assert_eq!(f["scope"], "https://www.googleapis.com/auth/drive.file");
    assert_eq!(f["redirect_uri"], "http://127.0.0.1:5555");
    assert_eq!((f["code_challenge"].as_str(), f["code_challenge_method"].as_str()), (c.as_str(), "S256"));
    assert_eq!((f["access_type"].as_str(), f["login_hint"].as_str()), ("offline", "me@example.com"));
    let other = fields(&sign_in_page("id", "r", &c, "s", true, Some("me@example.com")));
    assert!(other["prompt"].contains("select_account") && !other.contains_key("login_hint"));
  }

  #[test]
  fn takes_only_the_answer_to_its_own_sign_in() {
    assert_eq!(code_from("state=s&code=4%2Fabc&scope=x", "s"), Ok("4/abc".into()));
    assert_eq!(code_from("state=else&code=x", "s"), Err(Failure::Mismatch));
    assert_eq!(code_from("code=x", "s"), Err(Failure::Mismatch));
    assert_eq!(code_from("state=s&error=access_denied", "s"), Err(Failure::Refused("access_denied".into())));
  }

  #[test]
  fn the_codes_are_new_each_time() {
    let (a, b) = (random::<48>().unwrap(), random::<48>().unwrap());
    assert!(a != b && a.len() == 64);
  }

  #[test]
  fn the_page_gets_the_short_lived_token_only() {
    let reply: TokenReply = serde_json::from_str(r#"{"access_token":"a","expires_in":3599,"refresh_token":"lasting"}"#).unwrap();
    let sent = serde_json::to_string(&reply.pass().unwrap()).unwrap();
    assert_eq!(sent, r#"{"token":"a","expires_in":3599}"#);
    assert_eq!(serde_json::to_string(&Failure::Refused("x".into())).unwrap(), r#"{"kind":"refused","detail":"x"}"#);
    assert_eq!(serde_json::to_string(&Failure::Unreachable).unwrap(), r#"{"kind":"unreachable"}"#);
  }

  #[test]
  fn posts_a_form_and_reads_the_answer_errors_included() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", server.local_addr().unwrap());
    let seen = std::thread::spawn(move || {
      let (mut s, _) = server.accept().unwrap();
      let mut text = String::new();
      let mut buf = [0u8; 4096];
      while !text.contains("a=1%262") {
        let n = s.read(&mut buf).unwrap();
        assert!(n > 0, "the form never came: {text}");
        text.push_str(&String::from_utf8_lossy(&buf[..n]));
      }
      let json = r#"{"error":"invalid_grant"}"#;
      s.write_all(format!("HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}", json.len()).as_bytes()).unwrap();
    });
    let reply = tauri::async_runtime::block_on(post(&url, &[("a", "1&2")])).unwrap();
    seen.join().unwrap();
    assert_eq!(reply.error.as_deref(), Some("invalid_grant"));
    assert!(reply.pass().is_none());
    // Nothing listens there any more.
    assert!(matches!(tauri::async_runtime::block_on(post(&url, &[])), Err(Failure::Unreachable)));
  }
}
