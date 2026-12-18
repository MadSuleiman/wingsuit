// The same executable runs two narrowly scoped child modes. Keep Core Audio's
// real-time callback and AppKit's main-thread work isolated from the server.
use anyhow::{Result, ensure};
use async_trait::async_trait;
use std::{
    env,
    ffi::{CString, c_char, c_int},
    net::IpAddr,
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, time::timeout};
use wingsuit::{
    relay::{Audio, Identity, Platform},
    state::{List, Store},
    tailscale::Directory,
};

unsafe extern "C" {
    fn wingsuit_audio(argc: c_int, argv: *const *const c_char) -> c_int;
    fn wingsuit_skydive(argc: c_int, argv: *const *const c_char) -> c_int;
}

pub fn worker(args: &[String]) -> Option<i32> {
    let audio = match args.first()?.as_str() {
        "__audio" => true,
        "__skydive" => false,
        _ => return None,
    };
    let mode = args.get(1).map(String::as_str);
    if args.len() > 2
        || !(if audio {
            matches!(
                mode,
                None | Some("--self-test" | "--check" | "--eco" | "--low")
            )
        } else {
            matches!(mode, Some("status" | "close"))
        })
    {
        return Some(2);
    }
    let strings: Vec<_> = args
        .iter()
        .map(|s| CString::new(s.as_str()).unwrap())
        .collect();
    let mut ptrs: Vec<_> = strings.iter().map(|s| s.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    // SAFETY: argv is null-terminated. All strings outlive the synchronous
    // entry point, which reads them only and runs once on the main thread.
    Some(unsafe {
        if audio {
            wingsuit_audio(args.len() as i32, ptrs.as_ptr())
        } else {
            wingsuit_skydive(args.len() as i32, ptrs.as_ptr())
        }
    })
}

fn child(mode: &str) -> Result<Command> {
    let mut cmd = Command::new(env::current_exe()?);
    cmd.arg(mode).stdin(Stdio::null()).kill_on_drop(true);
    Ok(cmd)
}
async fn output(mode: &str, arg: &str) -> Result<String> {
    let out = timeout(Duration::from_secs(5), child(mode)?.arg(arg).output()).await??;
    ensure!(
        out.status.success(),
        "Native check failed. {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(String::from_utf8(out.stdout)?.trim().into())
}
pub async fn audio_check(test: bool) -> Result<String> {
    output("__audio", if test { "--self-test" } else { "--check" }).await
}

pub struct Mac {
    pub dir: Directory,
    pub store: Store,
}
#[async_trait]
impl Platform for Mac {
    async fn identify(&self, ip: IpAddr) -> Option<Identity> {
        let macs = self.store.ids(List::Macs).ok()?;
        let (id, links) = self.dir.lookup(ip, &macs).await?;
        self.store
            .ids(List::Senders)
            .ok()?
            .contains(&id)
            .then_some(Identity { id, links })
    }

    async fn audio(&self, frame_ms: usize) -> Result<Box<dyn Audio>> {
        crate::sink::start(child("__audio")?, frame_ms).await
    }

    async fn status(&self) -> Result<String> {
        output("__skydive", "status").await
    }
    fn controls(&self) -> bool {
        crate::controls::installed(&self.store)
    }
    async fn control(&self, command: &str) -> Result<String> {
        crate::controls::invoke(&self.store, command).await
    }
    async fn quit(&self) -> Result<String> {
        output("__skydive", "close").await
    }
    async fn open(&self, _combined: bool) -> Result<()> {
        let r = timeout(
            Duration::from_secs(5),
            Command::new("/usr/bin/open")
                .args(["-b", "com.openai.sky.dive"])
                .kill_on_drop(true)
                .output(),
        )
        .await??;
        ensure!(r.status.success(), "Unable to open Skydive");
        Ok(())
    }
}
