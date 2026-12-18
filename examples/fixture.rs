// Disposable network map. Native output is opt-in for the silence benchmark.
#[path = "../src/sink.rs"]
mod sink;
struct Silent(Box<dyn Audio>);
#[async_trait]
impl Audio for Silent {
    fn alive(&mut self) -> bool {
        self.0.alive()
    }
    async fn stats(&mut self) -> Result<[u32; 4]> {
        self.0.stats().await
    }
    async fn write(&mut self, pcm: Option<&[u8]>) -> Result<()> {
        ensure!(
            pcm.is_none_or(|b| b.iter().all(|&x| x == 0)),
            "Benchmark accepts silence only"
        );
        self.0.write(pcm).await
    }
}
use anyhow::{Result, ensure};
use async_trait::async_trait;
use serde_json::{Value, json};
use std::{fs, net::IpAddr, path::PathBuf, sync::Arc};
use tokio::net::TcpListener;
use wingsuit::{
    relay::{Audio, Identity, Platform, Relay},
    state::{List, Store, atomic},
};

#[derive(Clone)]
struct Fake(Store);
impl Fake {
    fn options(&self) -> Value {
        serde_json::from_slice(&fs::read(self.0.0.join("options")).unwrap()).unwrap()
    }
    fn record(&self, f: impl FnOnce(&mut Value)) {
        let path = self.0.0.join("stats");
        let mut obj: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        f(&mut obj);
        atomic(&path, &serde_json::to_vec(&obj).unwrap()).unwrap();
    }
}
fn inc(v: &mut Value, key: &str) {
    v[key] = json!(v[key].as_u64().unwrap_or(0) + 1)
}
// Optional local benchmark renderer. No device I/O or real sender data.
struct Renderer(std::process::Child);
#[async_trait]
impl Audio for Renderer {
    async fn stats(&mut self) -> Result<[u32; 4]> {
        Ok([18, 30, 0, 0])
    }
    fn alive(&mut self) -> bool {
        self.0.try_wait().is_ok_and(|s| s.is_none())
    }
    async fn write(&mut self, pcm: Option<&[u8]>) -> Result<()> {
        use std::io::Write;
        self.0.stdin.as_mut().unwrap().write_all(pcm.unwrap())?;
        Ok(())
    }
}
impl Drop for Renderer {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let _ = self.0.wait();
    }
}
struct Discard(Fake);
impl Drop for Discard {
    fn drop(&mut self) {
        self.0.record(|s| inc(s, "closed"))
    }
}
#[async_trait]
impl Audio for Discard {
    async fn stats(&mut self) -> Result<[u32; 4]> {
        Ok([18, 30, 0, 0])
    }
    fn alive(&mut self) -> bool {
        true
    }
    async fn write(&mut self, pcm: Option<&[u8]>) -> Result<()> {
        self.0.record(|s| {
            if let Some(b) = pcm {
                inc(s, "packets");
                if b.iter().any(|v| *v != 0) {
                    inc(s, "nonzero")
                }
                let sample = i16::from_le_bytes([b[120], b[121]]) as i64;
                s["lastSample"] = json!(sample);
                s["maxSample"] = json!(sample.max(s["maxSample"].as_i64().unwrap_or(0)));
            } else {
                inc(s, "flushed")
            }
        });
        Ok(())
    }
}

#[async_trait]
impl Platform for Fake {
    async fn identify(&self, ip: IpAddr) -> Option<Identity> {
        let opts = self.options();
        let id = opts["peers"][ip.to_string()].as_str()?.to_owned();
        if !self.0.ids(List::Senders).ok()?.contains(&id) {
            return None;
        }
        Some(Identity {
            id,
            links: serde_json::from_value(opts["linked"].clone()).ok()?,
        })
    }
    async fn audio(&self, frame_ms: usize) -> Result<Box<dyn Audio>> {
        if std::env::var_os("WINGSUIT_TEST_SILENCE").is_some() {
            let bin = std::env::current_exe()?
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join("wingsuit");
            let mut cmd = tokio::process::Command::new(bin);
            cmd.arg("__audio").kill_on_drop(true);
            return Ok(Box::new(Silent(sink::start(cmd, frame_ms).await?)));
        }
        if let Some(path) = std::env::var_os("WINGSUIT_TEST_RENDERER") {
            let log = fs::File::create(self.0.0.join("rendered"))?;
            let child = std::process::Command::new(path)
                .arg(frame_ms.to_string())
                .stdin(std::process::Stdio::piped())
                .stdout(log)
                .spawn()?;
            return Ok(Box::new(Renderer(child)));
        }
        self.record(|s| s["frameMs"] = json!(frame_ms));
        let sink = Discard(self.clone());
        self.record(|s| inc(s, "opened"));
        ensure!(self.options()["fail"] != true, "Simulated driver failure");
        Ok(Box::new(sink))
    }
    async fn status(&self) -> Result<String> {
        self.record(|s| inc(s, "status"));
        if self.options()["slow"] == true {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        }
        if self.options()["cold"] == true {
            let stats: Value = serde_json::from_slice(&fs::read(self.0.0.join("stats"))?)?;
            return Ok(if stats["launches"] == 0 {
                "closed"
            } else {
                "background"
            }
            .into());
        }
        Ok("running".into())
    }
    fn controls(&self) -> bool {
        self.options()["controls"] == true
    }
    async fn control(&self, command: &str) -> Result<String> {
        let options = self.options();
        self.record(|s| inc(s, &format!("control-{command}")));
        if command == "status" {
            if options["cold"] == true {
                let stats: Value = serde_json::from_slice(&fs::read(self.0.0.join("stats"))?)?;
                if stats["launches"] == 1 {
                    return Ok("unknown".into());
                }
            }
            return Ok(options["panel"].as_str().unwrap_or("idle").into());
        }
        Ok(match command {
            "voice" | "resume" => "listening",
            "mute" | "continue" => "idle",
            _ => "unknown",
        }
        .into())
    }
    async fn quit(&self) -> Result<String> {
        self.record(|s| inc(s, "close"));
        Ok("closed".into())
    }
    async fn open(&self, combined: bool) -> Result<()> {
        self.record(|s| {
            inc(s, "launches");
            if combined {
                s["firstLaunchPackets"] = s["packets"].clone()
            }
        });
        ensure!(
            self.options()["failLaunch"] != true,
            "Simulated launch failure"
        );
        Ok(())
    }
}
#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let dir = PathBuf::from(&args[1]);
    let fake = Fake(Store(dir));
    let relay: Arc<Relay> = Relay::new(args[2].clone(), Box::new(fake));
    let socket = TcpListener::bind("127.0.0.1:0").await?;
    println!("{}", socket.local_addr()?.port());
    relay.serve(socket).await
}
