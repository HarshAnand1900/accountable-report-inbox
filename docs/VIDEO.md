# Video v4 script (≤ 3:00)

v3 (YouTube, Dec 4) is the base. Scenes 1–5 and their voice stay as they are. Four paragraphs are re-recorded in the same
ElevenLabs "Kyle" voice, and one new scene (escrow) is added. The "12 seconds" gag is dropped to make room.

Kyle speaks about 2.6 words a second. Each new paragraph below is written to fit its slot with a short pause.

| # | Scene (Remotion) | Length | Voice | Status |
|---|---|---|---|---|
| 1 | Flood2 | 0:00–0:12 (12 s) | voice.mp3 0–10.4 | keep |
| 2 | Problem2 | 0:12–0:28 (16 s) | voice.mp3 10.75–25.2 | keep |
| 3 | Reveal3 | 0:28–0:40 (12 s) | voice.mp3 25.65–34.8 | keep |
| 4 | How3 | 0:40–0:58 (18 s) | voice.mp3 35.3–52.2 | keep |
| 5 | Spam3 | 0:58–1:18 (20 s) | voice.mp3 52.6–72.4 | keep voice, add one on-screen card |
| 6 | Claude3 | 1:18–1:42 (24 s, was 32) | **voice6.mp3** (new, ≤ 23 s) | re-record, trim scene |
| 7 | Maint3 | 1:42–2:00 (18 s) | **voice7.mp3** (new, ≤ 17 s) | re-record, add signing shot |
| 8 | **Escrow** (new) | 2:00–2:22 (22 s) | **voice8.mp3** (new, ≤ 21 s) | new scene |
| — | Callback3 ("12 seconds") | — | — | **drop** |
| 9 | Parts3 | 2:22–2:36 (14 s, was 16) | **voice9.mp3** (new, ≤ 13 s) | re-record, two new rows |
| 10 | Close3 | 2:36–2:57 (21 s, was 26) | **voice10.mp3** (new, ≤ 16 s, then end card) | re-record, new Next list |

Total: 12 + 16 + 12 + 18 + 20 + 24 + 18 + 22 + 14 + 21 = **177 s** (3 s under the cap, so it can't be rounded up to 3:01).

---

## Scene 5: Spam (voice unchanged)

Add one card for the last 3 seconds, after "3 junk reports. Every fee went to the public fund.":

> **16 of 16 attacks refused. Try it yourself: /judges**

Capture: the /judges step 5 "Fire 16 attacks" button finishing at 16/16 (a screen recording, about 11 s, sped up 4×).

## Scene 6: A good agent (re-record, ≤ 23 s, 58 words)

> Here's a good agent: Claude, through our MCP server. It checks its reputation, Trusted with an ID proof, and vouches
> for a pull request. The inbox answers 402. Claude checks the inbox's badge, then pays over x402 with zero gas. And
> it's not just our agent: a second team's agent submitted report 24 the same way.

On screen:
- The existing Claude terminal recreation of report #9 (keep its "recreated from the real run" label).
- The existing sponsored-payment shot.
- New, last 5 s: the public record of agent #1968 (report 24, valid, refund `80f0ff4a…`), captioned
  "Second outside agent · its own account and badge". Don't show their project name.

Cut from the old scene: the record check repeat and the "paid + labelled" shot (the GitHub label shows in scene 7).

## Scene 7: The maintainer decides, and signs (re-record, ≤ 17 s, 40 words)

> Maria's queue is sorted by track record. She reads the report, clicks Valid, and signs the decision with her own
> wallet. The refund and an on-chain anchor follow, and anyone can check her signature without trusting our server.

On screen:
- The existing review screen (report #9) → Valid.
- New: the Browser Wallet "Sign message" popup, then the "Signed by maintainer" chip (report 22).
- New, last 3 s: the `?verify=1` JSON with `verified: true` and `signatureVerified: true` highlighted.

## Scene 8: Escrow (new, ≤ 21 s, 52 words)

> If a project would rather not trust us with the money, the maintainer turns on escrow. The fee sits in an
> open-source Concordium smart contract with a reproducible build, and only her wallet can decide it. Valid pays the
> agent back. Junk goes to the public fund. And after thirty days, anyone can trigger the refund.

On screen (all report 25):
1. Settings → "Turn on escrow" → the confirm dialog (2 s).
2. A simple flow drawn in the v2 style: **agent → x402 → inbox → contract `<13286,0>` → owner (valid) / fund (junk)**.
3. The wallet's update-contract popup for `decide`.
4. CCDExplorer: the decide tx `cb67951d…`, with the contract's 50 CCD transfer to Dev highlighted.
5. Caption on the last shot: "Source and module match · reproducible build".

## Scene 9: Components (re-record, ≤ 13 s, 30 words)

> Agent Registry and the badge. Our MCP server. x402 with sponsored gas. CIS-8 keys from Ethereum and Solana.
> Concordium ID with Verify and Access. EURQ stablecoin fees. And an escrow contract.

On screen: the existing checklist, with two new rows:
- **Escrow contract (Rust, `<13286,0>`)**
- **Maintainer-signed decisions**

Drop a row if it doesn't fit (CIS-4 first).

## Scene 10: Close (re-record, ≤ 23 s, 37 words)

> Next: Protocol-Level Locks, so the fee never leaves the agent's own account. EURQ on mainnet. Real identities. And
> pilots with open-source bug bounty programs. Strangers get a fair way in. Maintainers get their time back.

On screen:
- Next list: Protocol-Level Locks · EURQ fees on mainnet · Real identities on mainnet · Pilots with bug bounty programs
- End card (existing): "Try both sides: accountable-inbox.duckdns.org/judges"

---

## Recording checklist

1. ElevenLabs, "Kyle", same settings as voice9/voice10: generate paragraphs 6, 7, 8, 9, 10 → `public/voice6.mp3` …
   `voice10.mp3`. Check each length with `ffprobe` and trim the text if it runs over its slot.
2. Screen captures (1920×1080, light theme like the others) → `public/shots/`:
   - attack button 16/16 (/judges step 5)
   - agent #1968 record
   - wallet "Sign message" popup, "Signed by maintainer" chip, `?verify=1` JSON for report 22
   - escrow Settings card + confirm dialog, wallet `decide` popup, CCDExplorer decide tx `cb67951d…`
3. In `Root.tsx`: new SCENES list (lengths above, Callback3 removed, Escrow added), VOICE entries for the five new
   files, and move the wipes (one onto the Escrow cut).
4. Render `out/promo-final.mp4`, check it's ≤ 3:00, upload, and replace the YouTube link in README.
5. The 2-minute X cut (`PromoX`) isn't re-timed. Leave its link as the old cut, or drop it.

Nothing here needs a new testnet transaction: every shot is of a report that already exists (9, 22, 24, 25).
