import express from 'express'
import { chromium, devices } from 'playwright'
import { rename, mkdir, readFile, rmdir, writeFile, unlink } from 'fs/promises'
import { fileURLToPath, URL as NodeURL } from 'url'
import { dirname, join, extname } from 'path'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import https from 'https'
import http from 'http'
import { SocksProxyAgent } from 'socks-proxy-agent'

import { pool, q, q1 } from './db.js'
import {
  hashPassword, verifyPassword, createSession, destroySession,
  loadSessionUser, readSessionCookie, setSessionCookie, clearSessionCookie,
  requireUser,
} from './auth.js'
import { newRunId, ensureRunsDir, persistRun, listRuns, getRun, deleteRun } from './runs.js'
import { renderLogin, renderTimeline, renderRun, renderNew, renderProjects } from './ui.js'
import { mountMcp } from './mcp.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PORT = process.env.PORT ? Number(process.env.PORT) : 3040
const HOST = process.env.HOST || '127.0.0.1'
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 3)
const NAV_TIMEOUT_MS = Number(process.env.NAV_TIMEOUT_MS || 30000)
const ACTION_TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS || 10000)
// Heavy pages (canvas, 3D, large image preload) need a longer screenshot budget than
// the default 10s action timeout — chromium has to reach a paintable steady state.
const SCREENSHOT_TIMEOUT_MS = Number(process.env.SCREENSHOT_TIMEOUT_MS || 30000)
const RUNS_DIR = process.env.RUNS_DIR || join(__dirname, 'runs')
// Outbound egress proxy for chromium. When set, target sites see the proxy's IP
// rather than the host running peek-api. Defaults to a loopback SOCKS5 endpoint;
// set PROXY_URL= (empty) to disable.
const PROXY_URL = process.env.PROXY_URL ?? 'socks5://127.0.0.1:1080'

await ensureRunsDir(RUNS_DIR)

// --- token cache (project tokens live in MySQL) ---
let tokenIndex = new Map()
async function loadTokens() {
  const rows = await q('SELECT id, label, token FROM projects')
  tokenIndex = new Map(rows.map(r => [r.token, { id: r.id, label: r.label }]))
}
await loadTokens()
// refresh occasionally so newly-added project tokens become valid without restart
setInterval(() => loadTokens().catch(e => console.error('token reload failed:', e.message)), 30_000)

// Download a URL through the configured SOCKS proxy (if any), with redirect + size + timeout caps.
// Used by the upload step so files fed into pages also exit via the proxy.
const UPLOAD_MAX_BYTES = Number(process.env.UPLOAD_MAX_BYTES || 25 * 1024 * 1024)
const UPLOAD_TIMEOUT_MS = Number(process.env.UPLOAD_TIMEOUT_MS || 20000)
const UPLOAD_MAX_REDIRECTS = 4
async function downloadThroughProxy(targetUrl, hops = 0) {
  if (hops > UPLOAD_MAX_REDIRECTS) throw new Error('upload: too many redirects')
  const u = new NodeURL(targetUrl)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('upload.url must be http(s)')
  const isHttps = u.protocol === 'https:'
  const lib = isHttps ? https : http
  const opts = {
    method: 'GET',
    hostname: u.hostname,
    port: u.port || (isHttps ? 443 : 80),
    path: (u.pathname || '/') + (u.search || ''),
    headers: { 'user-agent': 'peek-api/0.2 upload-fetcher', accept: '*/*' },
    timeout: UPLOAD_TIMEOUT_MS,
  }
  if (PROXY_URL && /^socks/i.test(PROXY_URL)) opts.agent = new SocksProxyAgent(PROXY_URL)
  return new Promise((resolve, reject) => {
    const req = lib.request(opts, (res) => {
      const code = res.statusCode || 0
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume()
        const next = new NodeURL(res.headers.location, targetUrl).toString()
        return downloadThroughProxy(next, hops + 1).then(resolve, reject)
      }
      if (code !== 200) {
        res.resume()
        return reject(new Error('upload fetch HTTP ' + code))
      }
      const chunks = []
      let total = 0
      res.on('data', (c) => {
        total += c.length
        if (total > UPLOAD_MAX_BYTES) {
          req.destroy(new Error(`upload exceeds UPLOAD_MAX_BYTES (${UPLOAD_MAX_BYTES})`))
          return
        }
        chunks.push(c)
      })
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks), mime: res.headers['content-type'] || 'application/octet-stream' }))
      res.on('error', reject)
    })
    req.on('timeout', () => { req.destroy(new Error('upload fetch timeout')) })
    req.on('error', reject)
    req.end()
  })
}

