import { clockText, compileQuery, countRows, deviceNames, display, firstDevice, isFrame, nextFrame, paced, parseFile, parseLine, Resume, studioCss, tagHue, toText, trimTops } from './logs.js'
import { icons, t } from './text.js'

const ROW = 18
const MAX_ENTRIES = 10_000
/** Trim in blocks, so a full buffer is not shifted on every batch. */
const TRIM = 1_000
/** One message holds 1 MiB of JSON, and escaping can grow the text. */
const UPLOAD_CHARS = 250_000
/** Reaching for the app list, or coming back to the panel, asks the device at most this often. */
const APPS_MS = 5_000
/** Focus and visibility change together: wait this long for the other one. */
const COLORS_MS = 100
const STANDARD = { time: true, date: false, process: true, thread: true, tag: true, level: true }
const COMPACT = { ...STANDARD, time: false, process: false }

const label = (el, text) => { el.title = text; el.setAttribute('aria-label', text) }
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})


/** One Logcat: its own device, filter and stream. A split panel holds two, as in Android Studio. */
async function createPane(view, storageKey, onSplit) {
const root = document.getElementById('pane').content.firstElementChild.cloneNode(true)
document.body.append(root)
const refs = {}
for (const el of root.querySelectorAll('[data-ref]')) refs[el.dataset.ref] = el
const { list, space, rows, menu, detail, status } = refs
for (const [name, text] of [['device', t.device], ['app', t.app], ['level', t.level], ['query', t.filter], ['detailClose', t.close]]) label(refs[name], text)
refs.query.placeholder = t.filter
refs.detailClose.innerHTML = icons.close

const away = new AbortController()

// ---- What the person chose, kept in the plugin's storage ----
const prefs = { serial: null, pkg: null, level: 'V', query: '', clearedAt: {}, wrap: false, format: null, ...(await orca.storage.get(storageKey)) }
const save = () => void orca.storage.set(storageKey, prefs).catch(() => {})
refs.level.value = prefs.level
refs.query.value = prefs.query

// ---- Entries ----
let entries = []
let shown = entries
let matches = null
let dropped = 0
const resume = new Resume()

function applyQuery() {
  try {
    matches = compileQuery(prefs.query)
    refs.query.classList.remove('bad')
  } catch {
    refs.query.classList.add('bad')
    return
  }
  shown = matches ? entries.filter(matches) : entries
  relayout()
}

function append(text) {
  for (const line of text.split('\n')) {
    const entry = parseLine(line)
    if (!entry || resume.seen(entry.time, line)) continue
    entries.push(entry)
    if (matches?.(entry)) shown.push(entry)
  }
  if (entries.length > MAX_ENTRIES + TRIM) {
    const excess = entries.length - MAX_ENTRIES
    let gone = excess
    if (matches) {
      gone = 0
      for (let i = 0; i < excess; i++) if (matches(entries[i])) gone++
    }
    const height = topOf(gone)
    entries.splice(0, excess)
    if (matches) shown.splice(0, gone)
    tops = trimTops(tops, gone)
    // Keep what the person is reading in place.
    if (!follow) list.scrollTop -= height
  }
  invalidate()
}

function setEntries(next) {
  entries = next
  shown = matches ? entries.filter(matches) : entries
  dropped = 0
  follow = true
  closeDetail()
  relayout()
}

// ---- Layout: rows are 18px each, or as many 18px rows as a wrapped message needs ----
let tops = [0]
let measure = null

function relayout() {
  tops = [0]
  measure = null
  invalidate()
}
function measurer() {
  if (measure) return measure
  const style = getComputedStyle(list)
  const context = document.createElement('canvas').getContext('2d')
  context.font = `${style.fontSize} ${style.fontFamily}`
  const probe = pool[0] ?? addRow()
  const wasHidden = probe.row.hidden
  probe.row.hidden = false
  const width = probe.cells.message.getBoundingClientRect().width
  probe.row.hidden = wasHidden
  const wide = new Map()
  const widthOf = (char) => {
    if (!wide.has(char)) wide.set(char, context.measureText(char).width)
    return wide.get(char)
  }
  return (measure = { width, char: context.measureText('0'.repeat(100)).width / 100, widthOf })
}
function topOf(index) {
  if (!prefs.wrap) return index * ROW
  const { width, char, widthOf } = measurer()
  while (tops.length <= index) {
    const i = tops.length - 1
    tops.push(tops[i] + ROW * countRows(shown[i].message, width, char, widthOf))
  }
  return tops[index]
}
function indexAt(y) {
  if (!prefs.wrap) return Math.floor(y / ROW)
  topOf(shown.length)
  let low = 0
  let high = shown.length
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (tops[middle] <= y) low = middle
    else high = middle - 1
  }
  return low
}

