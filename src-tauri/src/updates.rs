//! Signed releases are downloaded quietly and installed only when the user quits.
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItem, MenuItem},
    AppHandle, Manager, WebviewWindow, Wry,
};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const RELEASES: &str = "https://github.com/HyperCactus/knightlight/releases/latest";
struct Pending {
    manual: bool,
    update: Update,
    path: PathBuf,
}
pub struct Updates {
    profile: PathBuf,
    enabled: AtomicBool,
    busy: AtomicBool,
    installing: AtomicBool,
    pending: Mutex<Option<Pending>>,
    status: MenuItem<Wry>,
    message: Mutex<String>,
    automatic: CheckMenuItem<Wry>,
}
impl Updates {
    pub fn new(profile: PathBuf, status: MenuItem<Wry>, automatic: CheckMenuItem<Wry>) -> Self {
        let enabled = std::fs::read_to_string(profile.join("automatic-updates"))
            .map(|s| s.trim() != "off")
            .unwrap_or(true);
        let _ = automatic.set_checked(enabled);
        Self {
            profile,
            enabled: AtomicBool::new(enabled),
            busy: AtomicBool::new(false),
            installing: AtomicBool::new(false),
            pending: Mutex::new(None),
            status,
            message: Mutex::new("Ready to check for updates.".into()),
            automatic,
        }
    }
    fn snapshot(&self, app: &AppHandle) -> serde_json::Value {
        serde_json::json!({
            "version": app.package_info().version.to_string(),
            "automatic": self.enabled.load(Ordering::SeqCst),
            "busy": self.busy.load(Ordering::SeqCst),
            "canInstall": supports_install(),
            "message": self.message.lock().unwrap().as_str(),
        })
    }
    fn publish(&self, app: &AppHandle) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval(format!(
                "window.showDesktopUpdateStatus?.({})",
                self.snapshot(app)
            ));
        }
    }
    fn status(&self, app: &AppHandle, text: &str) {
        *self.message.lock().unwrap() = text.into();
        let _ = self.status.set_text(text);
        self.publish(app);
    }
    fn log(&self, text: &str) {
        use std::io::Write;
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.profile.join("desktop-updates.log"))
        {
            let _ = writeln!(file, "{text}");
        }
    }
    pub fn set_automatic(&self, app: &AppHandle, enabled: Option<bool>) {
        let enabled = enabled.unwrap_or_else(|| !self.enabled.load(Ordering::SeqCst));
        // Commit to disk before changing runtime policy.
        if std::fs::write(
            self.profile.join("automatic-updates"),
            if enabled { "on" } else { "off" },
        )
        .is_ok()
        {
            self.enabled.store(enabled, Ordering::SeqCst);
            let _ = self.automatic.set_checked(enabled);
            let pending = self.pending.lock().unwrap();
            let ready = pending.as_ref().map(|pending| enabled || pending.manual);
            drop(pending);
            if self.busy.load(Ordering::SeqCst) {
                self.publish(app);
            } else {
                self.status(
                    app,
                    match ready {
                        Some(true) => {
                            "Update ready. Quit Knightlight to install it, then reopen the app."
                        }
                        Some(false) => "Update downloaded. Check manually to install it on quit.",
                        None if enabled => "Automatic updates enabled.",
                        None => "Automatic updates off. You can check manually.",
                    },
                );
            }
        } else {
            let _ = self
                .automatic
                .set_checked(self.enabled.load(Ordering::SeqCst));
            self.status(app, "Could not save update preference.");
        }
    }
}

pub fn load_settings(window: &WebviewWindow) {
    let app = window.app_handle();
    let _ = window.eval(format!(
        "{}\nwindow.showDesktopUpdateStatus?.({})",
        include_str!("update-settings.js"),
        app.state::<Updates>().snapshot(app)
    ));
}
fn supports_install() -> bool {
    !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some()
}
fn notify(app: &AppHandle, message: &str) {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(message) = serde_json::to_string(message) {
            let _ = window.eval(format!("if(typeof toast==='function')toast({message})"));
        }
    }
}
pub fn start(app: AppHandle) {
    if cfg!(debug_assertions) || std::env::var_os("KNIGHTLIGHT_DESKTOP_SMOKE").is_some() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            if app.state::<Updates>().enabled.load(Ordering::SeqCst) {
                check(app.clone(), false);
            }
            tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}