const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'application/pdf': '.pdf' }
function pickUploadExt(srcUrl, mime) {
  try {
    const path = new NodeURL(srcUrl).pathname
    const ext = extname(path).toLowerCase()
    if (ext && /^\.[a-z0-9]{1,8}$/.test(ext)) return ext
  } catch {}
  const baseMime = String(mime || '').split(';')[0].trim().toLowerCase()
  return MIME_EXT[baseMime] || '.bin'
}

// --- shared browser ---
let browser
async function getBrowser() {
  if (browser && browser.isConnected()) return browser
  const launchOpts = {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-software-rasterizer'],
  }
  if (PROXY_URL) launchOpts.proxy = { server: PROXY_URL }
  browser = await chromium.launch(launchOpts)
  console.log(`browser launched${PROXY_URL ? ` (egress via ${PROXY_URL})` : ' (direct egress)'}`)
  browser.on('disconnected', () => { browser = null })
  return browser
}

// --- concurrency gate ---
let inFlight = 0
const queue = []
function acquireSlot() {
  return new Promise(resolve => {
    if (inFlight < MAX_CONCURRENT) { inFlight++; resolve() }
    else queue.push(resolve)
  })
}
function releaseSlot() {
  inFlight = Math.max(0, inFlight - 1)
  const next = queue.shift()
  if (next) { inFlight++; next() }
}

// --- persistent browser sessions ---
const SESSION_IDLE_MS = Number(process.env.SESSION_IDLE_MS || 30 * 60 * 1000)
const SESSION_HARD_TTL_MS = Number(process.env.SESSION_HARD_TTL_MS || 8 * 60 * 60 * 1000)
// Per-request wall-clock budget. Must be below the fronting CDN's idle timeout
// (Cloudflare free is ~100s) so we 504 cleanly before they 502 the response.
const REQUEST_HARD_TIMEOUT_MS = Number(process.env.REQUEST_HARD_TIMEOUT_MS || 75000)
const sessions = new Map()

// Async mutex: serialize runs that target the same session so concurrent
// /screenshot calls don't race on the same page.
function makeMutex() {
  let chain = Promise.resolve()
  return async (fn) => {
    let release
    const next = new Promise(r => { release = r })
    const prev = chain
    chain = next
    try { await prev } catch {}
    try { return await fn() } finally { release() }
  }
}

async function reapSessions() {
  const now = Date.now()
  for (const [id, s] of sessions) {
    const expired = now > s.expiresAt || (now - s.lastUsedAt) > SESSION_IDLE_MS
    if (expired) {
      sessions.delete(id)
      try { await s.context?.close() } catch {}
    }
  }
}
setInterval(() => { reapSessions().catch(e => console.error('session reap failed:', e.message)) }, 60_000)

