# 🎱 Your8Pool

A browser-based **online 8-ball pool** game inspired by Miniclip's *8 Ball Pool*, written in plain JavaScript (Node.js + Canvas, no build step). The challenge areas are **Cambodian provinces and their landmark temples**, from Wat Phnom to Angkor Wat.

- **Online 1v1** at eight Cambodian venues with entry fees, prize pots, XP and level unlocks (each venue has its own cloth colour and brass nameplate)
- **Pro 8-ball rules** like the original: open table, groups, fouls with ball-in-hand, **called pocket for the 8-ball** (wrong pocket or scratch on the 8 loses)
- **Co-op Clear (Tonlé Sap)**: two players take turns to clear the whole rack within 40 shots and share the reward
- **Private rooms**: play a friend with a 6-character room code (1v1 or co-op). **Practice** mode is offline with no coins
- **Realistic table & balls**: a pre-rendered 3D table (wood-grain rails, brass pocket plates, cloth texture, lamp-lit felt, cushion shadows, deep pockets) and **per-pixel shaded balls that physically roll** (numbers and stripes rotate over the sphere), lamp highlights and shadows, pocket-drop animation, motion trails, cue strike & follow-through, filtered-noise sound
- Controls: aiming guideline with ghost ball & deflection lines, pull-back power bar, top/back/side **spin**, **fine-aim wheel**, ball-in-hand, ring shot-clock, quick chat, reconnect after disconnect
- **Cues with Force / Aim / Spin / Time stats** (Time adds shot-clock seconds), **Spin & Win** daily wheel, VS intro, rankings with win rate, match history
- **Sign in with Google** (client ID/secret configured in the admin UI) or username/password, **2FA** with any authenticator app
- **First account becomes the administrator**; new users need **admin approval**
- **Admin panel**: approve / add / remove users, reset passwords & 2FA, edit **name, username, level, XP, coins, wins/losses, cues, role**, end live matches (with refund), settings, audit log
- Landing page with a live self-playing table (toggle in admin settings), instant cache-busting on every server update

![Lobby - Challenge areas of Cambodia](docs/screenshots/lobby.png)

| Break in motion (balls rolling) | Online match at Wat Phnom | Landing page (live demo table) |
|---|---|---|
| ![Break](docs/screenshots/break-motion.png) | ![Match](docs/screenshots/match-wat-phnom.png) | ![Landing](docs/screenshots/landing.png) |

| Cues (Force/Aim/Spin/Time) | Admin - users | Admin - edit any player | Admin - Google SSO settings |
|---|---|---|---|
| ![Shop](docs/screenshots/shop.png) | ![Users](docs/screenshots/admin-users.png) | ![Edit user](docs/screenshots/admin-edit-user.png) | ![Settings](docs/screenshots/admin-settings.png) |

### Venues

| Venue (temple) | Province | Khmer | Entry | Prize | Level |
|---|---|---|---|---|---|
| Wat Phnom | Phnom Penh | វត្តភ្នំ · ភ្នំពេញ | 50 | 100 | 1 |
| Wat Sampov Pram | Kampot | វត្តសំពៅប្រាំ · កំពត | 100 | 200 | 1 |
| Wat Ek Phnom | Battambang | វត្តឯកភ្នំ · បាត់ដំបង | 250 | 500 | 2 |
| Sambor Prei Kuk | Kampong Thom | សំបូរព្រៃគុក · កំពង់ធំ | 500 | 1,000 | 3 |
| Banteay Chhmar | Banteay Meanchey | បន្ទាយឆ្មារ · បន្ទាយមានជ័យ | 1,000 | 2,000 | 4 |
| Prasat Preah Vihear | Preah Vihear | ប្រាសាទព្រះវិហារ · ព្រះវិហារ | 2,500 | 5,000 | 5 |
| Bayon | Siem Reap | ប្រាសាទបាយ័ន · សៀមរាប | 10,000 | 20,000 | 8 |
| Angkor Wat | Siem Reap | អង្គរវត្ត · សៀមរាប | 50,000 | 100,000 | 12 |

