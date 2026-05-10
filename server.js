import express from 'express'
import { chromium, devices } from 'playwright'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PORT = process.env.PORT ? Number(process.env.PORT) : 3040
const HOST = process.env.HOST || '127.0.0.1'
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT || 3)
const NAV_TIMEOUT_MS = Number(process.env.NAV_TIMEOUT_MS || 30000)
const ACTION_TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS || 10000)

// --- token loading ---
const tokensPath = join(__dirname, 'tokens.json')
let tokens = []
try {
  tokens = JSON.parse(readFileSync(tokensPath, 'utf8')).tokens || []
} catch (e) {
  console.error(`failed to read ${tokensPath}: ${e.message}`)
  console.error('run: npm run gen-token <label>')
  process.exit(1)
}
const tokenIndex = new Map(tokens.map(t => [t.token, t]))

// --- shared browser ---
let browser
async function getBrowser() {
  if (browser && browser.isConnected()) return browser
  browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-software-rasterizer'],
  })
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

// --- viewport resolution ---
function resolveViewport(spec) {
  if (!spec) return { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, userAgent: undefined }
  if (typeof spec === 'string') {
    const dev = devices[spec]
    if (!dev) throw new Error(`unknown device preset: ${spec} (try "iPhone 14", "Pixel 7", "iPad Pro 11", or pass a {width,height} object)`)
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

// --- core: open page, run a sequence of steps, capture screenshot ---
async function runJob({ url, viewport, fullPage = false, format = 'png', quality, steps = [], waitFor }) {
  await acquireSlot()
  let context, page
  try {
    const b = await getBrowser()
    const v = resolveViewport(viewport)
    context = await b.newContext({
      viewport: v.viewport,
      deviceScaleFactor: v.deviceScaleFactor,
      isMobile: v.isMobile,
      hasTouch: v.hasTouch,
      userAgent: v.userAgent,
    })
    page = await context.newPage()
    page.setDefaultTimeout(ACTION_TIMEOUT_MS)
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)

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
      await runStep(page, step)
    }

    const screenshotOpts = { fullPage, type: format === 'jpeg' ? 'jpeg' : 'png' }
    if (format === 'jpeg' && quality) screenshotOpts.quality = Number(quality)
    if (format === 'pdf') {
      const pdf = await page.pdf({ printBackground: true })
      return { buffer: pdf, mime: 'application/pdf' }
    }
    const buf = await page.screenshot(screenshotOpts)
    return { buffer: buf, mime: format === 'jpeg' ? 'image/jpeg' : 'image/png' }
  } finally {
    try { await page?.close() } catch {}
    try { await context?.close() } catch {}
    releaseSlot()
  }
}

// --- per-step actions inside an /interact sequence ---
async function runStep(page, step) {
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
    default:
      throw new Error(`unknown step.action: ${step.action}`)
  }
}

// --- HTTP layer ---
const app = express()
app.use(express.json({ limit: '512kb' }))

function authReq(req, res, next) {
  const tok = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.query.token || req.body?.token
  if (!tok) return res.status(401).json({ error: 'missing token' })
  const t = tokenIndex.get(String(tok))
  if (!t) return res.status(403).json({ error: 'invalid token' })
  req.tokenLabel = t.label
  next()
}

app.get('/health', (req, res) => res.json({ ok: true, in_flight: inFlight, queued: queue.length, max: MAX_CONCURRENT }))

app.get('/devices', (req, res) => res.json({ devices: Object.keys(devices) }))

app.post('/screenshot', authReq, async (req, res) => {
  try {
    const { url, viewport, fullPage, format, quality, waitFor } = req.body || {}
    if (!url) return res.status(400).json({ error: 'url is required' })
    const out = await runJob({ url, viewport, fullPage, format, quality, waitFor })
    res.set('Content-Type', out.mime).send(out.buffer)
  } catch (e) {
    res.status(500).json({ error: e.message, stack: process.env.NODE_ENV === 'production' ? undefined : e.stack })
  }
})

app.post('/interact', authReq, async (req, res) => {
  try {
    const { url, viewport, steps, fullPage, format, quality, waitFor } = req.body || {}
    if (!Array.isArray(steps)) return res.status(400).json({ error: 'steps array required' })
    const out = await runJob({ url, viewport, fullPage, format, quality, waitFor, steps })
    res.set('Content-Type', out.mime).send(out.buffer)
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

app.listen(PORT, HOST, () => {
  console.log(`peek-api listening on ${HOST}:${PORT} (max ${MAX_CONCURRENT} concurrent jobs)`)
})

// pre-warm browser
getBrowser().then(() => console.log('browser ready')).catch(e => console.error('browser launch failed:', e.message))

// graceful shutdown
const shutdown = async () => {
  console.log('shutting down…')
  try { await browser?.close() } catch {}
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