async function createBrowserSession({ project, viewport, cookies, localStorage }) {
  const b = await getBrowser()
  const v = resolveViewport(viewport)
  const ctxOpts = {
    viewport: v.viewport,
    deviceScaleFactor: v.deviceScaleFactor,
    isMobile: v.isMobile,
    hasTouch: v.hasTouch,
    userAgent: v.userAgent,
  }
  if (Array.isArray(localStorage) && localStorage.length) {
    const byOrigin = new Map()
    for (const item of localStorage) {
      if (!item || !item.origin || !item.key) continue
      if (!byOrigin.has(item.origin)) byOrigin.set(item.origin, [])
      byOrigin.get(item.origin).push({ name: item.key, value: String(item.value ?? '') })
    }
    ctxOpts.storageState = {
      cookies: [],
      origins: Array.from(byOrigin, ([origin, ls]) => ({ origin, localStorage: ls })),
    }
  }
  const context = await b.newContext(ctxOpts)
  if (Array.isArray(cookies) && cookies.length) await context.addCookies(cookies)
  const page = await context.newPage()
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)
  const id = randomBytes(16).toString('hex')
  const now = Date.now()
  const session = {
    id,
    context,
    page,
    projectId: project.id,
    viewportSpec: viewport ?? null,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: now + SESSION_HARD_TTL_MS,
    withLock: makeMutex(),
  }
  sessions.set(id, session)
  return session
}

async function closeBrowserSession(id) {
  const s = sessions.get(id)
  if (!s) return false
  sessions.delete(id)
  try { await s.context.close() } catch {}
  return true
}

// --- viewport resolution ---
function resolveViewport(spec) {
  if (!spec) return { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, userAgent: undefined }
  if (typeof spec === 'string') {
    // accept "1280x800"
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(spec.trim())
    if (m) return { viewport: { width: Number(m[1]), height: Number(m[2]) }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, userAgent: undefined }
    const dev = devices[spec]
    if (!dev) throw new Error(`unknown device preset: ${spec} (try "iPhone 14", "Pixel 7", "iPad Pro 11", or pass a {width,height} object or "1280x800")`)
    return { viewport: dev.viewport, deviceScaleFactor: dev.deviceScaleFactor, isMobile: dev.isMobile, hasTouch: dev.hasTouch, userAgent: dev.userAgent }
  }
  return {
    viewport: { width: Number(spec.width) || 1280, height: Number(spec.height) || 800 },
    deviceScaleFactor: Number(spec.deviceScaleFactor) || 1,
    isMobile: !!spec.isMobile,
    hasTouch: !!spec.hasTouch,
    userAgent: spec.userAgent,
  }
}

