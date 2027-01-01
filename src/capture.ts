// Screenshots and screen recordings, saved to the Downloads folder.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { shell } from './adb'

const run = (adb: string, args: string[], timeout: number) =>
  new Promise<Buffer>((resolve, reject) => {
    execFile(adb, args, { encoding: 'buffer', maxBuffer: 64 << 20, timeout }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  })

function target(kind: string, extension: string): string {
  const downloads = join(homedir(), 'Downloads')
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return join(existsSync(downloads) ? downloads : homedir(), `${kind}_${day}_${time}.${extension}`)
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

export function createCapture(changed: () => void) {
  let saved: Saved | null = null
  let failed: Failed | null = null
  let active: { serial: string; stop: () => Promise<void> } | null = null
  const done = (path: string) => {
    saved = { path, at: Date.now() }
  }

  return {
    recording: () => active?.serial ?? null,
    saved: () => saved,
    failed: () => failed,
    async screenshot(adb: string, serial: string) {
      const png = pngFrom(await run(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], 20_000))
      const path = target('Screenshot', 'png')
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
        const path = target('Recording', 'mp4')
        try {
          await run(adb, ['-s', serial, 'pull', remote, path], 120_000)
          if ((await stat(path)).size === 0) throw new Error('No such file: the recording is empty')
          done(path)
          void shell(adb, serial, `rm -f ${remote}`).catch(() => {})
        } catch (error) {
          // Keep the device's copy, which may be the only whole one, and drop the partial one here.
          await rm(path, { force: true }).catch(() => {})
          const message = error instanceof Error ? error.message : String(error)
          const missing = /does not exist|No such file/i.test(message)
          failed = {
            message: (missing && output.trim()) || message.trim().slice(-300),
            remote: missing ? null : remote,
            at: Date.now()
          }
        }
        active = null
        changed()
      })
      active = {
        serial,
        stop: async () => {
          // SIGINT lets screenrecord finish the file; the name matches this recording alone.
          await shell(adb, serial, `pkill -2 -f '^screenrecord.*${remote}'`).catch(() => child.kill())
          await finished
        }
      }
      changed()
    },
    async stopAll() {
      await active?.stop()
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
