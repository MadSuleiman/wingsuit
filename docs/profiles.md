# Performance profiles

Balanced preserves the original 10 ms capture and 30 ms starting buffer. Eco halves the message rate and draws the level meter less often. Low latency doubles the message rate and starts playback with 20 ms buffered. Each destination adapts independently if delivery stalls.

## Resource use on both ends

Medians from three runs per profile with one destination on an Apple M4 Mac mini, macOS 27.3 and Chrome 159. Each CPU percentage is a fraction of one core. RSS is resident memory in MiB.

| Profile | Sender CPU | Receiver CPU | Chrome RSS | Receiver RSS | Messages/s | Traffic (kbit/s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Eco | 7.32% | 0.50% | 622.8 | 19.5 | 50 | 768.2 |
| Balanced | 13.91% | 0.99% | 593.6 | 18.6 | 100 | 772.5 |
| Low latency | 16.03% | 1.12% | 627.8 | 19.7 | 200 | 778.3 |

Eco reduced median CPU by 47% on the sender and 49% on the receiver relative to Balanced. Low latency increased it by 15% and 13%. Receiver differences were under half a percentage point of one core. The samples are short and the CPU ranges for Balanced and Low latency overlap on Chrome. Memory varied between runs. The page's JavaScript heap after garbage collection stayed near 2.6 MiB across profiles.

- A fresh headless Chrome process used a phone-sized viewport, a synthetic silent source and the real dashboard, AudioWorklet and WebSocket. The receiver used an optimized Rust test server with simulated device authorization and the production Core Audio worker writing silence to BlackHole. Both ran on the same Mac. No physical microphone or Skydive session was used.
- The test rotates profile order across three rounds. Each stream warms up for 2.5 seconds before an eight-second sample. CPU covers each process tree. RSS sums processes and can count shared pages more than once. Chrome's total includes browser overhead. The TLS proxy, Tailscale, system audio services and microphone processing are outside the CPU measurements.
- Traffic counts both directions at the test TLS socket before encryption. Sampling boundaries introduce small timing errors. Every profile sends 768 kbit/s of PCM before framing, encryption and network overhead. Additional Macs each receive a separate stream.
- Some live runs showed an underrun in the diagnostics snapshot. The snapshots include startup and refresh every two seconds. Use the controlled playback trials below for comparisons. These measurements cannot predict battery life or CPU on iOS or Windows.

[Raw resource samples](profile-resources.jsonl)

## Latency and playback gaps

The controlled replay averages the median delay of 1,000 markers across 16 different playback callback offsets per condition. Times measure source sample to scheduled output. They exclude physical capture and downstream apps. The [network models](performance.md#benchmark-design) add either zero delay, 17.5 ± 3 ms of simulated Wi-Fi delay, or that delay plus periodic 70 ms stalls.

| Profile | Local | Wi-Fi model | Stalls | Mean gaps per 10 s with stalls |
| --- | ---: | ---: | ---: | ---: |
| Eco | 67.0 ms | 87.0 ms | 117.1 ms | 1.56 |
| Balanced | 37.7 ms | 57.0 ms | 109.4 ms | 1.00 |
| Low latency | 27.0 ms | 45.7 ms | 105.9 ms | 1.00 |

All 144 replays retained every marker. Only the stall model produced gaps. Low latency saved 11.3 ms over Balanced in the Wi-Fi model and 3.5 ms under stalls. Eco added 30 ms in the Wi-Fi model. A larger buffer did not eliminate interruptions.

## Timed trials

The [timed harness](performance.md) ran in both orders, Eco first and Low latency first. It executes the sender code with synthetic samples in Node, sends frames over a local TLS WebSocket through the Rust relay and schedules playback using the native renderer with a simulated output clock. Each cell shows the first and second 10-second trial. Machine scheduling affects these measurements.

| Profile | Local median (ms) | Wi-Fi median (ms) | Stalls median (ms) | Silence during stalls (ms) |
| --- | ---: | ---: | ---: | ---: |
| Eco | 69.1 / 64.4 | 92.7 / 91.9 | 115.3 / 115.3 | 21 / 21 |
| Balanced | 35.4 / 38.7 | 61.1 / 60.9 | 111.8 / 109.3 | 49 / 38 |
| Low latency | 30.8 / 32.6 | 50.1 / 50.5 | 106.9 / 106.4 | 44 / 44 |

No markers were lost in the 18 timed trials. The first local Low latency run had a 33 ms gap during a period of other development activity. The repeat after compilation had none. No Wi-Fi trial had gaps. Under stalls, Eco had two gaps totaling 21 ms each trial, while the other profiles each had one longer gap. Fewer gaps alone do not guarantee less interrupted speech.

[Raw timed trials](profile-timing.jsonl)

## Reproduce on macOS

Use the project's Rust and Node development prerequisites. The resource test also requires Google Chrome, an idle BlackHole 2ch device and permission to read process statistics. It opens the audio worker only with the explicit silence flag. Run the tests sequentially without builds running.

```sh
npm ci --prefix test
cargo build --locked --example fixture
cargo build --locked --release --bin wingsuit --example fixture
python3 test/replay.py
for ms in 20 10 5 5 10 20; do node test/latency.js 1 "$ms"; done
node test/resources.js --silence
```
