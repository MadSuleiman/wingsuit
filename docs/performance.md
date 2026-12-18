# Measuring Wingsuit latency

The baseline is v1.1.0 (04b2992). The comparison keeps mono 48 kHz, signed 16-bit PCM and WebSockets. Version 1.2.0 changes 20 ms frames to 10 ms and starts with 30 ms of queued audio instead of 60 ms. Both versions send 768 kbit/s of PCM before protocol overhead. The smaller frames double the number of messages.

## What the dashboard measures

Open **Stream diagnostics** during a live session. Each destination has independent counters. The collapsed value is the slowest reported round trip when sending to several Macs.

| Reading | Meaning |
| --- | --- |
| Round trip | Time for a WebSocket probe and its reply, including processing and queueing. |
| Jitter | Smoothed variation in the time between arriving frames, in milliseconds. |
| Buffer | Queued audio at the last playback callback and the adaptive target, in milliseconds. The queue can dip below target during normal playback. |
| Gaps | Times the audio callback ran out of samples during playback. Initial buffering and intentional mute do not count. |
| Skipped | Milliseconds intentionally dropped by the browser or receiver to limit stale audio. This is separate from gaps. |

The sender refreshes these numbers about every two seconds. Counts restart with a new connection. Older Macs running the previous receiver software show round trip and sender skips only. Audio travels one way. Round trip divided by two is not a measurement of microphone latency.

<img src="diagnostics.png" width="290" alt="Mobile dashboard with simulated live stream diagnostics expanded">

## Benchmark design

Each trial follows 1,000 synthetic markers over 10 seconds from their source sample times to their scheduled output times. Markers change every 10 ms. We use 128-sample worklet blocks and a simulated 512-sample output callback at 48 kHz. The callback size matches the test Mac. No microphone, speaker, BlackHole playback, Tailscale connection or Skydive session is needed.

- **Local** adds no network delay.
- **Wi-Fi model** adds 17.5 ms one way, varying by ±3 ms. This uses half of a previously observed 35 ms phone RTT as an assumption.
- **Stalls** adds a 70 ms ordered delivery hold every 2.5 seconds to the Wi-Fi model. Later packets wait behind the hold.

A gap is a jump of over 1 ms in the delay of consecutive markers. Missing markers are reported separately. These test metrics differ from the native underrun count. A single long silence can be more disruptive than several short ones.

### Deterministic replay

Run `python3 test/replay.py` with Apple command line tools on a Mac. This feeds the actual C ring and renderer on a simulated timeline, including packet formation and worklet block rounding. Values below are averages across 16 evenly spaced callback phases. There is no operating system scheduling noise in the simulation.

| Profile | Median before → after | p95 before → after | Mean gaps before → after |
| --- | --- | --- | --- |
| Local | 67.0 → 37.7 ms | 67.0 → 37.7 ms | 0 → 0 |
| Wi-Fi model | 87.0 → 57.0 ms | 87.0 → 57.0 ms | 0 → 0 |
| Stalls | 115.8 → 109.4 ms | 118.1 → 111.2 ms | 2.19 → 1.00 |

No markers were missing in these replays.

### Timed loopback

Run the following from the project root on a Mac with the development dependencies in [CONTRIBUTING.md](../CONTRIBUTING.md). Keep other workloads low and run one build at a time.

```sh
cargo build --locked --example fixture
node test/latency.js 2
```

The Node harness executes the real worklet with synthetic samples and the sender routing code. It applies the delay after the sender queue check, then sends over local TLS and WebSockets through the Rust relay to a separate test process. That process uses the native render code and advances the virtual callback clock to each actual arrival. The test excludes process startup and waits 250 ms before sending. The fixture simulates device approval and replaces the production audio child with the test renderer. A new comparison should keep the marker clock and renderer identical across transports.

The table lists both runs per version, in milliseconds. Each trial ran separately on the same Apple silicon Mac using the same benchmark code. The baseline used the release sources with only the test fixture adapted to connect the renderer. [Raw baseline](perf-before.jsonl) · [Raw 1.2.0 data](perf-after.jsonl)

| Profile | Median before | Median after | p95 before | p95 after |
| --- | --- | --- | --- | --- |
| Local | 65.9 / 72.2 | 59.9 / 39.9 | 66.0 / 72.2 | 60.0 / 39.9 |
| Wi-Fi model | 93.0 / 92.6 | 60.7 / 62.1 | 93.1 / 92.7 | 60.7 / 62.1 |
| Stalls | 116.1 / 116.1 | 110.4 / 116.3 | 116.1 / 116.1 | 112.7 / 117.5 |

The Wi-Fi model averaged 92.8 → 61.4 ms across the two run medians, about 34% lower. No markers were missing in these 12 timed trials. Neither Wi-Fi run showed gaps for either version. The first optimized local run showed a 24 ms gap. With repeated stalls, the original had two gaps totaling 23 ms per trial. Version 1.2.0 had one gap totaling 38 ms and two totaling 43 ms. A smaller initial buffer exposes more of the first stall before adaptation. The timed stress results give no clear reliability win.

These are short synthetic tests. The real-time harness includes machine load and scheduling. It omits physical microphone capture, browser device processing, actual tailnet transport, hardware output and the downstream app. Initial exploratory runs with concurrent profiles were noisy. We ran the final test sequentially with a warm-up and applied the hold after the sender queue check so it represents network delay rather than blocking the sender.

Before switching to WebRTC, compare on repeated real Wi-Fi and cellular sessions. Prioritize total interrupted audio, skipped speech, p95 latency and CPU usage at the same audio quality. WebRTC and return audio remain future work.
