/**
 * dsh-disk-cleaner — HTTP surface for the panel.
 *
 * The tools are for the model; the panel needs the same engine behind a JSON
 * API. Everything destructive still goes through the tool implementations, so
 * there is exactly one code path that deletes files — this file only decides
 * whether a request is allowed to reach it.
 *
 * POST /dsh-disk-cleaner/api/<method>
 *   state        volumes, WizTree path, schedule, last scan/clean/migrate
 *   scan         {target,depth,top}          -> scan result + graded junk
 *   cleanup      {items,dryRun,confirm}      -> per-item bytes
 *   migrate      {source,target,dryRun,confirm}
 *   apps         {top}                       -> installed programs
 *   candidates   {}                          -> migration candidates + sizes
 *   schedule     {enabled,everyHours,autoClean,target}
 */
import {
  CLEAN_ITEM_META,
  CLEAN_ITEM_ORDER,
  RISK,
  formatBytes,
  gradeJunk,
  migrationCandidates,
  recommendedItems,
} from './classify.js'

export const API_PREFIX = '/dsh-disk-cleaner/api'
const BODY_LIMIT = 64 * 1024

/** One scan / migration at a time: both are disk-bound and can take minutes. */
const busy = new Set()

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function fail(res, status, code, message) {
  writeJson(res, status, { ok: false, error: { code, message } })
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('请求体超过 ' + BODY_LIMIT + ' 字节')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const parsed = JSON.parse(text)
  return parsed && typeof parsed === 'object' ? parsed : {}
}

/**
 * Register the route. `deps` is handed over by index.js so this module never
 * imports the engine (that would be a cycle) and stays unit-testable.
 */
export function installRoutes(ctx, deps) {
  const register = () => {
    const handler = (req, res) => {
      void handleRequest(ctx, deps, req, res).catch((error) => {
        try {
          ctx.logger?.warn?.('dsh-disk-cleaner: request failed: ' + String(error?.stack ?? error))
        } catch {}
        fail(res, 500, 'handler-crashed', String(error?.message ?? error))
      })
    }
    return ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler })
  }
  try {
    return ctx.effect(register, 'dsh-disk-cleaner: panel api')
  } catch (error) {
    ctx.logger?.warn?.('dsh-disk-cleaner: panel api registration failed: ' + String(error))
    return () => {}
  }
}

/** Reject anything that did not come from the DSH renderer itself. */
function isRejected(ctx, req) {
  const connection = typeof ctx.get === 'function' ? safeGet(ctx, 'connection') : undefined
  if (connection && typeof connection.requestRejection === 'function') {
    try {
      return connection.requestRejection(req) !== undefined
    } catch {
      return true
    }
  }
  const host = String(req.headers?.host ?? '')
  return !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)
}

function safeGet(ctx, name) {
  try {
    return ctx.get(name)
  } catch {
    return undefined
  }
}

export async function handleRequest(ctx, deps, req, res) {
  if (req.method !== 'POST') {
    fail(res, 405, 'method-error', 'POST only')
    return
  }
  if (isRejected(ctx, req)) {
    fail(res, 403, 'forbidden', 'forbidden')
    return
  }
  let method = ''
  try {
    method = decodeURIComponent(new URL(req.url ?? '/', 'http://dsh.internal').pathname.slice(API_PREFIX.length + 1))
  } catch {
    method = ''
  }
  let payload
  try {
    payload = await readJsonBody(req)
  } catch (error) {
    fail(res, 400, 'bad-body', String(error?.message ?? error))
    return
  }

  try {
    switch (method) {
      case 'state':
        return writeJson(res, 200, { ok: true, data: await deps.state() })
      case 'scan':
        return await runScan(res, deps, payload)
      case 'cleanup':
        return await runCleanup(res, deps, payload)
      case 'migrate':
        return await runMigrate(res, deps, payload)
      case 'apps':
        return writeJson(res, 200, {
          ok: true,
          data: await deps.apps({ top: clampInt(payload.top, 5, 400, 200) }),
        })
      case 'candidates':
        return writeJson(res, 200, { ok: true, data: await measureCandidates(deps, payload) })
      case 'schedule':
        return writeJson(res, 200, { ok: true, data: await deps.schedule.update(payload) })
      default:
        return fail(res, 404, 'no-such-method', '未知方法：' + method)
    }
  } catch (error) {
    return fail(res, 500, 'failed', String(error?.message ?? error))
  }
}

