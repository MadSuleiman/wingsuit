# Security and privacy

Wingsuit allows approved devices to send live audio to a virtual microphone and operate Skydive on a logged-in Mac. This can start screen sharing with ChatGPT and end an existing Skydive session. Approve only devices you control.

## Deployment checklist

- Restrict each Mac’s TCP 9443 access to intended senders using [Tailscale policy](https://tailscale.com/docs/features/access-control/grants/grants-explained). Broad grants add to narrower grants. Never expose this service with Funnel or a public reverse proxy.
- Review `wingsuit devices` and `wingsuit links` on each Mac. Remove lost senders with `wingsuit revoke ID`. Unlink a retired dashboard on both sides with `wingsuit unlink ID`. Re-enrollment can issue a new node ID.
- An approval covers all users and software on the approved device. There is no password, browser token or pairing code. A trusted linked dashboard can request actions when an approved browser loads its code. Treat the linked Mac, its DNS name, the app on port 9443 and its owner as trusted.
- Protect local access to each receiver. The loopback port trusts PROXY v2 data from Tailscale Serve. Software already running locally can impersonate a peer at that boundary. Use dedicated, trusted hosts. Other tailnet devices may reach the TLS listener if allowed by policy.
- HTTPS certificates can expose the Mac’s fully qualified hostname in public certificate transparency logs. Review [Tailscale HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates).
- macOS Accessibility is a powerful permission. Enable it only for a helper you built from reviewed code. Audio streaming can be used without it. To remove access, turn off Wingsuit Controls in Accessibility. Only the local CLI can prompt for this permission.
- Keep the browser and receiver current. The app has no third-party analytics, remote scripts or audio archive. Device names and URLs may appear in local logs. Other apps listening on BlackHole, including Skydive, process the audio independently.
- Stop the microphone and quit Skydive separately when done. Switching destinations removes the audio route without closing apps.

## Reporting

Report issues privately to [Ahmad Suleiman](https://github.com/MadSuleiman) through GitHub private vulnerability reporting when available or the contact channel on his profile. Include the version and a minimal reproduction using fictional device names. Do not post live network addresses, access files, screen contents or microphone recordings in public issues.