Table ids from earlier versions (`downtown`, `london`, `sydney`, `moscow`, `tokyo`, `vegas`) still resolve to the venue with the same entry fee, so old match history and clients keep working.

---

## Quick start (local development - no Docker)

```powershell
npm install
$env:PORT=3000; $env:DATA_DIR="./data-dev"; npm run dev    # auto-restarts on file changes
# open http://localhost:3000  -> create the first account (it becomes admin)
npm test                                                   # runs all tests + writes test-reports/
```

Requires **Node.js ≥ 22.13** (uses the built-in `node:sqlite`, so there are no native dependencies).

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `80` | HTTP port (container listens on 80) |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | SQLite database folder |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Which proxies may set `X-Forwarded-*` (tunnel/reverse proxy) |
| `AUTH_RATE_LIMIT` | `40` | Auth attempts per IP per 10 minutes |

## Deployment (Docker)

The image is **built locally from this source** (`build:` + `pull_policy: build`, only the official `node:24-alpine` base is used - no prebuilt application images are pulled). No ports are published on the host; the container listens on port **80** inside the external Docker network **`tunnel_net`** (e.g. shared with a Cloudflare Tunnel container). There is no auto-updater.

```bash
docker network create tunnel_net      # once, if it does not exist yet
docker compose up -d --build
# point your tunnel at http://your8pool:80
```

Data lives in the `your8pool_data` volume (`/data/your8pool.db`). The container runs as the non-root `node` user with `no-new-privileges`.

## Google Sign-In setup

1. Sign in as the admin → **Admin → Settings**.
2. In Google Cloud Console → *APIs & Services → Credentials* create an **OAuth client ID** of type *Web application*.
3. Add the **Authorized redirect URI** shown in the settings page (e.g. `https://pool.example.com/api/auth/google/callback`). If the app sits behind a proxy that changes the host, set **Public base URL**.
4. Paste the **Client ID** and **Client secret**, save. The *Continue with Google* button appears on the login page. The secret is write-only (never sent back to the browser).

---

## System structure

```mermaid
flowchart LR
  subgraph Browser
    L[landing.html] --> LG[login.html + login.js]
    LG --> APP[app.html]
    APP --> UI[app.js<br/>lobby / shop / profile / HUD]
    APP --> ADM[admin.js<br/>admin panel]
    APP --> GAME[game.js<br/>3D table + ball shader + input]
    APP --> VEN[venues.js<br/>temple silhouettes]
    GAME --> SH1[shared/physics.js<br/>shared/rules.js<br/>shared/constants.js]
  end
  subgraph Server[Node.js server]
    EX[Express app.js<br/>helmet CSP, CSRF guard,<br/>rate limit, cache headers]
    EX --> AUTH[routes/auth.js<br/>password, 2FA, Google OAuth]
    EX --> ME[routes/me.js<br/>profile, shop, daily, leaderboard]
    EX --> ADMR[routes/admin.js<br/>users, settings, matches, audit]
    IO[Socket.IO realtime.js<br/>queues, rooms, matches, timers]
    IO --> SH2[shared/physics.js + rules.js<br/>authoritative simulation]
    AUTH & ME & ADMR & IO --> DB[(SQLite node:sqlite<br/>users, sessions, settings,<br/>matches, audit_log)]
    ADMR <-- hub --> IO
  end
  UI -- REST /api + X-Requested-With --> EX
  UI <-- WebSocket --> IO
  AUTH -- token exchange --> G[Google OAuth / OIDC]
```

