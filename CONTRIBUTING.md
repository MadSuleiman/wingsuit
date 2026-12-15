# Contributing to Wingsuit

Start with the [design notes](docs/design.md). Keep the receiver independent of browser microphone permissions, preserve local device approval and test network changes against multiple receivers.

## Local development

Use Node.js 22 or newer, npm and OpenSSL. The native receiver and helper also require macOS and Xcode command line tools.

```sh
npm ci --ignore-scripts
npm test
npm run test:audio
npx --no-install playwright-core install chromium webkit
npm run test:browser
npm run test:multi
```

Set `USE_CHROME=1` to use installed Chrome. The browser tests create temporary HTTPS listeners on loopback, simulate device addresses, supply synthetic samples, and replace all Skydive actions. The multi-receiver test uses reserved localhost names in Chromium and separate loopback ports in mobile WebKit. These tests never use the real microphone or authorize real devices. Set `SHOTS` to an existing private directory for screenshots. Review them before publishing.

On a test Mac without a running Wingsuit login job, use `./test/install.sh` and `./test/migrate.sh`. They use disposable home directories, but macOS launch agent labels are shared within a login session. For a manual test, run `npm run build`, then `npm start`. This starts a real Tailscale route using the current account’s allowlist. Stop any installed receiver first and use Ctrl+C to finish.

## Pull requests

- Describe the user-facing change, the tests run and any hardware or browser limitations.
- Include light and dark screenshots for UI changes with fake device names. Check narrow screens, keyboard access, muted sessions and denied permission.
- Test access changes with an unapproved sender and an unlinked dashboard. Never include local credentials, logs, DNS names or device IDs.
- Keep the GPL-3.0-only license and third-party notices intact. Submit only work you are entitled to contribute under those terms. See [SECURITY.md](SECURITY.md) for sensitive reports.