async function runJob({ url, viewport, fullPage = false, format = 'png', quality, steps = [], waitFor, recordVideo = false, runId, cookies = null, localStorage = null, session = null, httpCredentials = null }) {
  await acquireSlot()
  let context, page, ownsContext = false
  let videoFinalPath = null
  const uploadTmpFiles = []
  try {
    if (session) {
      // Reuse the persistent context + page from the session. Caller may set
      // `url` to navigate, or omit it to keep current page state.
      // recordVideo is ignored in session mode (Playwright requires recordVideo
      // to be set at context creation time).
      context = session.context
      page = session.page
    } else {
      ownsContext = true
      const b = await getBrowser()
      const v = resolveViewport(viewport)
      const ctxOpts = {
        viewport: v.viewport,
        deviceScaleFactor: v.deviceScaleFactor,
        isMobile: v.isMobile,
        hasTouch: v.hasTouch,
        userAgent: v.userAgent,
      }
      if (recordVideo && runId) {
        const videoDir = join(RUNS_DIR, runId.slice(0, 2), runId, '_video_tmp')
        await mkdir(videoDir, { recursive: true })
        ctxOpts.recordVideo = { dir: videoDir, size: v.viewport }
      }
      if (Array.isArray(localStorage) && localStorage.length) {
        // Group inbound items by origin so Playwright can pre-seed each origin's
        // localStorage at context creation (no manual navigation required).
        const byOrigin = new Map()
        for (const item of localStorage) {
          if (!item || !item.origin || !item.key) continue
          if (!byOrigin.has(item.origin)) byOrigin.set(item.origin, [])
          byOrigin.get(item.origin).push({ name: item.key, value: String(item.value ?? '') })
        }
        ctxOpts.storageState = {
          cookies: [],
          origins: Array.from(byOrigin, ([origin, ls]) => ({ origin, localStorage: ls })),
        }
      }
      if (httpCredentials && httpCredentials.username) ctxOpts.httpCredentials = { username: String(httpCredentials.username), password: String(httpCredentials.password ?? '') }
      context = await b.newContext(ctxOpts)
      if (Array.isArray(cookies) && cookies.length) {
        // Pass through to Playwright; it requires {url} OR {domain,path} per cookie.
        await context.addCookies(cookies)
      }
      page = await context.newPage()
      page.setDefaultTimeout(ACTION_TIMEOUT_MS)
      page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)
    }

    if (url) {
      await page.goto(url, { waitUntil: 'load' })
    }
    if (waitFor) {
      if (typeof waitFor === 'number') await page.waitForTimeout(waitFor)
      else if (typeof waitFor === 'string') await page.waitForSelector(waitFor)
      else if (waitFor.selector) await page.waitForSelector(waitFor.selector, { state: waitFor.state || 'visible' })
      else if (waitFor.networkIdle) await page.waitForLoadState('networkidle')
      else if (waitFor.ms) await page.waitForTimeout(waitFor.ms)
    }

    for (const step of steps) {
      await runStep(page, step, { uploadTmpFiles })
    }

    let out
    if (format === 'pdf') {
      const pdf = await page.pdf({ printBackground: true })
      out = { buffer: pdf, mime: 'application/pdf' }
    } else {
      const screenshotOpts = {
        fullPage,
        type: format === 'jpeg' ? 'jpeg' : 'png',
        animations: 'disabled',
        caret: 'hide',
        timeout: SCREENSHOT_TIMEOUT_MS,
      }
      if (format === 'jpeg' && quality) screenshotOpts.quality = Number(quality)
      const buf = await page.screenshot(screenshotOpts)
      out = { buffer: buf, mime: format === 'jpeg' ? 'image/jpeg' : 'image/png' }
    }

    if (ownsContext && recordVideo && page.video && runId) {
      const v = page.video()
      // close page first so the video file is finalized
      await page.close(); page = null
      const tmpPath = await v.path()
      const finalDir = join(RUNS_DIR, runId.slice(0, 2), runId)
      await mkdir(finalDir, { recursive: true })
      videoFinalPath = join(finalDir, 'video.webm')
      await rename(tmpPath, videoFinalPath)
      try { await rmdir(join(finalDir, '_video_tmp')) } catch {}
      out.videoPath = videoFinalPath
    }
    try {
      const state = await context.storageState()
      out.responseCookies = state.cookies || []
      const flat = []
      for (const o of state.origins || []) {
        for (const item of o.localStorage || []) {
          flat.push({ origin: o.origin, key: item.name, value: item.value })
        }
      }
      out.responseLocalStorage = flat
    } catch {}
    return out
  } finally {
    if (ownsContext) {
      try { await page?.close() } catch {}
      try { await context?.close() } catch {}
    } else if (session) {
      session.lastUsedAt = Date.now()
    }
    for (const p of uploadTmpFiles) { try { await unlink(p) } catch {} }
    releaseSlot()
  }
}

async function runStep(page, step, ctx = {}) {
  switch (step.action) {
    case 'goto':
      await page.goto(step.url, { waitUntil: step.waitUntil || 'load' })
      break
    case 'scroll': {
      const x = Number(step.x) || 0
      const y = Number(step.y) || 0
      if (step.selector) {
        await page.locator(step.selector).scrollIntoViewIfNeeded()
      } else {
        await page.evaluate(([x, y]) => window.scrollTo(x, y), [x, y])
      }
      break
    }
    case 'click':
      await page.click(step.selector, { button: step.button || 'left', clickCount: step.clickCount || 1, position: step.position })
      break
    case 'hover':
      await page.hover(step.selector, { position: step.position })
      break
    case 'fill':
      await page.fill(step.selector, String(step.value ?? ''))
      break
    case 'press':
      await page.keyboard.press(step.key)
      break
    case 'drag': {
      const from = step.from
      const to = step.to
      if (from?.selector && to?.selector) {
        await page.locator(from.selector).dragTo(page.locator(to.selector))
      } else if (from && to) {
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: step.steps || 12 })
        await page.mouse.up()
      }
      break
    }
    case 'tap':
      await page.tap(step.selector, { position: step.position })
      break
    case 'wait':
      if (step.selector) await page.waitForSelector(step.selector, { state: step.state || 'visible' })
      else if (step.networkIdle) await page.waitForLoadState('networkidle')
      else if (step.ms) await page.waitForTimeout(step.ms)
      break
    case 'eval':
      await page.evaluate(step.script)
      break
    case 'upload': {
      if (!step.selector) throw new Error('upload: selector required')
      if (!step.url) throw new Error('upload: url required')
      const { buffer, mime } = await downloadThroughProxy(step.url)
      const ext = pickUploadExt(step.url, mime)
      const tmpPath = join(tmpdir(), 'peek-upload-' + randomBytes(6).toString('hex') + ext)
      await writeFile(tmpPath, buffer)
      if (ctx.uploadTmpFiles) ctx.uploadTmpFiles.push(tmpPath)
      await page.setInputFiles(step.selector, tmpPath)
      break
    }
    default:
      throw new Error(`unknown step.action: ${step.action}`)
  }
}

