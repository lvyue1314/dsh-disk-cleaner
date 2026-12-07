/**
 * Offline smoke suite for the panel work. No Windows-specific code runs here:
 * the classification rules, the API router and the client bundle's registration
 * contract are all pure enough to exercise in plain Node.
 *
 *   node test/smoke.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  CLEAN_ITEM_META,
  CLEAN_ITEM_ORDER,
  RISK,
  formatBytes,
  gradeJunk,
  gradePath,
  migrationCandidates,
  recommendedItems,
} from '../lib/classify.js'
import { API_PREFIX, __testing as apiTesting, cleanupCatalog, handleRequest } from '../lib/api.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
let checks = 0

function ok(label, condition) {
  checks++
  assert.ok(condition, label)
  process.stdout.write('  ok  ' + label + '\n')
}

/* ------------------------------------------------------------- classification */

ok('Windows\\Installer 判为 never', gradePath('C:\\Windows\\Installer').risk === RISK.never)
ok('WinSxS 判为 never', gradePath('C:\\Windows\\WinSxS').risk === RISK.never)
ok('用户 Temp 判为 safe', gradePath('C:\\Users\\me\\AppData\\Local\\Temp').risk === RISK.safe)
ok('Package Cache 判为 caution', gradePath('C:\\ProgramData\\Package Cache').risk === RISK.caution)
ok('未知目录不预勾（caution）', gradePath('C:\\Some\\Random\\Folder').risk === RISK.caution)

const graded = gradeJunk([{ path: 'C:\\Windows\\Installer', label: 'x', bytes: 1 }])
ok('gradeJunk 保留原字段并加分级', graded[0].label === 'x' && graded[0].risk === RISK.never && typeof graded[0].reason === 'string')

const recommended = recommendedItems(Object.keys(CLEAN_ITEM_META))
ok('推荐项只含 safe', recommended.every((name) => CLEAN_ITEM_META[name].risk === RISK.safe))
ok('推荐项不含回收站', !recommended.includes('recycle-bin'))
ok('推荐项不含 DISM', !recommended.includes('winsxs'))

const orderSet = new Set(CLEAN_ITEM_ORDER)
ok('CLEAN_ITEM_META 与 CLEAN_ITEM_ORDER 一致', Object.keys(CLEAN_ITEM_META).every((name) => orderSet.has(name)))
ok('ORDER 里没有多余项', CLEAN_ITEM_ORDER.every((name) => Boolean(CLEAN_ITEM_META[name])))

ok('formatBytes GB', formatBytes(2 * 1024 ** 3) === '2.00 GB')
ok('formatBytes 负数给占位符', formatBytes(-1) === '?')

const candidates = migrationCandidates({ home: 'C:\\Users\\me', localAppData: 'C:\\Users\\me\\AppData\\Local', appData: 'C:\\Users\\me\\AppData\\Roaming' })
ok('迁移候选非空', candidates.length > 0)
ok('候选路径都是绝对路径', candidates.every((row) => /^[A-Za-z]:\\/.test(row.path)))
ok('存在被否决的候选（.docker / .dsh）', candidates.some((row) => row.kind === 'blocked'))
ok('没有 home 时返回空', migrationCandidates({}).length === 0)

/* -------------------------------------------------------------------- router */

const catalog = cleanupCatalog()
ok('面板拿到的清理目录有 8 项', catalog.items.length === 8)
ok('目录项都带 risk 与 reason', catalog.items.every((item) => item.risk && item.reason))
ok('推荐子集在目录内', catalog.recommended.every((name) => catalog.items.some((item) => item.name === name)))

ok('clampInt 夹紧', apiTesting.clampInt('99', 1, 6, 2) === 6)
ok('clampInt 回退', apiTesting.clampInt(undefined, 1, 6, 2) === 2)
ok('只允许回环 Host', apiTesting.isRejected({ get: () => undefined }, { headers: { host: 'evil.example.com' } }) === true)
ok('回环 Host 放行', apiTesting.isRejected({ get: () => undefined }, { headers: { host: '127.0.0.1:43120' } }) === false)

