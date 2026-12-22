// Loopback HTTP client for Scrutineer's operator API. Model-free.
// Invariants: every URL passes isLoopback before fetch; the operator token is read at call
// time and only ever placed in the Authorization header (never in errors or logs); POSTs are
// form-encoded with redirect:'manual' because the UI routes answer 303 + Location.
import { readFile as fsReadFile } from 'node:fs/promises'
import { isLoopback } from './config.mjs'

const REQUIRED_FIELDS = ['last_revalidate_verdict', 'production_viability', 'suggested_fix', 'breaking_change']
const SKILLS = new Set(['verify', 'critic', 'patch', 'reattack'])
const REFUSED_STATUSES = new Set(['rejected', 'duplicate', 'ready', 'reported'])

export class ScrutineerError extends Error {
  constructor(status, path, detail = '') {
    super(`scrutineer ${path} failed: ${status}${detail ? ` ${detail}` : ''}`)
    this.name = 'ScrutineerError'
    this.status = status
    this.path = path
  }
}

// A diff rescan answered 200 with Scrutineer's "this would cost a full scan" page: nothing was queued. `reasons` are its
// "<skill>: <why>" lines (empty when Scrutineer could not measure the diff). Re-posting with confirm_full=1 queues it.
export class ScrutineerConfirmFull extends ScrutineerError {
  constructor(status, path, detail, reasons) {
    super(status, path, detail)
    this.name = 'ScrutineerConfirmFull'
    this.reasons = reasons
  }
}

export class ScrutineerTooOld extends Error {
  constructor(missing) {
    super(`scrutineer-too-old: finding lacks ${missing.join(', ')}`)
    this.name = 'ScrutineerTooOld'
    this.missing = missing
  }
}

const SNIPPET_MAX = 200

// Page text for an error message: main content only, no tags, no control or format characters. The token is redacted
// last before the cut, so neither cleaning nor truncation can leave a piece of it behind.
function snippet(html, token, max = SNIPPET_MAX) {
  const main = html.search(/<main\b/i)
  return (main < 0 ? html : html.slice(main))
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*(?:>|$)/g, ' ')
    .replace(/\s+/g, ' ').replace(/\p{C}/gu, '')
    .replaceAll(token, '[redacted]')
    .trim().slice(0, max)
}

function refusedPost(status, path, html, token) {
  if (!/name="confirm_full"/.test(html)) return new ScrutineerError(status, path, snippet(html, token))
  const list = /would cost a full scan[\s\S]*?<ul\b[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? ''
  const reasons = [...list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => snippet(m[1], token))
  const detail = reasons.length ? `needs confirm_full: ${reasons.join('; ')}`.slice(0, SNIPPET_MAX) : snippet(html, token)
  return new ScrutineerConfirmFull(status, path, detail, reasons)
}

const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function parseJsonl(text) {
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
}

export function createClient({ baseUrl, tokenPath, readFile = fsReadFile, fetch = globalThis.fetch }) {
  async function token() {
    let t
    try { t = String(await readFile(tokenPath, 'utf8')).trim() } catch { throw new Error(`cannot read operator token at ${tokenPath}`) }
    if (!t) throw new Error(`operator token at ${tokenPath} is empty`)
    return t
  }

  async function request(method, path, { query, form } = {}) {
    const qs = query && Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''
    const url = `${baseUrl.replace(/\/+$/, '')}${path}${qs}`
    if (!isLoopback(url)) throw new Error(`refusing non-loopback url (must be 127.0.0.1, localhost or ::1): ${path}`)
    const bearer = await token()
    const headers = { Authorization: `Bearer ${bearer}` }
    const init = { method, headers, redirect: 'manual' }
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      init.body = new URLSearchParams(form).toString()
    }
    const res = await fetch(url, init)
    if (method === 'POST' ? res.status !== 302 && res.status !== 303 : !res.ok) {
      const body = await res.text?.().catch(() => '')
      throw method === 'POST' ? refusedPost(res.status, path, body ?? '', bearer) : new ScrutineerError(res.status, path)
    }
    return res
  }

  // POST success = 302/303 whose Location path matches one of `patterns`; returns the match.
  async function post(path, form, patterns) {
    const res = await request('POST', path, { form })
    const loc = res.headers.get('location') ?? ''
    let p = ''
    try { p = new URL(loc, 'http://x').pathname } catch { /* fall through */ }
    for (const re of patterns) { const m = re.exec(p); if (m) return m }
    throw new ScrutineerError(res.status, path, 'unexpected redirect')
  }

  const getJsonl = async (path, query) => parseJsonl(await (await request('GET', path, { query })).text())

  return {
    async getFinding(id) {
      const f = await (await request('GET', `/api/v1/findings/${encodeURIComponent(id)}`)).json()
      const missing = REQUIRED_FIELDS.filter((k) => !(k in f))
      if (missing.length) throw new ScrutineerTooOld(missing)
      return f
    },
    listFindings: (query) => getJsonl('/api/v1/findings', query),
    listScans: (query) => getJsonl('/api/v1/scans', query),
    listRepositories: () => getJsonl('/api/v1/repositories'),

    async runFindingSkill(id, skill) {
      if (!SKILLS.has(skill)) throw new Error(`unknown skill ${JSON.stringify(skill)}`)
      const m = await post(`/findings/${encodeURIComponent(id)}/${skill}`, {}, [/^\/scans\/(\d+)\/?$/, new RegExp(`^/findings/${esc(id)}/?$`)])
      return m[1] ? { scanId: Number(m[1]), duplicate: false } : { scanId: null, duplicate: true }
    },
    async setStatus(id, status) {
      if (REFUSED_STATUSES.has(status)) throw new Error(`refusing to set status ${status} (not allowed from the autopilot)`)
      await post(`/findings/${encodeURIComponent(id)}/status`, { status }, [new RegExp(`^/findings/${esc(id)}/?$`)])
    },
    async addNote(id, body) {
      await post(`/findings/${encodeURIComponent(id)}/notes`, { body }, [new RegExp(`^/findings/${esc(id)}/?$`)])
    },
    async scanRepo(repoId, { mode = 'full', confirmFull = false } = {}) {
      const form = mode === 'diff' ? { rescan_mode: 'diff', ...(confirmFull ? { confirm_full: '1' } : {}) } : {}
      await post(`/repositories/${encodeURIComponent(repoId)}/scan`, form, [new RegExp(`^/repositories/${esc(repoId)}/?$`)])
    },
  }
}