// --- HTTP layer ---
const app = express()
app.disable('x-powered-by')
app.set('trust proxy', 1)
app.use(express.json({ limit: '512kb' }))
app.use(express.urlencoded({ extended: false, limit: '512kb' }))

// JSON API token auth
function authReq(req, res, next) {
  const tok = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.query.token || req.body?.token
  if (!tok) return res.status(401).json({ error: 'missing token' })
  const t = tokenIndex.get(String(tok))
  if (!t) return res.status(403).json({ error: 'invalid token' })
  req.project = t
  next()
}

app.get('/health', (req, res) => res.json({ ok: true, in_flight: inFlight, queued: queue.length, max: MAX_CONCURRENT }))
app.get('/devices', (req, res) => res.json({ devices: Object.keys(devices) }))

async function handleRun(req, res, kind) {
  const { url, viewport, fullPage, format, quality, waitFor, recordVideo, cookies, localStorage, sessionId, httpCredentials } = req.body || {}
  const steps = kind === 'interact' ? (req.body?.steps || []) : []
  let session = null
  if (sessionId) {
    session = sessions.get(String(sessionId))
    if (!session) return res.status(404).json({ error: 'session not found or expired' })
    if (session.projectId !== req.project.id) return res.status(403).json({ error: 'session does not belong to this token' })
  }
  if (!url && !session) return res.status(400).json({ error: 'url is required (or pass sessionId to reuse current page)' })
  if (kind === 'interact' && !Array.isArray(req.body?.steps)) return res.status(400).json({ error: 'steps array required' })
  if (cookies !== undefined && !Array.isArray(cookies)) return res.status(400).json({ error: 'cookies must be an array' })
  if (localStorage !== undefined && !Array.isArray(localStorage)) return res.status(400).json({ error: 'localStorage must be an array' })
  const runId = newRunId()
  const startedAt = Date.now()
  let out, status = 'ok', error = null, hardTimedOut = false
  // In session mode, serialize concurrent calls so two requests don't trample the same page.
  const exec = () => runJob({ url, viewport, fullPage, format, quality, waitFor, steps, recordVideo: !!recordVideo, runId, cookies, localStorage, session, httpCredentials })
  const work = session ? session.withLock(exec) : exec()
  let hardTimer
  const timeout = new Promise((_, rej) => {
    hardTimer = setTimeout(() => {
      hardTimedOut = true
      rej(new Error(`request hard timeout (${REQUEST_HARD_TIMEOUT_MS}ms)`))
    }, REQUEST_HARD_TIMEOUT_MS)
  })
  try {
    out = await Promise.race([work, timeout])
  } catch (e) {
    status = 'error'; error = e.message
  } finally {
    clearTimeout(hardTimer)
  }
  // If a session-mode request timed out, the underlying Playwright call is likely
  // still running and holding the per-session mutex + a slot. Tear the session
  // down so subsequent calls get a clean 410 instead of stacking up behind it.
  if (hardTimedOut && session) {
    closeBrowserSession(session.id).catch(e => console.error('forced session close failed:', e.message))
  }
  await persistRun(RUNS_DIR, {
    id: runId,
    projectId: req.project.id,
    kind,
    url,
    viewport,
    format,
    fullPage: !!fullPage,
    steps: kind === 'interact' ? steps : null,
    status,
    error,
    source: session ? 'session' : 'api',
    startedAt,
    durationMs: Date.now() - startedAt,
  }, out).catch(e => console.error('persistRun failed:', e.message))

  if (status === 'error') return res.status(500).json({ error, run_id: runId })
  res.set('X-Peek-Run-Id', runId).set('Content-Type', out.mime)
  if (session) res.set('X-Peek-Session-Id', session.id)
  if (out.responseCookies?.length) {
    // Base64-encode JSON so Set-Cookie-style values + unicode survive HTTP header constraints.
    const encoded = Buffer.from(JSON.stringify(out.responseCookies)).toString('base64')
    res.set('X-Peek-Cookies', encoded)
  }
  if (out.responseLocalStorage?.length) {
    const encoded = Buffer.from(JSON.stringify(out.responseLocalStorage)).toString('base64')
    res.set('X-Peek-LocalStorage', encoded)
  }
  res.send(out.buffer)
}