// ---- Drawing: only visible rows exist, and only when something changed ----
let follow = true
let frame = 0
let selected = null
/** Where the last draw left the list. */
let drawn = { top: 0, height: 0, width: 0 }
const pool = []

function invalidate() {
  if (!frame) frame = requestAnimationFrame(draw)
}

function addRow() {
  const row = document.createElement('div')
  row.className = 'line'
  const cells = {}
  for (const name of ['time', 'process', 'tag', 'level', 'message']) {
    cells[name] = document.createElement('span')
    cells[name].className = name
    row.append(cells[name])
  }
  const item = { row, cells, entry: null }
  pool.push(item)
  rows.append(row)
  return item
}

const format = () => prefs.format ?? (root.clientWidth < 560 ? COMPACT : STANDARD)

function draw() {
  frame = 0
  const shape = format()
  const classes = ['time', 'process', 'tag', 'level'].filter((name) => !shape[name]).map((name) => `no-${name}`)
  for (const name of ['date', 'thread']) if (shape[name]) classes.push(name)
  if (prefs.wrap) classes.push('wrap')
  const className = classes.join(' ')
  if (list.className !== className || list.clientWidth !== drawn.width) {
    if (list.className !== className) for (const item of pool) item.entry = null
    list.className = className
    drawn.width = list.clientWidth
    tops = [0]
    measure = null
  }
  const total = topOf(shown.length)
  space.style.height = `${total}px`
  if (follow) {
    list.scrollTop = total
    drawn.top = list.scrollTop
    drawn.height = list.clientHeight
  }
  const first = Math.max(0, indexAt(list.scrollTop) - 4)
  const last = Math.min(shown.length, indexAt(list.scrollTop + list.clientHeight) + 5)
  const count = Math.max(0, last - first)
  while (pool.length < count) addRow()
  rows.style.transform = `translateY(${topOf(Math.min(first, shown.length))}px)`
  pool.forEach((item, index) => {
    const entry = index < count ? shown[first + index] : null
    item.row.hidden = !entry
    if (entry && item.entry !== entry) {
      item.cells.time.textContent = clockText(entry.time, shape.date)
      item.cells.process.textContent = shape.thread ? `${entry.pid}-${entry.tid}` : entry.pid
      item.cells.tag.textContent = entry.tag
      item.cells.tag.style.setProperty('--hue', tagHue(entry.tag))
      item.cells.level.textContent = entry.level
      item.cells.message.textContent = display(entry.message)
    }
    item.entry = entry
    if (!entry) return
    item.row.style.height = prefs.wrap ? `${topOf(first + index + 1) - topOf(first + index)}px` : ''
    item.row.className = `line ${entry.level}${entry === selected ? ' selected' : ''}`
  })
  const notice = shown.length ? '' : (!file && problem) || t.noLogs
  refs.empty.hidden = !notice
  refs.empty.textContent = notice
  drawTools()
  const skipped = dropped ? ` · ${dropped.toLocaleString()} ${t.dropped}` : ''
  const now = file ? t.file + file : paused ? t.paused : state
  status.textContent = toast || `${recording ? `● ${t.isRecording} · ` : ''}${now} · ${shown.length.toLocaleString()} ${t.lines}${skipped}`
  status.classList.toggle('link', !!toast && !!toastPath)
}

list.addEventListener('scroll', () => {
  const { scrollTop, clientHeight, scrollHeight } = list
  const atEnd = scrollTop + clientHeight >= scrollHeight - ROW
  // Only the person moving up stops following; a resize or new lines also leave the end behind.
  if (follow && !atEnd && (clientHeight !== drawn.height || scrollTop >= drawn.top)) return invalidate()
  if (follow && atEnd) return
  follow = atEnd
  invalidate()
}, { passive: true })
/** Wide and low, as under an editor: one row of pickers, the detail beside the log, more toolbar columns. */
function arrange() {
  root.classList.toggle('wide', root.clientWidth >= 700 && root.clientWidth > root.clientHeight * 1.4)
  const tall = [...refs.tools.children].reduce((sum, el) => sum + (el.tagName === 'HR' ? 9 : 28), 8)
  const columns = Math.min(4, Math.ceil(tall / Math.max(60, refs.tools.clientHeight)))
  refs.tools.style.width = `${columns * 28 + 7}px`
  refs.tools.classList.toggle('columns', columns > 1)
  invalidate()
}
const resizes = new ResizeObserver(arrange)
resizes.observe(list)
resizes.observe(root)

