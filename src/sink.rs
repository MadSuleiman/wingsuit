// Shared by the receiver and the opt-in local performance benchmark.
use anyhow::{Context, Result, ensure};
use async_trait::async_trait;
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};
use wingsuit::relay::Audio;

struct Sink {
    child: Child,
    pipe: ChildStdin,
    replies: ChildStdout,
    bytes: usize,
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
        let mut buf = [0u8; 1921];
        let data = if let Some(pcm) = pcm {
            ensure!(pcm.len() == self.bytes, "Unexpected packet size");
            buf[0] = 1;
            buf[1..=self.bytes].copy_from_slice(pcm);
            &buf[..=self.bytes]
        } else {
            &buf[..1]
        };
        timeout(Duration::from_millis(100), self.pipe.write_all(data)).await??;
        Ok(())
    }
}

pub async fn start(mut cmd: Command, frame_ms: usize) -> Result<Box<dyn Audio>> {
    match frame_ms {
        5 => {
            cmd.arg("--low");
        }
        10 => {}
        20 => {
            cmd.arg("--eco");
        }
        _ => anyhow::bail!("Unexpected frame size"),
    }
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let pipe = child.stdin.take().context("No Core Audio input pipe")?;
    let mut ready = [0; 6];
    let mut replies = child.stdout.take().context("Missing driver output")?;
    timeout(Duration::from_secs(5), replies.read_exact(&mut ready)).await??;
    ensure!(&ready == b"READY\n", "Core Audio start failed");
    Ok(Box::new(Sink {
        child,
        pipe,
        replies,
        bytes: frame_ms * 96,
    }))
}
