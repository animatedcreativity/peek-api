#!/usr/bin/env node
// Usage: node scripts/gen-token.js <owner_username> <project_label> [<project_label> ...]
// Creates project rows owned by the given user, prints the bearer tokens.

import { randomBytes } from 'crypto'
import { q, q1, pool } from '../db.js'

const [, , username, ...labels] = process.argv
if (!username || labels.length === 0) {
  console.error('usage: node scripts/gen-token.js <owner_username> <label1> [label2 ...]')
  process.exit(1)
}

const owner = await q1('SELECT id FROM users WHERE username = ?', [username])
if (!owner) {
  console.error(`user "${username}" not found — create with scripts/set-password.js first`)
  process.exit(1)
}

for (const raw of labels) {
  const label = raw.replace(/[^A-Za-z0-9_-]/g, '')
  if (!label) { console.error(`skip "${raw}": invalid label`); continue }
  const existing = await q1('SELECT token FROM projects WHERE label = ?', [label])
  if (existing) { console.error(`skip "${label}": already exists (token: ${existing.token})`); continue }
  const token = randomBytes(24).toString('hex')
  await q('INSERT INTO projects (user_id, label, token) VALUES (?, ?, ?)', [owner.id, label, token])
  console.log(`${label}: ${token}`)
}

await pool.end()