```
server/   app.js (bootstrap, security, pages) · db.js · session.js · totp.js · realtime.js · routes/{auth,me,admin}.js · views/*.html
shared/   physics.js (deterministic engine) · rules.js (8-ball incl. called pocket + co-op rules) · constants.js (Cambodian venues, cues, XP, Spin & Win)
public/   css/style.css · js/{common,login,app,game,venues,admin,landing}.js · img/
tests/    physics · rules · constants · totp · api · realtime · security        scripts/run-tests.js → test-reports/
```

## Workflows

### Registration, first admin & approval

```mermaid
sequenceDiagram
  actor U as User
  participant S as Server
  participant DB as SQLite
  actor A as Admin
  U->>S: POST /api/auth/register
  S->>DB: BEGIN IMMEDIATE; COUNT(users)
  alt first user ever
    S->>DB: INSERT role=admin, approved=1
  else
    S->>DB: INSERT role=user, approved=0
    S-->>A: socket admin:refresh (new pending user)
  end
  S-->>U: session cookie (HttpOnly, SameSite=Lax)
  U->>S: any game action
  S-->>U: 403 "waiting for admin approval" (pending page shown)
  A->>S: PATCH /api/admin/users/:id {approved:true}
  S-->>U: socket "me" {approved:true} → lobby unlocks live
```

### Login with password + 2FA

```mermaid
sequenceDiagram
  actor U as User
  participant S as Server
  U->>S: POST /api/auth/login {username,password}
  S->>S: bcrypt compare (dummy hash if user missing), rate limit
  alt 2FA enabled
    S-->>U: {twofa:true, ticket} (5 min, 5 attempts)
    U->>S: POST /api/auth/login/2fa {ticket, code}
    S->>S: TOTP verify ±30 s, reject reused time-step
  end
  S-->>U: Set-Cookie sid (random 256-bit, stored as SHA-256)
```

### Google SSO

```mermaid
sequenceDiagram
  actor U as User
  participant S as Server
  participant G as Google
  U->>S: GET /api/auth/google/start
  S-->>U: 302 to Google (state + nonce, g_state cookie)
  U->>G: consent
  G-->>U: 302 /api/auth/google/callback?code&state
  U->>S: callback (state must match cookie + server map)
  S->>G: POST token endpoint (code, client secret)
  G-->>S: id_token
  S->>S: check iss, aud=client ID, exp, nonce, email_verified
  alt known google_sub
    S-->>U: session (or 2FA step if enabled)
  else new
    S->>S: create user (first = admin, else pending approval)
    S-->>U: session → /app
  end
```

### Matchmaking & entry fee

```mermaid
sequenceDiagram
  actor P1
  actor P2
  participant RT as realtime.js
  participant DB
  P1->>RT: queue:join {tableId}
  RT->>RT: check approved, level ≥ min, coins ≥ fee
  RT-->>P1: queued
  P2->>RT: queue:join {tableId}
  RT->>DB: TX: coins -= fee for both (guarded), INSERT match 'live'
  RT-->>P1: match:start
  RT-->>P2: match:start
  Note over RT: private rooms: room:create → code → room:join (same flow)
```

### Shot (server-authoritative physics)

```mermaid
sequenceDiagram
  actor S as Shooter
  participant RT as Server
  actor O as Opponent
  S-->>O: match:aim (cue angle / power / ball-in-hand position, relayed ≤40/s)
  S->>RT: match:shot {angle, power, spin, cueX/Y, calledPocket}
  RT->>RT: validate turn, not moving, ranges, cue placement
  RT->>RT: prepareShot → velocities; simulate (physics.js); applyShot (rules.js)
  RT-->>S: match:shot {startBalls, prepared, state, durationMs}
  RT-->>O: match:shot (same)
  S->>S: animate same deterministic sim, snap to server state
  O->>O: animate, snap to server state
  RT->>RT: start 30 s shot clock after animation (timeout = foul, ball in hand)
  opt game over
    RT->>RT: finishMatch (pot to winner / co-op reward)
  end
```

### 8-ball rules (PvP)

