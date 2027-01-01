// Screenshots and screen recordings, saved to the Downloads folder.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { shell } from './adb'

const run = (adb: string, args: string[], timeout: number, signal?: AbortSignal) =>
  new Promise<Buffer>((resolve, reject) => {
    execFile(adb, args, { encoding: 'buffer', maxBuffer: 64 << 20, timeout, signal }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  })

/** Creates an empty file named after the time, numbered if there is one of this second already. */
async function target(kind: string, extension: string): Promise<string> {
  const downloads = join(homedir(), 'Downloads')
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  const base = join(existsSync(downloads) ? downloads : homedir(), `${kind}_${day}_${time}`)
  for (let n = 1; ; n++) {
    const path = `${base}${n > 1 ? `_${n}` : ''}.${extension}`
    try {
      await (await open(path, 'wx')).close()
      return path
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** With several displays (foldables) screencap prints a warning, which adb puts before the image. */
export function pngFrom(output: Buffer): Buffer {
  const start = output.indexOf(PNG)
  if (start >= 0) return output.subarray(start)
  throw new Error(output.toString('utf8', 0, 200).trim() || 'The device returned no screenshot')
}

export type Saved = { path: string; at: number }
/** A recording that did not arrive; `remote` is where the device still has it. */
export type Failed = { message: string; remote: string | null; at: number }

/** A recording that is on a device and not here yet. Kept in storage, so the next worker can fetch it. */
export type Pending = { serial: string; remote: string }
type Store = { get(): Promise<Pending[]>; set(pending: Pending[]): Promise<void> }

/** Orca gives a stopping worker two seconds; the device has to hear of it within them. */
const QUIT_MS = 1_500

export function createCapture(changed: () => void, store?: Store) {
  const quitting = new AbortController()
  let pending: Pending[] = []
  const loaded = (store?.get() ?? Promise.resolve([])).then((before) => {
    pending = [...before, ...pending]
  })
  /** The recordings this worker makes or fetches. */
  const mine = new Set<string>()
  const keepPending = async (change: () => void) => {
    await loaded
    change()
    await store?.set(pending).catch(() => {})
  }
  const forget = (remote: string) => keepPending(() => (pending = pending.filter((p) => p.remote !== remote)))

  let copying: Promise<void> = Promise.resolve()
  const fetch = (adb: string, one: Pending, output: () => string) => (copying = copy(adb, one, output))
  /** Copies a finished recording here. When the worker stops meanwhile, the next one does it. */
  async function copy(adb: string, { serial, remote }: Pending, output: () => string) {
    if (quitting.signal.aborted) return
    let path = ''
    try {
      path = await target('Recording', 'mp4')
      await run(adb, ['-s', serial, 'pull', remote, path], 120_000, quitting.signal)
      if ((await stat(path)).size === 0) throw new Error('No such file: the recording is empty')
      done(path)
      void shell(adb, serial, `rm -f ${remote}`).catch(() => {})
    } catch (error) {
      // Keep the device's copy, which may be the only whole one, and drop the partial one here.
      if (path) await rm(path, { force: true }).catch(() => {})
      if (quitting.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      const missing = /does not exist|No such file/i.test(message)
      failed = {
        message: (missing && output().trim()) || message.trim().slice(-300),
        remote: missing ? null : remote,
        at: Date.now()
      }
    }
    await forget(remote)
  }
  // SIGINT lets screenrecord finish the file; the name matches this recording alone.
  const interrupt = (remote: string) => `pkill -2 -f '^screenrecord.*${remote}'`

  let saved: Saved | null = null
  let failed: Failed | null = null
  let active: { serial: string; stop: () => Promise<void>; interrupt: (signal: AbortSignal) => Promise<unknown> } | null = null
  const done = (path: string) => {
    saved = { path, at: Date.now() }
  }

  return {
    recording: () => active?.serial ?? null,
    saved: () => saved,
    failed: () => failed,
    async screenshot(adb: string, serial: string) {
      const png = pngFrom(await run(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], 20_000))
      const path = await target('Screenshot', 'png')
      await writeFile(path, png)
      done(path)
      changed()
    },
    /**
     * Records until stopped, or for screenrecord's own limit of three minutes. It goes on while the
     * panel is hidden: the person asked for it and is likely looking at the device.
     */
    record(adb: string, serial: string) {
      if (active) return
      const remote = `/data/local/tmp/orca-logcat-${Date.now()}.mp4`
      mine.add(remote)
      void keepPending(() => pending.push({ serial, remote }))
      const child = spawn(adb, ['-s', serial, 'shell', `screenrecord --time-limit 180 ${remote}`], {
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let output = ''
      const keep = (chunk: Buffer) => (output = (output + chunk).slice(-300))
      child.stdout.on('data', keep)
      child.stderr.on('data', keep)
      const finished = new Promise<void>((resolve) => {
        child.on('error', (error) => {
          output = error.message
          resolve()
        })
        child.on('close', () => resolve())
      }).then(async () => {
        await fetch(adb, { serial, remote }, () => output)
        active = null
        changed()
      })
      active = {
        serial,
        interrupt: (signal) => shell(adb, serial, interrupt(remote), signal),
        stop: async () => {
          await shell(adb, serial, interrupt(remote)).catch(() => child.kill())
          await finished
        }
      }
      changed()
    },
    async stopAll() {
      await active?.stop()
    },
    /** For a worker that is about to end: stops the recording and leaves it on the device. */
    async quit() {
      quitting.abort()
      // A copy under way ends at once, and takes its partial file with it.
      await Promise.all([loaded, copying, active?.interrupt(AbortSignal.timeout(QUIT_MS)).catch(() => {})])
    },
    /** Fetches what an earlier worker left on a device that is connected now. */
    async recover(adb: string, online: string[]) {
      await loaded
      for (const one of pending.filter((p) => online.includes(p.serial))) {
        // Also true once another call, for a later change of the list, has taken it.
        if (mine.has(one.remote)) continue
        mine.add(one.remote)
        // That worker may have ended without a word: stop the recording, and wait for its file.
        const finish = `${interrupt(one.remote)}; while pgrep -f '^screenrecord.*${one.remote}' >/dev/null; do sleep 0.2; done`
        try {
          await shell(adb, one.serial, finish, quitting.signal)
        } catch {
          // The device went away: try again when it is back.
          mine.delete(one.remote)
          continue
        }
        await fetch(adb, one, () => '')
        changed()
      }
    },
    reveal() {
      if (!saved) return
      const [command, args]: [string, string[]] =
        process.platform === 'darwin' ? ['open', ['-R', saved.path]]
        : process.platform === 'win32' ? ['explorer', [`/select,${saved.path}`]]
        : ['xdg-open', [dirname(saved.path)]]
      execFile(command, args, () => {})
    }
  }
}
