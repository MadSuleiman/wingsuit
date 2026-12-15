use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub struct Store(pub PathBuf);

#[derive(Clone, Copy)]
pub enum List {
    Senders,
    Macs,
}
impl List {
    pub fn file(self) -> &'static str {
        match self {
            Self::Senders => "access.json",
            Self::Macs => "links.json",
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
}

pub fn valid_id(id: &str) -> bool {
    (4..=100).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn private_dir(path: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    let info = path.symlink_metadata()?;
    // SAFETY: getuid takes no arguments.
    ensure!(
        info.is_dir() && info.uid() == unsafe { libc::getuid() } && info.mode() & 0o077 == 0,
        "Expected a private directory you own (mode 700): {}",
        path.display()
    );
    Ok(())
}

pub fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f =
        tempfile::NamedTempFile::new_in(path.parent().context("Missing parent directory")?)?;
    f.write_all(bytes)?;
    f.persist(path)?;
    Ok(())
}

impl Store {
    pub fn ids(&self, which: List) -> Result<Vec<String>> {
        let data = match fs::read(self.0.join(which.file())) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
            data => data?,
        };
        let entries: Vec<Entry> =
            serde_json::from_slice(&data).context("Invalid device settings")?;
        ensure!(
            entries.iter().all(|e| valid_id(&e.id)),
            "Invalid device ID in {}",
            which.file()
        );
        Ok(entries.into_iter().map(|e| e.id).collect())
    }

    pub fn update(&self, which: List, id: &str, allow: bool) -> Result<()> {
        ensure!(valid_id(id), "Invalid device ID");
        private_dir(&self.0)?;
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(self.0.join("settings.lock"))?;
        lock.try_lock().context("Settings are busy. Try again.")?;
        let mut ids = self.ids(which)?;
        let found = ids.iter().any(|i| i == id);
        match (allow, found) {
            (true, true) => return Ok(()),
            (true, false) => ids.push(id.into()),
            (false, true) => ids.retain(|i| i != id),
            (false, false) => anyhow::bail!("Device is not on this list"),
        }
        let data: Vec<_> = ids.into_iter().map(|id| Entry { id }).collect();
        atomic(
            &self.0.join(which.file()),
            &serde_json::to_vec_pretty(&data)?,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_private_lists() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let s = Store(tmp.path().join("state"));
        s.update(List::Senders, "phone", true)?;
        s.update(List::Senders, "phone", true)?;
        assert_eq!(s.ids(List::Senders)?, ["phone"]);
        assert!(s.ids(List::Macs)?.is_empty());
        assert_eq!(s.0.join("access.json").metadata()?.mode() & 0o777, 0o600);
        s.update(List::Senders, "phone", false)?;
        assert!(s.ids(List::Senders)?.is_empty());
        assert!(s.update(List::Senders, "../bad", true).is_err());
        fs::write(s.0.join("access.json"), "[{}]")?;
        assert!(s.ids(List::Senders).is_err());
        Ok(())
    }
}
