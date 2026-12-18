// The local CLI installs a signed app bundle on explicit opt-in only.
// Always launch via Launch Services so the scoped grant belongs to the helper.
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{process::Command, time::timeout};
use wingsuit::state::Store;

const APP: &str = "Wingsuit Controls.app";
const EXEC: &str = "Contents/MacOS/WingsuitControls";
const INFO: &str = "Contents/Info.plist";
const SIGNATURE: &str = "Contents/_CodeSignature/CodeResources";
#[cfg(has_controls)]
const FILES: &[(&str, &[u8])] = &[
    (INFO, include_bytes!("../controls/Info.plist")),
    (
        EXEC,
        include_bytes!(concat!(
            env!("OUT_DIR"),
            "/Wingsuit Controls.app/Contents/MacOS/WingsuitControls"
        )),
    ),
    (
        SIGNATURE,
        include_bytes!(concat!(
            env!("OUT_DIR"),
            "/Wingsuit Controls.app/Contents/_CodeSignature/CodeResources"
        )),
    ),
];
#[cfg(not(has_controls))]
const FILES: &[(&str, &[u8])] = &[];

fn path(store: &Store) -> PathBuf {
    store.0.join(APP)
}
fn matches_file(dir: &Path, file: &str, data: &[u8]) -> bool {
    let p = dir.join(file);
    p.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == data.len() as u64)
        && fs::read(p).is_ok_and(|bytes| bytes == data)
}
fn owned(dir: &Path) -> bool {
    dir.symlink_metadata().is_ok_and(|m| m.is_dir())
        && matches_file(dir, INFO, include_bytes!("../controls/Info.plist"))
        && ["Contents", "Contents/MacOS", "Contents/_CodeSignature"]
            .iter()
            .all(|p| dir.join(p).symlink_metadata().is_ok_and(|m| m.is_dir()))
}
pub fn installed(store: &Store) -> bool {
    let dir = path(store);
    cfg!(has_controls) && owned(&dir) && FILES.iter().all(|(f, b)| matches_file(&dir, f, b))
}

pub fn install(store: &Store) -> Result<()> {
    ensure!(
        cfg!(has_controls),
        "Build with the macOS 27.3 SDK or later for Skydive controls"
    );
    let os = std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()?;
    let version = String::from_utf8(os.stdout)?;
    let mut parts = version
        .trim()
        .split('.')
        .map(|p| p.parse::<u32>().unwrap_or(0));
    ensure!(
        (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= (27, 3),
        "Controls need macOS 27.3 or later"
    );
    if !installed(store) {
        let stage = tempfile::tempdir_in(&store.0)?;
        let new = stage.path().join(APP);
        for (name, data) in FILES {
            let dest = new.join(name);
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::write(&dest, data)?;
        }
        fs::set_permissions(new.join(EXEC), fs::Permissions::from_mode(0o700))?;
        ensure!(
            std::process::Command::new("/usr/bin/codesign")
                .args(["--verify", "--strict"])
                .arg(&new)
                .status()?
                .success(),
            "Invalid controls bundle"
        );
        let dest = path(store);
        ensure!(
            !dest.try_exists()?,
            "Existing helper differs. Run wingsuit controls remove before replacing it."
        );
        fs::rename(new, dest)?;
    }
    println!(
        "Installed {}\nIn Privacy & Security → System & App Protection Override add Wingsuit Controls, choose apps, and select only Skydive. Leave full override off.",
        path(store).display()
    );
    Ok(())
}

pub fn remove(store: &Store) -> Result<()> {
    let dir = path(store);
    if !dir.try_exists()? {
        return Ok(());
    }
    ensure!(
        owned(&dir),
        "Unrecognized helper at {}. Left untouched.",
        dir.display()
    );
    for f in [EXEC, SIGNATURE, INFO] {
        let p = dir.join(f);
        if p.try_exists()? {
            fs::remove_file(p)?
        }
    }
    for sub in ["Contents/MacOS", "Contents/_CodeSignature", "Contents", ""] {
        let _ = fs::remove_dir(dir.join(sub));
    }
    println!("Removed Wingsuit Controls. Remove its permission entry in System Settings.");
    Ok(())
}

pub async fn invoke(store: &Store, cmd: &str) -> Result<String> {
    ensure!(
        matches!(
            cmd,
            "access" | "status" | "continue" | "resume" | "voice" | "mute"
        ),
        "Invalid controls action"
    );
    ensure!(
        installed(store),
        "Install or update the scoped helper with wingsuit controls install"
    );
    let file = tempfile::NamedTempFile::new_in(&store.0)?;
    // A short-lived app can exit before open obtains its PID. The result
    // comes only from this invocation's private output file.
    let _ = timeout(
        Duration::from_secs(5),
        Command::new("/usr/bin/open")
            .args(["-g", "-n", "-W", "--stdout"])
            .arg(file.path())
            .arg(path(store))
            .args(["--args", cmd])
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    let result = fs::read_to_string(file.path()).context("Missing controls result")?;
    ensure!(
        !result.trim().is_empty() && result.len() <= 40,
        "No controls result"
    );
    Ok(result.trim().into())
}
