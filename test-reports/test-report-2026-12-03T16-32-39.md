# Your8Pool test report

- **Date:** 2026-12-03T16:32:39.173Z
- **Node:** v26.13.0
- **Result:** ✅ **PASSED** - 77/77 passed, 0 failed, 0 skipped (25.2 s)

## Suites

| Suite | Passed | Failed |
|---|---|---|
| `tests/api.test.js` | 15 | 0 |
| `tests/bot.test.js` | 5 | 0 |
| `tests/constants.test.js` | 5 | 0 |
| `tests/physics.test.js` | 8 | 0 |
| `tests/realtime.test.js` | 11 | 0 |
| `tests/rules.test.js` | 15 | 0 |
| `tests/security.test.js` | 15 | 0 |
| `tests/totp.test.js` | 3 | 0 |

## Security checks

- `npm audit --omit=dev`: critical 0, high 0, moderate 0, low 0
- Automated security tests: see `tests/security.test.js` (15 passed)

## Test cases

### api.test.js

- ✅ first registered user becomes approved admin
- ✅ later users are pending and cannot perform actions
- ✅ duplicate usernames and invalid input are rejected
- ✅ login with password, wrong password rejected, logout clears session
- ✅ admin approves a user, who can then collect the daily reward once
- ✅ shop: buy and equip a cue, insufficient coins rejected
- ✅ admin can modify name, level, coins, stats, cues and role
- ✅ last admin cannot be demoted or deleted; admin cannot delete self
- ✅ admin adds a user (approved) and resets their password
- ✅ admin removes a user
- ✅ 2FA: setup, enable, login requires code, replay rejected, admin reset
- ✅ settings: Google secret is write-only, landing page can be toggled
- ✅ Google SSO: state check, token exchange, account creation (pending)
- ✅ leaderboard and history endpoints respond
- ✅ admin audit log records actions

### bot.test.js

- ✅ bot pots a makeable ball with its own group and keeps the turn
- ✅ bot calls a pocket on the 8-ball and wins with it
- ✅ a full bot-vs-bot frame finishes with only legal cue-ball placements
- ✅ bot names look like real people and avoid names already in use
- ✅ realtime: a computer player fills the seat when nobody else is searching

### constants.test.js

- ✅ venues are Cambodian provinces with temples, sorted by stake
- ✅ legacy table ids still resolve with the same entry fee (backward compatible)
- ✅ cue Time stat extends the shot clock; old cue ids are kept
- ✅ Spin & Win wheel values stay within the daily range
- ✅ every venue has a bundled photo with a Creative Commons credit

### physics.test.js

- ✅ rack has 16 balls with no overlaps, 8-ball in the middle
- ✅ simulation is deterministic for the same prepared shot
- ✅ pots a ball into a corner pocket and a side pocket
- ✅ back spin draws the cue ball back, top spin follows through
- ✅ cue-ball placement validation
- ✅ fuzz: balls never escape the table without being potted
- ✅ raycast finds the first ball on the aim line
- ✅ prepareShot clamps power and spin, honours cue stats

### realtime.test.js

- ✅ pending users can connect but cannot queue
- ✅ approval is pushed live to the connected user
- ✅ level-locked and unaffordable tables are rejected
- ✅ two players are matched, entry fee deducted
- ✅ only the player on turn can shoot; invalid shots rejected; aim is relayed
- ✅ chat is relayed and sanitised
- ✅ rejoin after reconnect restores the match
- ✅ resign gives the pot to the opponent
- ✅ private co-op room via code, admin can end the match
- ✅ admin ending a paid match refunds both fees
- ✅ deleting a user kicks their socket

### rules.test.js

- ✅ break without pot passes turn, no foul
- ✅ potting on the break keeps the turn and leaves the table open
- ✅ 8-ball on the break is respotted
- ✅ first legal pot after the break assigns groups
- ✅ scratch is a foul: opponent gets ball in hand, cue ball respotted
- ✅ hitting the wrong group first is a foul
- ✅ no ball hit and no cushion after contact are fouls
- ✅ potting the 8-ball early loses the game
- ✅ potting the 8-ball after clearing your group wins
- ✅ potting the 8-ball with a scratch loses even when cleared
- ✅ timeout passes the turn with ball in hand
- ✅ co-op: turns alternate every shot and clearing the table succeeds
- ✅ co-op: 8-ball too early fails, fouls cost an extra shot, shot limit fails
- ✅ practice mode keeps the same player and has no shot limit
- ✅ called pocket: 8-ball must drop in the nominated pocket

### security.test.js

- ✅ security headers: CSP, frame-ancestors, nosniff, referrer policy, no x-powered-by
- ✅ session cookie is HttpOnly + SameSite=Lax and not readable by scripts
- ✅ CSRF: state-changing requests need the custom header and same origin
- ✅ authorization: anonymous gets 401, non-admin gets 403 on every admin endpoint
- ✅ users cannot escalate via profile endpoints (mass assignment)
- ✅ sensitive fields never leak (password hash, TOTP secret, Google secret)
- ✅ XSS: display names are stripped of markup characters
- ✅ injection: SQL-like usernames are rejected by validation, login is parameterised
- ✅ malformed and oversized bodies are rejected cleanly
- ✅ forged / expired session tokens are rejected
- ✅ path traversal on static files is blocked
- ✅ websocket: requires a valid session and same origin
- ✅ cache: HTML is no-store and asset URLs carry the build version
- ✅ brute force: auth endpoints are rate limited
- ✅ pending users are blocked from every gameplay action

### totp.test.js

- ✅ base32 round trip
- ✅ RFC 6238 SHA1 test vectors (6-digit truncation)
- ✅ verify accepts current code, +-1 window, rejects replay and garbage

