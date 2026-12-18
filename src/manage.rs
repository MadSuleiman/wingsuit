use crate::service::Status;
use anyhow::{Context, Result, bail, ensure};
use std::{
    env,
    ffi::OsStr,
    fs,
    io::ErrorKind,
    os::unix::fs::{PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::{Command, Output},
    thread::sleep,
    time::Duration,
};
use wingsuit::state::{List, Store, atomic, private_dir};

const LABEL: &str = "local.wingsuit.receiver";
const PLIST: &str = "local.wingsuit.receiver.plist";
const MARKER: &str = ".wingsuit-install";

fn domain() -> String {
    // SAFETY: getuid has no preconditions.
    format!("gui/{}", unsafe { libc::getuid() })
}
fn target() -> String {
    format!("{}/{LABEL}", domain())
}
fn ctl(args: &[&OsStr]) -> Result<Output> {
    Ok(Command::new("/bin/launchctl").args(args).output()?)
}
fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
fn remove(file: &Path) -> Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        r => Ok(r?),
    }
}

pub struct Install {
    pub store: Store,
    bin: PathBuf,
    link: PathBuf,
    login: PathBuf,
    manual: PathBuf,
    log: PathBuf,
}
impl Install {
    pub fn new(home: &Path) -> Self {
        let dir = home.join("Library/Application Support/Wingsuit");
        Self {
            bin: dir.join("wingsuit"),
            link: home.join(".local/bin/wingsuit"),
            login: home.join("Library/LaunchAgents").join(PLIST),
            manual: dir.join(PLIST),
            log: dir.join("service.log"),
            store: Store(dir),
        }
    }

