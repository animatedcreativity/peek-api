#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { randomBytes } from 'crypto'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const tokensPath = join(__dirname, '..', 'tokens.json')

const labels = process.argv.slice(2)
if (labels.length === 0) {
  console.error('usage: node scripts/gen-token.js <label1> [label2 ...]')
  process.exit(1)
}

let data = { tokens: [] }
if (existsSync(tokensPath)) {
  try { data = JSON.parse(readFileSync(tokensPath, 'utf8')) } catch {}
  if (!Array.isArray(data.tokens)) data.tokens = []
}

for (const label of labels) {
  const safe = label.replace(/[^a-z0-9_-]/gi, '')
  if (!safe) { console.error(`skip "${label}": invalid label`); continue }
  if (data.tokens.find(t => t.label === safe)) { console.error(`skip "${safe}": already exists`); continue }
  const token = randomBytes(24).toString('hex')
  data.tokens.push({ label: safe, token, created_at: Date.now() })
  console.log(`${safe}: ${token}`)
}

writeFileSync(tokensPath, JSON.stringify(data, null, 2) + '\n')
console.log(`\nsaved ${tokensPath}`)
