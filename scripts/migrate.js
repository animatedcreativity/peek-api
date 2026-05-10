#!/usr/bin/env node
// One-shot: migrate /opt/peek-api/tokens.json (or ./tokens.json) into the MySQL `projects` table.
// Usage: node scripts/migrate.js <owner_username> [path/to/tokens.json]
// All tokens get assigned to the named owner; labels are kept verbatim, tokens preserved.

import { readFileSync, existsSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { q, q1, pool } from '../db.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const [, , username, tokensArg] = process.argv
if (!username) {
  console.error('usage: node scripts/migrate.js <owner_username> [tokens.json]')
  process.exit(1)
}
const tokensPath = resolve(tokensArg || join(__dirname, '..', 'tokens.json'))
if (!existsSync(tokensPath)) {
  console.error(`no tokens file at ${tokensPath}`)
  process.exit(1)
}

const owner = await q1('SELECT id FROM users WHERE username = ?', [username])
if (!owner) {
  console.error(`user "${username}" not found — create with scripts/set-password.js first`)
  process.exit(1)
}

const data = JSON.parse(readFileSync(tokensPath, 'utf8'))
let added = 0, skipped = 0
for (const t of data.tokens || []) {
  const label = String(t.label || '').replace(/[^A-Za-z0-9_-]/g, '')
  if (!label || !t.token) { skipped++; continue }
  const dup = await q1('SELECT id FROM projects WHERE label = ? OR token = ?', [label, t.token])
  if (dup) { skipped++; console.log(`skip "${label}": already in DB`); continue }
  await q('INSERT INTO projects (user_id, label, token) VALUES (?, ?, ?)', [owner.id, label, t.token])
  added++
  console.log(`migrated "${label}"`)
}
console.log(`done: ${added} added, ${skipped} skipped`)
await pool.end()
