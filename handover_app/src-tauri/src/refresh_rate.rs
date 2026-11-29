//! Lets the window draw at the screen's full refresh rate (120 Hz and up).
//!
//! WebKitGTK paces every page at about 60 frames a second by default (its
//! "Prefer Page Rendering Updates near 60fps" feature, as in Safari), even
//! on a faster screen. Measured on a 120 Hz laptop with WebKitGTK 2.54, the
//! app idled and typed at 60 fps with it on, 120 fps with it off. With it
//! off, frames follow the screen's own refresh (WebKit waits on its vblank):
//! the same laptop switched to 60 Hz ran at 60 fps. Faster screens get their
//! full rate, uncapped, like a native terminal (WebKit can only skip whole
//! frames, so it couldn't hold a 144 Hz screen to 120 anyway).
//!
//! The feature is read when a page loads, and the window is already loading
//! when we can reach its settings, so turning it off also reloads the page
//! once. The functions (WebKitGTK 2.42+) are looked up at run time, so an
//! older WebKitGTK just keeps 60 fps instead of failing to start.
//! `HANDOVER_LIMIT_60FPS=1` keeps WebKit's default (e.g. to save battery).

use std::ffi::{c_char, c_int, c_void, CStr};

const FEATURE: &CStr = c"PreferPageRenderingUpdatesNear60FPS";

type GetAllFeatures = unsafe extern "C" fn() -> *mut c_void;
type ListLength = unsafe extern "C" fn(*mut c_void) -> usize;
type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type ListUnref = unsafe extern "C" fn(*mut c_void);
type FeatureIdentifier = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type GetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);

struct FeatureApi {
    get_all: GetAllFeatures,
    length: ListLength,
    get: ListGet,
    unref: ListUnref,
    identifier: FeatureIdentifier,
    get_enabled: GetEnabled,
    set_enabled: SetEnabled,
}

/// # Safety
/// `T` must be the `extern "C" fn` type of the symbol called `name`.
unsafe fn symbol<T: Copy>(name: &CStr) -> Option<T> {
    // SAFETY: dlsym with RTLD_DEFAULT only searches the loaded libraries.
    let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    if ptr.is_null() {
        return None;
    }
    debug_assert_eq!(std::mem::size_of::<T>(), std::mem::size_of::<*mut c_void>());
    // SAFETY: the caller names the right function type for this symbol.
    Some(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&ptr) })
}

impl FeatureApi {
    fn load() -> Option<Self> {
        // SAFETY: each type matches the WebKitGTK 2.42+ C declaration.
        unsafe {
            Some(Self {
                get_all: symbol(c"webkit_settings_get_all_features")?,
                length: symbol(c"webkit_feature_list_get_length")?,
                get: symbol(c"webkit_feature_list_get")?,
                unref: symbol(c"webkit_feature_list_unref")?,
                identifier: symbol(c"webkit_feature_get_identifier")?,
                get_enabled: symbol(c"webkit_settings_get_feature_enabled")?,
                set_enabled: symbol(c"webkit_settings_set_feature_enabled")?,
            })
        }
    }

    /// Turns `feature` off in `settings`; true when that changed something.
    ///
    /// # Safety
    /// `settings` must be a live `WebKitSettings*`, on the GTK main thread.
    unsafe fn turn_off(&self, settings: *mut c_void, feature: &CStr) -> Result<bool, String> {
        // SAFETY: per the WebKitGTK API; the list is unreffed below.
        unsafe {
            let list = (self.get_all)();
            if list.is_null() {
                return Err("no feature list".into());
            }
            let mut result = Err(format!("this WebKitGTK has no {feature:?} feature"));
            for i in 0..(self.length)(list) {
                let item = (self.get)(list, i);
                let id = (self.identifier)(item);
                if item.is_null() || id.is_null() || CStr::from_ptr(id) != feature {
                    continue;
                }
                let was_on = (self.get_enabled)(settings, item) != 0;
                if was_on {
                    (self.set_enabled)(settings, item, 0);
                }
                result = Ok(was_on);
                break;
            }
            (self.unref)(list);
            result
        }
    }
}

/// Lifts WebKit's 60 fps pacing in `window`, reloading it once if needed.
pub fn allow_full_refresh_rate(window: &tauri::WebviewWindow) {
    if std::env::var_os("HANDOVER_LIMIT_60FPS").is_some_and(|v| v != "0") {
        return;
    }
    let queued = window.with_webview(|webview| {
        use webkit2gtk::glib::translate::ToGlibPtr;
        use webkit2gtk::WebViewExt;

        let view = webview.inner();
        let Some(api) = FeatureApi::load() else {
            eprintln!("handover: WebKitGTK older than 2.42; drawing stays at 60 fps");
            return;
        };
        let Some(settings) = WebViewExt::settings(&view) else {
            return;
        };
        let ptr: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
        // SAFETY: `settings` keeps `ptr` alive, and with_webview runs this
        // on the GTK main thread.
        match unsafe { api.turn_off(ptr.cast(), FEATURE) } {
            Ok(true) => view.reload(),
            Ok(false) => {}
            Err(e) => eprintln!("handover: can't lift the 60 fps limit: {e}"),
        }
    });
    if let Err(e) = queued {
        eprintln!("handover: can't lift the 60 fps limit: {e}");
    }
}
