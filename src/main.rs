mod controls;
mod manage;
mod native;
mod service;
mod sink;

use anyhow::{Context, Result, bail, ensure};
use manage::Install;
use std::{
    env,
    io::{self, IsTerminal, Write},
    path::PathBuf,
};
use wingsuit::{
    state::{List, Store},
    tailscale::{self, Network},
};

const HELP: &str = "Wingsuit · one microphone for your Macs

  wingsuit setup             Install and set up this Mac interactively
  wingsuit install           Install or update for this user
  wingsuit doctor            Check BlackHole and Tailscale
  wingsuit devices           List eligible Tailscale senders
  wingsuit allow <device>    Approve a sending device
  wingsuit revoke <device>   End access, including active streams
  wingsuit link <mac>        Trust a dashboard (run on both Macs)
  wingsuit unlink <mac>      Remove a trusted dashboard
  wingsuit links             Show linked Macs
  wingsuit start             Start the receiver
  wingsuit status            Show the private URL and receiver state
  wingsuit stop              Stop the receiver and its Serve session
  wingsuit controls install|status|remove  Optional Skydive-only controls (macOS 27.3+)
  wingsuit login on|off      Set startup at login
  wingsuit run               Run interactively until Ctrl+C
  wingsuit uninstall         Remove this installation and its approvals

Use an exact device name, Tailscale IP or stable ID.";

fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    if let Some(code) = native::worker(&args) {
        std::process::exit(code)
    }
    // A short-lived reader (e.g. head) may close a CLI pipeline early. Keep
    // Rust's default handling in the receiver so a dead child cannot kill it.
    if matches!(
        args.first().map(String::as_str),
        Some("devices" | "links" | "status" | "help" | "--help" | "-h")
    ) {
        // SAFETY: set the default disposition before creating any threads.
        unsafe {
            libc::signal(libc::SIGPIPE, libc::SIG_DFL);
        }
    }
    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(anyhow::Error::from)
        .and_then(|rt| rt.block_on(run(&args)));
    if let Err(error) = result {
        eprintln!("Wingsuit: {error:#}");
        std::process::exit(1)
    }
}
fn ask(msg: &str) -> Result<String> {
    print!("{msg} ");
    io::stdout().flush()?;
    let mut input = String::new();
    ensure!(io::stdin().read_line(&mut input)? > 0, "Setup cancelled");
    Ok(input.trim().into())
}
async fn setup(app: &Install) -> Result<()> {
    ensure!(
        io::stdin().is_terminal(),
        "Use wingsuit install for unattended installation."
    );
    if !app.is_current() {
        if !matches!(
            ask("Install Wingsuit for your Mac account? [y/N]")?
                .to_ascii_lowercase()
                .as_str(),
            "y" | "yes"
        ) {
            return Ok(());
        }
        app.install()?;
    }
    let net = doctor(app).await?;
    println!("Select a trusted microphone sender. This device can also open and quit Skydive.");
    list_devices(&app.store, &net)?;
    loop {
        let answer = ask("Sender name, IP or ID (Return to finish):")?;
        if answer.is_empty() {
            break;
        }
        match net.select(&answer) {
            Ok(p) => {
                if matches!(
                    ask(&format!("Allow {} ({})? [y/N]", p.name, p.id))?
                        .to_ascii_lowercase()
                        .as_str(),
                    "y" | "yes"
                ) {
                    app.store.update(List::Senders, &p.id, true)?;
                    println!("Approved {}.", p.name);
                }
            }
            Err(e) => println!("{e}"),
        }
    }
    if app.store.ids(List::Senders)?.is_empty() {
        println!("No senders approved. Run ~/.local/bin/wingsuit setup to continue later.");
        return Ok(());
    }
    loop {
        match ask("Start automatically at login? [y/n, Return to keep current setting]")?
            .to_lowercase()
            .as_str()
        {
            "yes" | "y" => app.login(true)?,
            "no" | "n" => app.login(false)?,
            "" => (),
            _ => continue,
        }
        break;
    }
    app.start()?;
    println!(
        "Open the Ready address on your approved phone or laptop. On the Mac choose BlackHole 2ch as input."
    );
    Ok(())
}
fn list_devices(store: &Store, net: &Network) -> Result<()> {
    let allowed = store.ids(List::Senders)?;
    for p in &net.peers {
        let status = if allowed.contains(&p.id) {
            "allowed"
        } else {
            "-"
        };
        let ip = p.ips.first().map(ToString::to_string).unwrap_or_default();
        println!(
            "{status}\t{}\t{}\t{ip}\t{}",
            p.name,
            p.id,
            if p.online { "online" } else { "offline" }
        );
    }
    for id in allowed
        .iter()
        .filter(|id| !net.peers.iter().any(|p| p.id == **id))
    {
        println!("unavailable\t-\t{id}\t-\tUse ID to revoke.")
    }
    Ok(())
}

