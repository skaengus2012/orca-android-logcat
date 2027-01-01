// Reads the Logcat colors the person set in Android Studio (Settings > Editor > Color Scheme).
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type LevelColors = { message?: string; text?: string; background?: string }
/** Only what differs from Android Studio's defaults, which panel.css already has. */
export type StudioColors = { dark: boolean; levels: Record<string, LevelColors> }

const LEVELS = { VERBOSE: 'V', DEBUG: 'D', INFO: 'I', WARNING: 'W', ERROR: 'E', ASSERT: 'F' }
/** Android Studio saves an edited copy of a built-in scheme under this prefix. */
const EDITED = '_@user_'

export function studioRoot(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support/Google')
  if (process.platform === 'win32') return join(process.env.APPDATA ?? homedir(), 'Google')
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Google')
}

const read = (path: string) => readFile(path, 'utf8').catch(() => '')
const list = (path: string) => readdir(path).catch(() => [] as string[])
const unescape = (text: string) => text.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

export function parseScheme(xml: string): { name: string; parent: string; levels: StudioColors['levels'] } {
  const tag = /<scheme\b[^>]*>/.exec(xml)?.[0] ?? ''
  const attribute = (key: string) => unescape(new RegExp(`\\b${key}="([^"]*)"`).exec(tag)?.[1] ?? '')
  const levels: StudioColors['levels'] = {}
  for (const [, kind, level, body] of xml.matchAll(
    /<option name="LOGCAT_V2_(LEVEL|MESSAGE)_([A-Z]+)"[^>/]*>\s*<value>(.*?)<\/value>/gs
  )) {
    const key = LEVELS[level as keyof typeof LEVELS]
    if (!key) continue
    const color = (name: string) => {
      // Leading zeros are dropped in these files.
      const hex = new RegExp(`name="${name}" value="([0-9a-fA-F]{1,6})"`).exec(body)?.[1]
      return hex && `#${hex.padStart(6, '0').toLowerCase()}`
    }
    const found = (levels[key] ??= {})
    if (kind === 'MESSAGE') found.message = color('FOREGROUND')
    else Object.assign(found, { text: color('FOREGROUND'), background: color('BACKGROUND') })
  }
  return { name: attribute('name'), parent: attribute('parent_scheme'), levels }
}

export async function readStudioColors(root = studioRoot()): Promise<StudioColors | null> {
  // The Android Studio used last: its options folder changed last.
  const versions = await Promise.all(
    (await list(root))
      .filter((name) => name.startsWith('AndroidStudio'))
      .map(async (name) => {
        const dir = join(root, name)
        return { dir, at: await stat(join(dir, 'options')).then((s) => s.mtimeMs, () => 0) }
      })
  )
  const latest = versions.sort((a, b) => b.at - a.at)[0]
  if (!latest?.at) return null

  const options = await read(join(latest.dir, 'options/colors.scheme.xml'))
  const chosen = unescape(/<global_color_scheme name="([^"]*)"/.exec(options)?.[1] ?? '').replace(EDITED, '')
  if (!chosen) return null
  const schemes = await Promise.all(
    (await list(join(latest.dir, 'colors')))
      .filter((name) => name.endsWith('.icls'))
      .map(async (name) => parseScheme(await read(join(latest.dir, 'colors', name))))
  )
  const scheme = schemes.find((s) => s.name === EDITED + chosen) ?? schemes.find((s) => s.name === chosen)
  if (!scheme || !Object.keys(scheme.levels).length) return null
  return { dark: /dark|darcula|contrast/i.test(`${scheme.parent} ${scheme.name}`), levels: scheme.levels }
}