// ---- Detail: the whole message, with its other lines (a stack trace) ----
function select(entry) {
  selected = entry
  const same = (e) => e && e.time === entry.time && e.tid === entry.tid && e.tag === entry.tag && e.level === entry.level
  const at = entries.indexOf(entry)
  let from = at
  let to = at
  while (same(entries[from - 1])) from--
  while (same(entries[to + 1])) to++
  refs.detailHead.textContent = `${clockText(entry.time, true)}  ${entry.pid}-${entry.tid}  ${entry.level}/${entry.tag}`
  refs.detailText.textContent = entries.slice(from, to + 1).map((e) => e.message).join('\n')
  detail.hidden = false
  follow = false
  invalidate()
}
function closeDetail() {
  selected = null
  detail.hidden = true
  invalidate()
}
rows.onclick = (event) => {
  const row = event.target.closest('.line')
  const entry = pool.find((item) => item.row === row)?.entry
  if (entry) select(entry)
}
refs.detailClose.onclick = closeDetail

function moveFrame(step) {
  const from = selected ? shown.indexOf(selected) : step < 0 ? shown.length : indexAt(list.scrollTop) - 1
  const to = nextFrame(shown, from, step)
  if (to < 0) return
  select(shown[to])
  const top = topOf(to)
  if (top < list.scrollTop || top > list.scrollTop + list.clientHeight * 0.6 - ROW) list.scrollTop = Math.max(0, top - list.clientHeight / 3)
}

// ---- Stream: a pull is waiting only while the panel is visible and not paused ----
let devices = []
let rev = 0
let run = 0
let stream = crypto.randomUUID()
let paused = false
/** Name of the imported file being shown instead of a device. */
let file = null
let state = t.waiting
let problem = ''
let failures = 0
let loop = null
let recording = null
let mapping = null
let toast = ''
let toastPath = false
let seenSave = 0
let seenFail = 0
/** Which mapping the lines here were read with; null until the worker says. */
let mappingRev = null
/** The device this pane has shown, kept while it is away; its name for the list. */
let used = null

function notify(text, path = false) {
  toast = text
  toastPath = path
  invalidate()
}

/** Starts, or with nothing to show for it stops, the pull loop. The worker ends adb with it. */
function sync() {
  loop?.abort()
  loop = null
  if (paused || file || document.hidden) return
  loop = new AbortController()
  void pullLoop(loop.signal)
}

async function pullLoop(signal) {
  while (!signal.aborted) {
    let out = null
    try {
      const input = { view, stream, serial: prefs.serial, pkg: prefs.pkg, level: prefs.level, since: resume.time, rev }
      out = await orca.plugin.request('logcat.pull', input, { signal, timeoutMs: 90_000 })
    } catch (error) {
      if (signal.aborted) return
      out = { status: 'ended', message: error.message, text: '', dropped: 0, run, rev, devices }
    }
    if (signal.aborted) return
    if (!out) continue
    if (out.mappingRev !== undefined && out.mappingRev !== mappingRev) {
      const first = mappingRev === null
      mappingRev = out.mappingRev
      // Changed from the other pane: read this one's lines again too.
      if (!first) return restart()
    }
    if (out.run !== run) {
      run = out.run
      resume.restart()
    }
    if (out.rev !== rev) {
      rev = out.rev
      setDevices(out.devices)
    }
    dropped += out.dropped
    show(out)
    if (out.text) append(out.text)
    else invalidate()

    if (out.status === 'ended' || out.status === 'no-adb' || out.status === 'no-package') {
      await sleep(Math.min(1000 * 2 ** failures++, 30_000), signal)
    } else if (out.text) failures = 0
    // No frames, no pulls: if Orca stops painting this panel, the worker's lease runs out.
    await new Promise(requestAnimationFrame)
  }
}