async fn doctor(app: &Install) -> Result<Network> {
    println!(
        "{}",
        native::audio_check(false)
            .await
            .context("Check BlackHole 2ch installation")?
    );
    let (net, config) = tokio::try_join!(Network::fetch(), tailscale::json(&["serve", "status"]))?;
    if !app.running_here() {
        tailscale::free(&config)?
    }
    println!("Tailscale connected · {} eligible devices", net.peers.len());
    println!("Approved devices: {}", app.store.ids(List::Senders)?.len());
    Ok(net)
}
async fn run(args: &[String]) -> Result<()> {
    let home = PathBuf::from(env::var_os("HOME").context("Missing HOME")?);
    ensure!(home.is_absolute(), "Invalid home directory");
    let app = Install::new(&home);
    let store = &app.store;
    let cmd = args.first().map(String::as_str).unwrap_or("");
    let query = args.get(1).map(String::as_str);
    match (cmd, query, args.len()) {
        ("", None, _) if io::stdin().is_terminal() && !app.is_current() => setup(&app).await?,
        ("" | "help" | "--help" | "-h", None, _) => println!("{HELP}"),
        ("--version" | "-V", None, _) => println!("Wingsuit {}", env!("CARGO_PKG_VERSION")),
        ("setup", None, _) => setup(&app).await?,
        ("install", None, _) => {
            app.install()?;
            println!("Run ~/.local/bin/wingsuit setup to configure this Mac.");
        }
        ("controls", Some(action @ ("install" | "remove" | "status")), 2) => {
            app.require()?;
            match action {
                "install" => controls::install(store)?,
                "remove" => controls::remove(store)?,
                _ => println!(
                    "Skydive controls · {}",
                    controls::invoke(store, "access").await?
                ),
            }
        }
        ("uninstall", None, _) => app.uninstall()?,
        ("run", None, _) => service::run(store).await?,
        ("start", None, _) => app.start()?,
        ("stop", None, _) => {
            app.stop()?;
            println!("Wingsuit stopped.")
        }
        ("status", None, _) => app.status()?,
        ("login", Some(v @ ("on" | "off")), 2) => app.login(v == "on")?,
        ("doctor", None, _) => {
            doctor(&app).await?;
        }
        ("self-test", None, _) => println!("{}", native::audio_check(true).await?),
        ("devices", None, _) => list_devices(store, &Network::fetch().await?)?,
        ("links", None, _) => {
            let ids = store.ids(List::Macs)?;
            if ids.is_empty() {
                println!("No linked Macs. Use wingsuit link <mac> on both receivers.");
                return Ok(());
            }
            let net = Network::fetch().await?;
            for id in ids {
                let p = net.peers.iter().find(|p| p.id == id);
                println!(
                    "{}\t{id}\t{}",
                    p.map_or("Unavailable", |p| &p.name),
                    if p.is_some_and(|p| p.online) {
                        "online"
                    } else {
                        "offline"
                    }
                );
            }
        }
        ("allow" | "revoke" | "link" | "unlink", Some(q), 2) => {
            let add = matches!(cmd, "allow" | "link");
            let which = if matches!(cmd, "link" | "unlink") {
                List::Macs
            } else {
                List::Senders
            };
            if !add && store.ids(which)?.iter().any(|id| id == q) {
                store.update(which, q, false)?;
                println!("Removed {q}.");
                return Ok(());
            }
            let net = Network::fetch().await?;
            let peer = net.select(q)?;
            ensure!(
                cmd != "link" || peer.host.is_some(),
                "Choose a Mac with a MagicDNS name on this tailnet."
            );
            store.update(which, &peer.id, add)?;
            println!("{} {}", if add { "Approved" } else { "Removed" }, peer.name);
            if cmd == "link" {
                println!(
                    "On that Mac, run wingsuit link {}",
                    net.host.split('.').next().unwrap()
                )
            }
        }
        _ => bail!("{HELP}"),
    }
    Ok(())
}
