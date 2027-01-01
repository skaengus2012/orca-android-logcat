import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export type Device = { serial: string; state: string; model: string }

export function findAdb(configured: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb'
  if (configured.trim()) {
    const path = configured.trim().replace(/^~(?=[/\\])/, homedir())
    return existsSync(path) ? path : null
  }
  const sdks = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    join(homedir(), 'Library/Android/sdk'),
    join(homedir(), 'Android/Sdk'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android/Sdk')
  ]
  const candidates = [
    ...sdks.filter((sdk): sdk is string => !!sdk).map((sdk) => join(sdk, 'platform-tools', exe)),
    ...(env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, exe)),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb'
  ]
  return candidates.find((path) => existsSync(path)) ?? null
}

export function parseDevices(text: string): Device[] {
  return text
    .split('\n')
    .map((line) => /^(\S+)\s+(\S+)(.*)$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map(([, serial, state, rest]) => ({
      serial,
      state,
      model: /\bmodel:(\S+)/.exec(rest)?.[1].replaceAll('_', ' ') ?? serial
    }))
}

/** Splits `adb track-devices` output: frames of a 4-digit hex byte length and that many bytes. */
export function takeFrames(buffer: Buffer): { frames: string[]; rest: Buffer } {
  const frames: string[] = []
  let at = 0
  while (buffer.length - at >= 4) {
    const length = parseInt(buffer.toString('latin1', at, at + 4), 16)
    if (Number.isNaN(length)) throw new Error('Unexpected adb track-devices output')
    if (buffer.length - at - 4 < length) break
    frames.push(buffer.toString('utf8', at + 4, at + 4 + length))
    at += 4 + length
  }
  return { frames, rest: buffer.subarray(at) }
}

export function parsePackages(text: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const match of text.matchAll(/^package:(\S+)\s+uid:([\d,]+)/gm)) found.set(match[1], match[2])
  return found
}

/** `logcat -v uid` prints a number or a name such as `u0_a123`. */
export function uidNumber(text: string): string {
  const match = /^u(\d+)_?a(\d+)$/.exec(text)
  return match ? String(Number(match[1]) * 100_000 + 10_000 + Number(match[2])) : text
}

export function shell(adb: string, serial: string, command: string, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      adb,
      ['-s', serial, 'shell', command],
      { signal, timeout: 15_000, maxBuffer: 8 << 20 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    )
  })
}
