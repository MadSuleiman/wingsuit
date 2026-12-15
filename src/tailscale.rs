use crate::state::valid_id;
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    collections::HashMap,
    net::IpAddr,
    path::Path,
    time::{Duration, Instant},
};
use tokio::{process::Command, sync::Mutex, time::timeout};

pub const PORT: u16 = 9443;
pub fn command() -> Command {
    let gui = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    let mut c = Command::new(if Path::new(gui).exists() {
        gui
    } else {
        "tailscale"
    });
    c.kill_on_drop(true)
        .env("TAILSCALE_BE_CLI", "1")
        .stdin(std::process::Stdio::null());
    c
}

pub async fn json(args: &[&str]) -> Result<Value> {
    let r = timeout(
        Duration::from_secs(6),
        command().args(args).arg("--json").output(),
    )
    .await
    .context("Tailscale timed out")?
    .context("Unable to run Tailscale")?;
    ensure!(
        r.status.success(),
        "Tailscale command failed. Check the Mac app is running."
    );
    Ok(serde_json::from_slice(&r.stdout)?)
}

pub struct Peer {
    pub id: String,
    pub name: String,
    pub ips: Vec<IpAddr>,
    pub online: bool,
    pub host: Option<String>,
}
pub struct Network {
    pub id: String,
    pub host: String,
    pub peers: Vec<Peer>,
    ips: HashMap<IpAddr, Option<String>>,
}

fn dns(v: &Value) -> Option<String> {
    let name = v["DNSName"]
        .as_str()?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    (name.ends_with(".ts.net")
        && name.len() <= 253
        && name.split('.').all(|s| {
            !s.is_empty()
                && s.len() <= 63
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }))
    .then_some(name)
}

