#!/usr/bin/env node
// Usage: node scripts/set-password.js <username> <password>
// Creates the user if missing; updates the password if it already exists.

import { q, q1, pool } from '../db.js'
import { hashPassword } from '../auth.js'

const [, , username, password] = process.argv
if (!username || !password) {
  console.error('usage: node scripts/set-password.js <username> <password>')
  process.exit(1)
}

const hash = hashPassword(password)
const existing = await q1('SELECT id FROM users WHERE username = ?', [username])
if (existing) {
  await q('UPDATE users SET password_hash = ? WHERE id = ?', [hash, existing.id])
  console.log(`updated password for ${username} (id=${existing.id})`)
} else {
  const result = await q('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, hash])
  console.log(`created ${username} (id=${result.insertId})`)
}
await pool.end()
