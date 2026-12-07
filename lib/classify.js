/**
 * dsh-disk-cleaner — risk grading and migration candidates.
 *
 * The panel has to answer one question per row: "can I tick this?". The tools
 * only know how big something is; knowing whether deleting it is safe is a
 * separate judgement, so it lives here as pure data plus two pure functions.
 * Nothing in this file touches the filesystem, which is what makes it testable.
 */

/** Risk levels, worst last. `never` rows are shown but can never be selected. */
export const RISK = { safe: 'safe', caution: 'caution', never: 'never' }

/**
 * Cleanup items the host can actually delete, with the judgement the panel puts
 * next to each one. Keys must stay in sync with `CLEAN_ITEMS` in index.js.
 */
export const CLEAN_ITEM_META = {
  'user-temp': {
    label: '用户临时文件',
    risk: RISK.safe,
    reason: '临时目录；清理时会跳过 dsh-* 活目录，进行中的会话不受影响',
  },
  'windows-temp': {
    label: '系统临时文件',
    risk: RISK.safe,
    reason: 'C:\\Windows\\Temp，同样是临时目录',
  },
  'wer': {
    label: 'Windows 错误报告',
    risk: RISK.safe,
    reason: '崩溃/错误上报的存档，删掉不影响系统',
  },
  'cbs-logs': {
    label: 'CBS 组件日志',
    risk: RISK.safe,
    reason: '组件安装日志，只在排查时有用',
  },
  'browser-cache': {
    label: '浏览器缓存',
    risk: RISK.safe,
    reason: 'Edge / Chrome 的 Cache、Code Cache、GPUCache；占用中的文件会跳过',
  },
  'recycle-bin': {
    label: '回收站',
    risk: RISK.caution,
    reason: '清空后无法恢复，先确认里面没有要找的东西',
  },
  'update-cache': {
    label: 'Windows 更新缓存',
    risk: RISK.caution,
    reason: '会先停 wuauserv / bits 再清；删掉后已下好的补丁需要重新下载',
  },
  'winsxs': {
    label: 'WinSxS 组件清理（DISM）',
    risk: RISK.caution,
    reason: '走 DISM /StartComponentCleanup，耗时 5-15 分钟且不可预览；删掉后旧更新无法卸载',
  },
}

/** Order the panel shows the items in: safest first, DISM last. */
export const CLEAN_ITEM_ORDER = [
  'user-temp',
  'browser-cache',
  'wer',
  'cbs-logs',
  'windows-temp',
  'recycle-bin',
  'update-cache',
  'winsxs',
]

/**
 * Path-level rules for the big folders a WizTree scan reports. These are not
 * cleanup targets — they are the rows a user is most likely to right-click and
 * delete by hand, which is exactly why they carry a verdict here.
 */
const JUNK_RULES = [
  {
    test: /\\windows\\installer\\?$/i,
    risk: RISK.never,
    reason:
      'MSI/MSP 的卸载与修复库。删了以后程序卸不掉、修不了，累积更新也可能装不上——占用再大也不要动',
  },
  {
    test: /\\windows\\winsxs\\?$/i,
    risk: RISK.never,
    reason: '组件存储，只能靠 DISM 清理，手工删除会让系统更新失败',
  },
  {
    test: /\\windows\\assembly\\?$/i,
    risk: RISK.never,
    reason: 'GAC 程序集，手工删除会导致依赖它的程序启动失败',
  },
  {
    test: /\\package cache\\?$/i,
    risk: RISK.caution,
    reason: '安装包缓存（VS、Rhino 等）。删掉后修复/重装要重新下载安装包',
  },
  {
    test: /\\windows\\prefetch\\?$/i,
    risk: RISK.caution,
    reason: '只影响程序首次启动速度，系统会自己重建',
  },
  {
    test: /\\\$recycle\.bin\\?$/i,
    risk: RISK.caution,
    reason: '回收站，清空不可恢复',
  },
  {
    test: /\\windows\\softwaredistribution\\download\\?$/i,
    risk: RISK.caution,
    reason: '已下载的更新，删掉要重新下载',
  },
  {
    test: /\\windows\\temp\\?$/i,
    risk: RISK.safe,
    reason: '系统临时目录',
  },
  {
    test: /\\appdata\\local\\temp\\?$/i,
    risk: RISK.safe,
    reason: '用户临时目录；dsh-* 目录会被保留',
  },
]