function show({ status, message, saved, failed, ...out }) {
  problem = { waiting: connected() ? '' : t.noDevice, 'no-adb': t.noAdb, 'no-package': t.noPackage + message, ended: message }[status] ?? ''
  state = { ok: t.streaming, ended: t.retrying, 'no-adb': t.noAdb, 'no-package': t.noPackage + message }[status] ?? t.waiting
  if ('recording' in out) mapping = out.mapping
  captured({ recording: out.recording ?? null, saved, failed })
}
function captured({ recording: now, saved, failed }) {
  recording = now
  if (failed && failed.at > seenFail) {
    if (failed.at > Date.now() - 60_000) notify(failed.remote ? t.keptOnDevice + failed.remote : t.recordFailed + failed.message)
    seenFail = failed.at
  }
  if (saved && saved.at > seenSave) {
    // A recording may end while the panel is away: still say where it went, for a minute.
    if (saved.at > Date.now() - 60_000) notify(t.saved + saved.path, true)
    seenSave = saved.at
  }
}

/** A new stream with the recent lines of the chosen device, app and level. */
function restart() {
  file = null
  paused = false
  stream = crypto.randomUUID()
  failures = 0
  toast = ''
  resume.reset(prefs.clearedAt[prefs.serial] ?? null)
  setEntries([])
  sync()
}

function setDevices(next) {
  devices = next
  const online = devices.filter((d) => d.state === 'device')
  const names = deviceNames(devices)
  refs.device.replaceChildren(
    ...devices.map((d, i) => new Option(d.state === 'device' ? names[i] : `${names[i]} (${d.state})`, d.serial))
  )
  if (!devices.length) refs.device.append(new Option('-', ''))
  // Another device is picked only while there is nothing to lose: a loose cable must not clear the log.
  if (!entries.length && online.length && !online.some((d) => d.serial === used?.serial)) used = null
  const chosen = online.find((d) => d.serial === (used?.serial ?? prefs.serial)) ?? (used ? null : firstDevice(online))
  if (used && !devices.some((d) => d.serial === used.serial)) refs.device.append(new Option(`${used.model} (offline)`, used.serial))
  if (chosen) {
    used = chosen
    const changed = chosen.serial !== prefs.serial
    prefs.serial = chosen.serial
    if (changed || !entries.length) resume.reset(prefs.clearedAt[prefs.serial] ?? null)
    if (changed) {
      stream = crypto.randomUUID()
      setEntries([])
    }
    if (appsOf !== chosen.serial) apps.run()
  } else appsOf = null
  refs.device.value = used?.serial ?? devices[0]?.serial ?? ''
}
let appsOf = null

function drawApps(apps) {
  const group = (title, items) => {
    const el = document.createElement('optgroup')
    el.label = title
    el.append(...items.map((app) => new Option(app.name, app.name)))
    return items.length ? [el] : []
  }
  if (prefs.pkg && !apps.some((app) => app.name === prefs.pkg)) apps = [{ name: prefs.pkg, running: false }, ...apps]
  refs.app.replaceChildren(
    new Option(t.allApps, ''),
    ...group(t.running, apps.filter((app) => app.running)),
    ...group(t.installed, apps.filter((app) => !app.running))
  )
  refs.app.value = prefs.pkg ?? ''
}

async function loadApps() {
  const { serial } = prefs
  appsOf = serial
  try {
    const found = await orca.plugin.request('logcat.packages', { serial })
    if (serial !== prefs.serial) return
    drawApps(found)
  } catch {
    appsOf = null
    // The device left or is still booting; the next device change or focus asks again.
  }
}
const apps = paced(loadApps, APPS_MS)

const connected = () => devices.some((d) => d.serial === prefs.serial && d.state === 'device')
refs.device.onchange = (event) => {
  prefs.serial = event.target.value
  used = devices.find((d) => d.serial === prefs.serial) ?? used
  save()
  restart()
  apps.run()
}
refs.app.onchange = (event) => { prefs.pkg = event.target.value || null; save(); restart() }
// Newly installed apps: refresh when the person reaches for the list, never on a timer.
refs.app.onpointerenter = () => { if (connected()) apps.ask() }
// The app may have been installed again meanwhile; asking lets the worker notice its new uid.
// Too soon after the last time, it asks later instead, and only once the panel is painted.
// A frame still waiting from a hidden panel is dropped: this check takes its place.
let checkFrame = 0
const checkApp = () => {
  cancelAnimationFrame(checkFrame)
  if (prefs.pkg && loop && connected()) apps.askLater(() => { checkFrame = requestAnimationFrame(checkApp) })
}
addEventListener('focus', checkApp, { signal: away.signal })
refs.level.onchange = (event) => { prefs.level = event.target.value; save(); restart() }

