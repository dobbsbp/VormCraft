// File access for the web front end. The page cannot name just any file on the computer: it may
// read and write only files the person chose in a file window, or opened VormCraft with (a
// double-clicked .vorm). The windows are shown from here, so a choice cannot be made up by the
// page. Autosaved copies have commands of their own that only touch `*.autosave.vorm` files.

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Designs the person opened or saved, kept over restarts: a design recovered after a crash still
/// saves over its own file. In the app's settings folder, which the page cannot write to.
const KEPT_FILE: &str = "files.json";
const KEPT_MOST: usize = 200;

pub const NOT_CHOSEN: &str = "VormCraft can only use files you chose in a file window.";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Access {
  Read,
  Write,
}

/// The files the page may use. Paths are compared exactly as they were handed to the page.
#[derive(Default)]
pub struct Granted {
  files: HashMap<String, Access>,
  /// Designs that may be written, oldest first (what is kept over restarts).
  kept: Vec<String>,
}

impl Granted {
  fn from_kept(kept: Vec<String>) -> Self {
    Granted { files: kept.iter().map(|p| (p.clone(), Access::Write)).collect(), kept }
  }

  fn allow_read(&mut self, path: &str) {
    self.files.entry(path.to_string()).or_insert(Access::Read);
  }

  /// Returns whether the kept list changed.
  fn allow_write(&mut self, path: &str) -> bool {
    self.files.insert(path.to_string(), Access::Write);
    if !is_design(path) || self.kept.last().is_some_and(|p| p == path) {
      return false;
    }
    self.kept.retain(|p| p != path);
    self.kept.push(path.to_string());
    let extra = self.kept.len().saturating_sub(KEPT_MOST);
    self.kept.drain(..extra);
    true
  }

  fn may_read(&self, path: &str) -> bool {
    self.files.contains_key(path)
  }

  fn may_write(&self, path: &str) -> bool {
    self.files.get(path) == Some(&Access::Write) || older_copy_of(path).is_some_and(|design| self.files.get(&design) == Some(&Access::Write))
  }
}

fn is_design(path: &str) -> bool {
  path.to_lowercase().ends_with(".vorm")
}

/// "Shed (format 7 backup).vorm", which the first save over an older file leaves beside it: the
/// design it belongs to ("Shed.vorm").
fn older_copy_of(path: &str) -> Option<String> {
  let (design, number) = path.strip_suffix(" backup).vorm")?.rsplit_once(" (format ")?;
  (!number.is_empty() && number.bytes().all(|b| b.is_ascii_digit())).then(|| format!("{design}.vorm"))
}

fn kept_path(app: &tauri::AppHandle) -> Option<PathBuf> {
  app.path().app_config_dir().ok().map(|d| d.join(KEPT_FILE))
}

pub fn load(app: &tauri::AppHandle) -> Mutex<Granted> {
  let kept = kept_path(app).and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
  Mutex::new(Granted::from_kept(kept))
}

/// The person chose this file, or opened VormCraft with it. Designs may be saved over.
pub fn allow(app: &tauri::AppHandle, path: &str, write: bool) {
  let state = app.state::<Mutex<Granted>>();
  let mut granted = state.lock().unwrap_or_else(|e| e.into_inner());
  if !write {
    granted.allow_read(path);
  } else if granted.allow_write(path) {
    // Not kept (a full disk, say): allowed until VormCraft closes.
    if let (Some(file), Ok(text)) = (kept_path(app), serde_json::to_string(&granted.kept)) {
      let _ = file.parent().map(std::fs::create_dir_all);
      let _ = std::fs::write(file, text);
    }
  }
}

fn granted<T>(app: &tauri::AppHandle, ask: impl Fn(&Granted) -> T) -> T {
  ask(&app.state::<Mutex<Granted>>().lock().unwrap_or_else(|e| e.into_inner()))
}

#[derive(serde::Deserialize)]
pub struct Filter {
  name: String,
  extensions: Vec<String>,
}

type Picker = tauri_plugin_dialog::FileDialogBuilder<tauri::Wry>;

fn picker(window: &tauri::WebviewWindow, filter: Option<&Filter>) -> Picker {
  let mut p = window.dialog().file().set_parent(window);
  if let Some(f) = filter {
    p = p.add_filter(&f.name, &f.extensions.iter().map(String::as_str).collect::<Vec<_>>());
  }
  p
}

