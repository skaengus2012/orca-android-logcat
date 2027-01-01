// Keeps the loaded Proguard mapping in a temporary file, so it outlives the panel and the worker.
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { Mapping } from './retrace'

export function createMapping(orca: OrcaWorkerApi) {
  // Linux shares /tmp between accounts, and a mapping gives away an app's original names.
  const base = process.platform === 'linux' ? (process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache')) : tmpdir()
  const dir = join(base, 'orca-android-logcat')
  const file = join(dir, 'mapping.txt')
  const partial = `${file}.part`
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
    async receive(part: { name: string | null; text: string; first: boolean; last: boolean }) {
      if (part.name === null) {
        await setName(null)
        await rm(file, { force: true })
        return
      }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await (part.first ? writeFile : appendFile)(partial, part.text)
      if (!part.last) return
      const text = await readFile(partial, 'utf8')
      if (new Mapping(text).size === 0) {
        await rm(partial, { force: true })
        throw new Error('This file is not a Proguard or R8 mapping')
      }
      await rename(partial, file)
      await setName(part.name)
    }
  }
}