let typing
refs.query.oninput = (event) => {
  clearTimeout(typing)
  typing = setTimeout(() => { prefs.query = event.target.value; save(); applyQuery() }, 200)
}

// ---- Toolbar, in Android Studio's order ----
const ask = (name, input) => orca.plugin.request(`logcat.${name}`, input, { timeoutMs: 60_000 })
const attempt = (work) => async () => {
  toast = ''
  try {
    await work()
  } catch (error) {
    notify(t.failed + error.message)
  }
  invalidate()
}

let onFile = null
function pick(accept, handler) {
  onFile = handler
  refs.file.accept = accept
  refs.file.value = ''
  refs.file.click()
}
refs.file.onchange = () => {
  const [chosen] = refs.file.files
  if (chosen) void attempt(() => onFile(chosen))()
}

const importFile = async (chosen) => showFile(chosen.name, await chosen.text())
function showFile(name, text) {
  const parsed = parseFile(text)
  file = name
  sync()
  setEntries(parsed)
  follow = false
  list.scrollTop = 0
}

async function loadMapping(chosen) {
  const decoder = new TextDecoder()
  const upload = `${view}-${Date.now()}-${Math.random()}`
  for (let at = 0; at < chosen.size || at === 0; at += UPLOAD_CHARS) {
    const text = decoder.decode(await chosen.slice(at, at + UPLOAD_CHARS).arrayBuffer(), { stream: true })
    await ask('mapping', { upload, name: chosen.name, text, first: at === 0, last: at + UPLOAD_CHARS >= chosen.size }).then(mapped)
  }
  mapping = chosen.name
}

/** Reads the lines again, unless the pull loop has seen the new mapping and done so. */
function mapped(answer) {
  if (answer.mappingRev === mappingRev) return
  mappingRev = answer.mappingRev
  restart()
}

const actions = {
  clear: attempt(async () => {
    if (!file && resume.time) {
      prefs.clearedAt = { ...prefs.clearedAt, [prefs.serial]: resume.time }
      save()
    }
    setEntries([])
    if (!file && connected()) await ask('clear', { serial: prefs.serial })
  }),
  pause: () => {
    toast = ''
    if (file) return restart()
    paused = !paused
    sync()
    invalidate()
  },
  restart,
  end: () => { follow = !follow; invalidate() },
  up: () => moveFrame(-1),
  down: () => moveFrame(1),
  wrap: () => {
    const first = indexAt(list.scrollTop)
    prefs.wrap = !prefs.wrap
    save()
    relayout()
    if (!follow) requestAnimationFrame(() => { list.scrollTop = topOf(Math.min(first, shown.length)); invalidate() })
  },
  import: () => pick('.logcat,.txt,.log', importFile),
  export: attempt(async () => {
    const name = `logcat_${clockText(String(Date.now() / 1000 | 0) + '.000', true).slice(0, 14).replace(/\W/g, '')}.txt`
    await orca.files.saveAs({ suggestedName: name, mimeType: 'text/plain', data: toText(entries) })
  }),
  format: () => { menu.hidden = !menu.hidden; if (!menu.hidden) drawMenu(); drawTools() },
  split: onSplit,
  mapping: () => {
    if (!mapping) return pick('.txt,.map', loadMapping)
    void attempt(async () => {
      await ask('mapping', { name: null, text: '', first: true, last: true }).then(mapped)
      mapping = null
    })()
  },
  screenshot: attempt(async () => captured(await ask('screenshot', { serial: prefs.serial }))),
  record: attempt(async () => captured(await ask('record', { serial: prefs.serial, on: !recording })))
}
const buttons = {}
for (const name of ['clear', 'pause', 'restart', 'end', 'up', 'down', 'wrap', '', 'import', 'export', '', 'format', '', 'split', 'mapping', '', 'screenshot', 'record']) {
  if (!name) {
    refs.tools.append(document.createElement('hr'))
    continue
  }
  const button = (buttons[name] = document.createElement('button'))
  button.type = 'button'
  button.dataset.tool = name
  button.innerHTML = icons[name]
  label(button, t[name])
  button.onclick = actions[name]
  refs.tools.append(button)
}