pub fn check(app: AppHandle, manual: bool) {
    let state = app.state::<Updates>();
    if std::env::var_os("KNIGHTLIGHT_DESKTOP_SMOKE").is_some() {
        state.status(
            &app,
            "Update check requested. Network checks are disabled in this test.",
        );
        return;
    }
    if state.busy.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Updates>();
        state.status(&app, "Checking for updates…");
        let result = async {
            let updater = app
                .updater_builder()
                .timeout(Duration::from_secs(30))
                .build()?;
            if let Some(mut update) = updater.check().await? {
                if !supports_install() {
                    state.status(
                        &app,
                        "Update available. Download the new package from Releases.",
                    );
                    if manual {
                        let _ = open::that(RELEASES);
                    }
                    return Ok::<(), Box<dyn std::error::Error + Send + Sync>>(());
                }
                if update.download_url.scheme() != "https"
                    || update.download_url.host_str() != Some("github.com")
                    || !update
                        .download_url
                        .path()
                        .starts_with("/HyperCactus/knightlight/releases/download/")
                {
                    return Err("Unexpected update download origin".into());
                }
                state.status(&app, "Downloading update in the background…");
                update.timeout = Some(Duration::from_secs(20 * 60));
                let path = state.profile.join("ready-update.bin");
                let cached = std::fs::read(&path)
                    .ok()
                    .filter(|bytes| update.verify(bytes).is_ok());
                let bytes = match cached {
                    Some(bytes) => bytes,
                    None => update.download(|_, _| {}, || {}).await?,
                };
                // The plugin verifies the signature before returning any download.
                let temp = state.profile.join("ready-update.tmp");
                std::fs::write(&temp, bytes)?;
                // Windows rename does not replace an existing file.
                if path.exists() {
                    std::fs::remove_file(&path)?;
                }
                std::fs::rename(temp, &path)?;
                state.log(&format!("Verified update {}", update.version));
                let will_install = manual || state.enabled.load(Ordering::SeqCst);
                *state.pending.lock().unwrap() = Some(Pending {
                    manual,
                    update,
                    path,
                });
                state.status(
                    &app,
                    if will_install {
                        "Update ready. Quit Knightlight to install it, then reopen the app."
                    } else {
                        "Update downloaded. Check manually to install it on quit."
                    },
                );
                if manual {
                    notify(
                        &app,
                        "Update ready. It will install when you quit Knightlight.",
                    );
                }
            } else {
                state.status(&app, "Knightlight is up to date.");
                if manual {
                    notify(&app, "You have the latest Knightlight release.");
                }
            }
            Ok(())
        }
        .await;
        if let Err(error) = result {
            state.status(&app, "Could not check for updates. Try again later.");
            state.log(&format!("Update error: {error}"));
            if manual {
                notify(
                    &app,
                    "Could not check for updates. Your current app is still available.",
                );
            }
        }
        state.busy.store(false, Ordering::SeqCst);
        state.publish(&app);
    });
}
/// Returns true only when an intentional, successful quit should wait for installation.
pub fn install_on_exit(app: &AppHandle) -> bool {
    let state = app.state::<Updates>();
    if state.installing.load(Ordering::SeqCst) {
        return false;
    }
    let Some(pending) = state.pending.lock().unwrap().take() else {
        return false;
    };
    if !state.enabled.load(Ordering::SeqCst) && !pending.manual {
        *state.pending.lock().unwrap() = Some(pending);
        return false;
    }
    state.installing.store(true, Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Updates>();
        crate::backend::shutdown(&app);
        let result = std::fs::read(&pending.path)
            .map_err(|e| e.to_string())
            .and_then(|bytes| {
                // install() verifies again, including a cache altered after downloading.
                pending
                    .update
                    .restart_after_install(false)
                    .install(bytes)
                    .map_err(|e| e.to_string())
            });
        match result {
            Ok(()) => {
                let _ = std::fs::remove_file(pending.path);
                state.log("Update installed");
            }
            Err(error) => state.log(&format!("Installation failed: {error}")),
        }
        app.exit(0);
    });
    true
}

#[cfg(test)]
mod tests {
    use tauri_plugin_updater::UpdaterExt;
    const PAYLOAD: &[u8] = include_bytes!("../../tests/fixtures/updater/payload");
    fn updater() -> tauri_plugin_updater::Updater {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": include_str!("../../tests/fixtures/updater/test-public-key").trim(),
                "requireSignedVersion": true
            }),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        app.updater_builder()
            .target("test-target")
            .executable_path("/tmp/knightlight-test-app")
            .endpoints(vec!["https://example.invalid/latest.json".parse().unwrap()])
            .unwrap()
            .build()
            .unwrap()
    }
    fn metadata(version: &str) -> serde_json::Value {
        serde_json::json!({"version": version, "platforms": {"test-target": {
            "url": "https://example.invalid/update",
            "signature": include_str!("../../tests/fixtures/updater/payload.sig").trim()
        }}})
    }
    #[test]
    fn signed_update_verifies_and_tampering_is_rejected() {
        let update = updater()
            .restore_update(metadata("9.0.0"))
            .unwrap()
            .unwrap();
        update.verify(PAYLOAD).unwrap();
        assert!(update.verify(b"replaced payload").is_err());
        let mut changed = PAYLOAD.to_vec();
        changed[0] ^= 1;
        assert!(update.verify(&changed).is_err());
    }
    #[test]
    fn inflated_manifest_version_cannot_replay_an_older_signed_release() {
        let update = updater()
            .restore_update(metadata("99.0.0"))
            .unwrap()
            .unwrap();
        assert!(update.verify(PAYLOAD).is_err());
    }
    #[test]
    fn downgrade_and_current_release_are_ignored() {
        for version in ["0.0.1", "0.1.0"] {
            assert!(updater()
                .restore_update(metadata(version))
                .unwrap()
                .is_none());
        }
    }
    #[test]
    fn shipped_configuration_requires_https_signatures_and_no_frontend_ipc() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["plugins"]["updater"]["requireSignedVersion"], true);
        assert!(config["plugins"]["updater"]["endpoints"][0]
            .as_str()
            .unwrap()
            .starts_with("https://github.com/HyperCactus/knightlight/"));
        assert_eq!(
            config["app"]["security"]["capabilities"],
            serde_json::json!([])
        );
    }
}
