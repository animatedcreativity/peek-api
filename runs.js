import { mkdir, writeFile, stat, rm } from 'fs/promises'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { q, q1 } from './db.js'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function newRunId() {
  // Crockford-ish ULID-style 26-char id: 10 chars time, 16 chars random.
  const time = Date.now()
  let timePart = ''
  let t = time
  for (let i = 9; i >= 0; i--) {
    timePart = CROCKFORD[t % 32] + timePart
    t = Math.floor(t / 32)
  }
  const rnd = randomBytes(10)
  let rndPart = ''
  for (const b of rnd) rndPart += CROCKFORD[b % 32] + CROCKFORD[(b >> 3) % 32]
  return (timePart + rndPart).slice(0, 26)
}

export async function ensureRunsDir(root) {
  await mkdir(root, { recursive: true })
}

function runDir(root, id) {
  return join(root, id.slice(0, 2), id)
}

export async function persistRun(root, run, output) {
  const dir = runDir(root, run.id)
  await mkdir(dir, { recursive: true })
  let outRel = null
  let outBytes = null
  if (output?.buffer) {
    const ext = (output.mime || '').includes('pdf') ? 'pdf'
      : (output.mime || '').includes('jpeg') ? 'jpg'
      : 'png'
    outRel = join(run.id.slice(0, 2), run.id, `out.${ext}`)
    await writeFile(join(root, outRel), output.buffer)
    outBytes = output.buffer.length
  }
  let videoRel = null
  if (output?.videoPath) {
    try {
      const st = await stat(output.videoPath)
      if (st.isFile()) {
        videoRel = join(run.id.slice(0, 2), run.id, 'video.webm')
      }
    } catch {}
  }
  await q(
    `INSERT INTO runs
       (id, project_id, kind, url, viewport, format, full_page, steps,
        status, error, output_path, output_mime, output_bytes, video_path,
        source, started_at, duration_ms)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      run.id,
      run.projectId,
      run.kind,
      run.url ?? null,
      run.viewport ? JSON.stringify(run.viewport) : null,
      run.format ?? null,
      run.fullPage ? 1 : 0,
      run.steps ? JSON.stringify(run.steps) : null,
      run.status,
      run.error ?? null,
      outRel,
      output?.mime ?? null,
      outBytes,
      videoRel,
      run.source || 'api',
      new Date(run.startedAt),
      run.durationMs ?? null,
    ],
  )
  return { outRel, videoRel }
}

export async function listRuns({ projectId, limit = 50, offset = 0 } = {}) {
  const params = []
  let where = ''
  if (projectId) { where = 'WHERE r.project_id = ?'; params.push(projectId) }
  // LIMIT/OFFSET are inlined as integers because mysql2's prepared statements
  // mis-bind them under MySQL 8 ("Incorrect arguments to mysqld_stmt_execute").
  const lim = Math.max(1, Math.min(500, Number(limit) || 50))
  const off = Math.max(0, Number(offset) || 0)
  return q(
    `SELECT r.id, r.project_id, p.label AS project_label, r.kind, r.url,
            r.format, r.status, r.output_path, r.output_mime, r.output_bytes,
            r.video_path, r.source, r.started_at, r.duration_ms, r.error
       FROM runs r
       JOIN projects p ON p.id = r.project_id
       ${where}
       ORDER BY r.started_at DESC
       LIMIT ${lim} OFFSET ${off}`,
    params,
  )
}

export async function deleteRun(root, userId, id) {
  const row = await q1(
    `SELECT r.id, r.output_path, r.video_path, p.user_id
       FROM runs r JOIN projects p ON p.id = r.project_id
      WHERE r.id = ?`,
    [id],
  )
  if (!row || row.user_id !== userId) return false
  for (const rel of [row.output_path, row.video_path]) {
    if (rel) {
      try { await rm(join(root, rel), { force: true }) } catch {}
    }
  }
  try { await rm(join(root, id.slice(0, 2), id), { recursive: true, force: true }) } catch {}
  await q('DELETE FROM runs WHERE id = ?', [id])
  return true
}

export async function getRun(id) {
  return q1(
    `SELECT r.*, p.label AS project_label
       FROM runs r
       JOIN projects p ON p.id = r.project_id
      WHERE r.id = ?`,
    [id],
  )
}
