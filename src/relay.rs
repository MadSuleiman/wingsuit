use anyhow::{Result, ensure};
use async_trait::async_trait;
use axum::{
    body::Body,
    extract::{
        FromRequestParts,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{Method, Request, StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use hyper::{body::Incoming, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncReadExt,
    net::TcpListener,
    sync::Semaphore,
    time::{interval, sleep, timeout},
};

const FRAME: usize = 1920;
pub struct Identity {
    pub id: String,
    pub links: Vec<String>,
}

#[async_trait]
pub trait Audio: Send {
    async fn write(&mut self, pcm: Option<&[u8]>) -> Result<()>;
    fn alive(&mut self) -> bool;
    // Queued ms, refill target ms, underrun count and discarded samples.
    async fn stats(&mut self) -> Result<[u32; 4]>;
}

#[async_trait]
pub trait Platform: Send + Sync {
    async fn identify(&self, ip: IpAddr) -> Option<Identity>;
    async fn audio(&self, frame_ms: usize) -> Result<Box<dyn Audio>>;
    async fn status(&self) -> Result<String>;
    fn controls(&self) -> bool;
    async fn control(&self, command: &str) -> Result<String>;
    async fn quit(&self) -> Result<String>;
    async fn open(&self, combined: bool) -> Result<()>;
}

struct Active {
    id: String,
    receiving: bool,
}
pub struct Relay {
    host: String,
    platform: Box<dyn Platform>,
    active: Mutex<Option<Active>>,
    // Never reuse a launch authorization across a mute, stop or reconnect.
    generation: std::sync::atomic::AtomicU64,
    control: tokio::sync::Mutex<Instant>,
}

impl Relay {
    pub fn new(host: String, platform: Box<dyn Platform>) -> Arc<Self> {
        Arc::new(Self {
            host,
            platform,
            active: Mutex::new(None),
            generation: 0.into(),
            control: tokio::sync::Mutex::new(Instant::now()),
        })
    }
    pub fn busy(&self) -> bool {
        self.active.lock().unwrap().is_some()
    }
    async fn trusted(&self, ip: IpAddr, source: &str) -> Option<Identity> {
        let i = self.platform.identify(ip).await?;
        (source == format!("https://{}", self.host)
            || i.links.iter().any(|h| source == format!("https://{h}")))
        .then_some(i)
    }

    pub async fn serve(self: Arc<Self>, listener: TcpListener) -> Result<()> {
        let slots = Arc::new(Semaphore::new(64));
        loop {
            let (mut socket, _) = listener.accept().await?;
            let Ok(slot) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let this = self.clone();
            tokio::spawn(async move {
                let _ = socket.set_nodelay(true);
                let Ok(Ok(ip)) = timeout(Duration::from_secs(5), proxy_ip(&mut socket)).await
                else {
                    return;
                };
                if this.platform.identify(ip).await.is_none() {
                    return;
                }
                // The WebSocket task holds the connection slot through its close.
                let slot = Arc::new(slot);
                let service = service_fn(move |req| {
                    let this = this.clone();
                    let slot = slot.clone();
                    async move { Ok::<_, Infallible>(this.http(req, ip, slot).await) }
                });
                let connection = http1::Builder::new()
                    .keep_alive(false)
                    .max_buf_size(8192)
                    .serve_connection(TokioIo::new(socket), service)
                    .with_upgrades();
                let _ = timeout(Duration::from_secs(16), connection).await;
            });
        }
    }

    async fn http(
        self: Arc<Self>,
        req: Request<Incoming>,
        ip: IpAddr,
        slot: Arc<tokio::sync::OwnedSemaphorePermit>,
    ) -> Response {
        let (mut parts, _) = req.into_parts();
        let mut reply = Reply {
            host: &self.host,
            remote: None,
        };
        let deny = || StatusCode::FORBIDDEN.into_response();
        if header(&parts, "host") != Some(&self.host) || parts.uri.authority().is_some() {
            return deny();
        }
        let origin = format!("https://{}", self.host);
        let source = header(&parts, "origin").map(str::to_owned);
        if parts.headers.contains_key("origin") && source.is_none() {
            return deny();
        }
        let Some(identity) = self.trusted(ip, source.as_deref().unwrap_or(&origin)).await else {
            return deny();
        };
        let path = parts.uri.path_and_query().map(|p| p.as_str()).unwrap_or("");
        let remote = source.as_ref().is_some_and(|s| s != &origin);
        if parts.method == Method::GET
            && !remote
            && let Some((data, mime)) = asset(path)
        {
            let links = if path == "/" {
                identity.links.as_slice()
            } else {
                &[]
            };
            return reply.send(200, Body::from(data), mime, links);
        }
        let Some(source) = source else { return deny() };
        if path == "/stream" && parts.method == Method::GET {
            let Ok(upgrade) = WebSocketUpgrade::from_request_parts(&mut parts, &()).await else {
                return deny();
            };
            return upgrade
                .max_frame_size(FRAME)
                .max_message_size(FRAME)
                .on_upgrade(move |ws| async move {
                    let _slot = slot;
                    self.stream(ws, ip, source, identity.id).await;
                });
        }
        if remote {
            reply.remote = Some(&source);
        }
        if parts.method == Method::OPTIONS && matches!(path, "/session" | "/skydive") {
            if header(&parts, "access-control-request-method") != Some("POST") {
                return deny();
            }
            let mut response = reply.send(204, Body::empty(), "application/json", &[]);
            response
                .headers_mut()
                .insert("access-control-allow-methods", "POST".parse().unwrap());
            response.headers_mut().insert(
                "access-control-allow-headers",
                "X-Wingsuit-Action".parse().unwrap(),
            );
            return response;
        }
        if parts.method != Method::POST {
            return deny();
        }
        if path == "/session" {
            let mut state = json!({"busy":self.busy(),"frameMs":10,"frameSizes":[5,10,20]});
            if self.platform.controls() {
                state["controls"] = json!(true);
            }
            if !remote {
                state["receivers"] = json!(identity.links)
            }
            return reply.json(200, state);
        }
        if path != "/skydive" {
            return reply.json(404, json!({}));
        }
        let action = header(&parts, "x-wingsuit-action").unwrap_or("");
        if !matches!(
            action,
            "open"
                | "start"
                | "status"
                | "close"
                | "start-voice"
                | "continue"
                | "resume"
                | "enable-voice"
                | "mute-voice"
        ) || parts.headers.contains_key("transfer-encoding")
            || (parts.headers.contains_key("content-length")
                && header(&parts, "content-length") != Some("0"))
        {
            return reply.json(400, json!({}));
        }
        match self.action(ip, &source, &identity.id, action).await {
            Ok(state) => reply.json(200, json!({"state":state})),
            Err(code) => reply.json(code, json!({})),
        }
    }

    fn allowed(&self, id: &str, combined: bool, generation: u64) -> bool {
        let guard = self.active.lock().unwrap();
        if combined && self.generation.load(std::sync::atomic::Ordering::Relaxed) != generation {
            return false;
        }
        match guard.as_ref() {
            None => !combined,
            Some(a) => a.id == id && (!combined || a.receiving),
        }
    }

    async fn action(
        &self,
        ip: IpAddr,
        source: &str,
        id: &str,
        action: &str,
    ) -> Result<String, u16> {
        let generation = self.generation.load(std::sync::atomic::Ordering::Relaxed);
        let combined = matches!(
            action,
            "start" | "start-voice" | "continue" | "resume" | "enable-voice"
        );
        let enhanced = matches!(
            action,
            "start-voice" | "continue" | "resume" | "enable-voice" | "mute-voice"
        );
        if !self.allowed(id, combined, generation) {
            return Err(409);
        }
        let mut next = self.control.try_lock().map_err(|_| 429u16)?;
        if Instant::now() < *next {
            return Err(429);
        }
        *next = Instant::now() + Duration::from_millis(if action == "open" { 2000 } else { 600 });
        let p = &self.platform;
        let controls = p.controls();
        if enhanced && !controls {
            return Err(503);
        }
        match action {
            "status" if controls => return p.control("status").await.map_err(|_| 503),
            "status" => return p.status().await.map_err(|_| 503),
            "continue" | "resume" | "enable-voice" | "mute-voice" => {
                let cmd = match action {
                    "enable-voice" => "voice",
                    "mute-voice" => "mute",
                    other => other,
                };
                return self.press(cmd, ip, source, id, generation).await;
            }
            "close" => return p.quit().await.map_err(|_| 503),
            _ => {}
        }
        let before = p.status().await.map_err(|_| 503u16)?;
        let cold = before == "closed";
        for attempt in 0..2 {
            if !self.trusted(ip, source).await.is_some_and(|i| i.id == id)
                || !self.allowed(id, combined, generation)
            {
                return Ok("cancelled".into());
            }
            p.open(combined).await.map_err(|_| 503u16)?;
            sleep(Duration::from_millis(if cold && attempt == 0 {
                3200
            } else {
                650
            }))
            .await;
            let state = p.status().await.map_err(|_| 503u16)?;
            if !controls || action == "start" {
                if cold && state == "background" && attempt == 0 {
                    continue;
                }
                return Ok(state);
            }
            // A cold process may launch in the background. Asking for the
            // launcher once before reopening also initializes its SwiftUI tree.
            let mut current = p.control("status").await.map_err(|_| 503u16)?;
            if cold && attempt == 0 && current == "unknown" && state == "background" {
                continue;
            }
            // Retry reads only. Never double-press or auto-accept a pause.
            for _ in 0..5 {
                if current != "unknown" {
                    break;
                }
                sleep(Duration::from_millis(420)).await;
                current = p.control("status").await.map_err(|_| 503u16)?;
            }
            if cold && attempt == 0 && current == "unknown" {
                continue;
            }
            if action == "start-voice" && current == "idle" {
                return self.press("voice", ip, source, id, generation).await;
            }
            return Ok(current);
        }
        unreachable!()
    }

    async fn press(
        &self,
        cmd: &str,
        ip: IpAddr,
        source: &str,
        id: &str,
        generation: u64,
    ) -> Result<String, u16> {
        if !self.trusted(ip, source).await.is_some_and(|i| i.id == id)
            || !self.allowed(id, cmd != "mute", generation)
        {
            return Ok("cancelled".into());
        }
        let p = &self.platform;
        let result = p.control(cmd).await.map_err(|_| 503u16)?;
        if !matches!(result.as_str(), "pressed" | "paused" | "unconfirmed") {
            return Ok(result);
        }
        // A successful AXPress only acknowledges delivery. Check the actual
        // button state, including a usage notice arriving after connection.
        let mut state = String::from("unknown");
        for _ in 0..5 {
            sleep(Duration::from_millis(400)).await;
            state = p.control("status").await.map_err(|_| 503u16)?;
            if !matches!(state.as_str(), "unknown" | "connecting") {
                break;
            }
        }
        Ok(state)
    }
}

fn header<'a>(parts: &'a Parts, key: &str) -> Option<&'a str> {
    let mut values = parts.headers.get_all(key).iter();
    let first = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(first)
}
struct Reply<'a> {
    host: &'a str,
    remote: Option<&'a str>,
}
impl Reply<'_> {
    fn json(&self, code: u16, value: Value) -> Response {
        self.send(code, Body::from(value.to_string()), "application/json", &[])
    }
    fn send(&self, code: u16, data: Body, mime: &str, links: &[String]) -> Response {
        let mut policy = format!("default-src 'self'; connect-src 'self' wss://{}", self.host);
        for h in links {
            policy.push_str(&format!(" https://{h} wss://{h}"))
        }
        policy.push_str(
            "; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        );
        let mut b = Response::builder()
            .status(code)
            .header("content-type", mime)
            .header("x-content-type-options", "nosniff")
            .header("cache-control", "no-store")
            .header("referrer-policy", "no-referrer")
            .header("x-frame-options", "DENY")
            .header(
                "permissions-policy",
                "microphone=(self), camera=(), geolocation=()",
            )
            .header("content-security-policy", policy);
        if let Some(src) = self.remote {
            b = b
                .header("access-control-allow-origin", src)
                .header("vary", "Origin")
        }
        b.body(data)
            .unwrap_or_else(|_| StatusCode::FORBIDDEN.into_response())
    }
}
fn asset(path: &str) -> Option<(&'static [u8], &'static str)> {
    macro_rules! files {
        ($($file:literal => $mime:literal),* $(,)?) => {
            match path {
                "/" => Some((include_bytes!("../web/index.html"), "text/html; charset=utf-8")),
                $(concat!("/", $file) => Some((include_bytes!(concat!("../web/", $file)), $mime)),)*
                _ => None,
            }
        }
    }
    files!(
        "style.css" => "text/css; charset=utf-8",
        "app.js" => "text/javascript; charset=utf-8",
        "fleet.js" => "text/javascript; charset=utf-8",
        "preferences.js" => "text/javascript; charset=utf-8",
        "worklet.js" => "text/javascript; charset=utf-8",
        "icon.svg" => "image/svg+xml",
        "apple-touch-icon.png" => "image/png",
        "icon-192.png" => "image/png",
        "icon-512.png" => "image/png",
        "manifest.webmanifest" => "application/manifest+json",
        "bricolage.woff2" => "font/woff2",
    )
}