    pub fn is_current(&self) -> bool {
        // macOS can return the ~/.local/bin symlink used for invocation.
        let Ok(installed) = self.bin.canonicalize() else {
            return false;
        };
        env::current_exe()
            .and_then(fs::canonicalize)
            .is_ok_and(|p| p == installed)
    }
    pub fn running_here(&self) -> bool {
        self.running().is_some()
    }
    fn installed(&self) -> bool {
        fs::read_to_string(self.store.0.join(MARKER)).is_ok_and(|s| s == LABEL)
    }
    pub fn require(&self) -> Result<()> {
        ensure!(self.installed(), "Run ./wingsuit install first.");
        private_dir(&self.store.0)
    }
    fn plist(&self, login: bool) -> String {
        let program = xml(&self.bin.to_string_lossy());
        let log = xml(&self.log.to_string_lossy());
        let env = if login {
            "<key>WINGSUIT_LOGIN</key><string>1</string>"
        } else {
            ""
        };
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{program}</string><string>run</string></array>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>{env}
</dict>
<key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>{log}</string>
<key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#
        )
    }
    fn owned(&self, path: &Path) -> Result<bool> {
        if !path.try_exists()? {
            return Ok(false);
        }
        let data = fs::read_to_string(path)?;
        ensure!(
            data.contains(&format!("<string>{LABEL}</string>"))
                && data.contains(&format!(
                    "<string>{}</string>",
                    xml(&self.bin.to_string_lossy())
                )),
            "Unrecognized launch agent left untouched at {}",
            path.display()
        );
        Ok(true)
    }
    pub fn login(&self, enable: bool) -> Result<()> {
        self.require()?;
        self.owned(&self.login)?;
        if enable {
            fs::create_dir_all(self.login.parent().unwrap())?;
            atomic(&self.login, self.plist(true).as_bytes())?;
        } else {
            remove(&self.login)?
        }
        println!("Start at login {}", if enable { "on" } else { "off" });
        Ok(())
    }

    fn job(&self) -> Result<bool> {
        let r = ctl(&["print".as_ref(), target().as_ref()])?;
        if !r.status.success() {
            ensure!(
                r.status.code() == Some(113)
                    || String::from_utf8_lossy(&r.stderr).contains("Could not find service"),
                "Cannot inspect the current login session."
            );
            return Ok(false);
        }
        let text = String::from_utf8_lossy(&r.stdout);
        // Only manage an agent that launches our exact installed executable.
        Ok(text.lines().any(|line| {
            line.trim()
                .strip_prefix("program = ")
                .is_some_and(|p| Path::new(p) == self.bin)
        }))
    }

    fn running(&self) -> Option<Status> {
        let data = fs::read(self.store.0.join("service.json")).ok()?;
        let s: Status = serde_json::from_slice(&data).ok()?;
        if !(2..=i32::MAX as u32).contains(&s.pid) {
            return None;
        }
        // SAFETY: signal zero only checks existence. No signal is sent to this PID.
        (unsafe { libc::kill(s.pid as i32, 0) } == 0).then_some(s)
    }
    pub fn status(&self) -> Result<()> {
        if let Some(s) = self.running() {
            println!(
                "{} · {}",
                if s.active { "Streaming" } else { "Ready" },
                s.url
            );
        } else if self.job()? {
            println!("Starting…")
        } else {
            println!("Stopped")
        }
        println!(
            "Start at login {}",
            if self.owned(&self.login)? {
                "on"
            } else {
                "off"
            }
        );
        println!("Approved devices: {}", self.store.ids(List::Senders)?.len());
        Ok(())
    }
    pub fn stop(&self) -> Result<()> {
        self.require()?;
        if self.job()? {
            let result = ctl(&["bootout".as_ref(), target().as_ref()])?;
            ensure!(
                result.status.success() || !self.job()?,
                "Cannot unload the Wingsuit login agent."
            );
        }
        if let Some(s) = self.running() {
            atomic(
                &self.store.0.join("service.stop"),
                s.pid.to_string().as_bytes(),
            )?;
        }
        for _ in 0..65 {
            if self.running().is_none() && !self.job()? {
                for f in ["service.json", "service.stop"] {
                    remove(&self.store.0.join(f))?
                }
                return Ok(());
            }
            sleep(Duration::from_millis(100));
        }
        bail!("Wingsuit has not stopped. Check the interactive receiver or service log.")
    }
    pub fn start(&self) -> Result<()> {
        self.require()?;
        if self.running().is_some() {
            return self.status();
        }
        if self.job()? {
            self.stop()?
        }
        let automatic = self.owned(&self.login)?;
        let path = if automatic { &self.login } else { &self.manual };
        self.owned(path)?;
        atomic(path, self.plist(automatic).as_bytes())?;
        atomic(&self.log, b"")?;
        remove(&self.store.0.join("service.json"))?;
        let r = ctl(&["bootstrap".as_ref(), domain().as_ref(), path.as_os_str()])?;
        ensure!(
            r.status.success(),
            "Unable to load launch agent: {}",
            String::from_utf8_lossy(&r.stderr)
        );
        for i in 0..if automatic { 280 } else { 80 } {
            sleep(Duration::from_millis(250));
            if self.running().is_some() {
                return self.status();
            }
            if i % 4 == 3 && !self.job()? {
                break;
            }
            if i == 15 && automatic {
                println!("Waiting for Tailscale…")
            }
        }
        self.stop()?;
        bail!("Startup failed. Check {}", self.log.display())
    }
    pub fn install(&self) -> Result<()> {
        ensure!(
            domain() != "gui/0",
            "Install as your regular Mac user, without sudo."
        );
        let dir = &self.store.0;
        private_dir(dir)?;
        let marker = dir.join(MARKER);
        let upgrade = self.installed();
        if !upgrade {
            for entry in fs::read_dir(dir)? {
                let name = entry?.file_name();
                ensure!(
                    matches!(
                        name.to_str(),
                        Some("access.json" | "links.json" | "settings.lock" | "receiver.lock")
                    ),
                    "Unrecognized installation in {}. Left untouched.",
                    dir.display()
                );
            }
        }
        let linked = match fs::read_link(&self.link) {
            Ok(path) => {
                ensure!(
                    path == self.bin,
                    "Link already in use: {}",
                    self.link.display()
                );
                true
            }
            Err(e) if e.kind() == ErrorKind::NotFound => false,
            Err(e) => {
                return Err(e).context("Cannot replace another program at ~/.local/bin/wingsuit");
            }
        };
        fs::create_dir_all(self.link.parent().unwrap())?;
        let source = env::current_exe()?;
        let stage = tempfile::tempdir_in(dir)?;
        let new = stage.path().join("wingsuit");
        fs::copy(source, &new)?;
        fs::set_permissions(&new, fs::Permissions::from_mode(0o700))?;
        ensure!(
            Command::new(&new)
                .arg("--version")
                .output()?
                .status
                .success(),
            "Staged binary did not run"
        );
        let running = self.running();
        ensure!(
            !running.as_ref().is_some_and(|s| s.active),
            "Stop streaming before updating."
        );
        let restart = upgrade && (running.is_some() || self.job()?);
        let old = stage.path().join("previous");
        if upgrade {
            fs::hard_link(&self.bin, &old)?;
        }
        if restart {
            self.stop()?
        }
        let result = (|| -> Result<()> {
            fs::rename(new, &self.bin)?;
            atomic(&marker, LABEL.as_bytes())?;
            if !linked {
                symlink(&self.bin, &self.link)?
            }
            if restart {
                self.start()?
            }
            Ok(())
        })();
        if let Err(e) = result {
            if upgrade {
                fs::rename(&old, &self.bin)?;
                if restart {
                    self.start()?
                }
            } else {
                remove(&self.bin)?;
                remove(&marker)?;
            }
            return Err(e);
        }
        println!(
            "Installed Wingsuit {} at {}",
            env!("CARGO_PKG_VERSION"),
            self.link.display()
        );
        Ok(())
    }
    pub fn uninstall(&self) -> Result<()> {
        if !self.store.0.try_exists()? {
            return Ok(());
        }
        self.require()?;
        self.owned(&self.login)?;
        self.owned(&self.manual)?;
        self.stop()?;
        crate::controls::remove(&self.store)?;
        if fs::read_link(&self.link).is_ok_and(|p| p == self.bin) {
            remove(&self.link)?
        }
        for path in [&self.login, &self.manual, &self.log, &self.bin] {
            remove(path)?
        }
        for f in [
            "settings.lock",
            "receiver.lock",
            "access.json",
            "links.json",
            MARKER,
        ] {
            remove(&self.store.0.join(f))?
        }
        if fs::read_dir(&self.store.0)?.next().is_none() {
            fs::remove_dir(&self.store.0)?
        } else {
            println!("Kept unrelated files in {}", self.store.0.display())
        }
        println!("Wingsuit removed. BlackHole and Tailscale are unchanged.");
        Ok(())
    }
}
