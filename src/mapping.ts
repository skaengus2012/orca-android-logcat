// Keeps the loaded Proguard mapping in a temporary file, so it outlives the panel and the worker.
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { Mapping } from './retrace'

/** One piece of an upload; `upload` tells the uploads of two panes apart. `name: null` forgets the mapping. */
export type MappingPart = { upload?: string; name: string | null; text: string; first: boolean; last: boolean }

/** An upload that sends nothing for this long was given up, such as by closing its panel. */
const ABANDONED_MS = 10 * 60_000

export function createMapping(orca: OrcaWorkerApi) {
  // Linux shares /tmp between accounts, and a mapping gives away an app's original names.
  const base = process.platform === 'linux' ? (process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache')) : tmpdir()
  const dir = join(base, 'orca-android-logcat')
  const file = join(dir, 'mapping.txt')
  const uploads = new Map<string, { path: string; at: number }>()
  /** Pieces are handled one after the other, so a file and the name kept for it always match. */
  let last: Promise<unknown> = Promise.resolve()
  let name: string | null = null
  /** Changes with each mapping, even one of the same name; kept, so a new worker agrees with it. */
  let rev = 0
  let parsed: Promise<Mapping | null> | null = null
  const ready = orca.storage.get('mapping').then((value) => {
    if (typeof value === 'string') name = value
    else if (value && typeof value === 'object') ({ name, rev } = value as { name: string | null; rev: number })
  })

  async function setName(next: string | null) {
    name = next
    parsed = null
    rev = Date.now()
    await orca.storage.set('mapping', { name, rev })
  }

  return {
    ready,
    name: () => name,
    rev: () => rev,
    async load(): Promise<Mapping | null> {
      if (!name) return null
      parsed ??= readFile(file, 'utf8').then(
        (text) => new Mapping(text),
        async () => (await setName(null), null)
      )
      return parsed
    },
    receive(part: MappingPart): Promise<void> {
      const mine = last.then(() => receive(part))
      last = mine.catch(() => {})
      return mine
    }
  }

  async function start(key: string) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    for (const [other, { at }] of uploads) if (other === key || at < Date.now() - ABANDONED_MS) uploads.delete(other)
    // Also those of a worker that ended halfway.
    const used = new Set([...uploads.values()].map(({ path }) => path))
    for (const name of await readdir(dir)) {
      if (name.endsWith('.part') && !used.has(join(dir, name))) await rm(join(dir, name), { force: true })
    }
    const path = `${file}.${randomUUID()}.part`
    await writeFile(path, '', { flag: 'wx', mode: 0o600 })
    uploads.set(key, { path, at: 0 })
  }

  async function receive(part: MappingPart) {
    if (part.name === null) {
      await setName(null)
      await rm(file, { force: true })
      return
    }
    const key = part.upload ?? ''
    if (part.first) await start(key)
    const upload = uploads.get(key)
    if (!upload) throw new Error('The upload was interrupted. Load the mapping again.')
    upload.at = Date.now()
    await appendFile(upload.path, part.text)
    if (!part.last) return
    uploads.delete(key)
    if (new Mapping(await readFile(upload.path, 'utf8')).size === 0) {
      await rm(upload.path, { force: true })
      throw new Error('This file is not a Proguard or R8 mapping')
    }
    await rename(upload.path, file)
    await setName(part.name)
  }
}
