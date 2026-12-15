use crate::native::Mac;
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{fs, process, time::Duration};
use tokio::{
    net::TcpListener,
    process::Child,
    signal::unix::{SignalKind, signal},
    time::{interval, sleep, timeout},
};
use wingsuit::{
    relay::Relay,
    state::{List, Store, atomic, private_dir},
    tailscale::{self, Directory, Network, PORT},
};

#[derive(Serialize, Deserialize)]
pub struct Status {
    pub pid: u32,
    pub url: String,
    pub active: bool,
}

async fn prepare() -> Result<Network> {
    let (net, config) = tokio::try_join!(Network::fetch(), tailscale::json(&["serve", "status"]))?;
    tailscale::free(&config)?;
    Ok(net)
}

async fn publish(child: &mut Child, port: u16, host: &str) -> Result<()> {
    for _ in 0..12 {
        sleep(Duration::from_millis(400)).await;
        ensure!(child.try_wait()?.is_none(), "Tailscale Serve exited early");
        let config = tailscale::json(&["serve", "status"]).await?;
        if tailscale::verified(&config, port, host) {
            return Ok(());
        }
    }
    bail!("Could not verify the Tailscale Serve endpoint on port {PORT}")
}
pub async fn run(store: &Store) -> Result<()> {
    private_dir(&store.0)?;
    store.ids(List::Senders)?;
    store.ids(List::Macs)?;
    let lock = fs::File::create(store.0.join("receiver.lock"))?;
    lock.try_lock()
        .map_err(|_| anyhow::anyhow!("Wingsuit is already running"))?;
    let mut tries = if std::env::var_os("WINGSUIT_LOGIN").is_some() {
        20
    } else {
        0
    };
    let network = loop {
        match prepare().await {
            Ok(n) => break n,
            Err(e) if tries == 0 => return Err(e),
            Err(_) => {
                tries -= 1;
                sleep(Duration::from_secs(3)).await;
            }
        }
    };
    let host = network.host.clone();
    let relay = Relay::new(
        host.clone(),
        Box::new(Mac {
            dir: Directory::new(network),
            store: store.clone(),
        }),
    );
    let listen = TcpListener::bind("127.0.0.1:0").await?;
    let port = listen.local_addr()?.port();
    let mut child = tailscale::command()
        .args([
            "serve",
            "--proxy-protocol=2",
            &format!("--tls-terminated-tcp={PORT}"),
            &format!("tcp://127.0.0.1:{port}"),
        ])
        .spawn()?;
    let status_path = store.0.join("service.json");
    let stop = store.0.join("service.stop");
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let ready = async {
        publish(&mut child, port, &host).await?;
        let mut status = Status {
            pid: process::id(),
            url: format!("https://{host}"),
            active: false,
        };
        println!("Wingsuit ready at {}", status.url);
        let mut tick = interval(Duration::from_millis(300));
        let mut previous = None;
        let serve = relay.clone().serve(listen);
        tokio::pin!(serve);
        loop {
            tokio::select! {
                _ = tick.tick() => {
                    if fs::read_to_string(&stop).ok() == Some(status.pid.to_string()) {
                        return Ok(());
                    }
                    status.active = relay.busy();
                    if Some(status.active) != previous {
                        atomic(&status_path, &serde_json::to_vec(&status)?)?;
                        previous = Some(status.active);
                    }
                },
                result = &mut serve => return result,
                _ = child.wait() => bail!("Tailscale Serve exited"),
            }
        }
    };
    let result = tokio::select! {
        result = ready => result,
        _ = term.recv() => Ok(()),
        _ = interrupt.recv() => Ok(()),
    };
    if let Some(pid) = child.id() {
        // SAFETY: this is our own unreaped Serve subprocess.
        unsafe {
            libc::kill(pid as i32, libc::SIGINT);
        }
        if timeout(Duration::from_secs(3), child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
    }
    let _ = fs::remove_file(stop);
    let _ = fs::remove_file(status_path);
    result
}
