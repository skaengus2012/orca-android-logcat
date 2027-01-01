// Streams logcat to the panel by long poll. A stream lives only while its panel keeps a
// `logcat.pull` waiting; LEASE_MS after the last one ends, adb is killed. adb itself is never
// polled: with no log output and no device change, the only timer is one HOLD_MS per open panel.
import { spawn, type ChildProcess } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import { createCapture, type Failed, type Pending, type Saved } from './capture'
import { createMapping, type MappingPart } from './mapping'
import { readStudioColors } from './studio'
import { findAdb, parseDevices, parsePackages, shell, takeFrames, uidNumber, type Device } from './adb'

/** How long a stream outlives its last pull: covers the gap between two pulls, no more. */
const LEASE_MS = 1_500
/**
 * Longest a quiet pull waits. Orca 1.4.328 does not abort a request when its panel closes, so this
 * is what notices a closed panel: adb is gone at most HOLD_MS + LEASE_MS after it.
 */
const HOLD_MS = 4_000
/** Output is handed over at most this often, so bursts cost one message and one repaint. */
const BATCH_MS = 150
/** An answer may be 1 MiB of JSON; escaping and UTF-8 can grow the text. */
const MAX_BATCH_CHARS = 200_000
const MAX_QUEUE_CHARS = 2_000_000

export type PullInput = {
  /** Which half of a split panel asks. */
  view: string
  /** A new id asks for a new stream; the same id continues the running one. */
  stream: string
  serial: string | null
  pkg: string | null
  level: string
  /** Device time (epoch seconds) to resume from, when a stream has to be started. */
  since: string | null
  /** The device list revision the panel has. */
  rev: number
}
export type PullOutput = {
  status: 'ok' | 'waiting' | 'ended' | 'no-adb' | 'no-package'
  /** Changes whenever adb was started again, so the panel can drop repeated lines. */
  run: number
  text: string
  dropped: number
  rev: number
  devices: Device[]
  message: string
  /** The device being screen-recorded, and the newest saved capture. */
  recording: string | null
  saved: Saved | null
  failed: Failed | null
  /** Name of the loaded Proguard mapping, and a number that changes with it. */
  mapping: string | null
  mappingRev: number
}

type Session = {
  id: string
  /** The app a running stream was filtered to, by the uid it had then. */
  app: { serial: string; pkg: string; uid: string } | null
  stream: string | null
  run: number
  child: ChildProcess | null
  starting: AbortController | null
  ended: { status: PullOutput['status']; message: string } | null
  queue: string
  dropped: number
  lastFlush: number
  answer: (() => void) | null
  batchTimer?: NodeJS.Timeout
  holdTimer?: NodeJS.Timeout
  leaseTimer?: NodeJS.Timeout
}

let stopAll = () => {}
let finishCapture = async () => {}

