function esc(s) {
  if (s == null) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLE = `
:root {
  --bg: #0f1115; --panel: #161a22; --panel-2: #1d2230; --line: #262c3a;
  --fg: #e7ecf3; --muted: #8b94a7; --accent: #6aa3ff; --ok: #5fd17b; --err: #ff7a7a;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, Inter, sans-serif;
}
a { color: var(--accent); text-decoration: none } a:hover { text-decoration: underline }
header.topbar {
  display: flex; align-items: center; gap: 16px; padding: 12px 20px;
  background: var(--panel); border-bottom: 1px solid var(--line);
  position: sticky; top: 0; z-index: 5;
}
header.topbar .brand { font-weight: 600; letter-spacing: .3px }
header.topbar nav { display: flex; gap: 14px; flex: 1 }
header.topbar nav a { color: var(--muted) } header.topbar nav a.active { color: var(--fg) }
header.topbar .who { color: var(--muted); font-size: 13px }
main { max-width: 1100px; margin: 0 auto; padding: 24px 20px }
h1 { font-size: 20px; margin: 0 0 16px }
h2 { font-size: 16px; margin: 24px 0 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .8px }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px }
.panel + .panel { margin-top: 16px }
.row { display: flex; gap: 16px; flex-wrap: wrap }
label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; text-transform: uppercase; letter-spacing: .5px }
input, select, textarea {
  width: 100%; padding: 9px 11px; background: var(--panel-2); color: var(--fg);
  border: 1px solid var(--line); border-radius: 6px; font: inherit;
}
textarea { font-family: var(--mono); font-size: 13px; min-height: 130px }
button, .btn {
  display: inline-block; padding: 9px 14px; background: var(--accent); color: #0a1422;
  border: 0; border-radius: 6px; font: inherit; font-weight: 600; cursor: pointer;
}
button.ghost, .btn.ghost { background: transparent; color: var(--fg); border: 1px solid var(--line) }
button:disabled { opacity: .55; cursor: not-allowed }
.field { flex: 1 1 200px }
.grid {
  display: grid; gap: 16px;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
.card {
  background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
  overflow: hidden; display: flex; flex-direction: column; position: relative;
}
.card .card-link { display: flex; flex-direction: column; color: inherit; text-decoration: none }
.card .card-link:hover { text-decoration: none }
.card .card-del { position: absolute; top: 6px; right: 6px; margin: 0 }
.card .card-del button {
  width: 26px; height: 26px; padding: 0; border-radius: 50%;
  background: rgba(0,0,0,.6); color: #fff; font-size: 16px; line-height: 1;
  font-weight: 700; opacity: .85; transition: background .15s, transform .1s;
  border: 1px solid rgba(255,255,255,.12); cursor: pointer;
}
.card .card-del button:hover { background: var(--err); color: #fff; opacity: 1; transform: scale(1.08) }
.card .thumb {
  background: var(--panel-2); aspect-ratio: 16/10; display: flex;
  align-items: center; justify-content: center; color: var(--muted);
  overflow: hidden;
}
.card .thumb img { width: 100%; height: 100%; object-fit: cover }
.card .meta { padding: 10px 12px; font-size: 13px }
.card .meta .url { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.tag {
  display: inline-block; padding: 1px 7px; border-radius: 999px;
  font-size: 11px; background: var(--panel-2); color: var(--muted); margin-right: 6px;
}
.tag.ok { background: rgba(95,209,123,.15); color: var(--ok) }
.tag.err { background: rgba(255,122,122,.15); color: var(--err) }
table { width: 100%; border-collapse: collapse }
th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid var(--line); font-size: 13px }
th { color: var(--muted); font-weight: 500; text-transform: uppercase; letter-spacing: .5px; font-size: 11px }
code, pre { font-family: var(--mono); font-size: 12.5px }
pre { background: var(--panel-2); padding: 10px; border-radius: 6px; overflow: auto }
.kbd {
  font-family: var(--mono); background: var(--panel-2); padding: 2px 6px; border-radius: 4px;
  border: 1px solid var(--line); font-size: 12px;
}
.flash { padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; background: rgba(255,122,122,.12); color: var(--err); border: 1px solid rgba(255,122,122,.25) }
.muted { color: var(--muted) }
.center { display: flex; align-items: center; justify-content: center; min-height: 80vh }
form.login { width: 320px }
.actions { display: flex; gap: 8px; align-items: center; margin-top: 12px }
hr { border: 0; border-top: 1px solid var(--line); margin: 16px 0 }
`

function layout({ title, body, user, active }) {
  const nav = user ? `
    <nav>
      <a href="/" class="${active === 'timeline' ? 'active' : ''}">Timeline</a>
      <a href="/new" class="${active === 'new' ? 'active' : ''}">New run</a>
      <a href="/projects" class="${active === 'projects' ? 'active' : ''}">Projects</a>
    </nav>
    <span class="who">${esc(user.username)} · <a href="/logout">log out</a></span>` : ''
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — peek-api</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='7' fill='%230f172a'/><text x='16' y='23' text-anchor='middle' font-family='system-ui,sans-serif' font-weight='800' font-size='22' fill='%2322d3ee'>p</text></svg>">
<style>${STYLE}</style>
</head><body>
${user ? `<header class="topbar"><span class="brand">peek-api</span>${nav}</header>` : ''}
<main>${body}</main>
</body></html>`
}

export function renderLogin({ error, next }) {
  const body = `
    <div class="center">
      <form class="login panel" method="post" action="/login">
        <h1 style="margin:0 0 12px">Sign in</h1>
        ${error ? `<div class="flash">${esc(error)}</div>` : ''}
        <input type="hidden" name="next" value="${esc(next || '/')}">
        <div style="margin-bottom:12px"><label>Username</label><input name="username" autocomplete="username" autofocus required></div>
        <div style="margin-bottom:16px"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
        <button type="submit" style="width:100%">Sign in</button>
      </form>
    </div>`
  return layout({ title: 'Sign in', body })
}

function relTime(date) {
  const d = new Date(date)
  const diff = Math.max(0, Date.now() - d.getTime())
  const s = Math.floor(diff / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const days = Math.floor(h / 24)
  if (days < 30) return `${days}d ago`
  return d.toISOString().slice(0, 10)
}

function thumb(run) {
  if (run.status === 'ok' && run.output_path && (run.output_mime || '').startsWith('image/')) {
    return `<div class="thumb"><img src="/runs/${esc(run.id)}/file" loading="lazy" alt=""></div>`
  }
  if (run.status === 'ok' && run.video_path) {
    return `<div class="thumb">▶ video</div>`
  }
  if (run.status === 'ok' && (run.output_mime || '').includes('pdf')) {
    return `<div class="thumb">PDF</div>`
  }
  if (run.status === 'error') return `<div class="thumb" style="color:var(--err)">error</div>`
  return `<div class="thumb">no output</div>`
}

export function renderTimeline({ user, runs, projects, filter }) {
  const cards = runs.map(r => `
    <div class="card" data-run-id="${esc(r.id)}">
      <a class="card-link" href="/runs/${esc(r.id)}">
        ${thumb(r)}
        <div class="meta">
          <div><span class="tag ${r.status === 'ok' ? 'ok' : 'err'}">${esc(r.status)}</span><span class="tag">${esc(r.kind)}</span><span class="tag">${esc(r.project_label)}</span></div>
          <div class="url" title="${esc(r.url || '')}">${esc(r.url || '—')}</div>
          <div class="muted" style="margin-top:4px">${relTime(r.started_at)} · ${r.duration_ms ? r.duration_ms + 'ms' : '—'}</div>
        </div>
      </a>
      <form class="card-del" method="post" action="/runs/${esc(r.id)}/delete">
        <button type="submit" title="Delete run" aria-label="Delete">×</button>
      </form>
    </div>
  `).join('')
  const filterOpts = ['<option value="">all projects</option>']
    .concat(projects.map(p => `<option value="${p.id}" ${filter == p.id ? 'selected' : ''}>${esc(p.label)}</option>`))
    .join('')
  const body = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
      <h1 style="margin:0;flex:1">Timeline</h1>
      <form method="get" action="/" style="display:flex;gap:8px;align-items:center">
        <select name="project" onchange="this.form.submit()" style="width:auto">${filterOpts}</select>
      </form>
      <a class="btn" href="/new">New run</a>
    </div>
    <div class="grid"${runs.length === 0 ? ' style="display:none"' : ''}>${cards}</div>
    <div id="empty-state" class="panel muted"${runs.length === 0 ? '' : ' style="display:none"'}>No runs yet. <a href="/new">Trigger one</a>.</div>
    <script>
      (function () {
        var FILTER = ${JSON.stringify(filter ?? '')};
        var POLL_MS = 5000;

        function escAttr(s) {
          return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }
        function rel(d) {
          var ms = Date.now() - Date.parse(d);
          var s = Math.max(0, Math.floor(ms / 1000));
          if (s < 60) return s + 's ago';
          var m = Math.floor(s / 60); if (m < 60) return m + 'm ago';
          var h = Math.floor(m / 60); if (h < 24) return h + 'h ago';
          var dd = Math.floor(h / 24); if (dd < 30) return dd + 'd ago';
          return String(d).slice(0, 10);
        }
        function thumbHtml(r) {
          if (r.status === 'ok' && r.output_path && (r.output_mime || '').indexOf('image/') === 0)
            return '<div class="thumb"><img src="/runs/' + escAttr(r.id) + '/file" loading="lazy" alt=""></div>';
          if (r.status === 'ok' && r.video_path) return '<div class="thumb">▶ video</div>';
          if (r.status === 'ok' && (r.output_mime || '').indexOf('pdf') >= 0) return '<div class="thumb">PDF</div>';
          if (r.status === 'error') return '<div class="thumb" style="color:var(--err)">error</div>';
          return '<div class="thumb">no output</div>';
        }
        function buildCard(r) {
          var div = document.createElement('div');
          div.className = 'card'; div.dataset.runId = r.id;
          div.innerHTML =
            '<a class="card-link" href="/runs/' + escAttr(r.id) + '">' +
              thumbHtml(r) +
              '<div class="meta">' +
                '<div><span class="tag ' + (r.status === 'ok' ? 'ok' : 'err') + '">' + escAttr(r.status) + '</span><span class="tag">' + escAttr(r.kind) + '</span><span class="tag">' + escAttr(r.project_label) + '</span></div>' +
                '<div class="url" title="' + escAttr(r.url || '') + '">' + escAttr(r.url || '—') + '</div>' +
                '<div class="muted" style="margin-top:4px">' + escAttr(rel(r.started_at)) + ' · ' + (r.duration_ms ? r.duration_ms + 'ms' : '—') + '</div>' +
              '</div>' +
            '</a>' +
            '<form class="card-del" method="post" action="/runs/' + escAttr(r.id) + '/delete">' +
              '<button type="submit" title="Delete run" aria-label="Delete">×</button>' +
            '</form>';
          bindDelete(div.querySelector('form.card-del'));
          return div;
        }
        function bindDelete(form) {
          form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            if (!confirm('Delete this run?')) return;
            var card = form.closest('.card');
            var btn = form.querySelector('button');
            if (btn) btn.disabled = true;
            fetch(form.action, { method: 'POST', headers: { 'Accept': 'application/json' } })
              .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                if (card) {
                  card.style.transition = 'opacity .15s';
                  card.style.opacity = '0';
                  setTimeout(function () {
                    card.remove();
                    syncEmptyState();
                  }, 150);
                }
              })
              .catch(function (e) {
                alert('Delete failed: ' + e.message);
                if (btn) btn.disabled = false;
              });
          });
        }
        function syncEmptyState() {
          var grid = document.querySelector('.grid');
          var empty = document.getElementById('empty-state');
          var hasCards = !!document.querySelector('.card');
          if (grid) grid.style.display = hasCards ? '' : 'none';
          if (empty) empty.style.display = hasCards ? 'none' : '';
        }
        document.querySelectorAll('form.card-del').forEach(bindDelete);

        function poll() {
          if (document.hidden) return;
          var url = '/runs.json' + (FILTER ? '?project=' + encodeURIComponent(FILTER) : '');
          fetch(url, { headers: { 'Accept': 'application/json' }, credentials: 'same-origin' })
            .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
            .then(function (json) {
              var serverIds = new Set(json.runs.map(function (r) { return r.id; }));
              var grid = document.querySelector('.grid');
              if (!grid) return;
              // remove cards that vanished server-side
              Array.from(grid.querySelectorAll('.card[data-run-id]')).forEach(function (c) {
                if (!serverIds.has(c.dataset.runId)) c.remove();
              });
              var domIds = new Set(Array.from(grid.querySelectorAll('.card[data-run-id]')).map(function (c) { return c.dataset.runId; }));
              // insert new ones — server is sorted DESC; prepend in reverse so newest ends up first
              var fresh = json.runs.filter(function (r) { return !domIds.has(r.id); });
              for (var i = fresh.length - 1; i >= 0; i--) {
                grid.insertBefore(buildCard(fresh[i]), grid.firstChild);
              }
              syncEmptyState();
            })
            .catch(function () { /* swallow polling errors */ });
        }
        setInterval(poll, POLL_MS);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
      })();
    </script>
  `
  return layout({ title: 'Timeline', body, user, active: 'timeline' })
}

export function renderRun({ user, run }) {
  const view = run.status === 'ok' && run.output_path && (run.output_mime || '').startsWith('image/')
    ? `<img src="/runs/${esc(run.id)}/file" style="max-width:100%;border-radius:8px;border:1px solid var(--line)">`
    : run.status === 'ok' && run.video_path
      ? `<video src="/runs/${esc(run.id)}/video" controls style="max-width:100%;border-radius:8px"></video>`
      : run.status === 'ok' && (run.output_mime || '').includes('pdf')
        ? `<iframe src="/runs/${esc(run.id)}/file" style="width:100%;height:80vh;border:1px solid var(--line);border-radius:8px;background:#fff"></iframe>`
        : `<div class="panel"><pre>${esc(run.error || 'no output')}</pre></div>`
  const meta = [
    ['ID', run.id],
    ['Project', run.project_label],
    ['Kind', run.kind],
    ['URL', run.url || '—'],
    ['Format', run.format || '—'],
    ['Full page', run.full_page ? 'yes' : 'no'],
    ['Status', run.status],
    ['Started', new Date(run.started_at).toISOString()],
    ['Duration', run.duration_ms ? `${run.duration_ms} ms` : '—'],
    ['Source', run.source],
    ['Output bytes', run.output_bytes ?? '—'],
  ].map(([k, v]) => `<tr><th style="width:140px">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')
  // mysql2 returns JSON columns auto-parsed: an object stays an object, a stored string comes
  // back as a string (e.g. viewport="1024x640" or "iPhone 14"). Display strings as-is, objects pretty.
  const display = (v) => v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
  const stepsBlock = run.steps
    ? `<h2>Steps</h2><pre>${esc(display(run.steps))}</pre>` : ''
  const viewportBlock = run.viewport
    ? `<h2>Viewport</h2><pre>${esc(display(run.viewport))}</pre>` : ''
  const body = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
      <h1 style="margin:0;flex:1">Run ${esc(run.id)}</h1>
      <a href="/" class="btn ghost" onclick="if(history.length>1){history.back();return false}">Back <span class="kbd" style="margin-left:4px">Esc</span></a>
    </div>
    <div class="panel">${view}</div>
    <div class="panel"><table>${meta}</table></div>
    ${viewportBlock}
    ${stepsBlock}
    <script>
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        var t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if (history.length > 1) history.back(); else location.href = '/';
      });
    </script>
  `
  return layout({ title: `Run ${run.id}`, body, user })
}

export function renderNew({ user, projects, defaults = {}, error, urlsByProject = {} }) {
  const projectOpts = projects.map(p => `<option value="${p.id}" ${defaults.projectId == p.id ? 'selected' : ''}>${esc(p.label)}</option>`).join('')
  const initialPid = defaults.projectId || projects[0]?.id
  const initialUrls = (urlsByProject[initialPid] || [])
  const initialDatalist = initialUrls.map(u => `<option value="${esc(u)}">`).join('')
  const body = `
    <h1>New run</h1>
    ${error ? `<div class="flash">${esc(error)}</div>` : ''}
    <form method="post" action="/new" class="panel">
      <div class="row">
        <div class="field"><label>Project</label><select id="project_id" name="project_id" required>${projectOpts}</select></div>
        <div class="field"><label>Kind</label><select name="kind">
          <option value="screenshot">screenshot</option>
          <option value="interact">interact (with steps)</option>
        </select></div>
      </div>
      <div class="row" style="margin-top:12px">
        <div class="field" style="flex:3 1 400px">
          <label>URL <span class="muted" style="text-transform:none;letter-spacing:0;font-size:11px">— type or pick a recent one</span></label>
          <input id="url_input" name="url" type="url" list="url_history" placeholder="https://example.com" value="${esc(defaults.url || '')}" required autocomplete="off">
          <datalist id="url_history">${initialDatalist}</datalist>
        </div>
        <div class="field"><label>Viewport</label><input name="viewport" placeholder='1280x800 or "iPhone 14"' value="${esc(defaults.viewport || '')}"></div>
      </div>
      <script>
        (function () {
          var URLS = ${JSON.stringify(urlsByProject).replace(/<\/script/gi, '<\\/script')};
          var sel = document.getElementById('project_id');
          var dl = document.getElementById('url_history');
          function repaint() {
            var list = URLS[sel.value] || [];
            dl.innerHTML = list.map(function (u) {
              return '<option value="' + u.replace(/"/g, '&quot;') + '">';
            }).join('');
          }
          if (sel) sel.addEventListener('change', repaint);
        })();
      </script>
      <div class="row" style="margin-top:12px">
        <div class="field"><label>Format</label><select name="format">
          <option value="png">png</option>
          <option value="jpeg">jpeg</option>
          <option value="pdf">pdf</option>
        </select></div>
        <div class="field"><label>Full page</label><select name="full_page"><option value="0">no</option><option value="1">yes</option></select></div>
        <div class="field"><label>Record video</label><select name="record_video"><option value="0">no</option><option value="1">yes (webm)</option></select></div>
        <div class="field"><label>Wait for (ms or selector)</label><input name="wait_for" placeholder="2000 or .ready"></div>
      </div>
      <div style="margin-top:12px"><label>Steps (JSON array, only for interact)</label>
        <textarea name="steps" placeholder='[{"action":"click","selector":"button.cta"}]'>${esc(defaults.steps || '')}</textarea>
      </div>
      <div class="actions"><button type="submit">Run</button><span class="muted">Output is saved and shows up on the timeline.</span></div>
    </form>
  `
  return layout({ title: 'New run', body, user, active: 'new' })
}

export function renderProjects({ user, projects, justCreated, error }) {
  const rows = projects.map(p => `
    <tr>
      <td>${esc(p.label)}</td>
      <td><code>${esc(p.token)}</code></td>
      <td class="muted">${esc(new Date(p.created_at).toISOString().slice(0, 10))}</td>
      <td><form method="post" action="/projects/${esc(p.id)}/delete" onsubmit="return confirm('Delete project ${esc(p.label)} and all its runs?')" style="margin:0"><button class="ghost" type="submit">Delete</button></form></td>
    </tr>`).join('')
  const body = `
    <h1>Projects</h1>
    ${error ? `<div class="flash">${esc(error)}</div>` : ''}
    ${justCreated ? `<div class="panel" style="background:rgba(95,209,123,.10);border-color:rgba(95,209,123,.3)"><b>${esc(justCreated.label)}</b> created. Token: <code>${esc(justCreated.token)}</code><br><span class="muted">Copy it now — it's also visible below.</span></div>` : ''}
    <div class="panel">
      <form method="post" action="/projects" class="row" style="align-items:end;gap:8px">
        <div class="field"><label>New project label</label><input name="label" placeholder="my-new-project" pattern="[A-Za-z0-9_-]+" required></div>
        <button type="submit">Add project</button>
      </form>
    </div>
    <div class="panel" style="padding:0">
      <table>
        <thead><tr><th>Label</th><th>Token</th><th>Created</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4" class="muted" style="padding:16px">No projects yet.</td></tr>'}</tbody>
      </table>
    </div>
  `
  return layout({ title: 'Projects', body, user, active: 'projects' })
}
