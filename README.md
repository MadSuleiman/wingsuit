<p align="center"><img src="web/icon-192.png" alt="Wingsuit winged W" width="92"></p>
<h1 align="center">Wingsuit</h1>
<p align="center"><strong>One microphone for your Macs.</strong><br>Use your phone or laptop mic for dictation, calls, or recording on one or more remote Macs.</p>
<p align="center"><a href="docs/setup.md">Installation guide</a> · <a href="docs/design.md">How it works</a> · <a href="SECURITY.md">Security</a> · <a href="CONTRIBUTING.md">Contribute</a> · <a href="LICENSE">GPL v3</a></p>

Wingsuit is a self-hosted web app by [Ahmad Suleiman](https://github.com/MadSuleiman). It streams your browser’s microphone to one or more Macs over Tailscale. Choose **Mic only** for general microphone pass-through without installing ChatGPT.

Wingsuit also works as a **ChatGPT Skydive companion**. From your iPhone, Windows laptop, or another Mac, you can open Skydive, check its audio input, and quit it. You control Voice mode in Skydive itself.

![A Wingsuit dashboard sending microphone audio to three Mac receivers](docs/parallel.png)

- **Mic only** sends audio to BlackHole 2ch, a virtual microphone on each Mac. Select it in your dictation, meeting, or recording app. Your remote desktop connection, including Parsec, stays separate.
- **Only** moves the stream to one Mac. Select individual receivers or **Select all** for simultaneous delivery. Change the physical microphone without stopping the receivers.
- **Start mic + open Skydive** starts one browser microphone stream. Wingsuit opens Skydive on each selected Mac as it receives audio.
- **Open only**, **Check status** and **Quit** act on the selected Macs. Mic mute and stop remain independent.
- Audio is streamed in memory. No Wingsuit account, cloud audio service or public-facing server is required. The receiving apps have their own data practices.

## Get started

Install a receiver on **each Mac**. You'll need Node.js 22 or later with npm, Xcode command line tools, [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole), and [Tailscale](https://tailscale.com/) with MagicDNS and HTTPS. For Skydive, also complete [ChatGPT's setup](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) on each compatible Mac.

```sh
git clone https://github.com/MadSuleiman/wingsuit.git
cd wingsuit
./install.sh
wingsuit devices
wingsuit allow travel-laptop
wingsuit start
wingsuit status
```

Replace `travel-laptop` with your sending device’s Tailscale name or stable ID. Open the printed URL on the approved sender. On the Mac select **BlackHole 2ch** as the sound input. Leave speakers and headphones as your normal output.

For microphone pass-through, tap **Mic only**, allow browser microphone access, and start dictation, a call, or a recording in your app on the Mac. Tap **Stop mic** when you finish.

To speak to Skydive, choose **Start mic + open Skydive**. If it opens in typing mode, click its microphone icon or press **⌘D** while Skydive is active on the Mac. You can do this through your remote desktop. Wingsuit requires no macOS Accessibility or System & App Protection Override access.

### Add another Mac

Suppose your first Mac is `studio-mini` and your second is `macbook-air`. Install and approve the sender on both. Then link the dashboards in both directions.

| Run on | Command |
| --- | --- |
| studio-mini | `wingsuit link macbook-air` |
| macbook-air | `wingsuit link studio-mini` |

Reload the dashboard. On a phone tap **Change** to see your Macs. Every receiver checks the sender independently. Each page starts with just its own Mac selected. **Selecting another Mac during a stream sends audio there immediately.**

[Follow the complete setup, migration and troubleshooting guide →](docs/setup.md)

<p align="center">
  <img src="docs/ready.png" alt="iPhone dashboard in light mode" width="30%">
  <img src="docs/live.png" alt="Live microphone in dark mode" width="30%">
  <img src="docs/settings.png" alt="Audio processing and session controls" width="30%">
</p>

## Limits and privacy

- One active sender per receiver. Multiple receivers run independent buffers and may have slightly different latency. Sending the same spoken instruction to multiple Skydive sessions can cause multiple actions and consume usage on each Mac.
- Keep the sender page open on iPhone. Switching apps or locking the screen can interrupt capture. An installed web app can prompt for microphone permission again after relaunch.
- Linking grants trust to an exact dashboard origin on another Mac. Approve only devices and Macs you control. For a shared tailnet, also restrict TCP 9443 in your Tailscale network policy.
- **Check status** reports whether Skydive is running and, where available, whether it has an active BlackHole input. Check the Voice indicator in Skydive to see whether it is listening.
- Tested with independent local HTTPS receivers, synthetic audio in Chrome and WebKit, and a Mac running BlackHole. The three-Mac screenshot uses simulated receivers. Test on your own network before relying on a live session.

## Project

Created and maintained by **[Ahmad Suleiman](https://github.com/MadSuleiman)**. Formerly MicRelay. Wingsuit is independent of OpenAI, Tailscale and Existential Audio.

Wingsuit code and original artwork are licensed under [GNU GPL version 3 only](LICENSE). The bundled [Bricolage Grotesque typeface](web/OFL-BricolageGrotesque.txt) has its own SIL Open Font License. See [credits](CREDITS.md) and [development instructions](CONTRIBUTING.md).