```mermaid
flowchart TD
  S0{Group cleared?<br/>target is the 8} -- yes --> CALL[Shooter must tap a pocket<br/>to call the 8-ball - server rejects the shot otherwise]
  CALL --> A
  S0 -- no --> A[Shot result]
  A --> B{Cue potted / nothing hit /<br/>wrong group first / no cushion?}
  B -- foul --> F[Opponent turn + ball in hand]
  B -- legal --> C{8-ball potted?}
  C -- yes, on break --> R[Respot 8]
  C -- yes, group cleared, no foul,<br/>in the called pocket --> W[Shooter wins]
  C -- yes, wrong pocket / early / foul --> L[Shooter loses]
  C -- no --> D{Table open and a ball potted?}
  D -- yes --> G[Assign solids / stripes]
  D --> E{Own ball potted?}
  G --> E
  E -- yes --> K[Shooter continues]
  E -- no --> T[Opponent turn]
```

The shot clock is 30 s plus the equipped cue's **Time** stat (Standard +0 s … Angkor Legend +5 s).

### Rendering pipeline (realistic rolling)

```mermaid
flowchart LR
  subgraph Once per resize / venue
    T1[Wood rails + grain + lacquer + bevels] --> T2[Brass pocket plates, diamonds,<br/>venue nameplate]
    T2 --> T3[Cloth colour + grain noise +<br/>lamp light pools + vignette]
    T3 --> T4[Cushions with nose highlight,<br/>cast shadows, deep pockets]
    T4 --> L[(Table layer canvas)]
  end
  subgraph Every frame
    SIM[Deterministic sim step<br/>same as server] --> ROT[Orientation update<br/>ω = ẑ × v / R per ball]
    ROT --> SH[Per-pixel sphere shader:<br/>stripe band + number disks in ball space,<br/>Blinn-Phong from 2 lamps, felt bounce]
    SH --> DRAW[Draw: table layer → lamp shadows →<br/>pocket drops → balls + trails → guide → cue]
    L --> DRAW
  end
```

Ball sprites are cached and only re-shaded when a ball rotates or moves under a different lamp angle. In background tabs (where `requestAnimationFrame` is paused) pending shots are fast-forwarded so turn and result state stay current.

### Co-op Clear

```mermaid
flowchart LR
  S[Shot] --> T[Turn always passes to partner]
  S --> F{Scratch / no hit?} -- yes --> P[+1 penalty shot, ball in hand]
  S --> E{8-ball potted?}
  E -- all 15 cleared, no scratch --> W[Success: both get 200 + 10 × shots left]
  E -- too early --> X[Run failed]
  S --> M{shots ≥ 40} -- yes --> X
```

### Match end, disconnects & admin actions

```mermaid
flowchart TD
  R[Resign] --> FIN
  D[Socket disconnect] --> G[30 s grace: opponent sees 'disconnected'] -->|reconnect| RJ[match:start rejoined]
  G -->|timeout| FIN
  AE[Admin: End & refund] --> AB[Refund fees, status aborted]
  AD[Admin: remove user / reset password] --> K[Sessions revoked, socket kicked, match forfeited]
  FIN[finishMatch TX: coins, XP, wins/losses, match row] --> O[match:over → result modal → lobby]
  RS[Server restart] --> REF[Startup: live matches refunded & marked aborted]
```

### Admin user management

```mermaid
flowchart LR
  A[Admin panel] --> U[Users tab]
  U --> AP[Approve / revoke]
  U --> ED[Edit name, username, level→XP, coins,<br/>W/L, cues, role]
  U --> AD[Add user]
  U --> RM[Remove user]
  U --> RP[Reset password → shown once]
  U --> R2[Reset 2FA]
  A --> ST[Settings: Google ID/secret, public URL,<br/>landing page, sign-ups, starting coins]
  A --> LM[Live matches: end & refund]
  A --> AL[Audit log]
  ED & RM & RP & R2 & ST --> LOG[(audit_log)]
  ED --> PUSH[socket 'me' → player's screen updates live]
```

