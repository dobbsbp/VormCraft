//! The main window opens as it was last left: maximised or full screen, or at the size and place
//! it had. Saved in `window.json` in the app's settings folder when the window closes, and once
//! it has been still for half a second after a move or resize (so a crash keeps it too). A remembered place
//! that is off every screen now (a monitor unplugged) is moved onto the main screen.

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow, WindowEvent};

const FILE: &str = "window.json";
/**
 * How long the window must be still before it is read and saved. Reading it at once is wrong:
 * maximising moves the window a moment before it reports being maximised, and that moment would
 * be taken as its ordinary size.
 */
const SETTLE: Duration = Duration::from_millis(500);
/// How much of the window must be on a screen for its place to be kept (enough to grab it).
const MIN_VISIBLE: (u32, u32) = (120, 60);

/// A rectangle on the desktop, in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
  pub x: i32,
  pub y: i32,
  pub width: u32,
  pub height: u32,
}

/// What is remembered: the window's size and place when neither maximised nor full screen, and
/// whether it was maximised or full screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
  #[serde(flatten)]
  pub rect: Rect,
  pub maximized: bool,
  pub fullscreen: bool,
}

/// How much of `a` lies on `b` (width, height; 0 when apart).
fn overlap(a: Rect, b: Rect) -> (u32, u32) {
  let w = (a.x + a.width as i32).min(b.x + b.width as i32) - a.x.max(b.x);
  let h = (a.y + a.height as i32).min(b.y + b.height as i32) - a.y.max(b.y);
  (w.max(0) as u32, h.max(0) as u32)
}

/**
 * Where to put a window remembered at `saved`, given the screens' work areas now (`screens`, the
 * main one at `primary`). Kept where it was if enough of it is on a screen, shrunk to fit that
 * screen and with its top (the title bar) on it; otherwise centred on the main screen, shrunk to
 * fit. No screens: as it was.
 */
pub fn place(saved: Rect, screens: &[Rect], primary: usize) -> Rect {
  let best = screens
    .iter()
    .map(|&s| (s, overlap(saved, s)))
    .max_by_key(|(_, (w, h))| u64::from(*w) * u64::from(*h));
  let Some((screen, (w, h))) = best else { return saved };
  let fit = |s: Rect| (saved.width.min(s.width).max(1), saved.height.min(s.height).max(1));
  if w >= MIN_VISIBLE.0 && h >= MIN_VISIBLE.1 {
    let (width, height) = fit(screen);
    // Kept on the screen: the left and top edges at most so far out that MIN_VISIBLE still shows,
    // and the top never above the screen (the title bar must stay reachable).
    let x = saved.x.clamp(screen.x - width as i32 + MIN_VISIBLE.0 as i32, screen.x + screen.width as i32 - MIN_VISIBLE.0 as i32);
    let y = saved.y.clamp(screen.y, screen.y + screen.height as i32 - MIN_VISIBLE.1 as i32);
    return Rect { x, y, width, height };
  }
  let main = screens.get(primary).copied().unwrap_or(screen);
  let (width, height) = fit(main);
  Rect { x: main.x + (main.width - width) as i32 / 2, y: main.y + (main.height - height) as i32 / 2, width, height }
}

fn path<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<std::path::PathBuf> {
  app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

/// The remembered window, or None (first start, or a missing or damaged file: opened as before).
pub fn load<R: Runtime>(app: &tauri::AppHandle<R>) -> Option<Saved> {
  let text = std::fs::read_to_string(path(app)?).ok()?;
  let saved: Saved = serde_json::from_str(&text).ok()?;
  (saved.rect.width >= 100 && saved.rect.height >= 100).then_some(saved)
}

fn write<R: Runtime>(app: &tauri::AppHandle<R>, saved: &Saved) {
  let Some(p) = path(app) else { return };
  if let Some(dir) = p.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  if let Ok(text) = serde_json::to_string(saved) {
    // Written beside it and renamed over it, so a crash mid-write never leaves half a file.
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
      let _ = std::fs::rename(&tmp, &p);
    }
  }
}

