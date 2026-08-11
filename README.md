# SkyTransit V7 Beta

SkyTransit is a mobile-first Sun/Moon aircraft-transit predictor. V7 Beta adds a public product page, free beta registration and login, a Beta Access gate, and a server-protected `/app` Pro experience.

## V7 access model

- `/` is the public landing page, including placeholders for real app screenshots.
- `/beta-access` provides free beta registration and login.
- `/app` and live data APIs require a valid signed session.
- Passwords for beta users are salted and hashed with Node.js `scrypt` before storage.
- Sessions are short, signed, seven-day `HttpOnly`/`SameSite=Strict` cookies. Production cookies are also `Secure`.
- `erdeikrisztian95@gmail.com` is the reserved admin identity. Its role is assigned only after a successful server-side comparison with `ADMIN_PASSWORD`; the admin password is never stored in this repository.

## Run locally

Requires Node.js 18+.

```bash
npm start
```

Open `http://localhost:8787`. In local development, a random session secret is created at each start, so existing sessions intentionally expire when the process restarts.

## Required Render environment variables

Set these in **Render → Service → Environment**. Never commit their values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Yes | Password for `erdeikrisztian95@gmail.com`. Use a unique password of at least 16 characters. |
| `SESSION_SECRET` | Yes | Stable random secret, ideally 32+ bytes, used to sign sessions. Changing it signs everyone out. |
| `NODE_ENV` | Yes | Set to `production` so secure production behavior is enforced. |
| `USER_DATA_FILE` | Recommended | Path to persistent user storage, e.g. `/var/data/users.json`. |

For beta accounts to survive Render deploys/restarts, attach a Render persistent disk mounted at `/var/data` and set `USER_DATA_FILE=/var/data/users.json`. Without a persistent disk, the service still works, but beta registrations stored on the ephemeral filesystem can be lost on redeploy.

## Render service settings

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`

## Tests

```bash
npm test
```

The suite covers math helpers, public landing access, the protected `/app` redirect, registration, password non-disclosure, signed sessions, the reserved admin flow, logout, and authentication on live app APIs.

## Prediction disclaimer

Aircraft movement is extrapolated from the latest ADS-B position, speed, track, and vertical rate. Turns, wind, delayed data, missing data, and GPS error can move the real transit away from the predicted line. Never observe or photograph the Sun through optical equipment without a suitable certified solar filter.
