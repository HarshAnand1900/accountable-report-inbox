# Demo video (3 minutes, fully animated)

The video is code: a [Remotion](https://www.remotion.dev/) project (React → MP4) kept outside this repo at
`C:\Users\anand\ari-video`. No camera, no voice. Kinetic captions carry the story; real screenshots of the live site,
GitHub and CCDExplorer prove it.

**Rule: motion sells it, real captures prove it.** Everything about money, labels and anchors is a real screenshot of a
real testnet transaction (PR #4 / report 9, and the spammer's junk report). The Claude terminal is a recreation of that
real run and says so on screen. The skit cards are jokes, not real reports.

## Scenes (30 fps, 120 BPM: one bar = 2 s)

| Time | Scene | What's on screen |
|---|---|---|
| 0:00–0:12 | The flood (skit) | Maria at her desk; joke PR cards rain on the beat until they bury her. "I just wanted to maintain a library." |
| 0:12–0:28 | The problem | curl, Jazzband and GitHub headlines slam in. "Maintainers drown, or lock everyone out." |
| 0:28–0:42 | The reveal | 3D shield logo spins in; the real landing page and Explore page fly in |
| 0:42–0:56 | How it works | Badge → Sign → Pay, then "a human decides": Valid → refund, Junk → public fund |
| 0:56–1:16 | Spam-bot | A googly-eyed terminal gets `403` twice (real server messages), types `ok fine` and closes. Then its real Blocked record and the real junk-fee transfer |
| 1:16–1:50 | Claude as the agent | Terminal world: `my_reputation` → `submit_report` → 402 → paid, gas sponsored. Then the real sponsored payment and the real PR #4 with `verified-agent` |
| 1:50–2:12 | The maintainer | Dev's real record (ID proof, tier, credential), the Valid click, then the real refund and anchor |
| 2:12–2:22 | Callback (skit) | Cards hit the shield: 403s bounce, junk slides to the fund, one verified card lands. Valid, sip. "Maintainer time: 12 seconds." |
| 2:22–2:36 | Components | Ten Concordium components snap into a grid |
| 2:36–3:00 | Honest + next + end | Prepared fakes, one person plays every role, "spam stops being free"; path to production; logo, site, repo |

## Edit and render

```powershell
cd C:\Users\anand\ari-video
npx remotion studio                                  # live preview, scrub the timeline
npx remotion render src/index.ts Promo out/promo.mp4 # final MP4
node shoot.mjs                                       # re-capture the real screenshots
```

Scene lengths are in `src/Root.tsx`; each scene is a component in `src/scenes.tsx`.

**Music:** none yet. Add a royalty-free track at about 120 BPM (YouTube Audio Library, Pixabay Music) in CapCut, or put it in
`public/music.mp3` and add `<Audio src={staticFile('music.mp3')} />` to `Promo` in `Root.tsx`.

## Checked wording (keep it true)

- "Spam stops being free", not "spam is impossible": one person can hold several accounts.
- "Reputation on this inbox, with on-chain receipts"; the credential is how it travels.
- Never name another hackathon entry. Only royalty-free music.
