# Design and security notes

## Connection path

1. The sender opens the Mac's Tailscale DNS name over HTTPS on port 9443. A foreground Tailscale Serve process terminates TLS and forwards TCP to a randomly assigned IPv4 loopback port.
2. Before announcing readiness, the service verifies the foreground route, port, TLS hostname, PROXY version and local target. It refuses existing routes on the dedicated port. Ending this Serve process removes its session. No global Serve reset is used.
3. The application requires a binary PROXY v2 TCP header. It looks up the source address in the local Tailscale network map, checks the stable peer ID against the private allowlist, and repeats authorization for HTTP and WebSocket requests. HTTP forwarding headers are ignored. Ambiguous or expired identities fail closed.
4. Only the Mac CLI can add devices or generate codes. A code is scoped to one stable ID. It has eight random digits, a five-minute lifetime and five attempts. An accepted code is replaced with a random 256-bit browser credential. Access files store SHA-256 digests. The browser stores the credential in origin-scoped local storage and submits it in an authorization header or the first secure WebSocket message. No secrets appear in URLs.
5. A valid stream occupies the only sender slot. The server rechecks the local approval and credential every second. The network map refreshes on demand and during streams, with a five-second cache and a twelve-second maximum age. Lookup failure, hostname change, revocation or an expired connection ends the stream.

## Trust boundaries

Trust the Mac, its local users and processes, Tailscale, and the approved browser profile. A loopback service cannot independently authenticate the author of a PROXY header. Local processes can impersonate a peer at that layer. An authorized browser credential is still required to stream. Protect remote desktop access and use a dedicated Mac account on shared hosts.

The application allowlist controls the page and stream. Traffic can still reach Tailscale's listener if network policy permits. To narrow the network boundary, test that an intended device can reach this Mac on TCP 9443 and that an unrelated device cannot. Keep remote desktop access intact. Do not replace a shared tailnet policy with a standalone example.

The page contains no third-party scripts. HTTP responses disable caching, reject embedding, and restrict connections to this origin. Treat browser extensions and access to a paired profile as sensitive. A device can be revoked from the Mac even when the browser is lost. Local access files are private to the user. Browser credentials persist until local removal, replacement, revocation or uninstall.

## Audio

The browser requests audio on Start, processes one channel in an AudioWorklet, and converts it to 48 kHz signed 16-bit little-endian PCM. Each 20 ms WebSocket frame is 1,920 bytes. The client rejects stale worklet messages and limits the WebSocket queue. Browser audio output stays silent.

The Node server passes frames to a small Core Audio process over stdin. The receiver targets only the BlackHole 2ch UID. It duplicates mono into stereo and adapts to the current device rate. A single-producer ring buffers up to 160 ms with a 60 ms initial target. Its real-time callback does no I/O or allocation. Mute discards buffered audio. The receiver exits on loss of the route, and a new session starts with a fresh buffer. MicRelay does not write PCM to disk.

The page requires an explicit restart after interruption. An iPhone that leaves the foreground ends the session when Safari delivers the visibility event. If a tab disappears without notice, the server releases the source after its timeout. Browser and network buffers affect end-to-end latency.

## Installed files

- `~/.local/bin/micrelay` links to the installed launcher.
- `~/Library/Application Support/MicRelay/` holds the app, its private access file, service state and logs. The installer stages a production-only copy and compiles the receiver locally.
- `~/Library/LaunchAgents/local.micrelay.receiver.plist` exists only when login startup is enabled. Manual startup uses a private plist in the application directory.

The app never needs administrator privileges. BlackHole is installed and removed separately because it affects the entire system.
