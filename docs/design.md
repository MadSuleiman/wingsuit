# Wingsuit architecture

## Single executable

Cargo compiles the Rust server and CLI and links the Core Audio and AppKit routines from `audio.c` and `skydive.m`. The HTTP server embeds each browser asset at build time. An installed copy has no dependency on the checkout or a JavaScript runtime on the Mac. The sender runs the web interface in its browser.

## One capture, independent destinations

```text
                      same browser tab
             physical input → gain → AudioWorklet
                                  │
           ┌──────────────────────┼──────────────────────┐
       secure WS              secure WS              secure WS
        Mac mini              MacBook Air            studio Mac
           │                      │                      │
     BlackHole 2ch          BlackHole 2ch           BlackHole 2ch
           │                      │                      │
        Skydive                Skydive              another app
```

The first Mac serves the dashboard and advertises explicitly linked receivers. The sender connects directly to each destination over Tailscale. The dashboard Mac never forwards traffic for another receiver. Each destination gets an independent WebSocket, a bounded queue, its own ready and first-frame acknowledgements, and a heartbeat. A busy or disconnected destination does not end working streams. When the last route is lost, the tab releases the input. Browser preferences persist per origin. The microphone and the list of live destinations never resume automatically after opening a fresh page.

Input selection acquires a new track before releasing the previous one. The same audio graph continues feeding existing routes. An AudioWorklet converts the mono samples to 48 kHz signed 16-bit little-endian PCM. Frames carry 1,920 bytes in Eco (20 ms), 960 in Balanced (10 ms), or 480 in Low latency (5 ms). All three send 0.768 Mbit/s per destination before protocol overhead. The browser chooses one profile when capture starts and uses it for all routes until Stop. The browser discards worklet messages more than 60 ms old and skips a route when it already has at least 40 ms of unsent PCM. Each receiver advertises supported durations in the session response. The browser groups smaller frames for older Macs and clears partial frames on mute. A receiver advertising only 10 ms gets 10 ms for Balanced and Low latency, or legacy 20 ms for Eco. Receivers without frame metadata get legacy 20 ms. The server also accepts legacy senders. Browser audio output stays silent.

The Rust server starts a child instance of the same executable in audio mode and writes frames to its standard input. The audio worker targets only the two-channel BlackHole UID and duplicates mono into stereo at the current device rate. A single-producer ring holds up to 160 ms. Playback starts with 60 ms queued in Eco, 30 ms in Balanced and 20 ms in Low latency. An underrun raises the target in 20 ms steps up to 80 ms. An interruption lasting at least 25 ms raises it to 90 ms. Refills start with at most 50 ms (60 ms in Eco) to limit extra silence. The resampler can slow consumption by 1% to build protection or speed it up by 0.5% to shed excess. After 10 uninterrupted seconds the target falls 10 ms, repeating down to the starting target. A backlog over 130 ms triggers a whole-frame trim toward the target. Its real-time callback avoids I/O and allocation. Mute instructs the receiver to discard queued packets. The browser disables the track and worklet while muted. On stop or loss of the route, the audio worker exits. Audio is never written to a recording. Separate Mac clocks and network paths mean output is not sample-synchronized.

## Diagnostics

A live sender probes each receiver every two seconds. For all three negotiated profiles the Rust server requests a 16-byte snapshot from the audio worker’s input thread. The audio callback updates lock-free counters and never writes to a pipe. The server estimates interarrival jitter by smoothing the absolute difference between the actual frame interval and its expected duration with weight 1/16. The client measures elapsed round trip with a monotonic clock. Older connections use plain ping/pong.

See [the benchmark and its limits](performance.md) before comparing results with a different transport.

## Admission and linking

1. Tailscale Serve terminates HTTPS on TCP 9443 and forwards to an ephemeral IPv4 loopback port with PROXY v2. Before advertising readiness, Wingsuit verifies the foreground route, hostname, protocol version and local target. It refuses port conflicts. Stopping the child removes that session without a global reset.
2. The receiver requires a PROXY v2 TCP address and resolves it to a unique unexpired node ID in the current network map. Browser forwarding headers are ignored. The local sender list is checked before pages, controls and streams. The server rechecks live senders at one-second intervals. Network lookups share a five-second cache and a six-second command timeout. During a stream, revalidation runs concurrently with frame delivery. A changed receiver identity or missing lookup fails closed.
3. Separate Mac links bind stable node IDs to current same-tailnet Mac DNS names. The dashboard’s content security policy lists those exact HTTPS and WSS endpoints. Cross-origin API reads and controls require an explicitly linked origin. A remote dashboard cannot request the receiver's roster. Browser origins do not establish the identity of a sender. Every target independently checks the sender against its own allowlist.
4. The receiver admits one sender at a time. A stream begins with an explicit live or muted command. Incoming PCM is ignored until unmuted. The first accepted frame generates a receiving acknowledgement. A new connection cannot displace an existing one.
5. All access changes are made through the local CLI.

## Skydive

The standard receiver supports open, open with an active microphone, status and quit. Each action requires an empty POST to a fixed route, an exact trusted origin, and an explicit action header. The receiver serializes requests and enforces a cooldown. During a stream, only the current sender device can use the controls. The combined action checks that audio has arrived and is still unmuted before requesting launch.

Wingsuit asks Launch Services for the registered Skydive bundle. If a cold launch starts a background process it can request a second open. A mic stop or mute cancels any pending launch retry. The native command accepts only status and normal application termination for Skydive. ChatGPT may restore an idle companion process after a quit.

On supported versions of macOS, the status command queries Core Audio for the Skydive process ID and checks its input device metadata for the BlackHole 2ch UID. It reads no audio samples, screen pixels, or UI elements. If input metadata is unavailable, it reports only whether the process is running. An active device cannot establish whether Skydive is muted or transcribing speech. With the optional helper installed, status instead reads the launcher controls. A matching helper adds start-voice, enable-voice, mute-voice, continue and resume actions. Voice activation and continuation require the active, unmuted sender. A normal launch never dismisses a usage pause automatically.

Launch Services starts the helper with a fixed argument and a private temporary output file. It checks the target-specific macOS grant, refuses an all-app grant, verifies Skydive’s bundle and signing team, and inspects only the launcher. It matches a Continue button alongside a usage notice. Resume presses the mic button at that notice. The helper accepts no arbitrary keys, UI selectors or scripts. The browser refreshes active Skydive status during live sessions. Changed or translated UI may need manual interaction.

## Installed files

- `~/.local/bin/wingsuit` points to the installed executable.
- `~/Library/Application Support/Wingsuit/` holds the executable, private sender and link files, locks, status and logs.
- `~/Library/LaunchAgents/local.wingsuit.receiver.plist` is used when login startup is enabled. Manual startup uses a private plist inside the application directory.

See the [security policy](../SECURITY.md) for trust assumptions and the [setup guide](setup.md) for cleanup.
