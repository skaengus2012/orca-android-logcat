// Turns R8/Proguard names back into the original ones, from a mapping.txt.

type Method = { from: number; to: number; owner: string; name: string; line: number; lineTo: number }
type Class = { name: string; start: number; end: number; methods?: Map<string, Method[]>; file?: string }

const FRAME = /^(.*?\bat )([\w.$-]+)\.([\w$<>-]+)\((?:([^():]*))?(?::(\d+))?\)(.*)$/
const EXCEPTION = /^(.*?: (?:Caused by: |Suppressed: )?)([A-Za-z_$][\w$]*(?:\.[\w$]+)*)(?=: |$)/

export class Mapping {
  #classes = new Map<string, Class>()
  #byName = new Map<string, Class>()
  #text: string

  /** Indexes class lines only; a class's methods are read when a trace first names it. */
  constructor(text: string) {
    this.#text = text
    let last: Class | null = null
    for (const match of text.matchAll(/^([^\s#][^\n]*?) -> ([^\s:]+):[^\n]*$/gm)) {
      if (last) last.end = match.index
      last = { name: match[1], start: match.index + match[0].length, end: text.length }
      this.#classes.set(match[2], last)
      this.#byName.set(match[1], last)
    }
  }

  get size() {
    return this.#classes.size
  }

  #methods(found: Class): Map<string, Method[]> {
    if (found.methods) return found.methods
    const methods = new Map<string, Method[]>()
    const body = this.#text.slice(found.start, found.end)
    found.file = /"id":\s*"sourceFile",\s*"fileName":\s*"([^"]+)"/.exec(body)?.[1]
    const line = /^\s+(?:(\d+):(\d+):)?\S+ ([^\s(]+)\([^)]*\)(?::(\d+))?(?::(\d+))? -> (\S+)$/gm
    for (const [, from, to, full, original, originalTo, name] of body.matchAll(line)) {
      const dot = full.lastIndexOf('.')
      const start = original ? Number(original) : 0
      const method = {
        from: Number(from ?? 0), to: Number(to ?? 0),
        owner: dot < 0 ? found.name : full.slice(0, dot), name: full.slice(dot + 1),
        line: start, lineTo: originalTo ? Number(originalTo) : start
      }
      methods.set(name, [...(methods.get(name) ?? []), method])
    }
    return (found.methods = methods)
  }

  #file(owner: string): string {
    const found = this.#byName.get(owner)
    if (found) this.#methods(found)
    if (found?.file) return found.file
    return `${owner.slice(owner.lastIndexOf('.') + 1).split('$')[0]}.java`
  }

  /** One logcat line, or several when the frame had been inlined. */
  retrace(line: string): string[] {
    const frame = FRAME.exec(line)
    if (frame) {
      const [, head, obfuscated, method, , at, tail] = frame
      const found = this.#classes.get(obfuscated)
      if (!found) return [line]
      const number = Number(at ?? 0)
      const candidates = this.#methods(found).get(method) ?? []
      let hits = candidates.filter((m) => m.from && number >= m.from && number <= m.to)
      if (!hits.length) hits = candidates.filter((m) => !m.from).slice(0, 1)
      if (!hits.length) return [`${head}${found.name}.${method}(${this.#file(found.name)}${at ? `:${at}` : ''})${tail}`]
      return hits.map((m) => {
        const original = !m.line ? number : m.lineTo > m.line ? m.line + number - m.from : m.line
        return `${head}${m.owner}.${m.name}(${this.#file(m.owner)}${original ? `:${original}` : ''})${tail}`
      })
    }
    return [line.replace(EXCEPTION, (whole, head, name) => {
      const found = this.#classes.get(name)
      return found ? head + found.name : whole
    })]
  }

  retraceLines(text: string): string {
    return text.split('\n').flatMap((line) => this.retrace(line)).join('\n')
  }
}