fn rect_of<R: Runtime>(w: &WebviewWindow<R>) -> Option<Rect> {
  let pos = w.outer_position().ok()?;
  let size = w.inner_size().ok()?;
  Some(Rect { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

/// Put the (still hidden) main window back as it was left, then show it.
pub fn restore<R: Runtime>(window: &WebviewWindow<R>, saved: Option<Saved>) {
  if let Some(s) = saved {
    let monitors = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let screens: Vec<Rect> = monitors
      .iter()
      .map(|m| {
        let a = m.work_area();
        Rect { x: a.position.x, y: a.position.y, width: a.size.width, height: a.size.height }
      })
      .collect();
    let main = primary.and_then(|p| monitors.iter().position(|m| m.position() == p.position() && m.size() == p.size())).unwrap_or(0);
    let r = place(s.rect, &screens, main);
    // The ordinary size and place first: un-maximising later comes back to it.
    let _ = window.set_size(PhysicalSize::new(r.width, r.height));
    let _ = window.set_position(PhysicalPosition::new(r.x, r.y));
    if s.maximized {
      let _ = window.maximize();
    }
    if s.fullscreen {
      let _ = window.set_fullscreen(true);
    }
  }
  let _ = window.show();
  let _ = window.set_focus();
}

/// Keeps the window's state as it changes, and saves it (see the module comment).
pub struct Tracker {
  state: Mutex<(Option<Saved>, bool)>,
  /// When the window last moved or changed size, until it has been read since.
  moved: Mutex<Option<Instant>>,
}

impl Tracker {
  /// Starts following the window: once it has been still for SETTLE after a change, it is read
  /// and saved (so a crash keeps it too).
  pub fn start<R: Runtime>(window: &WebviewWindow<R>, saved: Option<Saved>) -> Arc<Tracker> {
    let tracker = Arc::new(Tracker { state: Mutex::new((saved, false)), moved: Mutex::new(None) });
    let t = tracker.clone();
    let w = window.clone();
    std::thread::spawn(move || loop {
      std::thread::sleep(SETTLE / 2);
      let due = {
        let mut moved = t.moved.lock().unwrap();
        let due = moved.is_some_and(|at| at.elapsed() >= SETTLE);
        if due {
          *moved = None;
        }
        due
      };
      if due {
        t.changed(&w);
        t.save(w.app_handle());
      }
    });
    tracker
  }

  /// The window moved or changed size: read it once it is still.
  pub fn moved(&self) {
    *self.moved.lock().unwrap() = Some(Instant::now());
  }

  /// Read the window now (it is still: the person closed it, or it has settled).
  pub fn changed<R: Runtime>(&self, w: &WebviewWindow<R>) {
    // Minimised windows report a place far off screen: nothing to remember.
    if w.is_minimized().unwrap_or(false) {
      return;
    }
    let maximized = w.is_maximized().unwrap_or(false);
    let fullscreen = w.is_fullscreen().unwrap_or(false);
    let mut state = self.state.lock().unwrap();
    // The ordinary size and place are only taken while the window has them.
    let rect = if maximized || fullscreen { state.0.map(|s| s.rect) } else { rect_of(w) };
    let Some(rect) = rect.or_else(|| rect_of(w)) else { return };
    let next = Saved { rect, maximized, fullscreen };
    if state.0 != Some(next) {
      *state = (Some(next), true);
    }
  }

  /// Writes the state if it changed since the last write.
  pub fn save<R: Runtime>(&self, app: &tauri::AppHandle<R>) {
    let mut state = self.state.lock().unwrap();
    if let (Some(s), true) = *state {
      write(app, &s);
      state.1 = false;
    }
  }

  /// Settings → Reset window size and position: forget it, and put the window back to the default.
  pub fn reset<R: Runtime>(&self, app: &tauri::AppHandle<R>, w: &WebviewWindow<R>) {
    *self.state.lock().unwrap() = (None, false);
    if let Some(p) = path(app) {
      let _ = std::fs::remove_file(p);
    }
    let _ = w.set_fullscreen(false);
    let _ = w.unmaximize();
    let _ = w.set_size(tauri::LogicalSize::new(super::DEFAULT_SIZE.0, super::DEFAULT_SIZE.1));
    let _ = w.center();
  }
}

/// Saves on close, follows moves and resizes.
pub fn on_event<R: Runtime>(w: &WebviewWindow<R>, event: &WindowEvent) {
  let Some(tracker) = w.try_state::<Arc<Tracker>>() else { return };
  match event {
    WindowEvent::Moved(_) | WindowEvent::Resized(_) => tracker.moved(),
    WindowEvent::CloseRequested { .. } => {
      tracker.changed(w);
      tracker.save(w.app_handle());
    }
    _ => {}
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const MAIN: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };
  const RIGHT: Rect = Rect { x: 1920, y: 0, width: 2560, height: 1400 };

  #[test]
  fn kept_where_it_was_on_a_screen() {
    let r = Rect { x: 100, y: 80, width: 1200, height: 800 };
    assert_eq!(place(r, &[MAIN], 0), r);
    let on_right = Rect { x: 2200, y: 100, width: 1400, height: 900 };
    assert_eq!(place(on_right, &[MAIN, RIGHT], 0), on_right);
  }

  #[test]
  fn off_every_screen_comes_to_the_main_screen_centred() {
    // Left on a second screen that is unplugged now.
    let r = Rect { x: 2200, y: 100, width: 1400, height: 900 };
    assert_eq!(place(r, &[MAIN], 0), Rect { x: 260, y: 70, width: 1400, height: 900 });
  }

  #[test]
  fn too_big_for_the_screen_now_is_shrunk_to_fit() {
    let big = Rect { x: 2000, y: 0, width: 2500, height: 1350 };
    assert_eq!(place(big, &[MAIN], 0), Rect { x: 0, y: 0, width: 1920, height: 1040 });
    let partly = Rect { x: 1000, y: 10, width: 2500, height: 1350 };
    assert_eq!(place(partly, &[MAIN], 0), Rect { x: 1000, y: 10, width: 1920, height: 1040 });
  }

  #[test]
  fn title_bar_kept_reachable() {
    // Dragged up so the title bar is above the screen: brought down to the top.
    let up = Rect { x: 200, y: -300, width: 1000, height: 700 };
    assert_eq!(place(up, &[MAIN], 0).y, 0);
    // Only a sliver showing at the bottom: not enough, so centred.
    let sliver = Rect { x: 200, y: 1020, width: 1000, height: 700 };
    assert_eq!(place(sliver, &[MAIN], 0), Rect { x: 460, y: 170, width: 1000, height: 700 });
  }

  #[test]
  fn no_screens_known_leaves_it_as_it_was() {
    let r = Rect { x: 5, y: 5, width: 800, height: 600 };
    assert_eq!(place(r, &[], 0), r);
  }

  #[test]
  fn saved_file_shape() {
    let s = Saved { rect: Rect { x: -8, y: -8, width: 1400, height: 900 }, maximized: true, fullscreen: false };
    let text = serde_json::to_string(&s).unwrap();
    assert_eq!(text, r#"{"x":-8,"y":-8,"width":1400,"height":900,"maximized":true,"fullscreen":false}"#);
    assert_eq!(serde_json::from_str::<Saved>(&text).unwrap(), s);
    assert!(serde_json::from_str::<Saved>("{broken").is_err());
  }
}