/** Grade one path from a scan. Unknown paths are reported as safe-to-inspect,
 * not safe-to-delete: the panel shows them without pre-ticking anything. */
export function gradePath(target) {
  const value = String(target ?? '')
  for (const rule of JUNK_RULES) {
    if (rule.test.test(value)) return { risk: rule.risk, reason: rule.reason }
  }
  return { risk: RISK.caution, reason: '未识别的目录：先确认它的用途再决定' }
}

/** Decorate the `junk` array a scan returns, keeping the original fields. */
export function gradeJunk(junk) {
  return (Array.isArray(junk) ? junk : []).map((entry) => {
    const grade = gradePath(entry.path)
    return { ...entry, risk: grade.risk, reason: grade.reason }
  })
}

/** Items the panel ticks by default: only the ones graded `safe`. */
export function recommendedItems(available) {
  const keys = Array.isArray(available) && available.length ? available : Object.keys(CLEAN_ITEM_META)
  return keys.filter((key) => CLEAN_ITEM_META[key]?.risk === RISK.safe)
}

/**
 * Folders that are worth moving off a full system drive, in the order a
 * migration usually pays off. `blocked` rows are listed on purpose: they are
 * the ones people try first (Program Files, .docker) and regret.
 */
export function migrationCandidates(env = {}) {
  const home = env.home
  const local = env.localAppData
  const roaming = env.appData
  const join = (...parts) => parts.filter(Boolean).join('\\')
  if (!home) return []
  const rows = [
    { id: 'nuget', label: 'NuGet 包缓存', path: join(home, '.nuget'), kind: 'cache' },
    { id: 'pip', label: 'pip 缓存', path: join(local, 'pip', 'cache'), kind: 'cache' },
    { id: 'npm', label: 'npm 缓存', path: join(local, 'npm-cache'), kind: 'cache' },
    { id: 'pnpm', label: 'pnpm 缓存', path: join(local, 'pnpm-cache'), kind: 'cache' },
    { id: 'gradle', label: 'Gradle 缓存', path: join(home, '.gradle'), kind: 'cache' },
    { id: 'm2', label: 'Maven 本地仓库', path: join(home, '.m2'), kind: 'cache' },
    { id: 'cargo', label: 'Cargo 缓存', path: join(home, '.cargo'), kind: 'cache' },
    { id: 'conda', label: 'conda 包缓存', path: join(home, '.conda'), kind: 'cache' },
    { id: 'cache', label: '工具运行时缓存', path: join(home, '.cache'), kind: 'cache' },
    { id: 'playwright', label: 'Playwright 浏览器', path: join(local, 'ms-playwright'), kind: 'cache' },
    {
      id: 'winget',
      label: 'WinGet 安装包',
      path: join(local, 'Microsoft', 'WinGet', 'Packages'),
      kind: 'cache',
      note: 'winget 升级时可能按原路径重建，搬完留意一下',
    },
    {
      id: 'docker',
      label: 'Docker 数据目录',
      path: join(home, '.docker'),
      kind: 'blocked',
      reason: 'Docker Desktop 认这个路径，搬走要同步改它的设置，否则容器起不来',
    },
    {
      id: 'dsh',
      label: 'DSH 数据目录',
      path: join(home, '.dsh'),
      kind: 'blocked',
      reason: '会话日志、附件与语音模型都在这里；搬走等于给 DSH 换家，得它自己支持',
    },
    {
      id: 'codex',
      label: 'Codex 运行时',
      path: join(home, '.codex'),
      kind: 'blocked',
      reason: '含正在运行的可执行文件（三份 codex.exe），迁移期间工具会失败',
    },
    {
      id: 'roaming',
      label: 'Roaming 应用数据',
      path: roaming,
      kind: 'blocked',
      reason: '几乎所有程序都在读写，不能整体搬',
    },
  ]
  return rows.filter((row) => Boolean(row.path))
}

/** Human-readable volume for the panel's ring cards. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes >= 1024 ** 4) return (bytes / 1024 ** 4).toFixed(2) + ' TB'
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB'
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return bytes + ' B'
}

export const __testing = { JUNK_RULES, CLEAN_ITEM_META, CLEAN_ITEM_ORDER }