impl Network {
    pub fn parse(s: &Value) -> Result<Self> {
        let me = &s["Self"];
        let id = me["ID"]
            .as_str()
            .filter(|s| valid_id(s))
            .context("Missing Tailscale identity")?;
        ensure!(
            s["BackendState"] == "Running" && me["Online"] == true,
            "Connect Tailscale on this Mac first."
        );
        let name = dns(me).context("Missing Tailscale hostname")?;
        let suffix = name.split_once('.').unwrap().1;
        let mut ips = HashMap::new();
        let mut peers = vec![];
        for p in s["Peer"].as_object().into_iter().flat_map(|m| m.values()) {
            let Some(pid) = p["ID"].as_str().filter(|s| valid_id(s)) else {
                continue;
            };
            if p["Expired"] == true || p["InNetworkMap"] != true {
                continue;
            }
            let addr: Vec<IpAddr> = p["TailscaleIPs"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|a| {
                    a.as_str()
                        .unwrap_or("")
                        .parse::<IpAddr>()
                        .map(|ip| ip.to_canonical())
                })
                .collect::<Result<_, _>>()?;
            for ip in &addr {
                ips.entry(*ip)
                    .and_modify(|slot| *slot = None)
                    .or_insert_with(|| Some(pid.to_owned()));
            }
            let domain = dns(p);
            let os = p["OS"].as_str().unwrap_or("").to_ascii_lowercase();
            let host = domain
                .as_ref()
                .filter(|d| {
                    matches!(os.as_str(), "macos" | "darwin")
                        && *d != &name
                        && d.split_once('.').is_some_and(|(_, end)| end == suffix)
                })
                .map(|d| format!("{d}:{PORT}"));
            let label = domain
                .as_deref()
                .and_then(|d| d.split('.').next())
                .or(p["HostName"].as_str())
                .unwrap_or(pid);
            let label = label
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || "._-".contains(c) {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            peers.push(Peer {
                id: pid.to_owned(),
                name: label,
                ips: addr,
                online: p["Online"] == true,
                host,
            });
        }
        peers.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(Self {
            id: id.into(),
            host: format!("{name}:{PORT}"),
            peers,
            ips,
        })
    }
    pub async fn fetch() -> Result<Self> {
        Self::parse(&json(&["status"]).await?)
    }
    pub fn resolve(&self, ip: IpAddr) -> Option<&str> {
        self.ips.get(&ip.to_canonical())?.as_deref()
    }
    pub fn select(&self, q: &str) -> Result<&Peer> {
        let ip = q.parse::<IpAddr>().ok().map(|i| i.to_canonical());
        let mut iter = self
            .peers
            .iter()
            .filter(|p| p.name == q || p.id == q || ip.is_some_and(|ip| p.ips.contains(&ip)));
        iter.next()
            .filter(|_| iter.next().is_none())
            .context("Missing or ambiguous device. Use its ID from wingsuit devices.")
    }
    pub fn links(&self, ids: &[String]) -> Vec<String> {
        self.peers
            .iter()
            .filter(|p| ids.contains(&p.id))
            .filter_map(|p| p.host.as_ref())
            .filter(|host| {
                self.peers
                    .iter()
                    .filter(|p| p.host.as_ref() == Some(host))
                    .count()
                    == 1
            })
            .cloned()
            .collect()
    }
}

pub fn free(config: &Value) -> Result<()> {
    for r in std::iter::once(config).chain(
        config["Foreground"]
            .as_object()
            .into_iter()
            .flat_map(|v| v.values()),
    ) {
        let used = !r["TCP"][PORT.to_string()].is_null()
            || ["Web", "AllowFunnel"].iter().any(|k| {
                r[*k]
                    .as_object()
                    .is_some_and(|o| o.keys().any(|h| h.ends_with(&format!(":{PORT}"))))
            });
        ensure!(
            !used,
            "Tailscale port {PORT} is already in use. Existing routes were left alone."
        );
    }
    Ok(())
}
pub fn verified(config: &Value, port: u16, host: &str) -> bool {
    config["TCP"][PORT.to_string()].is_null()
        && config["AllowFunnel"][host] != true
        && config["Foreground"].as_object().is_some_and(|v| {
            v.values().any(|r| {
                let tcp = &r["TCP"][PORT.to_string()];
                tcp["TCPForward"] == format!("127.0.0.1:{port}")
                    && tcp["ProxyProtocol"] == 2
                    && tcp["TerminateTLS"] == host.split(':').next().unwrap()
                    && r["AllowFunnel"][host] != true
            })
        })
}

// Share each snapshot across page assets and live routes. Failed lookups and
// changes to the receiver's identity invalidate the entire cached directory.
pub struct Directory {
    pub host: String,
    id: String,
    cache: Mutex<(Instant, Option<Network>)>,
}
impl Directory {
    pub fn new(net: Network) -> Self {
        Self {
            host: net.host.clone(),
            id: net.id.clone(),
            cache: Mutex::new((Instant::now(), Some(net))),
        }
    }
    pub async fn lookup(&self, ip: IpAddr, links: &[String]) -> Option<(String, Vec<String>)> {
        let mut cache = self.cache.lock().await;
        if cache.0.elapsed() >= Duration::from_secs(5) {
            let next = Network::fetch()
                .await
                .ok()
                .filter(|n| n.id == self.id && n.host == self.host);
            *cache = (Instant::now(), next);
        }
        let net = cache.1.as_ref()?;
        Some((net.resolve(ip)?.to_owned(), net.links(links)))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn identities_and_mac_links() {
        let p = json!({"ID":"peer1","OS":"macOS","InNetworkMap":true,"DNSName":"work.test.ts.net.","TailscaleIPs":["100.88.77.66"]});
        let mut s = json!({"Self":{"ID":"self","Online":true,"DNSName":"mini.test.ts.net."},"BackendState":"Running","Peer":{"a":p}});
        let n = Network::parse(&s).unwrap();
        assert_eq!(
            n.resolve("::ffff:100.88.77.66".parse().unwrap()),
            Some("peer1")
        );
        assert_eq!(n.links(&["peer1".into()]), ["work.test.ts.net:9443"]);
        assert_eq!(n.select("work").unwrap().id, "peer1");
        s["Peer"]["b"] = p;
        s["Peer"]["b"]["ID"] = json!("peer2");
        let n = Network::parse(&s).unwrap();
        assert!(
            n.links(&["peer1".into()]).is_empty()
                && n.select("work").is_err()
                && n.resolve("100.88.77.66".parse().unwrap()).is_none()
        );
        s["Peer"]["a"]["Expired"] = json!(true);
        s["Peer"]["b"]["DNSName"] = json!("work.other.ts.net.");
        let n = Network::parse(&s).unwrap();
        assert!(n.links(&["peer1".into(), "peer2".into()]).is_empty());
        s["Self"]["Online"] = json!(false);
        assert!(Network::parse(&s).is_err());
    }
    #[test]
    fn require_private_foreground_route() {
        let host = "mini.test.ts.net:9443";
        let mut config = json!({"Foreground":{"route":{"TCP":{"9443":{"TCPForward":"127.0.0.1:9876","ProxyProtocol":2,"TerminateTLS":"mini.test.ts.net"}}}}});
        assert!(free(&config).is_err() && verified(&config, 9876, host));
        assert!(!verified(&config, 9877, host));
        config["AllowFunnel"][host] = json!(true);
        assert!(!verified(&config, 9876, host));
        assert!(free(&json!({"Web":{"mini.test.ts.net:9443":{}}})).is_err());
        assert!(free(&json!({"TCP":{"443":{}}})).is_ok());
    }
}
