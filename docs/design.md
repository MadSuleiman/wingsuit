# Wingsuit architecture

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

Input selection acquires a new track before releasing the previous one. The same audio graph continues feeding existing routes. An AudioWorklet converts the mono samples to 48 kHz signed 16-bit little-endian PCM. Each 20 ms frame carries 1,920 bytes, about 0.77 Mbit/s per destination before protocol overhead. The browser skips old frames and skips individual congested sockets. Browser audio output stays silent.

The Node server forwards frames over stdin to a native Core Audio helper. The helper targets only the two-channel BlackHole UID and duplicates mono into stereo at the current device rate. A single-producer ring holds up to 160 ms with a 60 ms initial target. Its real-time callback avoids I/O and allocation. Mute instructs the receiver to discard queued packets. The browser disables the track and worklet while muted. On stop or loss of the route, the helper exits. Audio is never written to a recording. Separate Mac clocks and network paths mean output is not sample-synchronized.

## Admission and linking

1. Tailscale Serve terminates HTTPS on TCP 9443 and forwards to an ephemeral IPv4 loopback port with PROXY v2. Before advertising readiness, Wingsuit verifies the foreground route, hostname, protocol version and local target. It refuses port conflicts. Stopping the child removes that session without a global reset.
2. The receiver requires a PROXY v2 TCP address and resolves it to a unique unexpired node ID in the current network map. Browser forwarding headers are ignored. The local sender list is checked before pages, controls and streams. The server rechecks live senders at one-second intervals. The shared network snapshot has a five-second refresh interval and a twelve-second maximum age. A changed receiver identity or missing lookup fails closed.
3. Separate Mac links bind stable node IDs to current same-tailnet Mac DNS names. The dashboard’s content security policy lists those exact HTTPS and WSS endpoints. Cross-origin API reads and controls require an explicitly linked origin. A remote dashboard cannot request the receiver's roster. Browser origins do not establish the identity of a sender. Every target independently checks the sender against its own allowlist.
4. The receiver admits one sender at a time. A stream begins with an explicit live or muted command. Incoming PCM is ignored until unmuted. The first accepted frame generates a receiving acknowledgement. A new connection cannot displace an existing one.
5. All access changes are made through the local CLI. Upgrade from MicRelay retains explicit approvals, discards former pairing hashes and migrates audio preferences the next time a browser loads.

## Skydive

The local controller accepts only named actions with a fixed POST route, an exact trusted origin, an empty request body and an explicit action header. It serializes requests and enforces a cooldown. During a stream, the current sender device owns the controls. The combined action additionally requires confirmed unmuted audio and rechecks stream validity before pressing the voice button.

Wingsuit asks Launch Services for the registered Skydive bundle. If a cold launch starts a background process it can request a second open. The separately built Wingsuit Controls app uses Accessibility to inspect buttons in the Skydive launcher. It recognizes explicit English controls to speak, mute or unmute. Voice on and off each request a specific state. The helper checks before pressing and leaves unknown controls alone. A mute cancels a pending voice start even if the sender immediately unmutes. Quit requests normal application termination. ChatGPT may restore an idle companion process later.

The local permission prompt is accessible from the CLI only. The HTTP interface accepts no arbitrary command line, AppleScript, key sequence, PID or prompt. The helper sends back a short state string through a temporary user-only file. Skydive’s own UI reflects a requested listening state. Speech recognition and actions inside ChatGPT are outside Wingsuit’s control.

## Installed files

- `~/.local/bin/wingsuit` points to the installed launcher.
- `~/Library/Application Support/Wingsuit/` holds the app, helper, user-only sender and link files, status and logs.
- `~/Library/LaunchAgents/local.wingsuit.receiver.plist` is used when login startup is enabled. Manual startup uses a private plist inside the application directory.

See the [security policy](../SECURITY.md) for trust assumptions and the [setup guide](setup.md) for cleanup.
