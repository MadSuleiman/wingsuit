# Set up Wingsuit

A **receiver** is a Mac where you want a microphone. A **sender** is the phone, Windows laptop or Mac whose microphone you want to use. You only install Wingsuit on receivers.

For general microphone pass-through, skip the Skydive steps and choose **Mic only**. You can use dictation, join a call, or record audio without installing ChatGPT.

## 1. Prepare every receiver

1. Connect the receiver and sender to the same Tailscale network. Enable MagicDNS and [HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). Use a current Tailscale client with [Serve and PROXY protocol v2](https://tailscale.com/docs/reference/tailscale-cli/serve). Allow the sender to reach the receiver on TCP 9443. Keep the port free of other Serve routes.
2. Use a logged-in desktop session on an Apple silicon or Intel Mac running macOS 13 or later. Check the requirements of the other apps you plan to use.
3. Install [BlackHole 2ch](https://github.com/ExistentialAudio/BlackHole) if missing. With Homebrew, run `brew install --cask blackhole-2ch`. The driver needs administrator approval. If macOS doesn't list it after installation, restart when you have a safe way to reconnect to the Mac.
4. Select **System Settings → Sound → Input → BlackHole 2ch**. Keep your usual sound output. If the receiving app has its own input menu, choose BlackHole there.
5. **If you want Skydive**, install the [ChatGPT Mac app](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) on macOS 26 or later with an eligible account. Open Skydive manually once. Complete its microphone, screen and interaction permissions. Confirm that its microphone works with the selected input.

## 2. Install and authorize

### Guided setup

1. On each Mac, download `Wingsuit-1.3.1-macos-universal.zip` from the [official release](https://github.com/MadSuleiman/wingsuit/releases/tag/v1.3.1). The source archives are for developers.
2. You can verify the ZIP in Terminal with `shasum -a 256 ~/Downloads/Wingsuit-1.3.1-macos-universal.zip`. Match the result to its entry in the release’s `SHA256SUMS` file before opening it. A mismatch means you should discard the file.
3. Extract the ZIP and open **wingsuit**. You can also run `./wingsuit setup` in Terminal from the extracted folder. This opens an interactive installer under your own account. The download is ad hoc signed and has no Apple notarization. If macOS blocks it, review [Apple’s safety guidance](https://support.apple.com/en-us/102445) and the source before deciding whether to proceed.
4. Confirm the install, then enter a sender’s exact Tailscale name, IP or stable ID. Verify the ID before approving it. Repeat for any additional senders and press Return on a blank line to finish. Anyone using an approved sender can send audio and open or quit Skydive.
5. Choose whether to start at login. With at least one approved device the installer starts the receiver and prints the URL. To resume interrupted setup, run `~/.local/bin/wingsuit setup`.

Wingsuit installs one executable in your user Library and places a link at `~/.local/bin/wingsuit`. You can remove the extracted folder. The installer leaves the shell profile alone. If the short command is unavailable, substitute `~/.local/bin/wingsuit` in the examples below.

### Manual setup

For unattended installation, run `./wingsuit install` from the extracted folder. This installs the binary without approving devices. For a new receiver, replace the example names below with the senders you trust.

```sh
~/.local/bin/wingsuit doctor
~/.local/bin/wingsuit devices
~/.local/bin/wingsuit allow travel-phone
~/.local/bin/wingsuit allow travel-laptop
~/.local/bin/wingsuit login on
~/.local/bin/wingsuit start
~/.local/bin/wingsuit status
```

Login startup is optional. For first-time Serve setup, use `wingsuit run` in a Terminal and follow Tailscale’s instructions if prompted. Stop the interactive process with Ctrl+C before using `wingsuit start`.

## 3. Send audio

- **iPhone:** turn on Tailscale, open the full HTTPS address in Safari and tap **Start mic + open Skydive** or **Mic only**. Allow microphone access. For a standalone icon, choose **Share → Add to Home Screen → Open as Web App → Add**. If repeated permission prompts are distracting, try [Safari's per-site Microphone setting](https://support.apple.com/guide/iphone/browse-the-web-privately-iphb01fc3c85/ios) and a Home Screen bookmark with web app mode off. A bookmark opens your default browser.
- **Windows:** use current Chrome or Edge over Tailscale. Allow microphone access for this site and check Windows microphone privacy settings. You can leave Parsec running separately.
- **Mac:** use a current browser and grant microphone access to that browser. If this Mac is also a receiver, explicitly select a physical input to avoid a loop through BlackHole.

Use the printed hostname and port, such as `https://studio-mini.example.ts.net:9443`. A denied device sees a connection error. Wingsuit has no browser pairing code. The browser's microphone permission is separate.

### Microphone pass-through

1. Choose the receiving Mac, tap **Mic only**, and allow the browser to use your microphone.
2. Speak and check the waveform, **Receiving audio** beside the Mac, and the Mac’s input meter.
3. On the remote Mac, select **BlackHole 2ch** in your app if it has its own input menu. For dictation, place the cursor in a text field and start dictation on the Mac. Wingsuit carries the audio and the receiving app handles transcription.
4. Tap **Mute** to pause the stream or **Stop mic** to release the microphone.

Expand [Stream diagnostics](../README.md#stream-diagnostics) during a session to check each receiver’s connection, buffer and playback gaps.

### Using Skydive

1. Tap **Start mic + open Skydive**. Wingsuit starts the microphone and opens Skydive once the receiver confirms audio.
2. If Skydive opens in typing mode, use your remote desktop to select its microphone icon or press **⌘D** while Skydive is active on the Mac. [OpenAI’s Skydive guide](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac) covers its microphone permissions and Voice mode.
3. Tap **Check status** to refresh the result. **Skydive is running** confirms the process is open. **Skydive is using BlackHole 2ch** means macOS reported an active input on that device. Check Skydive itself for its mute state.
4. Use **Quit** to close Skydive and **Stop mic** to release the browser microphone.

### Optional Skydive controls

Skydive can pause the task and stop listening while Wingsuit continues sending audio. We saw the same weekly prompt return after reopening Skydive, even after confirming it. [See the pause panel and how to resume](../README.md#resume-skydive-from-your-phone).

The default install uses no app control permission. On macOS 27.3 or later with English Skydive controls, these steps enable the optional helper on one receiver. Repeat for other Macs as needed.

1. Run `~/.local/bin/wingsuit controls install` on the Mac. The build must include the helper. Source builds need the macOS 27.3 SDK or later to include it.
2. Open **System Settings → Privacy & Security → System & App Protection Override**. Click **+**, press **⌘⇧G** and enter `~/Library/Application Support/Wingsuit/Wingsuit Controls.app`.
3. Select **Choose Apps**. Add only **Skydive**, choosing **Always** or **At Any Time**. Use **⌘⇧G** again for `~/.codex/skydive/Skydive.app` or `/Applications/ChatGPT.app/Contents/Resources/Skydive.app`, depending on the running copy. Leave full Mac access off. Verify the Wingsuit Controls list contains only Skydive.
4. Run `~/.local/bin/wingsuit controls status`. Expect `scoped`. Reload the dashboard. **Start mic + Skydive Voice** requests Voice on enabled Macs after live audio arrives. Other receivers use their standard launch behavior. A muted start only opens Skydive.
5. **Check status** refreshes the panel. During a live session Wingsuit also checks for pauses after opening or checking Skydive. Use **Continue** to press the usage prompt’s Continue button, or **Resume with mic** to request listening. Either can restore listening, resume work and use credits. Each button affects just its named Mac and requires live unmuted audio. If you already see a pause before streaming, start **Mic only** first.
6. **Mute Skydive** turns off its listening separately from your browser mic. **Enable Voice** requests listening again. A changed launcher or unavailable control may require manual action. Close Skydive when finished.

To disable, run `~/.local/bin/wingsuit controls remove` and remove the Wingsuit Controls entry in System Settings. Uninstalling Wingsuit removes the bundled helper too. See [Updates](#updates) when replacing an older helper.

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
- **Start mic + open Skydive** opens the app on each selected receiver after audio arrives. With **Start muted**, the app opens when each receiver is ready and audio stays paused until you tap **Unmute**. Switch to Voice mode on each Mac where you want Skydive to listen.
- **Open only** launches Skydive without changing your microphone stream.
- **Quit** asks for confirmation and closes Skydive on the listed Macs. It may end active tasks. **Stop mic** ends the audio connections separately. Skydive can continue consuming [usage while listening](https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac), even when the incoming stream is silent.
- A live receiver accepts Skydive controls only from its current sender device. When idle, any locally approved device can request them.

### Sound and session settings

Change **Input** to switch microphones, even while streaming. Start with **Input gain** at 0 dB. Reduce gain if “Too loud” appears. Each browser stores its own preferences. In **Settings**, choose system, light or dark mode. Request noise suppression, echo cancellation and automatic gain control where supported. These processing options apply on new capture. Screen wake lock is best effort. Auto-stop counts muted time and can end sessions after 5, 15, 30 or 60 minutes. It does not quit Skydive.

## Updates

Stop streaming first. Extract the next Mac download and run `./wingsuit install` from that folder. Existing device approvals, links and the login preference stay in place. A running receiver restarts after the update. Check `~/.local/bin/wingsuit status`.

**Upgrading from 1.3.0 or earlier with Wingsuit Controls enabled?** The 1.3.1 receiver requires the matching helper to recognize the updated Skydive usage prompt. After installing the receiver, run these commands on each Mac where you already use the helper. Skip them for mic-only installations.

```sh
~/.local/bin/wingsuit controls remove
~/.local/bin/wingsuit controls install
~/.local/bin/wingsuit controls status
```

If the result is `scoped`, keep the current permission. Otherwise, follow the [Skydive-only permission steps](#optional-skydive-controls) and verify again. Leave full Mac access off.

Reload the dashboard or reopen the Home Screen app. With Skydive open, tap **Check status**. Both pause controls require a live, unmuted microphone to use.

## Troubleshooting and removal

| Symptom or task | Action |
| --- | --- |
| Cannot connect | Confirm Tailscale is connected on both devices, run `wingsuit status` and check the full HTTPS hostname, port, sender approval and network policy. |
| Missing Mac | Run `wingsuit links` on each receiver. Verify the link in both directions, then reload the dashboard. Use the stable ID to remove a stale link. |
| Linked Mac unavailable | Confirm the same sender is approved on both Macs. Visit the second receiver's URL directly to check HTTPS and first-run setup. |
| No sound | Run `wingsuit doctor` on the receiver. It checks BlackHole and reports whether it is the default input. Check the receiving app’s own input, browser permissions and mute. Restart capture after a driver change. |
| Skydive opens in typing mode | Select the microphone in Skydive or press **⌘D** with Skydive active. Verify Skydive’s own microphone permission and the Mac’s input selection. |
| Inspect local service errors | Review `~/Library/Application Support/Wingsuit/service.log` privately. Redact names and addresses before sharing. |
| Remove a sender | Run `wingsuit revoke travel-phone` on every Mac it could reach. |
| Remove a link | Run `wingsuit unlink other-mac` on each side. |
| Stop the service | Run `wingsuit stop`, and `wingsuit login off` to keep it off at future logins. |

Run `wingsuit uninstall` on each receiver to remove the service, app, CLI, login configuration, logs, links and device approvals. You can also use `./uninstall.sh` from the checkout. Remove the Home Screen icon and clear local site data separately if desired. Restore your previous input. Only remove BlackHole if no other app needs it. Homebrew users can run `brew uninstall --cask blackhole-2ch`. Tailscale and Parsec are left in place.
