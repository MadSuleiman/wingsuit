// The same executable runs two narrowly scoped child modes. Keep Core Audio's
// real-time callback and AppKit's main-thread work isolated from the server.
use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use std::{
    env,
    ffi::{CString, c_char, c_int},
    net::IpAddr,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};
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
            matches!(mode, None | Some("--self-test" | "--check"))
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

struct Sink {
    child: Child,
    pipe: ChildStdin,
    replies: ChildStdout,
}
#[async_trait]
impl Audio for Sink {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    async fn stats(&mut self) -> Result<[u32; 4]> {
        timeout(Duration::from_millis(250), async {
            self.pipe.write_all(&[2]).await?;
            let mut stats = [0; 4];
            for value in &mut stats {
                *value = self.replies.read_u32_le().await?;
            }
            Ok(stats)
        })
        .await?
    }
    async fn write(&mut self, pcm: Option<&[u8]>) -> Result<()> {
        let mut buf = [0u8; 1922];
        let data = if let Some(pcm) = pcm {
            // A 20 ms sender supplies two native 10 ms frames.
            ensure!(matches!(pcm.len(), 960 | 1920), "Unexpected packet size");
            for (dst, src) in buf
                .as_chunks_mut::<961>()
                .0
                .iter_mut()
                .zip(pcm.as_chunks::<960>().0)
            {
                dst[0] = 1;
                dst[1..].copy_from_slice(src);
            }
            &buf[..pcm.len() / 960 * 961]
        } else {
            &buf[..1]
        };
        timeout(Duration::from_millis(100), self.pipe.write_all(data)).await??;
        Ok(())
    }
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

    async fn audio(&self) -> Result<Box<dyn Audio>> {
        let mut child = child("__audio")?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let pipe = child.stdin.take().context("No Core Audio input pipe")?;
        let mut ready = [0; 6];
        let mut replies = child.stdout.take().context("Missing driver output")?;
        timeout(Duration::from_secs(5), replies.read_exact(&mut ready)).await??;
        ensure!(&ready == b"READY\n", "Core Audio start failed");
        Ok(Box::new(Sink {
            child,
            pipe,
            replies,
        }))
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