mountMcp(app, { baseUrl: `http://127.0.0.1:${PORT}`, validateToken: tok => tokenIndex.get(String(tok)) || null })
app.post('/screenshot', authReq, (req, res) => handleRun(req, res, 'screenshot'))
app.post('/interact', authReq, (req, res) => handleRun(req, res, 'interact'))

// --- persistent session lifecycle ---
function sessionSummary(s, opts = {}) {
  return {
    sessionId: s.id,
    createdAt: new Date(s.createdAt).toISOString(),
    lastUsedAt: new Date(s.lastUsedAt).toISOString(),
    expiresAt: new Date(s.expiresAt).toISOString(),
    idleTimeoutMs: SESSION_IDLE_MS,
    viewport: s.viewportSpec,
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.cookies ? { cookies: opts.cookies } : {}),
    ...(opts.localStorage ? { localStorage: opts.localStorage } : {}),
  }
}

app.get('/sessions', authReq, (req, res) => {
  const items = []
  for (const s of sessions.values()) {
    if (s.projectId !== req.project.id) continue
    items.push({
      sessionId: s.id,
      createdAt: new Date(s.createdAt).toISOString(),
      lastUsedAt: new Date(s.lastUsedAt).toISOString(),
      expiresAt: new Date(s.expiresAt).toISOString(),
      viewport: s.viewportSpec,
    })
  }
  res.json({ sessions: items, idleTimeoutMs: SESSION_IDLE_MS })
})

app.post('/session', authReq, async (req, res) => {
  const { viewport, cookies, localStorage } = req.body || {}
  if (cookies !== undefined && !Array.isArray(cookies)) return res.status(400).json({ error: 'cookies must be an array' })
  if (localStorage !== undefined && !Array.isArray(localStorage)) return res.status(400).json({ error: 'localStorage must be an array' })
  try {
    const s = await createBrowserSession({ project: req.project, viewport, cookies, localStorage })
    res.status(201).json(sessionSummary(s))
  } catch (e) {
    res.status(409).json({ error: e.message })
  }
})

app.get('/session/:id', authReq, async (req, res) => {
  const s = sessions.get(req.params.id)
  if (!s) return res.status(404).json({ error: 'session not found or expired' })
  if (s.projectId !== req.project.id) return res.status(403).json({ error: 'session does not belong to this token' })
  let url = null, cookies = [], lsFlat = []
  try { url = s.page.url() } catch {}
  try {
    const state = await s.context.storageState()
    cookies = state.cookies || []
    for (const o of state.origins || []) {
      for (const item of o.localStorage || []) lsFlat.push({ origin: o.origin, key: item.name, value: item.value })
    }
  } catch {}
  res.json(sessionSummary(s, { url, cookies, localStorage: lsFlat }))
})

