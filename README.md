<p align="center"><img src="web/icon-192.png" alt="Wingsuit winged W" width="92"></p>
<h1 align="center">Wingsuit</h1>
<p align="center"><strong>One microphone for your Macs.</strong><br>Use your phone or laptop mic for dictation, calls, or recording on one or more remote Macs.</p>
<p align="center"><a href="https://github.com/MadSuleiman/wingsuit/releases/latest"><strong>Download for Mac</strong></a> · <a href="docs/setup.md">Installation guide</a> · <a href="docs/design.md">How it works</a> · <a href="SECURITY.md">Security</a> · <a href="CONTRIBUTING.md">Contribute</a> · <a href="LICENSE">GPL v3</a></p>

Wingsuit is a self-hosted web app by [Ahmad Suleiman](https://github.com/MadSuleiman). It streams your browser’s microphone to one or more Macs over Tailscale. Choose **Mic only** for general microphone pass-through without installing ChatGPT.

Wingsuit also works as a **ChatGPT Skydive companion**. From your iPhone, Windows laptop, or another Mac, you can open Skydive, check its audio input, and quit it. On macOS 27.3 or later, [optional Skydive-only controls](#resume-skydive-from-your-phone) let you start Voice, mute Skydive and respond to usage pauses on each Mac.

![A Wingsuit dashboard sending microphone audio to three Mac receivers](docs/parallel.png)

- **Mic only** sends audio to BlackHole 2ch, a virtual microphone on each Mac. Select it in your dictation, meeting, or recording app. Some remote desktop apps can capture BlackHole playback. If you hear your own voice through Parsec, mute the Parsec stream to check the return path.
- **Only** moves the stream to one Mac. Select individual receivers or **Select all** for simultaneous delivery. Change the physical microphone without stopping the receivers.
- **Start mic + open Skydive** starts one browser microphone stream. Wingsuit opens Skydive on each selected Mac as it receives audio.
- **Open only**, **Check status** and **Quit** act on the selected Macs. Mic mute and stop remain independent.
- Audio is streamed in memory. No Wingsuit account, cloud audio service or public-facing server is required. The receiving apps have their own data practices.

## Get started

[Download Wingsuit for Apple silicon and Intel Macs](https://github.com/MadSuleiman/wingsuit/releases/latest). The universal executable includes the Rust receiver, native audio support, web UI and PWA. No Node.js, npm, Rust or Xcode installation is needed.

1. Connect your devices to [Tailscale](https://tailscale.com/) with MagicDNS and HTTPS. On each receiving Mac, install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) and select it under **Sound → Input**. Keep your normal audio output.
2. Unzip the Mac download and open **wingsuit** to start guided setup in Terminal. Alternatively, run `./wingsuit setup` from the extracted folder. The build is ad hoc signed and unnotarized. Check the [installation guide](docs/setup.md) for verification and macOS warnings.
3. Approve your phone or laptop by Tailscale name, choose whether to start at login, and open the printed HTTPS address on that device. You can delete the download after installation.

The installed command is `~/.local/bin/wingsuit`. Run `~/.local/bin/wingsuit status` to show the address again. If `~/.local/bin` is on your PATH, use `wingsuit` as shown below.

For microphone pass-through, tap **Mic only**, allow browser microphone access, and start dictation, a call, or a recording in your app on the Mac. Tap **Stop mic** when you finish.

To speak to Skydive, choose **Start mic + open Skydive**. If it opens in typing mode, click its microphone icon or press **⌘D** while Skydive is active on the Mac. You can do this through your remote desktop. The standard installation works without app control permission. The optional helper needs permission for Skydive alone.

**Upgrading from an earlier release?** Stop streaming and run `./wingsuit install` from the new download on each Mac. Your approvals, linked Macs and startup setting carry over. **If you use Wingsuit Controls, [replace the optional helper](docs/setup.md#updates) when upgrading from 1.3.0 or earlier.** Reload the dashboard or reopen the Home Screen app afterward.

## Performance profiles

Choose **Settings → Performance** on the device sending the microphone. Wingsuit remembers the choice in that browser for this dashboard. Changes take effect the next time you start the mic, including when you start it with Skydive.

| Profile | Frame | Initial buffer | When to use it |
| --- | ---: | ---: | --- |
| Eco | 20 ms | 60 ms | Longer sessions where reducing CPU matters more than delay |
| **Balanced (default)** | **10 ms** | **30 ms** | Dictation and everyday Skydive sessions |
| Low latency | 5 ms | 20 ms | Fast responses on a stable connection |

All three use the same audio quality and send 768 kbit/s of raw audio per Mac. Eco sends fewer messages and redraws the meter less often. If you hear gaps in Low latency, try Balanced. **Stream diagnostics** shows the actual frame size for each Mac, including any fallback for an older receiver.

### Profile benchmarks

Compared with Balanced, **Eco used 47% less sender CPU** and added 31 ms of delay in the Wi-Fi simulation. **Low latency saved 11 ms** and used 15% more sender CPU. All three profiles used less than 1.2% of one CPU core on the receiving Mac at the median.

| Profile | Browser CPU | Mac receiver CPU | Simulated Wi-Fi delay |
| --- | ---: | ---: | ---: |
| Eco | 7.32% | 0.50% | 92.3 ms |
| **Balanced** | **13.91%** | **0.99%** | **61.0 ms** |
| Low latency | 16.03% | 1.12% | 50.3 ms |

CPU figures are medians of three runs, expressed as a percentage of one core. Chrome sent synthetic silence to one BlackHole receiver on the same M4 Mac mini. Actual iPhone battery use and Windows CPU use remain unmeasured.

Delay is the average of two timed trial medians from synthetic input to scheduled playback through the Rust receiver. These tests simulated Wi-Fi over a local connection and excluded physical microphone capture and the receiving app. With repeated 70 ms stalls, Eco had two short gaps totaling 21 ms per run. Balanced and Low latency each had one longer gap lasting 38–49 ms.

[Full results, memory, bandwidth and reproduction steps](docs/profiles.md) · [Raw CPU and memory samples](docs/profile-resources.jsonl) · [Raw timing results](docs/profile-timing.jsonl)

## Stream diagnostics

Start the mic and expand **Stream diagnostics** under the Skydive controls. Readings refresh about every two seconds. When you stream to several Macs, the collapsed panel shows the slowest round trip. Expand it to compare destinations.

<img align="right" width="222" src="docs/diagnostics.png" alt="Wingsuit on a phone with the stream diagnostics panel expanded using test data">

- **Round trip (RTT)** measures how long a probe takes to reach the receiver and come back, including processing and queueing. It does not measure the time from your mic to a Mac app.
- **Jitter** shows how much the spacing between arriving audio frames varies.
- **Buffer** shows queued audio and the current target. A reading of `18 / 30 ms` means 18 ms is queued against a 30 ms target. It’s normal for the queue to dip below the target during playback.
- **Gaps** counts how often the Mac ran out of audio during playback.
- **Skipped** totals the milliseconds of audio Wingsuit discarded to keep a backlog from delaying your voice.

If speech cuts out, watch **Gaps** and **Skipped** while you speak. If only one Mac’s counters climb, check its connection first. Counters reset when you reconnect. Connections using the legacy 20 ms protocol show only round trip and audio skipped by the sender.

<br clear="right">

## Previous latency improvements in 1.2.0

Balanced keeps the **10 ms frames** and **30 ms initial buffer** introduced in Wingsuit 1.2.0. Version 1.1.0 used 20 ms frames and a fixed 60 ms starting buffer. Each Mac can now raise its target to 90 ms after interruptions and lower it again as delivery stabilizes.

| Test profile | 1.1.0 median | 1.2.0 median | Reduction |
| --- | ---: | ---: | ---: |
| No added network delay | 67.0 ms | 37.7 ms | 44% |
| Simulated Wi-Fi | 87.0 ms | 57.0 ms | 34% |
| Wi-Fi with repeated 70 ms stalls | 115.8 ms | 109.4 ms | 6% |

The table averages the median delay from synthetic input to scheduled playback across 16 simulated audio callback timings. A separate test through the Rust receiver over local TLS and WebSockets also measured **34% lower delay** under simulated Wi-Fi, from 92.8 to 61.4 ms. Neither test includes a physical microphone or the receiving app.

**The trade-off is most visible during stalls.** Across two timed stress runs, gaps fell from four to three, but total silence rose from 46 to 81 ms. A smaller starting buffer leaves less protection against the first interruption.

[Benchmark methods and full results](docs/performance.md) · [1.1.0 raw measurements](docs/perf-before.jsonl) · [1.2.0 raw measurements](docs/perf-after.jsonl)

## Resume Skydive from your phone

<img align="right" src="docs/usage-pause.png" width="225" alt="Wingsuit showing a weekly usage pause with Continue and Resume with mic">

**Your mic can be live while Skydive has stopped listening.** You can still see the waveform move on your phone, but Skydive pauses the task and waits for someone to press **Continue** on the Mac. If the Mac is in another room, you might keep talking without seeing the prompt.

[OpenAI’s Skydive guide](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) describes a check when Skydive first sees that at least half of your five-hour or weekly allowance is used. Each allowance can trigger its own prompt. After you confirm, that allowance should stay acknowledged until it resets.

In testing, **the same weekly prompt returned after we resumed and reopened Skydive**, before the weekly reset. Wingsuit gives you a way to recover when that happens. You can see which Mac paused and resume from your phone without opening a remote desktop.

### Use the controls

- **Start mic + Skydive Voice** starts streaming and requests Voice on Macs with the helper enabled. A muted start only opens Skydive.
- **Check status** refreshes the panel. During a live stream, Wingsuit also checks for pauses after you open Skydive or check its status.
- **Continue** presses Skydive’s Continue button. **Resume with mic** asks Skydive to resume listening. If you see a pause before streaming, tap **Mic only** first, then unmute if needed.
- **Mute Skydive** and **Enable Voice** change listening on that Mac. **Stop mic** ends the browser stream. Use **Quit** to close Skydive.

### How Wingsuit recognizes a pause

Skydive changed its prompt from reporting usage to showing how much of the allowance remains. Earlier versions of Wingsuit could miss the new wording and hide both buttons. Starting in 1.3.1, Wingsuit checks for a single enabled **Continue** button in the Skydive launcher and looks for signs of a usage pause in the nearby labels. The words can appear in a different order or across multiple labels.

- **50% of weekly limit left** means half the weekly allowance remains. **86% weekly usage** means 86% has been used.
- **Skydive paused** appears with both controls when the helper recognizes a usage pause but cannot reliably determine the amount or period.
- If the helper cannot identify a usage pause, it leaves the buttons hidden. Tap **Check status** or check the prompt on the Mac.

**You decide when to continue.** Wingsuit never automatically accepts a usage prompt. Both resume buttons require a live, unmuted stream and act on the named Mac only. Either can restart listening, resume a task and use credits.

<br clear="right">

### Allow Wingsuit to control only Skydive

This optional helper requires macOS 27.3 or later and an English Skydive interface. Mic pass-through and the standard open, status and quit controls work without it. Repeat these steps on each Mac where you want Voice and pause controls.

1. Open Skydive once and complete its own setup. In Terminal on the receiving Mac, run `~/.local/bin/wingsuit controls install`.
2. Open **System Settings → Privacy & Security → System & App Protection Override**. Click **+**, press **⌘⇧G** in the file picker and paste `~/Library/Application Support/Wingsuit/Wingsuit Controls.app`. Press Return and add the helper.
3. Select **Choose Apps**. In the **Wingsuit Controls** sheet, click **+** and select **Skydive**. If the folder is hidden, press **⌘⇧G** and enter `~/.codex/skydive/Skydive.app`. If you use the copy bundled with ChatGPT, enter `/Applications/ChatGPT.app/Contents/Resources/Skydive.app`.
4. Choose **Always** or **At Any Time** for Skydive. Check that **Skydive is the only app** in the helper’s list, then click **Done**. Leave full Mac access off. The helper refuses an all-app grant. [Apple’s permission guide](https://support.apple.com/en-us/149699) explains these choices.
5. Run `~/.local/bin/wingsuit controls status` and look for `scoped`. This verifies Skydive access and rules out full Mac control. Check the list in Settings for any other individual grants. Reload Wingsuit on your phone or reopen the Home Screen app.

To remove the helper, run `~/.local/bin/wingsuit controls remove` and remove the **Wingsuit Controls** entry in System Settings. If Skydive’s interface changes and Wingsuit can’t identify the controls, use Skydive directly.

## Add another Mac

Suppose your first Mac is `studio-mini` and your second is `macbook-air`. Install and approve the sender on both. Then link the dashboards in both directions.

| Run on | Command |
| --- | --- |
| studio-mini | `wingsuit link macbook-air` |
| macbook-air | `wingsuit link studio-mini` |

Reload the dashboard. On a phone tap **Change** to see your Macs. Every receiver checks the sender independently. Each page starts with just its own Mac selected. **Selecting another Mac during a stream sends audio there immediately.**

[Follow the complete setup and troubleshooting guide →](docs/setup.md)

<p align="center">
  <img src="docs/ready.png" alt="iPhone dashboard in light mode" width="30%">
  <img src="docs/live.png" alt="Live microphone in dark mode" width="30%">
  <img src="docs/settings.png" alt="Performance profiles, audio processing and session controls" width="30%">
</p>

## Limits and privacy

- One active sender per receiver. Multiple receivers run independent buffers and may have slightly different latency. Sending the same spoken instruction to multiple Skydive sessions can cause multiple actions and consume usage on each Mac.
- Keep the sender page open on iPhone. Switching apps or locking the screen can interrupt capture. An installed web app can prompt for microphone permission again after relaunch.
- Linking grants trust to an exact dashboard origin on another Mac. Approve only devices and Macs you control. For a shared tailnet, also restrict TCP 9443 in your Tailscale network policy.
- Without the helper, **Check status** reports the Skydive process and any detected BlackHole input. With the helper, it reads the listening or pause state from the launcher.
- Tested with independent local HTTPS receivers, synthetic audio in Chrome and WebKit, and a Mac running BlackHole. The three-Mac screenshot uses simulated receivers. Test on your own network before relying on a live session.

## Project

Created and maintained by **[Ahmad Suleiman](https://github.com/MadSuleiman)**. Wingsuit is independent of OpenAI, Tailscale and Existential Audio.

Wingsuit code and original artwork are licensed under [GNU GPL version 3 only](LICENSE). The bundled [Bricolage Grotesque typeface](web/OFL-BricolageGrotesque.txt) has its own SIL Open Font License. See [credits](CREDITS.md) and [development instructions](CONTRIBUTING.md).
