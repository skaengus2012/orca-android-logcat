// Parsing and filtering, free of the DOM so they can be tested in Node.

const HEADER = /^\s*(\d+\.\d+)\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s/

/**
 * Splits `tag   : message` at its first `: `. Not a regular expression: any app on the phone picks
 * its tag, and one full of spaces made the pattern retry for seconds.
 */
function splitTag(rest) {
  const at = `${rest} `.indexOf(': ')
  return at < 0 ? null : { tag: rest.slice(0, at).trim(), message: rest.slice(at + 2) }
}

/** One `logcat -v threadtime -v epoch` line, or null for `--------- beginning of main`. */
export function parseLine(line) {
  const match = HEADER.exec(line)
  const rest = match && splitTag(line.slice(match[0].length))
  if (!rest) return null
  const [, time, pid, tid, level] = match
  return { time, pid, tid, level: level === 'A' ? 'F' : level, ...rest }
}

/**
 * Android Studio's query keys: `tag:` `message:` `pid:`, with `=:` for exact, `~:` for a regular
 * expression, `-` to exclude, quotes for spaces. Other words must appear in the tag or message.
 * Several positive terms of one key match any of them; everything else must hold.
 * Returns null when every entry matches; throws SyntaxError for a bad expression.
 */
export function compileQuery(query) {
  const all = []
  const anyOf = new Map()
  for (const [token] of query.matchAll(/(?:[^\s"]|"[^"]*"?)+/g)) {
    const match = /^(-?)(tag|message|pid)([=~]?):(.*)$/s.exec(token)
    const text = (match ? match[4] : token).replaceAll('"', '')
    if (!text) continue
    if (!match) {
      const needle = text.toLowerCase()
      all.push((e) => e.message.toLowerCase().includes(needle) || e.tag.toLowerCase().includes(needle))
      continue
    }
    const [, minus, key, mode] = match
    const test = matcher(key === 'pid' ? '=' : mode, text)
    if (minus) all.push((e) => !test(e[key]))
    else anyOf.set(key, [...(anyOf.get(key) ?? []), (e) => test(e[key])])
  }
  for (const tests of anyOf.values()) all.push((e) => tests.some((test) => test(e)))
  return all.length ? (entry) => all.every((test) => test(entry)) : null
}

function matcher(mode, text) {
  if (mode === '=') return (value) => value === text
  if (mode === '~') {
    const pattern = new RegExp(text, 'i')
    return (value) => pattern.test(value)
  }
  const needle = text.toLowerCase()
  return (value) => value.toLowerCase().includes(needle)
}

/** Drops lines a restarted stream repeats: `-T <time>` includes that time's own lines. */
export class Resume {
  time = null
  #lines = new Set()
  #skip = null

  restart() {
    this.#skip = new Set(this.#lines)
  }
  /** True for a line that was already seen before the restart. */
  seen(time, line) {
    if (this.#skip) {
      if (time === this.time && this.#skip.has(line)) return true
      if (time !== this.time) this.#skip = null
    }
    if (time !== this.time) {
      this.time = time
      this.#lines.clear()
    }
    this.#lines.add(line)
    return false
  }
  reset(time = null) {
    this.time = time
    this.#lines.clear()
    this.#skip = null
  }
}

const THREADTIME = /^(?:(\d{4})-)?(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d{3})\d*\s+(?:\w+\s+)?(\d+)\s+(\d+)\s+([VDIWEFA])\s/

/** Reads Android Studio's `.logcat` JSON, `logcat -v threadtime` text, or `-v epoch` text. */
export function parseFile(text, year = new Date().getFullYear()) {
  if (/^\s*\{/.test(text)) {
    return JSON.parse(text).logcatMessages.flatMap(({ header, message }) => {
      const { seconds, nanos = 0 } = header.timestamp
      const time = `${seconds}.${String(Math.floor(nanos / 1e6)).padStart(3, '0')}`
      const level = header.logLevel[0] === 'A' ? 'F' : header.logLevel[0]
      const base = { time, pid: String(header.pid), tid: String(header.tid), level, tag: header.tag }
      return message.split('\n').map((line) => ({ ...base, message: line }))
    })
  }
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    const match = THREADTIME.exec(line)
    const rest = match && splitTag(line.slice(match[0].length))
    if (!rest) {
      const entry = parseLine(line)
      if (entry) entries.push(entry)
      continue
    }
    const [, y, month, day, hour, minute, second, ms, pid, tid, level] = match
    const at = new Date(Number(y ?? year), month - 1, day, hour, minute, second).getTime() / 1000
    entries.push({ time: `${at}.${ms}`, pid, tid, level: level === 'A' ? 'F' : level, ...rest })
  }
  if (!entries.length) throw new Error('No logcat lines in this file')
  return entries
}

const two = (n) => String(n).padStart(2, '0')
export function clockText(time, withDate) {
  const at = new Date(Math.floor(Number(time)) * 1000)
  const clock = `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${time.split('.')[1].slice(0, 3)}`
  return withDate ? `${two(at.getMonth() + 1)}-${two(at.getDate())} ${clock}` : clock
}

/** `logcat -v threadtime` text, tag padding included: Android Studio's import refuses an empty tag. */
export function toText(entries) {
  return entries
    .map((e) => `${clockText(e.time, true)} ${e.pid.padStart(5)} ${e.tid.padStart(5)} ${e.level} ${e.tag.padEnd(8)}: ${e.message}\n`)
    .join('')
}

export const isFrame = (message) => /^\s*at [\w.$<>/@-]+\(.*\)/.test(message)

/** The nearest stack frame before (-1) or after (1) `from`, or -1. */
export function nextFrame(entries, from, step) {
  for (let i = from + step; i >= 0 && i < entries.length; i += step) if (isFrame(entries[i].message)) return i
  return -1
}

export const display = (message) => message.replaceAll('\t', '    ')

/** How many rows a message takes when broken at any character; `widthOf` measures one character. */
export function countRows(message, width, charWidth, widthOf) {
  const text = display(message)
  if (/^[\x20-\x7e]*$/.test(text)) return Math.max(1, Math.ceil(text.length / Math.max(1, Math.floor(width / charWidth))))
  let rows = 1
  let used = 0
  for (const char of text) {
    const w = char <= '\x7e' ? charWidth : widthOf(char)
    if (used + w > width && used > 0) {
      rows++
      used = 0
    }
    used += w
  }
  return rows
}

/** Row tops, possibly not all measured yet, after the first `gone` rows left. */
export function trimTops(tops, gone) {
  const height = tops[gone]
  return height === undefined ? [0] : tops.slice(gone).map((top) => top - height)
}

/** Spaces out `work`: `run` is always at once, the others keep `gap` ms from the last time. */
export function paced(work, gap) {
  let last = -Infinity
  let timer = null
  const left = () => last + gap - performance.now()
  const run = () => {
    clearTimeout(timer)
    timer = null
    last = performance.now()
    void work()
  }
  return {
    run,
    /** Too soon, it does nothing. */
    ask() {
      if (left() <= 0) run()
    },
    /** Too soon, it calls `again` once when the gap is over, unless `work` ran meanwhile. */
    askLater(again) {
      if (left() <= 0) return run()
      timer ??= setTimeout(() => {
        timer = null
        again()
      }, left())
    }
  }
}

/** CSS for the colors set in Android Studio, for the matching light or dark Orca theme. */
export function studioCss(colors) {
  if (!colors) return ''
  const theme = colors.dark ? '.dark' : ':root:not(.dark)'
  const rule = (level, cell, property, value) => (value ? `${theme} .${level} .${cell} { ${property}: ${value}; }\n` : '')
  return Object.entries(colors.levels)
    .map(([level, c]) => rule(level, 'message', 'color', c.message) + rule(level, 'level', 'color', c.text) + rule(level, 'level', 'background', c.background))
    .join('')
}

const overWifi = (serial) => /_adb-tls-connect\.|:\d+$/.test(serial)
/** Names for the device list: one phone connected both ways is told apart, as are equal models. */
export function deviceNames(devices) {
  return devices.map(({ serial, model }) => {
    const same = devices.filter((d) => d.model === model)
    if (same.length < 2) return model
    const how = overWifi(serial) ? 'Wi-Fi' : 'USB'
    const unique = same.filter((d) => overWifi(d.serial) === overWifi(serial)).length < 2
    return `${model} (${unique ? how : serial})`
  })
}
/** The device to open with: a cable before Wi-Fi, which costs the phone more power. */
export const firstDevice = (online) => online.find((d) => !overWifi(d.serial)) ?? online[0]

/** A steady hue per tag, so lines of one tag stand out together. */
export function tagHue(tag) {
  let hash = 0
  for (let i = 0; i < tag.length; i++) hash = (hash * 31 + tag.charCodeAt(i)) | 0
  return Math.abs(hash * 137) % 360
}