let toolState = ''
function drawTools() {
  const frames = shown.length > 0 && hasFrame()
  const live = connected()
  const next = [paused || file, follow, prefs.wrap, !menu.hidden, frames, entries.length > 0, live, recording, mapping, document.body.dataset.split].join()
  if (next === toolState) return
  toolState = next
  const stopped = paused || !!file
  buttons.pause.innerHTML = stopped ? icons.play : icons.pause
  label(buttons.pause, stopped ? t.resume : t.pause)
  const pressed = { end: follow, wrap: prefs.wrap, format: !menu.hidden, split: !!document.body.dataset.split, mapping: !!mapping, record: !!recording }
  for (const [name, on] of Object.entries(pressed)) buttons[name].setAttribute('aria-pressed', String(on))
  buttons.up.disabled = buttons.down.disabled = !frames
  buttons.clear.disabled = buttons.export.disabled = !entries.length
  buttons.screenshot.disabled = !live
  buttons.record.disabled = !live && !recording
  buttons.record.classList.toggle('recording', !!recording)
  label(buttons.record, recording ? t.stopRecord : t.record)
  label(buttons.mapping, mapping ? t.unmap + mapping : t.mapping)
}
/** Whether any shown line is a stack frame; each line is looked at once. */
let framesIn = null
let framesTo = 0
let framesFound = false
function hasFrame() {
  if (framesIn !== shown || framesTo > shown.length) [framesIn, framesTo, framesFound] = [shown, 0, false]
  while (!framesFound && framesTo < shown.length) framesFound = isFrame(shown[framesTo++].message)
  return framesFound
}

function drawMenu() {
  const shape = format()
  const set = (next) => { prefs.format = next; save(); invalidate(); drawMenu() }
  const preset = (text, value) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.onclick = () => set(value)
    return button
  }
  const check = (name, text, parent) => {
    const el = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.name = name
    box.checked = shape[name]
    box.disabled = !!parent && !shape[parent]
    box.onchange = () => set({ ...shape, [name]: box.checked })
    if (parent) el.className = 'sub'
    el.append(box, text)
    return el
  }
  menu.replaceChildren(
    preset(t.standard, STANDARD), preset(t.compact, COMPACT),
    check('time', t.time), check('date', t.date, 'time'), check('process', t.process), check('thread', t.thread, 'process'),
    check('tag', t.tag), check('level', t.showLevel)
  )
}
addEventListener('pointerdown', (event) => {
  if (menu.hidden || menu.contains(event.target) || buttons.format.contains(event.target)) return
  menu.hidden = true
  drawTools()
}, { signal: away.signal })
addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !menu.hidden) { menu.hidden = true; drawTools() }
}, { signal: away.signal })
status.onclick = () => { if (toastPath && toast) void ask('reveal', null); toast = ''; invalidate() }
document.addEventListener('visibilitychange', sync, { signal: away.signal })

drawApps([])
setDevices([])
applyQuery()
sync()
return {
  redraw: invalidate,
  showFile: (name, text) => attempt(() => showFile(name, text))(),
  close() {
    away.abort()
    loop?.abort()
    loop = null
    resizes.disconnect()
    cancelAnimationFrame(frame)
    frame = -1
    clearTimeout(typing)
    root.remove()
  }
}
}

// ---- Android Studio's colors: read on opening, and on coming back from changing them ----
const studioSheet = new CSSStyleSheet()
document.adoptedStyleSheets = [...document.adoptedStyleSheets, studioSheet]
async function loadColors() {
  try {
    studioSheet.replaceSync(studioCss(await orca.plugin.request('logcat.colors')))
  } catch {
    // Without them the defaults in panel.css stay.
  }
}
void loadColors()
let coloring
function reloadColors() {
  clearTimeout(coloring)
  coloring = setTimeout(loadColors, COLORS_MS)
}
addEventListener('focus', reloadColors)
document.addEventListener('visibilitychange', () => { if (!document.hidden) reloadColors() })

// ---- One pane, or two when split ----
let second = null
let splitting = false
async function toggleSplit() {
  if (splitting) return
  splitting = true
  const split = !second
  if (second) {
    second.close()
    second = null
  }
  document.body.dataset.split = split ? 'yes' : ''
  if (split) second = await createPane('b', 'prefs.split', toggleSplit)
  splitting = false
  first.redraw()
  void orca.storage.set('split', split).catch(() => {})
}
const first = await createPane('a', 'prefs', toggleSplit)
if (await orca.storage.get('split')) await toggleSplit()

// An empty .logcat file is a live Logcat; one with logs, such as Android Studio's export, shows those.
// The file is only read: nothing here edits it.
orca.document.onDidChange(({ content }) => {
  if (content.kind === 'text' && content.text.trim()) void first.showFile('.logcat', content.text)
})
