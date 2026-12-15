# Set up Wingsuit

A **receiver** is a Mac where you want a microphone. A **sender** is the phone, Windows laptop or Mac whose microphone you want to use. You only install Wingsuit on receivers.

For general microphone pass-through, skip the Skydive steps and choose **Mic only**. You can use dictation, join a call, or record audio without installing ChatGPT or granting Wingsuit Controls Accessibility access.

## 1. Prepare every receiver

1. Connect the receiver and sender to the same Tailscale network. Enable MagicDNS and [HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). Use a current Tailscale client with [Serve and PROXY protocol v2](https://tailscale.com/docs/reference/tailscale-cli/serve). Allow the sender to reach the receiver on TCP 9443. Keep the port free of other Serve routes.
2. Install [Node.js](https://nodejs.org/) 22 or later with npm. For Apple’s command line tools, run `xcode-select --install` if missing. Use a current macOS SDK and a logged-in desktop session.
3. Install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) if missing. With Homebrew, run `brew install --cask blackhole-2ch`. The driver needs administrator approval. If macOS doesn't list it after installation, restart when you have a safe way to reconnect to the Mac.
4. Select **System Settings → Sound → Input → BlackHole 2ch**. Keep your usual sound output. If the receiving app has its own input menu, choose BlackHole there.
5. **If you want Skydive**, install the [ChatGPT Mac app](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) on macOS 26 or later with an eligible account. Open Skydive manually once. Complete its microphone, screen and interaction permissions. Confirm that its microphone works with the selected input.

## 2. Install and authorize

Run these commands in Terminal on **each receiver** under your normal account, without sudo.

```sh
git clone https://github.com/MadSuleiman/wingsuit.git
cd wingsuit
./install.sh
wingsuit doctor
wingsuit devices
```

If the command isn't found, use `"$HOME/.local/bin/wingsuit"` or add `~/.local/bin` to your PATH. The installer leaves your shell profile alone. The checkout can be moved after installation.

Find the sender by name and verify its ID or Tailscale IP. The local approval stores the stable device ID. For example, to allow a phone and a laptop on this Mac, substitute their actual Tailscale names below.

```sh
wingsuit allow travel-phone
wingsuit allow travel-laptop
wingsuit login on
wingsuit start
wingsuit status
```

Login startup is optional. It runs when you log into the Mac. For first-time Serve setup, use `wingsuit run` in a Terminal and follow Tailscale’s instructions if prompted. Stop the interactive process with Ctrl+C before using `wingsuit start`.

### Optional Skydive voice control

Run `wingsuit permissions`. In **System Settings → Privacy & Security → Accessibility**, enable **Wingsuit Controls**. If needed, choose **+**, press **⌘⇧G**, then enter the path below.

```text
~/Library/Application Support/Wingsuit/app/Wingsuit Controls.app
```

Run `wingsuit doctor` again to verify. This is separate from ChatGPT’s own permissions. The helper reads the Skydive launcher’s English accessibility labels and presses only recognized voice buttons. If permission is unavailable or labels have changed, open Skydive and press **⌘D** manually. Mic streaming still works without helper permission.

## 3. Send audio

- **iPhone:** turn on Tailscale, open the full HTTPS address in Safari and tap **Start Skydive + mic** or **Mic only**. Allow microphone access. For a standalone icon, choose **Share → Add to Home Screen → Open as Web App → Add**. If repeated permission prompts are distracting, try [Safari's per-site Microphone setting](https://support.apple.com/guide/iphone/browse-the-web-privately-iphb01fc3c85/ios) and a Home Screen bookmark with web app mode off. A bookmark opens your default browser.
- **Windows:** use current Chrome or Edge over Tailscale. Allow microphone access for this site and check Windows microphone privacy settings. You can leave Parsec running separately.
- **Mac:** use a current browser and grant microphone access to that browser. If this Mac is also a receiver, explicitly select a physical input to avoid a loop through BlackHole.

Use the printed hostname and port, such as `https://studio-mini.example.ts.net:9443`. A denied device sees a connection error. Wingsuit has no browser pairing code. The browser's microphone permission is separate.

### Microphone pass-through

1. Choose the receiving Mac, tap **Mic only**, and allow the browser to use your microphone.
2. Speak and check the waveform, **Receiving audio** beside the Mac, and the Mac’s input meter.
3. On the remote Mac, select **BlackHole 2ch** in your app if it has its own input menu. For dictation, place the cursor in a text field and start dictation on the Mac. Wingsuit carries the audio and the receiving app handles transcription.
4. Tap **Mute** to pause the stream or **Stop mic** to release the microphone.

### Using Skydive

Choose **Start Skydive + mic** to send audio and launch Skydive together. If Skydive shows typing mode, tap **Voice on** or press **⌘D** in Skydive. **Check status** asks the Mac for the current state. Mic mute, mic stop, and Skydive quit are separate controls.

## 4. Link and switch Macs

For a phone controlling three machines from the studio dashboard, first install Wingsuit, approve the phone, and start the receiver on all three. Run these commands on the indicated machines.

| On this Mac | Run |
| --- | --- |
| studio-mini | `wingsuit link macbook-air` and `wingsuit link office-mac` |
| macbook-air | `wingsuit link studio-mini` |
| office-mac | `wingsuit link studio-mini` |

A link lets the other Mac's dashboard act as a trusted browser origin and lists that Mac as a destination. Each receiver still verifies the actual sender. A link does not give the Mac itself microphone-sender access. Link the two secondary Macs to one another only if you also want to switch directly between them from their dashboards.

Reload the studio dashboard after changing links. Use **Your Macs** on desktop or **Change** on mobile. Each page load defaults to the Mac serving the page.

- **Only** sends to just one Mac. Check individual Macs to include them in parallel. **Select all** selects every listed destination.
- While live, selection changes reroute audio immediately. Muting applies to all current streams and to newly added Macs. Switching audio destinations does not launch or quit apps.
- A disconnected Mac cannot silently resume receiving audio. Select it again to rejoin the stream. A busy Mac cannot take another sender. If every receiver fails, the browser releases its microphone. Reconnect, then start the microphone again.
- **Start Skydive + mic** starts voice on selected receivers after each confirms audio. **Start muted** deliberately keeps audio off and opens Skydive without asking it to listen. Use **Unmute** and **Voice on** when ready.
- **Open only** requests Skydive without changing the mic. **Voice on** becomes available while streaming once all selected receivers confirm audio. It opens Skydive if needed and leaves an already listening app alone. **Voice off** mutes a listening Skydive and leaves the audio stream available to other apps.
- **Quit** asks for confirmation and closes Skydive on the listed Macs. It may end active tasks. **Stop mic** ends the audio connections separately. Skydive can continue consuming [usage while listening](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac), even when the incoming stream is silent.
- A live receiver accepts Skydive controls only from its current sender device. When idle, any locally approved device can request them.

### Sound and session settings

Change **Input** to switch microphones, even while streaming. Start with **Input gain** at 0 dB. Reduce gain if “Too loud” appears. Each browser stores its own preferences. In **Settings**, choose system, light or dark mode. Request noise suppression, echo cancellation and automatic gain control where supported. These processing options apply on new capture. Screen wake lock is best effort. Auto-stop counts muted time and can end sessions after 5, 15, 30 or 60 minutes. It does not quit Skydive.

## Updates and migration

From the checkout run `git pull --ff-only`, then `./install.sh` and `wingsuit start`. Stop the microphone first. Reload any open dashboard. After a Node upgrade, rerun the installer if Node's executable moved. If macOS stops trusting a rebuilt control helper, review Accessibility permissions again.

Upgrading the original MicRelay installation copies approved IDs, preserves login startup and restarts the receiver if it was running. The original command and its managed files are retired after migration. Your private URL stays the same. The new app imports existing browser audio preferences. An older Home Screen icon may need to be removed and added again to display the new name and artwork.

## Troubleshooting and removal

| Symptom or task | Action |
| --- | --- |
| Cannot connect | Confirm Tailscale is connected on both devices, run `wingsuit status` and check the full HTTPS hostname, port, sender approval and network policy. |
| Missing Mac | Run `wingsuit links` on each receiver. Verify the link in both directions, then reload the dashboard. Use the stable ID to remove a stale link. |
| Linked Mac unavailable | Confirm the same sender is approved on both Macs. Visit the second receiver's URL directly to check HTTPS and first-run setup. |
| No sound | Run `wingsuit doctor` on the receiver. It checks BlackHole and reports whether it is the default input. Check the receiving app’s own input, browser permissions and mute. Restart capture after a driver change. |
| Voice control unavailable | Confirm the English Skydive launcher is visible and allow Wingsuit Controls. Use the manual shortcut if needed. |
| Inspect local service errors | Review `~/Library/Application Support/Wingsuit/service.log` privately. Redact names and addresses before sharing. |
| Remove a sender | Run `wingsuit revoke travel-phone` on every Mac it could reach. |
| Remove a link | Run `wingsuit unlink other-mac` on each side. |
| Stop the service | Run `wingsuit stop`, and `wingsuit login off` to keep it off at future logins. |

Run `wingsuit uninstall` on each receiver to remove the service, app, CLI, login configuration, logs, links and device approvals. You can also use `./uninstall.sh` from the checkout. Remove the Home Screen icon, clear local site data and remove the Accessibility entry separately if desired. Restore your previous input. Only remove BlackHole if no other app needs it. Homebrew users can run `brew uninstall --cask blackhole-2ch`. Tailscale and Parsec are left in place.
