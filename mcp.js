// MCP endpoint for peek-api.
//
//   POST https://peek.ylo.one/t/<project-token>/mcp   (Streamable HTTP, stateless)
//   POST https://peek.ylo.one/mcp   with  Authorization: Bearer <project-token>
//
// Exposes the same screenshot capability as POST /screenshot, but returns the
// PNG as MCP image content so an MCP client (Claude) can actually see it.
// Internally it just calls the local HTTP API, so auth, queueing, persistRun and
// the runs UI all keep working unchanged.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024 // keep responses well under client limits

function buildServer(baseUrl, token) {
  const server = new McpServer({ name: 'peek-api', version: '0.3.0' })

  const call = async (path, body) => {
    const res = await fetch(baseUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    })
    const runId = res.headers.get('x-peek-run-id')
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`
      try { msg = (await res.json()).error || msg } catch {}
      throw new Error(`peek-api ${path} failed: ${msg}`)
    }
    return { buffer: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'image/png', runId }
  }

  const imageResult = (out, text) => {
    if (out.buffer.length > MAX_IMAGE_BYTES) {
      return { content: [{ type: 'text', text: `${text} Image is ${(out.buffer.length / 1048576).toFixed(1)} MB, too large to return inline — open run ${out.runId} in the peek UI, or re-run with a smaller viewport / jpeg format.` }] }
    }
    return {
      content: [
        { type: 'text', text },
        { type: 'image', data: out.buffer.toString('base64'), mimeType: out.mime },
      ],
    }
  }

  server.registerTool('screenshot', {
    title: 'Screenshot a web page',
    description: 'Render a URL in headless Chromium and return the screenshot as an image. Supports HTTP basic auth, full-page capture, a settle delay, and cookies. Defaults: 1280x800, png.',
    inputSchema: {
      url: z.string().url().describe('Absolute URL to render.'),
      width: z.number().int().min(320).max(3840).optional().describe('Viewport width, default 1280.'),
      height: z.number().int().min(320).max(4320).optional().describe('Viewport height, default 800.'),
      fullPage: z.boolean().optional().describe('Capture the whole scrollable page, not just the viewport.'),
      waitMs: z.number().int().min(0).max(30000).optional().describe('Extra milliseconds to wait after load before capturing.'),
      waitFor: z.string().optional().describe('CSS selector to wait for before capturing.'),
      format: z.enum(['png', 'jpeg']).optional().describe('Image format, default png. Use jpeg for large full-page shots.'),
      quality: z.number().int().min(1).max(100).optional().describe('JPEG quality (jpeg only).'),
      basicAuthUser: z.string().optional().describe('HTTP basic auth username.'),
      basicAuthPass: z.string().optional().describe('HTTP basic auth password.'),
      cookies: z.array(z.object({ name: z.string(), value: z.string(), domain: z.string().optional(), path: z.string().optional(), url: z.string().optional() })).optional().describe('Cookies to set before loading.'),
    },
  }, async ({ url, width, height, fullPage, waitMs, waitFor, format, quality, basicAuthUser, basicAuthPass, cookies }) => {
    const body = {
      url,
      viewport: { width: width ?? 1280, height: height ?? 800 },
      fullPage: !!fullPage,
      format: format ?? 'png',
    }
    if (quality) body.quality = quality
    if (waitFor) body.waitFor = waitFor
    else if (waitMs) body.waitFor = waitMs
    if (cookies) body.cookies = cookies
    if (basicAuthUser) body.httpCredentials = { username: basicAuthUser, password: basicAuthPass ?? '' }
    const out = await call('/screenshot', body)
    return imageResult(out, `Rendered ${url} at ${body.viewport.width}x${body.viewport.height}${fullPage ? ' (full page)' : ''}, ${(out.buffer.length / 1024).toFixed(0)} KB, run ${out.runId}.`)
  })

  server.registerTool('interact', {
    title: 'Interact with a page, then screenshot',
    description: 'Load a URL, run a list of steps (click, type, wait, scroll, ...), then return a screenshot. Steps follow the peek-api /interact format: [{"action":"click","selector":"#x"},{"action":"type","selector":"input","text":"hi"},{"action":"wait","ms":500}].',
    inputSchema: {
      url: z.string().url(),
      steps: z.array(z.record(z.any())).describe('Ordered interaction steps.'),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      fullPage: z.boolean().optional(),
      basicAuthUser: z.string().optional(),
      basicAuthPass: z.string().optional(),
    },
  }, async ({ url, steps, width, height, fullPage, basicAuthUser, basicAuthPass }) => {
    const body = { url, steps, viewport: { width: width ?? 1280, height: height ?? 800 }, fullPage: !!fullPage, format: 'png' }
    if (basicAuthUser) body.httpCredentials = { username: basicAuthUser, password: basicAuthPass ?? '' }
    const out = await call('/interact', body)
    return imageResult(out, `Ran ${steps.length} step(s) on ${url}, ${(out.buffer.length / 1024).toFixed(0)} KB, run ${out.runId}.`)
  })

  server.registerTool('health', {
    title: 'peek-api health',
    description: 'Queue status of the screenshot service.',
    inputSchema: {},
  }, async () => {
    const res = await fetch(baseUrl + '/health')
    return { content: [{ type: 'text', text: await res.text() }] }
  })

  return server
}

/**
 * Mount the MCP endpoint on an express app.
 * @param app express app
 * @param opts.baseUrl  loopback base URL of this same API, e.g. http://127.0.0.1:3040
 * @param opts.validateToken  (token) => truthy project object or null
 */
export function mountMcp(app, { baseUrl, validateToken }) {
  const handle = async (req, res, token) => {
    if (!token || !validateToken(token)) {
      return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'invalid or missing token' }, id: null })
    }
    const server = buildServer(baseUrl, token)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => { transport.close(); server.close() })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (e) {
      console.error('mcp error:', e.message)
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: e.message }, id: null })
    }
  }

  const bearer = req => req.headers.authorization?.replace(/^Bearer\s+/i, '') || null

  // Path-token form (works with clients that can't send headers).
  app.all('/t/:token/mcp', (req, res) => handle(req, res, req.params.token))
  // Header form.
  app.all('/mcp', (req, res) => handle(req, res, bearer(req)))
}