app.delete('/session/:id', authReq, async (req, res) => {
  const s = sessions.get(req.params.id)
  if (!s) return res.status(404).json({ error: 'session not found or expired' })
  if (s.projectId !== req.project.id) return res.status(403).json({ error: 'session does not belong to this token' })
  await closeBrowserSession(req.params.id)
  res.status(204).end()
})

// --- web UI ---
app.get('/login', async (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderLogin({ next: req.query.next }))
})

app.post('/login', async (req, res) => {
  const { username, password, next } = req.body || {}
  const user = await q1('SELECT id, username, password_hash FROM users WHERE username = ?', [username])
  if (!user || !verifyPassword(password || '', user.password_hash)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(401).send(renderLogin({ error: 'Invalid username or password.', next }))
  }
  const sess = await createSession(user.id)
  setSessionCookie(res, sess.id, sess.expires)
  const dest = typeof next === 'string' && next.startsWith('/') ? next : '/'
  res.redirect(dest)
})

app.get('/logout', async (req, res) => {
  const sid = readSessionCookie(req)
  await destroySession(sid)
  clearSessionCookie(res)
  res.redirect('/login')
})

app.get('/runs.json', requireUser, async (req, res) => {
  const projectId = req.query.project ? Number(req.query.project) : null
  const runs = await listRuns({ projectId, limit: 200 })
  const allowedProjectIds = new Set(
    (await q('SELECT id FROM projects WHERE user_id = ?', [req.user.id])).map(p => p.id),
  )
  const filtered = runs.filter(r => allowedProjectIds.has(r.project_id))
  res.json({ runs: filtered })
})

app.get('/', requireUser, async (req, res) => {
  const projectId = req.query.project ? Number(req.query.project) : null
  const [runs, projects] = await Promise.all([
    listRuns({ projectId, limit: 60 }),
    q('SELECT id, label FROM projects ORDER BY label'),
  ])
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderTimeline({ user: req.user, runs, projects, filter: projectId }))
})

app.get('/runs/:id', requireUser, async (req, res) => {
  const run = await getRun(req.params.id)
  if (!run) return res.status(404).send('not found')
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderRun({ user: req.user, run }))
})

app.get('/runs/:id/file', requireUser, async (req, res) => {
  const run = await getRun(req.params.id)
  if (!run || !run.output_path) return res.status(404).send('not found')
  res.setHeader('Content-Type', run.output_mime || 'application/octet-stream')
  res.sendFile(join(RUNS_DIR, run.output_path))
})

app.get('/runs/:id/video', requireUser, async (req, res) => {
  const run = await getRun(req.params.id)
  if (!run || !run.video_path) return res.status(404).send('not found')
  res.setHeader('Content-Type', 'video/webm')
  res.sendFile(join(RUNS_DIR, run.video_path))
})

app.get('/new', requireUser, async (req, res) => {
  const projects = await q('SELECT id, label FROM projects WHERE user_id = ? ORDER BY label', [req.user.id])
  const recentUrls = await q(
    `SELECT project_id, url, MAX(started_at) AS last_at
       FROM runs
      WHERE url IS NOT NULL AND project_id IN (SELECT id FROM projects WHERE user_id = ?)
      GROUP BY project_id, url
      ORDER BY last_at DESC
      LIMIT 200`,
    [req.user.id],
  )
  const urlsByProject = {}
  for (const r of recentUrls) {
    (urlsByProject[r.project_id] ||= []).push(r.url)
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderNew({ user: req.user, projects, urlsByProject }))
})