// Read exactly one PROXY v2 frame. Bytes after it belong to the HTTP parser.
async fn proxy_ip(socket: &mut (impl AsyncReadExt + Unpin)) -> Result<IpAddr> {
    let mut h = [0; 16];
    socket.read_exact(&mut h).await?;
    ensure!(&h[..13] == b"\r\n\r\n\0\r\nQUIT\n\x21", "Expected proxy v2");
    let n = u16::from_be_bytes([h[14], h[15]]) as usize;
    ensure!(
        n <= 512 && matches!((h[13], n), (0x11, 12..) | (0x21, 36..)),
        "Invalid proxy record"
    );
    let mut b = [0u8; 512];
    socket.read_exact(&mut b[..n]).await?;
    Ok(if h[13] == 0x11 {
        Ipv4Addr::from(<[u8; 4]>::try_from(&b[..4])?).into()
    } else {
        IpAddr::from(Ipv6Addr::from(<[u8; 16]>::try_from(&b[..16])?)).to_canonical()
    })
}

struct Lease<'a>(&'a Relay);
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let mut guard = self.0.active.lock().unwrap();
        *guard = None;
        self.0
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
}

type End = (u16, &'static str);
const LOST: End = (4000, "Connection lost");
const REVOKED: End = (4003, "Device access ended");
const DRIVER: End = (4010, "Check BlackHole 2ch on the Mac.");

async fn send(ws: &mut WebSocket, text: &'static str) -> Result<(), End> {
    timeout(Duration::from_secs(2), ws.send(Message::Text(text.into())))
        .await
        .map_err(|_| LOST)?
        .map_err(|_| LOST)
}

impl Relay {
    async fn stream(&self, mut ws: WebSocket, ip: IpAddr, source: String, id: String) {
        let (code, reason) = self.session(&mut ws, ip, &source, &id).await.unwrap_err();
        let _ = timeout(
            Duration::from_secs(1),
            ws.send(Message::Close(Some(CloseFrame {
                code,
                reason: reason.into(),
            }))),
        )
        .await;
    }
    async fn session(
        &self,
        ws: &mut WebSocket,
        ip: IpAddr,
        source: &str,
        id: &str,
    ) -> Result<Infallible, End> {
        let start = timeout(Duration::from_secs(4), ws.recv())
            .await
            .map_err(|_| LOST)?;
        let Some(Ok(Message::Text(start))) = start else {
            return Err((4000, "Reload Wingsuit to update"));
        };
        let (mut muted, frame_ms, diagnostics) = match start.as_str() {
            "start" => (false, 20, false),
            "start-muted" => (true, 20, false),
            "start-5" => (false, 5, true),
            "muted-5" => (true, 5, true),
            "start-10" => (false, 10, true),
            "muted-10" => (true, 10, true),
            "start-20" => (false, 20, true),
            "muted-20" => (true, 20, true),
            _ => return Err((4000, "Reload Wingsuit to update")),
        };
        if !self.trusted(ip, source).await.is_some_and(|i| i.id == id) {
            return Err(REVOKED);
        }
        {
            let mut active = self.active.lock().unwrap();
            if active.is_some() {
                return Err((4009, "Another microphone is connected"));
            }
            *active = Some(Active {
                id: id.into(),
                receiving: false,
            });
        }
        let _lease = Lease(self);
        let mut sink = self.platform.audio(frame_ms).await.map_err(|_| DRIVER)?;
        send(ws, "ready").await?;
        // Keep processing audio while a snapshot refresh is in flight.
        let monitor = async {
            loop {
                sleep(Duration::from_secs(1)).await;
                if !self.trusted(ip, source).await.is_some_and(|i| i.id == id) {
                    return;
                }
            }
        };
        tokio::pin!(monitor);
        let mut check = interval(Duration::from_secs(1));
        let mut last = Instant::now();
        let mut budget = 80.0_f64;
        let mut last_audio: Option<Instant> = None;
        let mut last_probe: Option<Instant> = None;
        let mut jitter = 0.0_f64;
        let frame_bytes = frame_ms * 96;
        let quota = match frame_ms {
            5 => 230.0,
            10 => 120.0,
            _ => 65.0,
        };
        let mut receiving = false;
        loop {
            let message = tokio::select! {
                biased;
                _ = &mut monitor => return Err(REVOKED),
                _ = check.tick() => {
                    if last.elapsed() > Duration::from_secs(12) { return Err((4000, "Connection timed out")); }
                    if !sink.alive() { return Err(DRIVER); }
                    continue;
                }
                incoming = ws.recv() => incoming,
            };
            budget = (budget + last.elapsed().as_secs_f64() * quota).min(80.0) - 1.0;
            last = Instant::now();
            if budget < 0.0 {
                return Err((4000, "Too many messages"));
            }
            match message {
                Some(Ok(Message::Binary(b))) => {
                    if b.len() != frame_bytes {
                        return Err((4000, "Invalid audio frame"));
                    }
                    if muted {
                        continue;
                    }
                    if let Some(prev) = last_audio.replace(last) {
                        let gap = last.duration_since(prev).as_secs_f64() * 1000.0;
                        let delta = (gap - frame_ms as f64).abs();
                        jitter += (delta - jitter) / 16.0;
                    }
                    sink.write(Some(&b)).await.map_err(|_| DRIVER)?;
                    if !receiving {
                        receiving = true;
                        self.active.lock().unwrap().as_mut().unwrap().receiving = true;
                        send(ws, "receiving").await?;
                    }
                }
                Some(Ok(Message::Text(t))) => match t.as_str() {
                    "mute" => {
                        last_audio = None;
                        jitter = 0.;
                        muted = true;
                        receiving = false;
                        self.active.lock().unwrap().as_mut().unwrap().receiving = false;
                        self.generation
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        sink.write(None).await.map_err(|_| DRIVER)?;
                    }
                    "unmute" => muted = false,
                    "probe" if diagnostics => {
                        if last_probe
                            .is_some_and(|t: Instant| t.elapsed() < Duration::from_millis(300))
                        {
                            return Err((4000, "Too many probes"));
                        }
                        last_probe = Some(last);
                        let [queued, target, underruns, skipped] =
                            sink.stats().await.map_err(|_| DRIVER)?;
                        let report = json!({"queued":queued,"target":target,"underruns":underruns,
                            "skipped":skipped/48,"jitter":(jitter*10.).round()/10.});
                        timeout(
                            Duration::from_secs(2),
                            ws.send(Message::Text(report.to_string().into())),
                        )
                        .await
                        .map_err(|_| LOST)?
                        .map_err(|_| LOST)?;
                    }
                    "ping" => send(ws, "pong").await?,
                    "stop" => return Err((1000, "Stopped")),
                    _ => return Err((4000, "Unknown command")),
                },
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => (),
                _ => return Err(LOST),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn proxy_frames() {
        let mut b = b"\r\n\r\n\0\r\nQUIT\n\x21\x11\0\x0c".to_vec();
        b.extend([100, 88, 77, 66, 0, 0, 0, 0, 0, 0, 0, 0]);
        for end in 0..b.len() {
            assert!(proxy_ip(&mut &b[..end]).await.is_err())
        }
        assert_eq!(
            proxy_ip(&mut b.as_slice()).await.unwrap().to_string(),
            "100.88.77.66"
        );
        b[13] = 0x21;
        b[15] = 39;
        b.truncate(16);
        b.extend("fd7a:115c:a1e0::1".parse::<Ipv6Addr>().unwrap().octets());
        b.extend([0; 23]);
        b.extend(b"GET");
        let mut input = b.as_slice();
        assert_eq!(
            proxy_ip(&mut input).await.unwrap().to_string(),
            "fd7a:115c:a1e0::1"
        );
        assert_eq!(input, b"GET");
        for (i, v) in [(12, 0x20), (13, 0x12), (14, 0x03), (15, 0)] {
            let mut bad = b.clone();
            bad[i] = v;
            assert!(proxy_ip(&mut bad.as_slice()).await.is_err());
        }
    }
}
