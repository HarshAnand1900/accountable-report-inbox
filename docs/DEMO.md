# Demo video (3 minutes, fully animated)

The video is code: a [Remotion](https://www.remotion.dev/) project (React → MP4) kept outside this repo at
`C:\Users\anand\ari-video`. The voiceover is an ElevenLabs voice (`public/voice.mp3`), cut at its pauses and placed
per scene in `src/Root.tsx`. Final file: `out/promo-final.mp4` (2:59.97).

**2-minute cut for X:** composition `PromoX` (`out/promo-x.mp4`, 1:57), [posted here](https://x.com/harsh1900h/status/2128445158836609154).
It jump-cuts the full video (`CUTS` in `src/Root.tsx`): the bug-bounty headlines, the "demo data are fake" card and
the pauses are removed, and the closing scene runs in its `short` form.

**Rule: motion sells it, real captures prove it.** Everything about money, labels and anchors is a real screenshot of a
real testnet transaction (PR #4 / report 9, and the spammer's junk report). The Claude terminal is a recreation of that
real run and says so on screen. The skit parts are jokes, not real reports.

**Look:** paper and ink with one green, flat outlined drawings, kinetic text that rises out of a mask, hard cuts,
colour-panel wipes, a logo reveal and a match cut (PR card → queue). Light-mode screenshots of the site; CCDExplorer
has no light mode, so its shots stay dark.

## Scenes (30 fps)

| Time | Scene | What's on screen |
|---|---|---|
| 0:00–0:12 | The flood | PR cards drop on the maintainer on the beat, comic bursts, then a hard cut: "Most of it is junk." |
| 0:12–0:28 | The problem | One idea per card: curl ended its bug bounty, Jazzband shut down, GitHub lets you switch PRs off, "Drown, or lock everyone out." |
| 0:28–0:40 | The reveal | Logo panels close and open; "A front door for strangers." next to the real landing page |
| 0:40–0:58 | How it works | A report passes three gates (Badge, Sign, Pay), then "a human decides": Valid → refund, Junk → public-good fund |
| 0:58–1:18 | Spam-bot | No badge: 403. A badged spammer pays, three junk fees drop into the fund. Then the real Blocked record |
| 1:18–1:50 | Claude as the agent | MCP terminal (recreation): my_reputation → submit_report → 402 → paid, gas sponsored. Then the real payment and the real labelled PR #4 |
| 1:50–2:08 | The maintainer | Match cut to the queue, the Valid click, then the real refund and anchor |
| 2:08–2:18 | 12 seconds | Bad PRs bounce off with 403, one verified PR lands, Valid, sip |
| 2:18–2:34 | Components | Nine Concordium components ticked off; "all live on testnet" |
| 2:34–3:00 | Honest close | Prepared fakes, one person plays every role, "spam stops being free", what's next, end card |

Not in this cut (built after it): Ethereum agent keys and the Verify & Access ID proof.

## Edit and render

```powershell
cd C:\Users\anand\ari-video
npx remotion studio                                                                # live preview
npx remotion render src/index.ts Promo out/promo.mp4 --concurrency=4 --timeout=120000
ffmpeg -i out/promo.mp4 -t 179.9 -c copy out/promo-final.mp4                       # stay under 3:00
node shoot-light.mjs                                                               # re-capture the light screenshots
```

Scene lengths and voice timings are in `src/Root.tsx`; the scenes are in `src/scenes2.tsx` and `src/scenes3.tsx`,
the shared look in `src/v2.tsx`.

## Checked wording (keep it true)

- "Spam stops being free", not "spam is impossible": one person can hold several accounts.
- "Reputation on this inbox, with on-chain receipts"; the credential is how it travels.
- Never name another hackathon entry. Only royalty-free music.
