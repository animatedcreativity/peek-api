# peek-api

A small token-authed HTTP API that takes browser screenshots and runs scripted interactions, powered by [Playwright](https://playwright.dev).

Designed for teams who want a single endpoint to drop into their tooling — visual diffs, smoke tests, regression checkers, dashboard renderers — without each project re-wiring its own headless browser.

---

## Features

- **Single screenshot** with viewport / device emulation, scroll, wait conditions, full-page or fold, PNG / JPEG / PDF.
- **Scripted interactions** — chain `goto / scroll / click / hover / fill / press / drag / tap / wait / eval` steps before the final capture.
- **Device presets** — every preset Playwright ships (`iPhone 14`, `Pixel 7`, `iPad Pro 11`, etc.) plus custom `{width, height, deviceScaleFactor, isMobile, hasTouch}`.
- **Bearer-token auth** with a per-token label.
- **Concurrency cap + queue** — N jobs in flight, the rest wait. Single shared headless browser; per-request fresh context (clean cookies, storage).
- **Streaming binary response** — no base64 padding, content-type set correctly.
- **Health endpoint** + device list endpoint.

---

## Install

```bash
git clone https://github.com/animatedcreativity/peek-api.git
cd peek-api
npm install
npx playwright install --with-deps chromium

# generate token(s)
npm run gen-token -- admin

# launch
node server.js
# peek-api listening on 127.0.0.1:3040 (max 3 concurrent jobs)
```

Front it with nginx + TLS for public exposure.

---

## API

All POST endpoints accept JSON bodies. Token via:
- `Authorization: Bearer <token>` header (preferred), or
- `?token=<token>` query, or
- `token` field in the JSON body.

### `GET /health`

```json
{ "ok": true, "in_flight": 0, "queued": 0, "max": 3 }
```

### `GET /devices`

Returns the array of all Playwright device preset names you can pass as `viewport`.

### `POST /screenshot`

Take a single screenshot.

```json
{
  "url": "https://example.com",
  "viewport": "iPhone 14",
  "fullPage": true,
  "format": "png",
  "waitFor": { "networkIdle": true }
}
```

Custom viewport:

```json
{
  "url": "https://example.com",
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 2 },
  "fullPage": false,
  "format": "jpeg",
  "quality": 80
}
```

Wait conditions (`waitFor`):
- a number — wait that many ms
- a string — wait for that selector (visible)
- `{ "selector": "...", "state": "visible|hidden|attached|detached" }`
- `{ "networkIdle": true }`
- `{ "ms": 1500 }`

Response: raw image (or PDF) bytes with the right Content-Type.

### `POST /interact`

Same options as `/screenshot` plus a `steps` array. Steps run in order, then a screenshot is taken.

```json
{
  "url": "https://example.com",
  "viewport": "iPhone 14",
  "steps": [
    { "action": "wait", "selector": ".cookie-banner button" },
    { "action": "click", "selector": ".cookie-banner button" },
    { "action": "scroll", "y": 800 },
    { "action": "hover", "selector": ".pricing-card" },
    { "action": "wait", "ms": 400 },
    { "action": "fill", "selector": "input[name='email']", "value": "demo@example.com" },
    { "action": "press", "key": "Tab" }
  ],
  "fullPage": true
}
```

#### Step actions

| action | fields |
|---|---|
| `goto` | `url`, optional `waitUntil` |
| `scroll` | `x`, `y` OR `selector` (scrolls into view) |
| `click` | `selector`, optional `button`, `clickCount`, `position` |
| `hover` | `selector`, optional `position` |
| `fill` | `selector`, `value` |
| `press` | `key` |
| `drag` | `from: {selector}` + `to: {selector}` OR `from: {x,y}` + `to: {x,y}` (+ `steps`) |
| `tap` | `selector`, optional `position` (mobile contexts) |
| `wait` | `selector` OR `networkIdle: true` OR `ms: N` |
| `eval` | `script` (JS string evaluated in page context) |

---

## Examples

### curl

```bash
TOKEN=...
curl -fsS -X POST https://your-host/screenshot \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com","viewport":"iPhone 14","fullPage":true}' \
  -o shot.png
```

### Node

```js
const res = await fetch('https://your-host/interact', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    url: 'https://app.example.com/login',
    viewport: { width: 1280, height: 720 },
    steps: [
      { action: 'fill', selector: '#email', value: 'demo@example.com' },
      { action: 'fill', selector: '#password', value: 'hunter2' },
      { action: 'click', selector: 'button[type=submit]' },
      { action: 'wait', selector: '.dashboard' },
    ],
    fullPage: true,
  }),
})
const buf = Buffer.from(await res.arrayBuffer())
require('fs').writeFileSync('login.png', buf)
```

---

## Configuration

Environment variables:

| var | default | meaning |
|---|---|---|
| `PORT` | `3040` | listen port |
| `HOST` | `127.0.0.1` | listen host (use `0.0.0.0` to expose, but always front with nginx + auth) |
| `MAX_CONCURRENT` | `3` | parallel browser jobs |
| `NAV_TIMEOUT_MS` | `30000` | per-page navigation timeout |
| `ACTION_TIMEOUT_MS` | `10000` | per-step action timeout |

### systemd

```ini
[Unit]
Description=peek-api
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/peek-api
Environment=NODE_ENV=production
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
```

### nginx (TLS termination + websocket-not-needed)

```nginx
server {
    listen 443 ssl http2;
    server_name peek.your-domain.com;

    ssl_certificate /etc/letsencrypt/live/peek.your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/peek.your-domain.com/privkey.pem;

    client_max_body_size 1M;

    location / {
        proxy_pass http://127.0.0.1:3040;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 90s;
    }
}
```

---

## Notes

- Each request gets a fresh browser context, so cookies / storage / cache from one job never leak into another.
- The shared browser process is auto-relaunched if it crashes.
- For genuinely heavy workloads (hundreds of QPS), put it behind a load balancer and run multiple peek-api instances on different ports.
- Don't expose without `MAX_CONCURRENT` set to a sane number — Chromium is heavy.

---

## License

MIT