app.post('/new', requireUser, async (req, res) => {
  const projects = await q('SELECT id, label, token FROM projects ORDER BY label')
  const project = projects.find(p => String(p.id) === String(req.body.project_id))
  if (!project) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(400).send(renderNew({ user: req.user, projects, error: 'pick a project', defaults: req.body }))
  }
  const kind = req.body.kind === 'interact' ? 'interact' : 'screenshot'
  const url = req.body.url
  let viewport = req.body.viewport?.trim() || null
  const format = ['png', 'jpeg', 'pdf'].includes(req.body.format) ? req.body.format : 'png'
  const fullPage = req.body.full_page === '1'
  const recordVideo = req.body.record_video === '1'
  let waitFor = req.body.wait_for?.trim()
  if (waitFor && /^\d+$/.test(waitFor)) waitFor = Number(waitFor)
  else if (!waitFor) waitFor = undefined
  let steps = []
  if (kind === 'interact') {
    try { steps = req.body.steps ? JSON.parse(req.body.steps) : [] } catch (e) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.status(400).send(renderNew({ user: req.user, projects, error: 'steps must be valid JSON: ' + e.message, defaults: req.body }))
    }
    if (!Array.isArray(steps)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.status(400).send(renderNew({ user: req.user, projects, error: 'steps must be a JSON array', defaults: req.body }))
    }
  }

  const runId = newRunId()
  const startedAt = Date.now()
  let out, status = 'ok', error = null
  try {
    out = await runJob({ url, viewport, fullPage, format, waitFor, steps, recordVideo, runId })
  } catch (e) { status = 'error'; error = e.message }
  await persistRun(RUNS_DIR, {
    id: runId, projectId: project.id, kind, url, viewport, format, fullPage,
    steps: kind === 'interact' ? steps : null,
    status, error, source: 'ui', startedAt, durationMs: Date.now() - startedAt,
  }, out).catch(e => console.error('persistRun failed:', e.message))
  res.redirect(`/runs/${runId}`)
})

app.get('/projects', requireUser, async (req, res) => {
  const projects = await q('SELECT id, label, token, created_at FROM projects ORDER BY created_at DESC')
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderProjects({ user: req.user, projects }))
})

app.post('/projects', requireUser, async (req, res) => {
  const label = String(req.body.label || '').replace(/[^A-Za-z0-9_-]/g, '')
  const projects = await q('SELECT id, label, token, created_at FROM projects ORDER BY created_at DESC')
  if (!label) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(400).send(renderProjects({ user: req.user, projects, error: 'label required (letters, digits, _ and -)' }))
  }
  const token = randomBytes(24).toString('hex')
  try {
    await q('INSERT INTO projects (user_id, label, token) VALUES (?, ?, ?)', [req.user.id, label, token])
  } catch (e) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(400).send(renderProjects({ user: req.user, projects, error: e.code === 'ER_DUP_ENTRY' ? `project "${label}" already exists` : e.message }))
  }
  await loadTokens()
  const fresh = await q('SELECT id, label, token, created_at FROM projects ORDER BY created_at DESC')
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.send(renderProjects({ user: req.user, projects: fresh, justCreated: { label, token } }))
})

app.post('/runs/:id/delete', requireUser, async (req, res) => {
  const ok = await deleteRun(RUNS_DIR, req.user.id, req.params.id)
  if (!ok) return res.status(404).send('not found')
  if ((req.get('accept') || '').includes('application/json')) return res.status(204).end()
  res.redirect(req.get('referer') || '/')
})

app.post('/projects/:id/delete', requireUser, async (req, res) => {
  await q('DELETE FROM projects WHERE id = ? AND user_id = ?', [req.params.id, req.user.id])
  await loadTokens()
  res.redirect('/projects')
})

app.use((err, req, res, _next) => {
  console.error('unhandled:', err)
  if (res.headersSent) return
  res.status(500).json({ error: err.message })
})

app.listen(PORT, HOST, () => {
  console.log(`peek-api listening on ${HOST}:${PORT} (max ${MAX_CONCURRENT} concurrent jobs, runs in ${RUNS_DIR})`)
})

getBrowser().then(() => console.log('browser ready')).catch(e => console.error('browser launch failed:', e.message))

const shutdown = async () => {
  console.log('shutting down…')
  for (const id of Array.from(sessions.keys())) { try { await closeBrowserSession(id) } catch {} }
  try { await browser?.close() } catch {}
  try { await pool.end() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

// expose hashPassword for set-password script
export { hashPassword }