Guards: the last admin can't be demoted/removed, admins can't delete or unapprove themselves, every change is validated server-side and audited.

### Cache busting / instant updates

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server
  Note over S: startup: BUILD_ID = sha256(public/, shared/, views/)
  B->>S: GET /app
  S-->>B: HTML (Cache-Control: no-store) with /js/app.js?v=BUILD_ID
  B->>S: assets (Cache-Control: no-cache + ETag → always revalidated)
  S-->>B: socket hello {version}
  Note over B: version ≠ page version → location.reload()
  B->>S: /api/version every 60 s and on tab focus
```

## Security

- Passwords: bcrypt (cost 11), constant-time dummy compare for unknown users; sessions are random 256-bit tokens stored hashed, `HttpOnly; SameSite=Lax; Secure` (behind HTTPS).
- CSRF: every state-changing `/api` call requires `X-Requested-With: your8pool` **and** a same-origin `Origin`; WebSocket handshakes check origin and session.
- Helmet CSP (`script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), `nosniff`, `Referrer-Policy: same-origin`, no `X-Powered-By`.
- Rate limiting on all auth endpoints; 2FA tickets expire after 5 min / 5 attempts; TOTP replay protection.
- Parameterised SQL everywhere, strict input validation (usernames, display names stripped of `<>`/control characters, numeric ranges); JSON body limit 32 KB; no stack traces in responses.
- Game integrity: physics and rules run **on the server**; clients only send aim parameters. Coins move inside DB transactions with guards (`coins >= fee`).
- Google client secret is write-only; password hashes and TOTP secrets are never returned by any API.
- `npm audit --omit=dev` is part of every test run.

## Tests

Run `npm test` - it runs every suite with Node's built-in test runner plus `npm audit`, and saves a Markdown report to [`test-reports/`](test-reports/) (`latest.md` + a timestamped copy, `latest.json`).

| Suite | Cases | Covers |
|---|---|---|
| `physics.test.js` | 8 | rack, determinism, corner/side pots, draw & follow spin, placement validation, 120-shot fuzz (no ball escapes), ray-cast, input clamping |
| `rules.test.js` | 15 | break, groups, scratch, wrong ball, no-rail, 8-ball win/loss/respot, **called pocket**, timeout, co-op success/failure/penalties, practice |
| `constants.test.js` | 4 | Cambodian venues with Khmer names, **legacy table ids keep their fees**, cue Time stat → shot clock, Spin & Win values |
| `totp.test.js` | 3 | RFC 6238 vectors, window, replay rejection |
| `api.test.js` | 15 | first-user admin, pending lock-out, login/logout, daily reward, shop, admin edit level/coins/name/cues, last-admin guard, add/remove/reset password, full 2FA flow, settings secrecy & landing toggle, Google SSO (mocked token endpoint, state/CSRF checks), audit log |
| `realtime.test.js` | 11 | pending users blocked, live approval push, table locks, matchmaking & fees, turn/shot validation, aim relay, chat, reconnect/rejoin, resign payout, private co-op room, admin end & refund, kicked on delete |
| `security.test.js` | 15 | headers/CSP, cookie flags, CSRF, authz on every admin route, mass assignment, secret leakage, XSS, injection, malformed bodies, forged sessions, path traversal, WebSocket auth/origin, cache headers, brute-force rate limit, pending users blocked |

**Latest result: 71 / 71 passed, `npm audit`: 0 vulnerabilities** - see [`test-reports/latest.md`](test-reports/latest.md).

### Backward compatibility

Database changes are additive (`CREATE TABLE IF NOT EXISTS`, default settings inserted with `INSERT OR IGNORE`, `schema_version` table for future migrations). API responses only add fields. Run `npm test` after every feature change; the report is written to `test-reports/` each time.
