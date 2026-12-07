/**
 * dsh-disk-cleaner — browser half (panel).
 *
 * Hand-written in the vendor-CJS closure shape the DSH client loader expects
 * (`window.__ModuleLoader__.load({ id, factory })`): CJS output, `react` from
 * the host module table, nothing else external. Keeping it hand-written is
 * deliberate — the host package ships no build step, so a plain file that the
 * loader can consume directly beats adding esbuild to the repo.
 *
 * Registers one left-sidebar rail row plus the page it opens:
 *   概览/清理  扫描 → 逐项风险分级 → 勾选 → 确认 → 清理
 *   迁移      可搬目录 → 目标盘 → 预览（dry-run）→ 搬移
 *   定时      定时扫描 + 安全项自动清理（默认关）
 */
window.__ModuleLoader__.load({
  id: 'dsh-disk-cleaner',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')

    var h = React.createElement
    var PANEL_ID = 'disk-cleaner'
    var API = '/dsh-disk-cleaner/api'

    /* ------------------------------------------------------------- helpers */

    function cls() {
      var parts = []
      for (var i = 0; i < arguments.length; i++) if (arguments[i]) parts.push(arguments[i])
      return parts.join(' ')
    }

    function fmtBytes(bytes) {
      if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '—'
      var units = ['B', 'KB', 'MB', 'GB', 'TB']
      var value = bytes
      var unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value = value / 1024
        unit++
      }
      return (unit === 0 ? String(Math.round(value)) : value.toFixed(unit === 1 ? 0 : 1)) + ' ' + units[unit]
    }

    function fmtTime(iso) {
      if (!iso) return '—'
      var date = new Date(iso)
      if (isNaN(date.getTime())) return '—'
      var pad = function (n) { return (n < 10 ? '0' : '') + n }
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
        pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    function riskTone(risk) {
      if (risk === 'safe') return { fg: '#0f766e', bg: 'rgba(13,148,136,0.12)', label: '可清理' }
      if (risk === 'never') return { fg: '#b91c1c', bg: 'rgba(220,38,38,0.12)', label: '不要删' }
      return { fg: '#b45309', bg: 'rgba(245,158,11,0.14)', label: '谨慎' }
    }

    async function api(method, payload, timeoutMs) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var timer = controller ? setTimeout(function () { controller.abort() }, timeoutMs || 30000) : null
      var response
      try {
        response = await fetch(API + '/' + method, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload || {}),
          credentials: 'same-origin',
          signal: controller ? controller.signal : undefined,
        })
      } catch (error) {
        if (timer) clearTimeout(timer)
        var aborted = error && error.name === 'AbortError'
        throw new Error(aborted ? '请求超时（' + Math.round((timeoutMs || 30000) / 1000) + ' 秒）' : '连接失败：' + String(error && error.message ? error.message : error))
      }
      if (timer) clearTimeout(timer)
      var body = null
      try { body = await response.json() } catch (error) { body = null }
      if (!response.ok || !body || body.ok !== true) {
        var message = body && body.error && body.error.message ? body.error.message : 'HTTP ' + response.status
        throw new Error(message)
      }
      return body.data
    }

    /* ----------------------------------------------------------------- css */

    var CSS = [
      '.dc-root{display:flex;flex-direction:column;gap:14px;padding:18px 20px 28px;height:100%;overflow:auto;',
      'color:var(--dsw-alias-fg-primary,#111827);font-size:13px;line-height:1.6}',
      '.dc-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.dc-title{font-size:16px;font-weight:600;letter-spacing:.2px}',
      '.dc-sub{color:var(--dsw-alias-fg-secondary,#6b7280);font-size:12px}',
      '.dc-spacer{flex:1}',
      '.dc-btn{appearance:none;border:1px solid var(--dsw-alias-border,#d1d5db);background:var(--dsw-alias-bg-primary,#fff);',
      'color:inherit;border-radius:7px;padding:5px 12px;font-size:12px;cursor:pointer;transition:background .15s}',
      '.dc-btn:hover{background:var(--dsw-alias-bg-secondary,#f3f4f6)}',
      '.dc-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.dc-btn.primary{background:#0f766e;border-color:#0f766e;color:#fff}',
      '.dc-btn.primary:hover{background:#115e59}',
      '.dc-btn.danger{background:#b91c1c;border-color:#b91c1c;color:#fff}',
      '.dc-btn.danger:hover{background:#991b1b}',
      '.dc-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}',
      '.dc-card{border:1px solid var(--dsw-alias-border,#e5e7eb);border-radius:9px;padding:10px 12px;background:var(--dsw-alias-bg-secondary,#fafafa)}',
      '.dc-card .drive{font-weight:600;font-size:13px}',
      '.dc-bar{height:5px;border-radius:999px;background:var(--dsw-alias-border,#e5e7eb);overflow:hidden;margin:7px 0 5px}',
      '.dc-bar > i{display:block;height:100%;background:#0f766e}',
      '.dc-bar.warn > i{background:#b45309}',
      '.dc-bar.crit > i{background:#b91c1c}',
      '.dc-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border,#e5e7eb);padding-bottom:0}',
      '.dc-tab{appearance:none;border:none;background:none;color:var(--dsw-alias-fg-secondary,#6b7280);',
      'padding:7px 12px;font-size:13px;cursor:pointer;border-bottom:2px solid transparent}',
      '.dc-tab[data-on="1"]{color:#0f766e;border-bottom-color:#0f766e;font-weight:600}',
      '.dc-section{border:1px solid var(--dsw-alias-border,#e5e7eb);border-radius:10px;padding:12px 14px;background:var(--dsw-alias-bg-primary,#fff)}',
      '.dc-section h3{margin:0 0 8px;font-size:13px;font-weight:600}',
      '.dc-row{display:flex;align-items:center;gap:9px;padding:6px 2px;border-bottom:1px dashed var(--dsw-alias-border,#eef0f2)}',
      '.dc-row:last-child{border-bottom:none}',
      '.dc-row .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dc-row .size{font-variant-numeric:tabular-nums;color:var(--dsw-alias-fg-secondary,#6b7280);min-width:78px;text-align:right}',
      '.dc-badge{font-size:11px;padding:0 6px;border-radius:5px;white-space:nowrap}',
      '.dc-reason{font-size:11.5px;color:var(--dsw-alias-fg-secondary,#6b7280);margin:1px 0 4px 26px}',
      '.dc-muted{color:var(--dsw-alias-fg-secondary,#6b7280);font-size:12px}',
      '.dc-error{color:#b91c1c;font-size:12px;background:rgba(220,38,38,0.08);border-radius:7px;padding:7px 10px}',
      '.dc-ok{color:#0f766e;font-size:12px}',
      '.dc-confirm{border:1px solid #b45309;background:rgba(245,158,11,0.10);border-radius:9px;padding:10px 12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
      '.dc-sel{appearance:none;border:1px solid var(--dsw-alias-border,#d1d5db);border-radius:6px;padding:3px 7px;background:var(--dsw-alias-bg-primary,#fff);color:inherit;font-size:12px}',
      '.dc-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;word-break:break-all}',
      '.dc-list{max-height:230px;overflow:auto}',
      '.dc-kv{display:grid;grid-template-columns:92px 1fr;gap:3px 10px;font-size:12px}',
      '.dc-kv b{font-weight:500;color:var(--dsw-alias-fg-secondary,#6b7280)}',
    ].join('')

    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById('dsh-disk-cleaner-style')) return
      var style = document.createElement('style')
      style.id = 'dsh-disk-cleaner-style'
      style.textContent = CSS
      document.head.appendChild(style)
    }

    /* ------------------------------------------------------------ fragments */

    function Btn(props) {
      return h('button', {
        className: cls('dc-btn', props.variant || ''),
        onClick: props.onClick,
        disabled: props.disabled === true,
        title: props.title || undefined,
      }, props.children)
    }

    function Badge(props) {
      var tone = riskTone(props.risk)
      return h('span', {
        className: 'dc-badge',
        style: { color: tone.fg, background: tone.bg },
      }, props.label || tone.label)
    }

    function VolumeCard(props) {
      var volume = props.volume
      var usedPercent = volume.totalBytes ? (volume.usedBytes / volume.totalBytes) * 100 : 0
      var tone = volume.freePercent < 10 ? 'crit' : volume.freePercent < 20 ? 'warn' : ''
      return h('div', { className: 'dc-card' },
        h('div', { className: 'drive' }, volume.drive),
        h('div', { className: 'dc-bar ' + tone }, h('i', { style: { width: Math.min(100, usedPercent).toFixed(1) + '%' } })),
        h('div', { className: 'dc-sub' }, '可用 ' + fmtBytes(volume.freeBytes) + ' / 共 ' + fmtBytes(volume.totalBytes)),
        h('div', { className: 'dc-sub' }, volume.freePercent + '% 空闲'),
      )
    }

    function Row(props) {
      return h('div', { className: 'dc-row' },
        props.left || null,
        h('div', { className: 'name', title: props.title || undefined }, props.children),
        props.right || null,
      )
    }

    /* --------------------------------------------------------------- clean */

    function CleanTab(props) {
      var state = React.useState(null) // scan result
      var scanResult = state[0], setScanResult = state[1]
      var cleanupState = React.useState(null) // dry-run sizes
      var cleanupRows = cleanupState[0], setCleanupRows = cleanupState[1]
      var selectState = React.useState({})
      var selected = selectState[0], setSelected = selectState[1]
      var busyState = React.useState('')
      var busy = busyState[0], setBusy = busyState[1]
      var errorState = React.useState('')
      var error = errorState[0], setError = errorState[1]
      var confirmState = React.useState(false)
      var confirming = confirmState[0], setConfirming = confirmState[1]
      var noteState = React.useState('')
      var note = noteState[0], setNote = noteState[1]

      var catalog = props.catalog || []

      React.useEffect(function () {
        if (catalog.length === 0) return
        var next = {}
        for (var i = 0; i < catalog.length; i++) next[catalog[i].name] = catalog[i].risk === 'safe'
        setSelected(next)
      }, [catalog.length])

      function totalSelectedBytes() {
        var total = 0
        for (var key in selected) {
          if (!selected[key]) continue
          var row = (cleanupRows || []).filter(function (item) { return item.name === key })[0]
          if (row) total += row.bytes || 0
        }
        return total
      }

      function selectedNames() {
        var names = []
        for (var key in selected) if (selected[key]) names.push(key)
        return names
      }

      async function runScan() {
        setBusy('scan')
        setError('')
        setNote('')
        try {
          var result = await api('scan', { target: 'C:\\', depth: 2, top: 30 }, 20 * 60 * 1000)
          setScanResult(result)
          setNote('扫描完成，用时 ' + Math.round((result.elapsedMs || 0) / 1000) + ' 秒')
          setBusy('measure')
          var measured = await api('cleanup', { items: catalogsNames(), dryRun: true }, 5 * 60 * 1000)
          setCleanupRows(measured.results || [])
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      async function dryRun() {
        setBusy('measure')
        setError('')
        try {
          var measured = await api('cleanup', { items: catalogsNames(), dryRun: true }, 5 * 60 * 1000)
          setCleanupRows(measured.results || [])
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      function catalogsNames() {
        return catalog.map(function (item) { return item.name })
      }

      async function doClean() {
        setBusy('clean')
        setError('')
        try {
          var result = await api('cleanup', { items: selectedNames(), dryRun: false, confirm: true }, 30 * 60 * 1000)
          setCleanupRows(result.results || [])
          setConfirming(false)
          setNote('已释放 ' + fmtBytes(result.totalBytes))
          props.onChanged && props.onChanged()
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      var errorBox = error ? h('div', { className: 'dc-error' }, error) : null
      var noteBox = note ? h('div', { className: 'dc-ok' }, note) : null

      var scanBlock = h('div', { className: 'dc-section' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('h3', { style: { margin: 0 } }, '占用地图'),
          h('div', { className: 'dc-spacer', style: { flex: 1 } }),
          h(Btn, { onClick: runScan, disabled: busy !== '', variant: 'primary' },
            busy === 'scan' ? '扫描中…' : scanResult ? '重新扫描' : '扫描 C 盘'),
          h(Btn, { onClick: dryRun, disabled: busy !== '' }, busy === 'measure' ? '统计中…' : '刷新清理统计'),
        ),
        scanResult
          ? h('div', { style: { marginTop: 10 } },
            h('div', { className: 'dc-sub', style: { marginBottom: 6 } },
              '共 ' + fmtBytes(scanResult.totalBytes) + '，剩余 ' + fmtBytes(scanResult.freeBytes) +
              (scanResult.wizTree ? '　·　WizTree：' + scanResult.wizTree : '')),
            h('div', { className: 'dc-list' },
              (scanResult.topDirectories || []).slice(0, 12).map(function (entry) {
                var graded = (scanResult.junk || []).filter(function (junk) { return junk.path === entry.path })[0]
                return h('div', { key: entry.path },
                  h(Row, {
                    right: h('div', { className: 'size' }, fmtBytes(entry.bytes)),
                  }, entry.path),
                  graded ? h('div', { className: 'dc-reason' }, h(Badge, { risk: graded.risk }), ' ' + graded.reason) : null,
                )
              }),
            ),
          )
          : h('div', { className: 'dc-muted', style: { marginTop: 8 } },
            '点「扫描 C 盘」用 WizTree 出一张占用地图。没装 WizTree 时这一步会提示，其余功能不受影响。'))

      var cleanBlock = h('div', { className: 'dc-section' },
        h('h3', null, '可清理项（勾选后才会删）'),
        catalog.map(function (item) {
          var row = (cleanupRows || []).filter(function (entry) { return entry.name === item.name })[0]
          var toggle = function () {
            var next = Object.assign({}, selected)
            next[item.name] = !next[item.name]
            setSelected(next)
          }
          return h('div', { key: item.name },
            h(Row, {
              left: h('input', {
                type: 'checkbox',
                checked: selected[item.name] === true,
                onChange: toggle,
                'aria-label': item.label,
              }),
              right: h('div', { className: 'size' }, row ? fmtBytes(row.bytes) : '—'),
            }, item.label, ' ', h(Badge, { risk: item.risk })),
            h('div', { className: 'dc-reason' }, item.reason),
          )
        }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' } },
          h('div', { className: 'dc-muted' }, '已选 ' + selectedNames().length + ' 项，预计释放 ' + fmtBytes(totalSelectedBytes())),
          h('div', { style: { flex: 1 } }),
          h(Btn, { variant: 'danger', disabled: busy !== '' || selectedNames().length === 0, onClick: function () { setConfirming(true) } }, '清理选中项'),
        ),
        confirming
          ? h('div', { className: 'dc-confirm', style: { marginTop: 10 } },
            h('div', null, '将删除 ' + selectedNames().length + ' 项，预计释放 ' + fmtBytes(totalSelectedBytes()) + '。删除后不可恢复。'),
            h('div', { style: { flex: 1 } }),
            h(Btn, { onClick: function () { setConfirming(false) } }, '取消'),
            h(Btn, { variant: 'danger', disabled: busy !== '', onClick: doClean }, busy === 'clean' ? '清理中…' : '确认清理'),
          )
          : null,
      )

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        errorBox, noteBox, scanBlock, cleanBlock)
    }

    /* -------------------------------------------------------------- migrate */

    function MigrateTab(props) {
      var state = React.useState(null)
      var data = state[0], setData = state[1]
      var volumesState = React.useState([])
      var volumes = volumesState[0], setVolumes = volumesState[1]
      var targetState = React.useState({})
      var targets = targetState[0], setTargets = targetState[1]
      var previewState = React.useState({})
      var previews = previewState[0], setPreviews = previewState[1]
      var busyState = React.useState('')
      var busy = busyState[0], setBusy = busyState[1]
      var errorState = React.useState('')
      var error = errorState[0], setError = errorState[1]
      var noteState = React.useState('')
      var note = noteState[0], setNote = noteState[1]
      var confirmState = React.useState(null)
      var confirming = confirmState[0], setConfirming = confirmState[1]
      var appsState = React.useState([])
      var apps = appsState[0], setApps = appsState[1]

      React.useEffect(function () {
        api('state').then(function (snapshot) {
          var others = (snapshot.volumes || []).filter(function (volume) { return volume.drive !== 'C:\\' })
          setVolumes(others)
        }).catch(function () {})
        api('apps', { top: 12 }).then(function (result) {
          var onC = (result.apps || []).filter(function (app) {
            return !app.installLocation || /^C:\\/i.test(app.installLocation)
          })
          setApps(onC)
        }).catch(function () {})
        load(false)
      }, [])

      async function load(withSizes) {
        setBusy('load')
        setError('')
        try {
          var result = await api('candidates', {}, 10 * 60 * 1000)
          setData(result)
          if (withSizes) setNote('已量完各目录体积')
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      function defaultTarget(row) {
        if (targets[row.id]) return targets[row.id]
        var best = volumes.slice().sort(function (a, b) { return b.freeBytes - a.freeBytes })[0]
        if (!best) return ''
        var leaf = row.path.split('\\').filter(Boolean).pop() || row.id
        var base = best.drive.replace(/\\$/, '')
        return base + '\\Moved\\' + leaf
      }

      async function preview(row) {
        setBusy('preview:' + row.id)
        setError('')
        try {
          var result = await api('migrate', { source: row.path, target: defaultTarget(row), dryRun: true }, 10 * 60 * 1000)
          var next = Object.assign({}, previews)
          next[row.id] = result
          setPreviews(next)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      async function migrate(row) {
        setBusy('migrate:' + row.id)
        setError('')
        try {
          var result = await api('migrate', { source: row.path, target: defaultTarget(row), dryRun: false, confirm: true }, 60 * 60 * 1000)
          setConfirming(null)
          if (result.error) setError(result.error)
          else setNote('已搬到 ' + result.target + '，原路径留了目录联接')
          props.onChanged && props.onChanged()
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      var rows = (data && data.candidates) || []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        error ? h('div', { className: 'dc-error' }, error) : null,
        note ? h('div', { className: 'dc-ok' }, note) : null,
        h('div', { className: 'dc-section' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('h3', { style: { margin: 0 } }, '可搬走的目录'),
            h('div', { style: { flex: 1 } }),
            h(Btn, { onClick: function () { load(true) }, disabled: busy !== '' }, busy === 'load' ? '测量中…' : '重新测量'),
          ),
          h('div', { className: 'dc-muted', style: { margin: '6px 0 8px' } },
            '搬移 = 复制到目标盘 → 校验体积 → 删源 → 原地建目录联接。程序仍按原路径访问，不会察觉。程序本体不能这样搬，只能卸载重装。'),
          rows.length === 0
            ? h('div', { className: 'dc-muted' }, busy === 'load' ? '正在量体积…' : '没有可搬的目录')
            : rows.map(function (row) {
              var blocked = row.kind === 'blocked'
              var previewRow = previews[row.id]
              return h('div', { key: row.id, style: { padding: '7px 0', borderBottom: '1px dashed var(--dsw-alias-border,#eef0f2)' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('div', { style: { flex: 1, minWidth: 180 } },
                    h('div', null, row.label, ' ', blocked ? h(Badge, { risk: 'never', label: '不建议' }) : null),
                    h('div', { className: 'dc-mono dc-muted' }, row.path),
                  ),
                  h('div', { className: 'size' }, row.size || fmtBytes(row.bytes)),
                  blocked
                    ? h('div', { className: 'dc-muted', style: { flexBasis: '100%' } }, row.reason)
                    : [
                      h('select', {
                        key: 'sel',
                        className: 'dc-sel',
                        value: defaultTarget(row),
                        onChange: function (event) {
                          var next = Object.assign({}, targets)
                          next[row.id] = event.target.value
                          setTargets(next)
                        },
                      }, volumes.length === 0
                        ? h('option', { value: '' }, '没有其他磁盘')
                        : volumes.map(function (volume) {
                          var base = volume.drive.replace(/\\$/, '')
                          var leaf = row.path.split('\\').filter(Boolean).pop() || row.id
                          var option = base + '\\Moved\\' + leaf
                          return h('option', { key: option, value: option }, volume.drive + ' 可用 ' + fmtBytes(volume.freeBytes))
                        })),
                      h(Btn, { key: 'prev', onClick: function () { preview(row) }, disabled: busy !== '' },
                        busy === 'preview:' + row.id ? '预览中…' : '预览'),
                      h(Btn, {
                        key: 'go',
                        variant: 'primary',
                        disabled: busy !== '' || !previewRow,
                        title: previewRow ? '' : '先跑一次预览',
                        onClick: function () { setConfirming(row) },
                      }, '搬移'),
                    ],
                ),
                previewRow
                  ? h('div', { className: 'dc-kv', style: { marginTop: 6 } },
                    h('b', null, '预计搬移'), h('span', null, fmtBytes(previewRow.bytes)),
                    h('b', null, '目标'), h('span', { className: 'dc-mono' }, previewRow.target),
                    (previewRow.warnings || []).length
                      ? [h('b', { key: 'w' }, '注意'), h('span', { key: 'wt', style: { color: '#b45309' } }, previewRow.warnings.join(' '))]
                      : null,
                  )
                  : null,
                confirming && confirming.id === row.id
                  ? h('div', { className: 'dc-confirm', style: { marginTop: 8 } },
                    h('div', null, '把 ' + fmtBytes(previewRow ? previewRow.bytes : row.bytes) + ' 搬到 ' + defaultTarget(row) + '？会先复制并校验，再删源。'),
                    h('div', { style: { flex: 1 } }),
                    h(Btn, { onClick: function () { setConfirming(null) } }, '取消'),
                    h(Btn, { variant: 'danger', disabled: busy !== '', onClick: function () { migrate(row) } }, '确认搬移'),
                  )
                  : null,
              )
            }),
        ),
        h('div', { className: 'dc-section' },
          h('h3', null, 'C 盘上的已装软件'),
          h('div', { className: 'dc-muted', style: { margin: '6px 0 8px' } },
            '程序本体不能靠搬目录换盘：注册表卸载项、App Paths、服务注册与写死的绝对路径都记着原位置，搬完卸载器失效、更新断链。要腾位置只有「卸载后重装到目标盘」这一条路。'),
          apps.length === 0
            ? h('div', { className: 'dc-muted' }, busy === 'load' ? '读取中…' : '未读到安装信息')
            : apps.map(function (app) {
              return h(Row, {
                key: app.name + (app.installLocation || ''),
                right: h('div', { className: 'size' }, app.sizeMB ? app.sizeMB + ' MB' : '—'),
                title: app.installLocation || '',
              }, app.name, ' ', h(Badge, { risk: 'caution', label: '需重装' }))
            }),
        ),
      )
    }

    /* ------------------------------------------------------------- schedule */

    function ScheduleTab(props) {
      var state = React.useState(null)
      var snapshot = state[0], setSnapshot = state[1]
      var busyState = React.useState('')
      var busy = busyState[0], setBusy = busyState[1]
      var errorState = React.useState('')
      var error = errorState[0], setError = errorState[1]

      React.useEffect(function () {
        api('state').then(setSnapshot).catch(function (e) { setError(String(e.message || e)) })
      }, [])

      async function patch(next) {
        setBusy('save')
        setError('')
        try {
          var schedule = await api('schedule', next)
          setSnapshot(function (previous) { return Object.assign({}, previous || {}, { schedule: schedule }) })
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy('')
        }
      }

      var schedule = (snapshot && snapshot.schedule) || { enabled: false, everyHours: 24, autoClean: false, target: 'C:\\' }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        error ? h('div', { className: 'dc-error' }, error) : null,
        h('div', { className: 'dc-section' },
          h('h3', null, '定时扫描'),
          h('div', { className: 'dc-muted', style: { marginBottom: 8 } },
            '开启后宿主会按间隔自动扫一遍并记录结果；「自动清理」默认关闭，打开后只会清风险等级为「可清理」的项目，回收站、更新缓存、DISM 永远不会被自动执行。'),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('input', {
                type: 'checkbox',
                checked: schedule.enabled === true,
                onChange: function (event) { patch({ enabled: event.target.checked }) },
                disabled: busy !== '',
              }),
              '启用定时扫描'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              '每',
              h('select', {
                className: 'dc-sel',
                value: String(schedule.everyHours),
                onChange: function (event) { patch({ everyHours: Number(event.target.value) }) },
                disabled: busy !== '' || !schedule.enabled,
              }, [6, 12, 24, 72, 168].map(function (hours) {
                return h('option', { key: hours, value: String(hours) }, hours + ' 小时')
              })),
              '扫一次'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('input', {
                type: 'checkbox',
                checked: schedule.autoClean === true,
                onChange: function (event) { patch({ autoClean: event.target.checked }) },
                disabled: busy !== '' || !schedule.enabled,
              }),
              '顺带清理安全项'),
          ),
          h('div', { className: 'dc-kv', style: { marginTop: 10 } },
            h('b', null, '上次运行'), h('span', null, fmtTime(schedule.lastRun)),
            h('b', null, '下次运行'), h('span', null, fmtTime(schedule.nextAt)),
            h('b', null, '状态'), h('span', null, schedule.running ? '正在运行' : schedule.enabled ? '已启用' : '未启用'),
          ),
        ),
        h('div', { className: 'dc-section' },
          h('h3', null, '最近记录'),
          ((snapshot && snapshot.history) || []).length === 0
            ? h('div', { className: 'dc-muted' }, '还没有记录')
            : ((snapshot && snapshot.history) || []).map(function (entry, index) {
              return h('div', { key: index, style: { padding: '5px 0', borderBottom: '1px dashed var(--dsw-alias-border,#eef0f2)' } },
                h('div', { style: { display: 'flex', gap: 10, alignItems: 'center' } },
                  h('span', { className: 'dc-muted' }, fmtTime(entry.at)),
                  entry.error
                    ? h('span', { style: { color: '#b91c1c' } }, '失败：' + entry.error)
                    : h('span', null,
                      '扫描 ' + entry.target + '：共 ' + fmtBytes(entry.totalBytes) + '，剩余 ' + fmtBytes(entry.freeBytes) +
                      (entry.cleanedBytes ? '，清理 ' + fmtBytes(entry.cleanedBytes) : '')),
                ),
                (entry.junk || []).length
                  ? h('div', { className: 'dc-sub' }, entry.junk.map(function (item) {
                    return item.label + ' ' + fmtBytes(item.bytes)
                  }).join('　·　'))
                  : null,
              )
            }),
        ),
      )
    }

    /* ----------------------------------------------------------------- page */

    function PanelPage() {
      var tabState = React.useState('clean')
      var tab = tabState[0], setTab = tabState[1]
      var snapshotState = React.useState(null)
      var snapshot = snapshotState[0], setSnapshot = snapshotState[1]
      var errorState = React.useState('')
      var error = errorState[0], setError = errorState[1]

      var refresh = React.useCallback(function () {
        api('state').then(function (next) {
          setSnapshot(next)
          setError('')
        }).catch(function (e) { setError(String(e.message || e)) })
      }, [])

      React.useEffect(function () {
        refresh()
        var timer = setInterval(refresh, 60000)
        return function () { clearInterval(timer) }
      }, [refresh])

      var catalog = (snapshot && snapshot.catalog && snapshot.catalog.items) || []

      var volumes = (snapshot && snapshot.volumes) || []
      return h('div', { className: 'dc-root' },
        h('div', { className: 'dc-head' },
          h('div', { className: 'dc-title' }, '磁盘清理'),
          h('div', { className: 'dc-sub' }, snapshot && snapshot.version ? 'v' + snapshot.version : ''),
          h('div', { style: { flex: 1 } }),
          snapshot
            ? h('div', { className: 'dc-sub' }, snapshot.wizTree ? 'WizTree 就绪' : '未找到 WizTree')
            : null,
          h(Btn, { onClick: refresh }, '刷新'),
        ),
        error ? h('div', { className: 'dc-error' }, error) : null,
        h('div', { className: 'dc-cards' },
          volumes.map(function (volume) { return h(VolumeCard, { key: volume.drive, volume: volume }) })),
        h('div', { className: 'dc-tabs' },
          [['clean', '清理'], ['migrate', '迁移'], ['schedule', '定时']].map(function (entry) {
            return h('button', {
              key: entry[0],
              className: 'dc-tab',
              'data-on': tab === entry[0] ? '1' : '0',
              onClick: function () { setTab(entry[0]) },
            }, entry[1])
          }),
        ),
        tab === 'clean'
          ? h(CleanTab, { catalog: catalog, onChanged: refresh })
          : tab === 'migrate'
            ? h(MigrateTab, { onChanged: refresh })
            : h(ScheduleTab, null),
      )
    }

    function RailIcon(props) {
      var size = props && typeof props.size === 'number' ? props.size : 18
      return h('span', { 'aria-hidden': 'true', style: { display: 'inline-flex' } },
        h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('ellipse', { cx: 12, cy: 6, rx: 7.5, ry: 3 }),
        h('path', { d: 'M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6' }),
        h('path', { d: 'M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6' }),
      ))
    }

    /* ---------------------------------------------------------------- setup */

    function installPanel(ctx) {
      try {
        ctx.effect(function () {
          var disposers = []
          var slots = ctx.slots
          if (!slots || typeof slots.inject !== 'function') return function () {}
          try {
            disposers.push(slots.inject('main', function () {
              return slots.register({ name: 'main', key: PANEL_ID, inject: function () { return {} } }, PanelPage)
            }))
          } catch (error) {
            console.warn('[dsh-disk-cleaner] main page registration failed:', error)
          }
          try {
            disposers.push(slots.inject('sidebar.panellist', function () {
              return slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 13,
                label: function () { return '磁盘清理' },
              }, RailIcon)
            }))
          } catch (error) {
            console.warn('[dsh-disk-cleaner] sidebar.panellist registration failed:', error)
          }
          return function () {
            for (var i = disposers.length - 1; i >= 0; i--) {
              try { disposers[i]() } catch (error) { /* best effort */ }
            }
          }
        }, 'dsh-disk-cleaner: panel')
      } catch (error) {
        console.warn('[dsh-disk-cleaner] panel install failed:', error)
      }
    }

    exports.inject = ['slots']
    exports.apply = function (ctx) {
      if (typeof document === 'undefined') return
      ensureStyle()
      installPanel(ctx)
    }
    exports.__testing = { fmtBytes, riskTone, PanelPage, RailIcon }

    return module.exports
  },
})