# MicRelay

Use a Windows laptop or an iPhone as the microphone for a remote Mac. Approve the device once on the Mac, then open a private web page and press **Start microphone**. Mac apps receive the audio through BlackHole 2ch. Your remote desktop connection stays separate.

<p>
  <img src="docs/ready.png" alt="Ready to speak in light mode" width="30%">
  <img src="docs/live.png" alt="Live microphone with a level meter and Mute and Stop controls" width="30%">
  <img src="docs/settings.png" alt="Appearance, audio processing and session settings" width="30%">
</p>

MicRelay is self-hosted. It starts with an empty allowlist and accepts one sender at a time. Audio stays in memory in MicRelay. Apps that listen to the virtual microphone have their own privacy settings.

**Preview status.** Tested with synthetic input in desktop Chrome and mobile-sized WebKit, a local HTTPS test proxy, and a real macOS launch agent and Tailscale Serve route. The installed receiver also passed a silent stream check against BlackHole 2ch. Test your physical sender and the receiving app together before relying on it.

## 1. Set up the Mac

- Install [Node.js](https://nodejs.org/) 22 or newer with npm and the Xcode command line tools (`xcode-select --install`).
- Connect the Mac and sending device to [Tailscale](https://tailscale.com/). The Mac needs [Serve with PROXY protocol v2](https://tailscale.com/docs/reference/tailscale-cli/serve), MagicDNS, HTTPS certificates and an unused TCP port 9443. The sender must be able to reach that port. Tested with Tailscale 1.106.4.
- Install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) if missing. With Homebrew, use `brew install --cask blackhole-2ch`. It needs administrator approval. Plan for a restart when you can get back into the Mac.

Run as your regular user on the Mac.

```sh
git clone https://github.com/MadSuleiman/micrelay.git
cd micrelay
./install.sh
micrelay doctor
micrelay start
micrelay devices
```

If your shell cannot find `micrelay`, use `"$HOME/.local/bin/micrelay"` or add `~/.local/bin` to PATH. The installer does not modify your shell profile. The commands below run on the Mac, including over Parsec.

## 2. Approve each sender

Find the device in `micrelay devices`. Check its Tailscale IP and stable ID against the intended device. Use the exact name, address or ID. For example, if the name is `travel-laptop`, run

```sh
micrelay allow travel-laptop
micrelay status
```

1. Open the HTTPS address shown by `status` on that device, including `:9443`. Use current Chrome or Edge on Windows, or Safari on iPhone. A denied device will get a connection error before the page loads.
2. On iPhone, optionally use **Share → Add to Home Screen → Open as Web App → Add**. Launch MicRelay from the icon. Keep Tailscale connected.
3. Press **Start microphone** and allow microphone access. Every browser on an approved device can connect without a pairing code. The browser may still ask for microphone permission. The input menu can show more devices after the first grant. Stop before switching inputs.
4. On the Mac, select **BlackHole 2ch** in **System Settings → Sound → Input**. Keep your usual output selected. Speak and check the Mac's input meter. In [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac), allow microphone access and switch to Voice. If needed, reopen the listening app after changing inputs.

**Mute** stops sending audio and keeps the connection. **Stop** closes the stream and releases the microphone. On iPhone, leave MicRelay visible with the screen on. Switching apps or locking the screen can interrupt audio. Screen wake lock is best effort. After a disconnection, press Start again.

## Open ChatGPT Skydive on the Mac

Complete [Skydive setup](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) in ChatGPT on the Mac first. Tap **Open Skydive** below the microphone controls to ask macOS to open the registered Skydive app. For voice use, press **Start microphone** first. The Skydive button also works with the browser microphone off or muted.

**Launch requested** means macOS accepted the request. Check the Mac for the overlay, Voice mode and any permission prompts. Skydive handles its own screen access, listening and usage limits. Stopping MicRelay ends the microphone stream. Stop Skydive separately on the Mac.

Any approved device can request a launch when idle. While a microphone is connected, only its device can request a launch.

## Adjust the microphone

The input selector and gain slider are on the main screen. Start at 0 dB. To compensate for a quiet or loud mic, adjust the slider while speaking. If **Too loud** appears, reduce gain to avoid clipping.

Open **Settings** for these preferences. They stay in the current browser or Home Screen app and can be reset to defaults.

| Setting | Behavior |
| --- | --- |
| Appearance | Follow the system or select light or dark |
| Noise suppression, echo cancellation, automatic gain control | Ask the browser to apply each supported feature at the next start |
| Keep screen awake | Request a screen wake lock while connected, where supported |
| Start muted | Open a session with audio blocked until you press Unmute |
| Auto-stop | End a new session after 5, 15, 30 or 60 minutes, including muted time. Off by default |

## Manage the receiver

| Command | Effect |
| --- | --- |
| `micrelay status` | Show the private address, activity and approval count |
| `micrelay devices` | Show eligible peers and local approval status |
| `micrelay revoke travel-laptop` | Remove device access and close its stream |
| `micrelay stop` | Stop the receiver and its dedicated Serve session |
| `micrelay start` | Start for this Mac login session |
| `micrelay login on` / `off` | Enable or disable startup on future logins |
| `micrelay run` | Run in Terminal for debugging until Ctrl+C |
| `micrelay doctor` | Check BlackHole, Tailscale and port availability |

Startup at login is off by default. To upgrade, run `git pull --ff-only`, then `./install.sh` and `micrelay start`. Upgrades stop the receiver and preserve the allowlist. Upgrading from browser pairing drops old codes and credentials. Reload existing tabs or reopen the Home Screen app after updating. Rerun installation after changing the location of Node.

## Access and privacy

- The public repository contains source code. The Mac keeps its configuration, approved IDs and logs outside the checkout. Never paste `micrelay devices` or unredacted logs into a public issue.
- MicRelay uses Tailscale Serve, never Funnel. Other tailnet devices with network access may reach the TLS listener. Only approved Tailscale node IDs can load the application. Anyone using an approved device can stream. Trust the Mac, its local processes and the users of each approved device.
- For a large tailnet, also restrict access to the Mac's TCP port 9443 in your Tailscale policy. [Grants are additive](https://tailscale.com/docs/features/access-control/grants/grants-explained). Review broader existing grants and ACLs before relying on this restriction. MicRelay never edits your policy.
- HTTPS certificates may publish the Mac's fully qualified hostname in certificate transparency logs. See [Tailscale HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates).
- Use `micrelay revoke <device>` on the Mac to remove access for all browsers on a device. A re-enrolled device may have a new ID.

See [the design and security notes](docs/design.md) for trust boundaries and failure behavior.

## Remove everything

Run `micrelay uninstall` or `./uninstall.sh` from the checkout. This stops the service, removes the login item and command link, and deletes the installed app, logs and approvals. The source checkout can be deleted separately. Clear the site's data in the sending browsers to remove saved preferences.

BlackHole is a shared system driver. Restore your previous input and only remove it if no other app needs it. For a Homebrew installation, use `brew uninstall --cask blackhole-2ch` and follow its restart instructions. For other installations, use [BlackHole's removal instructions](https://github.com/ExistentialAudio/BlackHole#uninstallation-instructions). MicRelay does not remove Tailscale, Parsec or other Serve routes.

## Troubleshooting

- **Page will not load.** Check `micrelay status`, the approved node ID and the port in your tailnet policy. Use the printed HTTPS hostname. A raw IP will not validate the certificate. If Serve requires first-time setup, run `micrelay run` interactively and follow Tailscale's prompt.
- **The browser meter moves but the Mac meter does not.** Check `micrelay doctor`, select BlackHole 2ch as the input and verify its levels in Audio MIDI Setup. Stop and restart the stream if the driver or sample rate changes.
- **Receiver stopped.** Check `~/Library/Application Support/MicRelay/service.log` locally. Restart after a Tailscale account switch or hostname change.
- **Devices missing.** The CLI uses the Mac's current Tailscale network map. Connect the sender to the same tailnet. An old device can be revoked by stable ID even if it is offline.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run test:audio
npx --no-install playwright-core install chromium webkit
npm run test:browser
./test/install.sh
```

Use `USE_CHROME=1 npm run test:browser` to exercise an installed Chrome instead of bundled Chromium. Tests use temporary state, loopback HTTPS, test PCM and no physical microphone. The installer test uses an isolated home and never starts the service. Stop any existing MicRelay service before the installer test, since the launch agent label is per login session.

## Typeface

[Bricolage Grotesque](https://github.com/ateliertriay/bricolage) is served locally under the [SIL Open Font License](web/OFL-BricolageGrotesque.txt).