fn chosen(path: Option<tauri_plugin_dialog::FilePath>) -> Option<String> {
  path.and_then(|p| p.simplified().into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}

/// Ask for a file to open. Only a design may be written again (Save); anything else is read only.
#[tauri::command]
pub async fn pick_open(app: tauri::AppHandle, window: tauri::WebviewWindow, filter: Filter) -> Option<String> {
  let path = chosen(picker(&window, Some(&filter)).blocking_pick_file())?;
  allow(&app, &path, is_design(&path));
  Some(path)
}

/// Ask where to save. `start`: a name, or a whole path to start from.
#[tauri::command]
pub async fn pick_save(app: tauri::AppHandle, window: tauri::WebviewWindow, start: String, filter: Filter) -> Option<String> {
  let start = Path::new(&start);
  let mut p = picker(&window, Some(&filter));
  if let Some(folder) = start.parent().filter(|f| f.is_dir()) {
    p = p.set_directory(folder);
  }
  if let Some(name) = start.file_name() {
    p = p.set_file_name(name.to_string_lossy());
  }
  let path = chosen(p.blocking_save_file())?;
  allow(&app, &path, true);
  Some(path)
}

/// Ask for a folder (Settings: where autosaved copies go).
#[tauri::command]
pub async fn pick_folder(window: tauri::WebviewWindow, title: String, start: Option<String>) -> Option<String> {
  let mut p = picker(&window, None).set_title(title);
  if let Some(s) = start.filter(|s| Path::new(s).is_dir()) {
    p = p.set_directory(s);
  }
  chosen(p.blocking_pick_folder())
}

/// Whether the page may save over this file without asking where.
#[tauri::command]
pub fn file_writable(app: tauri::AppHandle, path: String) -> bool {
  granted(&app, |g| g.may_write(&path))
}

#[tauri::command(async)]
pub fn file_read(app: tauri::AppHandle, path: String) -> Result<Response, String> {
  if !granted(&app, |g| g.may_read(&path)) {
    return Err(NOT_CHOSEN.into());
  }
  std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// Write a file: its bytes are the request's body, its path (percent-encoded) a header.
#[tauri::command]
pub async fn file_write(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
  let path = header(&request, "path")?;
  if !granted(&app, |g| g.may_write(&path)) {
    return Err(NOT_CHOSEN.into());
  }
  replace(Path::new(&path), &body(&request)?).map_err(|e| e.to_string())
}

/// Show a file the person chose in the file manager, selected.
#[tauri::command(async)]
pub fn file_reveal(app: tauri::AppHandle, path: String) -> Result<(), String> {
  if !granted(&app, |g| g.may_read(&path)) {
    return Err(NOT_CHOSEN.into());
  }
  app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

fn header(request: &Request<'_>, name: &str) -> Result<String, String> {
  let value = request.headers().get(name).and_then(|v| v.to_str().ok()).ok_or_else(|| format!("No {name} given"))?;
  percent_encoding::percent_decode_str(value).decode_utf8().map(Cow::into_owned).map_err(|e| e.to_string())
}

/// The bytes sent. Where the system's web view cannot send raw bytes, they come as a JSON list.
fn body<'a>(request: &'a Request<'_>) -> Result<Cow<'a, [u8]>, String> {
  match request.body() {
    InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
    InvokeBody::Json(list) => serde_json::from_value(list.clone()).map(Cow::Owned).map_err(|e| e.to_string()),
  }
}

/// Write beside, then replace: running out of disk space or a crash mid-write never leaves the
/// file half-written.
fn replace(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
  let mut temp = target.as_os_str().to_owned();
  temp.push(".tmp");
  let done = std::fs::write(&temp, bytes).and_then(|()| std::fs::rename(&temp, target));
  if done.is_err() {
    let _ = std::fs::remove_file(&temp);
  }
  done
}

// ---------------------------------------------------------------- autosaved copies

const COPY: &str = ".autosave.vorm";

/// The folder autosaved copies are in: the one chosen in Settings, else the app's own. The page
/// says which, but can only reach files named as copies in it.
fn copies_folder(app: &tauri::AppHandle, chosen: Option<String>) -> Result<PathBuf, String> {
  match chosen.filter(|f| !f.is_empty()) {
    Some(f) if Path::new(&f).is_absolute() => Ok(PathBuf::from(f)),
    Some(_) => Err("The backup folder needs a whole path".into()),
    None => app.path().app_local_data_dir().map(|d| d.join("Backups")).map_err(|e| e.to_string()),
  }
}

fn is_copy_name(name: &str) -> bool {
  name.ends_with(COPY) && !name.contains(['/', '\\', ':']) && !name.contains(char::is_control)
}

fn copy_path(app: &tauri::AppHandle, folder: Option<String>, name: &str) -> Result<PathBuf, String> {
  if !is_copy_name(name) {
    return Err("Not an autosaved copy".into());
  }
  Ok(copies_folder(app, folder)?.join(name))
}

#[tauri::command]
pub fn backup_folder(app: tauri::AppHandle, folder: Option<String>) -> Result<String, String> {
  copies_folder(&app, folder).map(|p| p.to_string_lossy().into_owned())
}

/// Write a copy: the bytes are the request's body, `name` and `folder` (percent-encoded) headers.
#[tauri::command]
pub async fn backup_write(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
  let target = copy_path(&app, header(&request, "folder").ok(), &header(&request, "name")?)?;
  if let Some(folder) = target.parent() {
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
  }
  replace(&target, &body(&request)?).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn backup_read(app: tauri::AppHandle, folder: Option<String>, name: String) -> Result<Response, String> {
  std::fs::read(copy_path(&app, folder, &name)?).map(Response::new).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn backup_remove(app: tauri::AppHandle, folder: Option<String>, name: String) -> Result<(), String> {
  match std::fs::remove_file(copy_path(&app, folder, &name)?) {
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
    _ => Ok(()),
  }
}

#[derive(serde::Serialize)]
pub struct Copy {
  name: String,
  /// Milliseconds since 1970.
  modified: u64,
}

#[tauri::command(async)]
pub fn backup_list(app: tauri::AppHandle, folder: Option<String>) -> Result<Vec<Copy>, String> {
  let folder = copies_folder(&app, folder)?;
  if !folder.exists() {
    return Ok(vec![]);
  }
  Ok(copies_in(&folder).map_err(|e| e.to_string())?)
}

fn copies_in(folder: &Path) -> std::io::Result<Vec<Copy>> {
  let mut out = vec![];
  for entry in std::fs::read_dir(folder)?.flatten() {
    let (Ok(name), Ok(info)) = (entry.file_name().into_string(), entry.metadata()) else { continue };
    if info.is_file() && is_copy_name(&name) {
      let modified = info.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
      out.push(Copy { name, modified });
    }
  }
  Ok(out)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_chosen_files_can_be_used() {
    let mut g = Granted::default();
    g.allow_read("C:\\In\\part.stl");
    g.allow_write("C:\\In\\Shed.vorm");
    assert!(g.may_read("C:\\In\\part.stl") && !g.may_write("C:\\In\\part.stl"));
    assert!(g.may_read("C:\\In\\Shed.vorm") && g.may_write("C:\\In\\Shed.vorm"));
    for other in ["C:\\In\\other.vorm", "C:\\In\\..\\In\\Shed.vorm", "C:\\In\\Shed.vorm:x", "C:\\In\\Shed.vorm.tmp", ""] {
      assert!(!g.may_read(other) && !g.may_write(other), "{other}");
    }
    // Opening a file again to read does not take its saving away.
    g.allow_read("C:\\In\\Shed.vorm");
    assert!(g.may_write("C:\\In\\Shed.vorm"));
  }

  #[test]
  fn the_older_copy_goes_beside_its_own_design_only() {
    let mut g = Granted::default();
    g.allow_write("/home/me/Shed.vorm");
    assert!(g.may_write("/home/me/Shed (format 7 backup).vorm"));
    for other in ["/home/me/Barn (format 7 backup).vorm", "/home/me/Shed (format  backup).vorm", "/home/me/Shed (format ../x backup).vorm", "/home/me/Shed (format 7 backup).txt"] {
      assert!(!g.may_write(other), "{other}");
    }
    g.allow_read("/home/me/Old.vorm");
    assert!(!g.may_write("/home/me/Old (format 7 backup).vorm"));
  }

  #[test]
  fn designs_are_remembered_newest_last_and_not_for_ever() {
    let mut g = Granted::default();
    assert!(!g.allow_write("/a/model.stl"), "exports are not kept");
    for i in 0..KEPT_MOST + 5 {
      assert!(g.allow_write(&format!("/a/{i}.vorm")));
    }
    assert!(g.allow_write("/a/50.vorm"));
    assert!(!g.allow_write("/a/50.vorm"), "nothing new to keep");
    assert_eq!(g.kept.len(), KEPT_MOST);
    assert_eq!(g.kept.last().unwrap(), "/a/50.vorm");
    let next = Granted::from_kept(g.kept);
    assert!(next.may_write("/a/50.vorm") && !next.may_write("/a/0.vorm"));
  }

  #[test]
  fn copies_are_only_files_named_as_copies() {
    assert!(is_copy_name("My shed-1a2b.autosave.vorm"));
    for other in ["Shed.vorm", "../Shed.autosave.vorm", "..\\x.autosave.vorm", "C:x.autosave.vorm", "a\n.autosave.vorm", "passwords.txt"] {
      assert!(!is_copy_name(other), "{other}");
    }
  }

  #[test]
  fn files_are_replaced_whole_and_copies_listed() {
    let dir = std::env::temp_dir().join(format!("vormcraft-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let copy = dir.join("Shed-1.autosave.vorm");
    replace(&copy, b"one").unwrap();
    replace(&copy, b"two").unwrap();
    std::fs::write(dir.join("other.txt"), "x").unwrap();
    assert_eq!(std::fs::read(&copy).unwrap(), b"two");
    let list = copies_in(&dir).unwrap();
    assert_eq!(list.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Shed-1.autosave.vorm"]);
    assert!(list[0].modified > 0);
    assert!(replace(&dir.join("missing").join("x.vorm"), b"x").is_err());
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