function fakeRequest(bodyObj) {
  const chunks = bodyObj === undefined ? [] : [Buffer.from(JSON.stringify(bodyObj))]
  return {
    method: 'POST',
    url: API_PREFIX + '/state',
    headers: { host: '127.0.0.1:43120' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function fakeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    end(body) {
      this.body = body
    },
  }
}

const deps = {
  env: { home: 'C:\\Users\\me' },
  state: async () => ({ version: '0.3.0' }),
  scan: async () => ({ target: 'C:\\', junk: [] }),
  cleanup: async () => ({ results: [], totalBytes: 0 }),
  migrate: async () => ({ dryRun: true }),
  apps: async () => ({ apps: [] }),
  folderBytes: async () => 0,
  schedule: { update: async (patch) => ({ ...patch, enabled: true }) },
}

{
  const res = fakeResponse()
  await handleRequest({ get: () => undefined, logger: { warn() {} } }, deps, fakeRequest({}), res)
  const payload = JSON.parse(res.body)
  ok('state 路由可用', res.statusCode === 200 && payload.ok === true && payload.data.version === '0.3.0')
  ok('响应头是 JSON', String(res.headers['content-type']).includes('application/json'))
}

{
  const rejected = fakeResponse()
  const req = fakeRequest({})
  req.headers.host = 'evil.example.com'
  await handleRequest({ get: () => undefined }, deps, req, rejected)
  ok('外部 Host 被拒', rejected.statusCode === 403)
}

{
  const bad = fakeResponse()
  await handleRequest({ get: () => undefined }, deps, { ...fakeRequest({}), method: 'GET' }, bad)
  ok('非 POST 被拒', bad.statusCode === 405)
}

{
  const unknown = fakeResponse()
  const req = fakeRequest({})
  req.url = API_PREFIX + '/nope'
  await handleRequest({ get: () => undefined }, deps, req, unknown)
  ok('未知方法 404', unknown.statusCode === 404)
}

{
  const cleanupRes = fakeResponse()
  const req = fakeRequest({ items: ['user-temp'], dryRun: false })
  req.url = API_PREFIX + '/cleanup'
  await handleRequest({ get: () => undefined }, deps, req, cleanupRes)
  ok('真清理缺 confirm 被拒', cleanupRes.statusCode === 400 && JSON.parse(cleanupRes.body).error.code === 'confirm-required')
}

/* -------------------------------------------------------------------- client */

const source = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8')
ok('client 用的是 ModuleLoader 工厂形态', source.includes('window.__ModuleLoader__.load({'))
ok('client 不 import 任何包（只有 require("react")）', !/^\s*import\s/m.test(source))

let factory = null
globalThis.window = {
  __ModuleLoader__: {
    load(options) {
      factory = options.factory
    },
  },
}
const documentStub = {
  getElementById: () => null,
  createElement: () => ({ id: '', textContent: '' }),
  head: { appendChild() {} },
}
globalThis.document = documentStub
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: () => [undefined, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
}
await import('../lib/client.js')
ok('factory 已注册', typeof factory === 'function')
const clientModule = factory((name) => {
  if (name === 'react') return reactStub
  throw new Error('client 请求了未授权的模块：' + name)
})
ok('client 导出 apply', typeof clientModule.apply === 'function')
ok('client 声明 inject = [slots]', Array.isArray(clientModule.inject) && clientModule.inject.join() === 'slots')

const registered = []
const fakeCtx = {
  slots: {
    inject(name, create) {
      registered.push('inject:' + name)
      return create()
    },
    register(definition) {
      registered.push('register:' + definition.name + (definition.key ? ':' + definition.key : definition.id ? ':' + definition.id : ''))
      return () => {}
    },
  },
  effect(fn) {
    return fn()
  },
}
clientModule.apply(fakeCtx)
ok('注册了 main 页面', registered.includes('register:main:disk-cleaner'))
ok('注册了侧栏图标', registered.includes('register:sidebar.panellist:disk-cleaner'))
ok('没有向 unknown 槽位注册', registered.every((entry) => /main|sidebar\.panellist/.test(entry)))

/* -------------------------------------------------------------------- manifest */

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
ok('manifest 声明了 web client', manifest.dsh?.client?.platform === 'web')
ok('manifest 导出 ./client', manifest.exports['./client'] === './lib/client.js')
ok('manifest 版本与 host 一致', manifest.version === '0.3.0')

process.stdout.write('\n' + checks + ' checks passed\n')