export default function activate(orca: OrcaWorkerApi): void {
  const sessions = new Map<string, Session>()
  /** Whether a device's logcat takes `--uid`, asked once per device. */
  const uidOption = new Map<string, boolean>()
  let runs = Date.now()
  let tracker: ChildProcess | null = null
  let trackerError = ''
  let devices: Device[] = []
  let rev = Date.now()

  let adb: Promise<string | null> | null = null
  const adbPath = async () => {
    adb ??= orca.settings.get('adbPath').then((path) => findAdb(String(path ?? '')))
    const found = await adb
    // Look again next time: the SDK may be installed meanwhile.
    if (!found) adb = null
    return found
  }
  orca.settings.onDidChange(() => {
    adb = null
    stopAll()
  })

  function changed() {
    rev++
    for (const session of sessions.values()) session.answer?.()
  }
  const capture = createCapture(changed, {
    get: async () => ((await orca.storage.get('recordings')) as Pending[] | null) ?? [],
    set: (pending) => orca.storage.set('recordings', pending)
  })
  const mapping = createMapping(orca)
  finishCapture = capture.quit

  function setDevices(next: Device[]) {
    devices = next
    changed()
  }

  function startTracker(adb: string) {
    if (tracker) return
    trackerError = ''
    const child = spawn(adb, ['track-devices', '-l'], { stdio: ['ignore', 'pipe', 'pipe'] })
    tracker = child
    let buffer: Buffer = Buffer.alloc(0)
    let errors = ''
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        const { frames, rest } = takeFrames(Buffer.concat([buffer, chunk]))
        buffer = rest
        if (!frames.length) return
        setDevices(parseDevices(frames[frames.length - 1]))
        void capture.recover(adb, devices.filter((d) => d.state === 'device').map((d) => d.serial))
      } catch (error) {
        errors = String(error)
        child.kill()
      }
    })
    child.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-500)))
    const onEnd = () => {
      if (tracker !== child) return
      tracker = null
      trackerError = errors.trim() || 'adb track-devices ended'
      setDevices([])
    }
    child.on('error', (error) => {
      errors = error.message
      onEnd()
    })
    child.on('close', onEnd)
  }

  function stopTracker() {
    const child = tracker
    tracker = null
    child?.kill()
    devices = []
  }

  function stopStream(session: Session) {
    session.starting?.abort()
    session.starting = null
    const child = session.child
    session.child = null
    child?.kill()
    session.queue = ''
    session.dropped = 0
    session.ended = null
    session.stream = null
    session.app = null
    clearTimeout(session.batchTimer)
    session.batchTimer = undefined
  }

  function endSession(session: Session) {
    // A waiting pull gets its answer first: it would otherwise hang until the panel's own timeout.
    session.answer?.()
    clearTimeout(session.leaseTimer)
    clearTimeout(session.holdTimer)
    stopStream(session)
    if (sessions.get(session.id) === session) sessions.delete(session.id)
    if (sessions.size === 0) stopTracker()
  }

  function scheduleFlush(session: Session) {
    if (session.batchTimer || !session.answer) return
    const wait = Math.max(BATCH_MS - (Date.now() - session.lastFlush), 40)
    session.batchTimer = setTimeout(() => {
      session.batchTimer = undefined
      session.answer?.()
    }, wait)
  }

  function push(session: Session, text: string) {
    session.queue += text
    if (session.queue.length > MAX_QUEUE_CHARS) {
      const cut = session.queue.indexOf('\n', session.queue.length - MAX_QUEUE_CHARS / 2) + 1
      session.dropped += session.queue.slice(0, cut).split('\n').length - 1
      session.queue = session.queue.slice(cut)
    }
    scheduleFlush(session)
  }

  async function startStream(session: Session, adb: string, input: PullInput, serial: string) {
    stopStream(session)
    session.stream = input.stream
    session.run = ++runs
    const starting = new AbortController()
    session.starting = starting
    const { signal } = starting
    const finish = (status: PullOutput['status'], message: string) => {
      session.ended = { status, message }
      scheduleFlush(session)
    }
    try {
      let uids: Set<string> | null = null
      let filterHere = false
      const names = await mapping.load()
      if (signal.aborted) return
      const args = ['-s', serial, 'logcat', '-v', 'threadtime', '-v', 'epoch']
      if (input.pkg) {
        const list = await shell(adb, serial, 'pm list packages -U', signal)
        const uid = parsePackages(list).get(input.pkg)
        if (!uid) return finish('no-package', input.pkg)
        if (signal.aborted) return
        session.app = { serial, pkg: input.pkg, uid }
        uids = new Set(uid.split(','))
        if (!uidOption.has(serial)) {
          const help = await shell(adb, serial, 'logcat --help 2>&1; true', signal)
          uidOption.set(serial, help.includes('--uid'))
        }
        filterHere = !uidOption.get(serial)
        args.push(...(filterHere ? ['-v', 'uid'] : [`--uid=${uid}`]))
      }
      if (signal.aborted) return
      // The level is filtered after -T counts lines, so look further back when it hides most.
      args.push('-T', input.since ?? (input.level === 'V' ? '2000' : '20000'), `*:${input.level}`)

      const child = spawn(adb, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      session.child = child
      session.starting = null
      let errors = ''
      let partial = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (session.child !== child) return
        const end = chunk.lastIndexOf('\n') + 1
        if (end === 0) {
          partial += chunk
          return
        }
        let text = partial + chunk.slice(0, end)
        partial = chunk.slice(end)
        if (filterHere) text = keepUids(text, uids!)
        if (names) text = names.retraceLines(text)
        if (text) push(session, text)
      })
      child.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-500)))
      const onEnd = (message: string) => {
        if (session.child !== child) return
        session.child = null
        finish('ended', message)
      }
      child.on('error', (error) => onEnd(error.message))
      child.on('close', () => onEnd(errors.trim()))
    } catch (error) {
      if (!signal.aborted) finish('ended', error instanceof Error ? error.message : String(error))
    }
  }

  function takeOutput(session: Session): PullOutput {
    let text = session.queue
    if (text.length > MAX_BATCH_CHARS) {
      const cut = text.lastIndexOf('\n', MAX_BATCH_CHARS) + 1 || text.indexOf('\n') + 1
      text = text.slice(0, cut)
    }
    session.queue = session.queue.slice(text.length)
    const { dropped } = session
    session.dropped = 0
    session.lastFlush = Date.now()
    const online = session.child !== null || session.starting !== null
    const ended = session.queue ? null : session.ended
    // The next pull starts over from the panel's last line.
    if (ended) session.stream = null
    return {
      status: ended?.status ?? (online || text ? 'ok' : 'waiting'),
      message: ended?.message ?? '',
      run: session.run,
      // Control characters would each become six in JSON.
      text: text.replace(/[\x00-\x08\x0b-\x1f]/g, ''),
      dropped,
      rev,
      devices,
      recording: capture.recording(),
      saved: capture.saved(),
      failed: capture.failed(),
      mapping: mapping.name(),
      mappingRev: mapping.rev()
    }
  }

  orca.panels.handle('logcat.pull', async (raw, { panel, signal }) => {
    const input = raw as PullInput
    // Both end up in adb's arguments.
    if (!/^[VDIWEF]$/.test(input.level) || (input.since !== null && !/^\d+(\.\d+)?$/.test(input.since))) {
      throw new Error('Unexpected level or time')
    }
    const [adb] = await Promise.all([adbPath(), mapping.ready])
    if (signal.aborted) return null
    if (!adb) return { status: 'no-adb', run: 0, text: '', dropped: 0, rev, devices: [], message: '', recording: null, saved: null, failed: null, mapping: null, mappingRev: mapping.rev() }

    const id = `${panel.id}/${input.view}`
    let session = sessions.get(id)
    if (!session) {
      session = {
        id, app: null, stream: null, run: 0, child: null, starting: null, ended: null,
        queue: '', dropped: 0, lastFlush: 0, answer: null
      }
      sessions.set(id, session)
    }
    const current = session
    current.answer?.()
    clearTimeout(current.leaseTimer)
    startTracker(adb)

    const online = devices.some((d) => d.serial === input.serial && d.state === 'device')
    if (!online || !input.serial) stopStream(current)
    else if (current.stream !== input.stream) void startStream(current, adb, input, input.serial)

    return new Promise<PullOutput | null>((resolve) => {
      const settle = (output: PullOutput | null) => {
        if (current.answer !== answer) return
        current.answer = null
        clearTimeout(current.holdTimer)
        clearTimeout(current.batchTimer)
        current.batchTimer = undefined
        signal.removeEventListener('abort', onAbort)
        clearTimeout(current.leaseTimer)
        current.leaseTimer = setTimeout(() => endSession(current), LEASE_MS)
        resolve(output)
      }
      const answer = () => {
        const output = takeOutput(current)
        if (trackerError && !tracker) Object.assign(output, { status: 'ended', message: trackerError })
        settle(output)
      }
      const onAbort = () => settle(null)
      current.answer = answer
      signal.addEventListener('abort', onAbort)
      current.holdTimer = setTimeout(answer, HOLD_MS)
      if (input.rev !== rev && (devices.length || input.rev)) answer()
      else if (current.queue || current.ended) scheduleFlush(current)
    })
  })

  orca.panels.handle('logcat.packages', async (raw, { signal }) => {
    const { serial } = raw as { serial: string }
    const adb = await adbPath()
    if (!adb) return []
    const output = await shell(adb, serial, 'pm list packages -3 -U; echo ---; ps -A -o NAME', signal)
    const [packages, processes = ''] = output.split('---\n')
    // Installed anew, an app gets another uid and its stream would stay silent: start that again.
    const installed = parsePackages(packages)
    for (const session of sessions.values()) {
      const uid = session.app?.serial === serial && installed.get(session.app.pkg)
      if (!uid || uid === session.app?.uid) continue
      stopStream(session)
      session.answer?.()
    }
    const running = new Set(processes.split('\n').map((name) => name.trim().split(':')[0]))
    return [...installed.keys()]
      .map((name) => ({ name, running: running.has(name) }))
      .sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name))
  })

  const needAdb = async () => {
    const adb = await adbPath()
    if (!adb) throw new Error('adb was not found')
    return adb
  }
  orca.panels.handle('logcat.clear', async (raw) => {
    await shell(await needAdb(), (raw as { serial: string }).serial, 'logcat -c')
    return null
  })
  orca.panels.handle('logcat.screenshot', async (raw) => {
    await capture.screenshot(await needAdb(), (raw as { serial: string }).serial)
    return { recording: capture.recording(), saved: capture.saved(), failed: capture.failed() }
  })
  orca.panels.handle('logcat.record', async (raw) => {
    const { serial, on } = raw as { serial: string; on: boolean }
    if (on) capture.record(await needAdb(), serial)
    else await capture.stopAll()
    return { recording: capture.recording(), saved: capture.saved(), failed: capture.failed() }
  })
  orca.panels.handle('logcat.colors', async () => {
    const colors = await readStudioColors()
    // Undefined fields are not JSON to Orca.
    return colors && JSON.parse(JSON.stringify(colors))
  })
  orca.panels.handle('logcat.reveal', () => (capture.reveal(), null))
  // A mapping comes in pieces, since one message holds 1 MiB. `name: null` forgets it.
  orca.panels.handle('logcat.mapping', async (raw) => {
    const part = raw as MappingPart
    await mapping.receive(part)
    if (part.last) {
      // Every stream starts again, to read its lines with the new names.
      for (const session of sessions.values()) stopStream(session)
      changed()
    }
    return { mappingRev: mapping.rev() }
  })

  stopAll = () => {
    for (const session of [...sessions.values()]) endSession(session)
    stopTracker()
  }
}

export async function deactivate(): Promise<void> {
  stopAll()
  await finishCapture()
}

/** For logcat without `--uid` (Android 11 and older): keeps lines whose uid column matches. */
export function keepUids(text: string, uids: Set<string>): string {
  let kept = ''
  for (const line of text.split('\n')) {
    const match = /^(\s*[\d.]+\s+)(\S+)\s+(\d+\s+\d+\s+[A-Z]\s.*)$/.exec(line)
    if (match && uids.has(uidNumber(match[2]))) kept += `${match[1]}${match[3]}\n`
  }
  return kept
}
