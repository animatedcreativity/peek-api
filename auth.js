import { randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import { q, q1 } from './db.js'

const SCRYPT_N = 1 << 14
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
export const SESSION_COOKIE = 'peek_session'

export function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 64, { N: SCRYPT_N })
  return `scrypt$${SCRYPT_N}$${salt.toString('hex')}$${hash.toString('hex')}`
}

export function verifyPassword(password, stored) {
  const [scheme, n, saltHex, hashHex] = stored.split('$')
  if (scheme !== 'scrypt') return false
  const salt = Buffer.from(saltHex, 'hex')
  const expected = Buffer.from(hashHex, 'hex')
  const got = scryptSync(password, salt, expected.length, { N: Number(n) })
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export async function createSession(userId) {
  const id = randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + SESSION_TTL_MS)
  await q(
    'INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)',
    [id, userId, expires],
  )
  return { id, expires }
}

export async function destroySession(id) {
  if (!id) return
  await q('DELETE FROM sessions WHERE id = ?', [id])
}

export async function loadSessionUser(sessionId) {
  if (!sessionId) return null
  const row = await q1(
    `SELECT u.id, u.username
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > NOW()`,
    [sessionId],
  )
  return row || null
}

function parseCookie(header) {
  const out = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim())
  }
  return out
}

export function readSessionCookie(req) {
  return parseCookie(req.headers.cookie)[SESSION_COOKIE] || null
}

export function setSessionCookie(res, sessionId, expires) {
  const parts = [
    `${SESSION_COOKIE}=${sessionId}`,
    `Expires=${expires.toUTCString()}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (process.env.PEEK_COOKIE_SECURE !== '0') parts.push('Secure')
  res.setHeader('Set-Cookie', parts.join('; '))
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Lax`)
}

export async function requireUser(req, res, next) {
  const sid = readSessionCookie(req)
  const user = await loadSessionUser(sid)
  if (!user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl || '/')}`)
  req.user = user
  next()
}