async function runScan(res, deps, payload) {
  if (busy.has('scan')) return fail(res, 409, 'busy', '已有扫描在进行中')
  busy.add('scan')
  try {
    const result = await deps.scan({
      target: typeof payload.target === 'string' && payload.target.trim() ? payload.target.trim() : 'C:\\',
      depth: clampInt(payload.depth, 1, 6, 2),
      top: clampInt(payload.top, 5, 200, 30),
    })
    return writeJson(res, 200, {
      ok: true,
      data: {
        ...result,
        junk: gradeJunk(result.junk),
        cleanup: cleanupCatalog(),
      },
    })
  } finally {
    busy.delete('scan')
  }
}

async function runCleanup(res, deps, payload) {
  const dryRun = payload.dryRun !== false
  if (!dryRun && payload.confirm !== true) {
    return fail(res, 400, 'confirm-required', '真正执行清理需要 confirm: true')
  }
  const requested = Array.isArray(payload.items) ? payload.items : []
  if (requested.some((name) => CLEAN_ITEM_META[name]?.risk === RISK.never)) {
    return fail(res, 400, 'never-items', '这些项目不允许自动清理')
  }
  if (busy.has('cleanup')) return fail(res, 409, 'busy', '已有清理在进行中')
  busy.add('cleanup')
  try {
    const result = await deps.cleanup({ items: requested, dryRun, confirm: payload.confirm === true })
    return writeJson(res, 200, {
      ok: true,
      data: {
        ...result,
        results: (result.results ?? []).map((row) => ({
          ...row,
          risk: CLEAN_ITEM_META[row.name]?.risk ?? RISK.caution,
          reason: CLEAN_ITEM_META[row.name]?.reason ?? '',
        })),
      },
    })
  } finally {
    busy.delete('cleanup')
  }
}

async function runMigrate(res, deps, payload) {
  const dryRun = payload.dryRun !== false
  const source = typeof payload.source === 'string' ? payload.source.trim() : ''
  const target = typeof payload.target === 'string' ? payload.target.trim() : ''
  if (!source || !target) return fail(res, 400, 'bad-request', 'source / target 必须给出')
  if (!dryRun && payload.confirm !== true) {
    return fail(res, 400, 'confirm-required', '真正搬移需要 confirm: true')
  }
  if (busy.has('migrate')) return fail(res, 409, 'busy', '已有迁移在进行中')
  busy.add('migrate')
  try {
    const result = await deps.migrate({ source, target, dryRun, confirm: payload.confirm === true })
    return writeJson(res, 200, { ok: true, data: result })
  } finally {
    busy.delete('migrate')
  }
}

/** Every cleanable item, annotated for the panel, with the recommended subset. */
export function cleanupCatalog() {
  return {
    items: CLEAN_ITEM_ORDER.map((name) => ({
      name,
      label: CLEAN_ITEM_META[name].label,
      risk: CLEAN_ITEM_META[name].risk,
      reason: CLEAN_ITEM_META[name].reason,
    })),
    recommended: recommendedItems(CLEAN_ITEM_ORDER),
  }
}

/** Measure the migration candidates; missing folders report 0 and are dropped. */
async function measureCandidates(deps, payload) {
  const rows = migrationCandidates({
    home: deps.env.home,
    localAppData: deps.env.localAppData,
    appData: deps.env.appData,
  })
  const wanted = Array.isArray(payload.only) && payload.only.length ? new Set(payload.only) : null
  const measured = await Promise.all(
    rows
      .filter((row) => !wanted || wanted.has(row.id))
      .map(async (row) => {
        const bytes = await deps.folderBytes(row.path)
        return { ...row, bytes, size: formatBytes(bytes) }
      }),
  )
  return { candidates: measured, moves: measured.filter((row) => row.kind === 'cache' && row.bytes > 0) }
}

function clampInt(value, min, max, fallback) {
  const number = Number.isFinite(value) ? Math.trunc(value) : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

export const __testing = { clampInt, cleanupCatalog, isRejected }