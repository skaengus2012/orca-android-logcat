import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { compileQuery, countRows, deviceNames, firstDevice, nextFrame, paced, parseFile, parseLine, Resume, studioCss, toText, trimTops } from '../panel/logs.js'
import { createCapture, pngFrom, type Pending } from './capture'
import { createMapping } from './mapping'
import { parseDevices, parsePackages, takeFrames, uidNumber } from './adb'
import { Mapping } from './retrace'
import { readStudioColors } from './studio'
import * as main from './worker'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('parses logcat lines', () => {
  assert.deepEqual(parseLine('  1700000000.123  1234  5678 E My Tag  : a: b'), {
    time: '1700000000.123', pid: '1234', tid: '5678', level: 'E', tag: 'My Tag', message: 'a: b'
  })
  assert.equal(parseLine('1700000000.123  1  2 D T:')?.message, '')
  assert.equal(parseLine('--------- beginning of main'), null)
})

test('hostile lines do not stall parsing', () => {
  const spaces = ' '.repeat(4_000)
  const at = Date.now()
  assert.equal(parseLine(`1.000  1  1 E ${spaces}x`), null)
  assert.throws(() => parseFile(`01-01 10:00:00.000  1  1 E ${spaces}x`), /No logcat lines/)
  for (let i = 0; i < 200; i++) assert.equal(parseLine(`1.000  1  1 E x${spaces}y: hi`)?.message, 'hi')
  assert.ok(Date.now() - at < 500)
})

test('filters like Android Studio', () => {
  const entry = parseLine('1.000  7  7 D OkHttp  : GET /users 200')!
  const matches = (query: string) => compileQuery(query)?.(entry) ?? true
  assert.ok(matches(''))
  assert.ok(matches('tag:okh users'))
  assert.ok(matches('tag:other tag:okhttp'))
  assert.ok(matches('message:"GET /users"'))
  assert.ok(matches('message~:\\d{3}$ pid:7'))
  assert.ok(!matches('tag=:okh'))
  assert.ok(!matches('-tag:okhttp'))
  assert.throws(() => compileQuery('tag~:('), /Invalid regular expression/)
})

test('a resumed stream repeats nothing and loses nothing', () => {
  const resume = new Resume()
  resume.seen('1.000', 'a')
  resume.seen('2.000', 'b')
  resume.restart()
  assert.equal(resume.seen('2.000', 'b'), true)
  assert.equal(resume.seen('2.000', 'c'), false)
  assert.equal(resume.seen('3.000', 'b'), false)
})

test('reads adb output', () => {
  const { frames, rest } = takeFrames(Buffer.from('0000000babc device00'))
  assert.deepEqual(frames, ['', 'abc device\n'.slice(0, 10) + '0'])
  assert.equal(rest.toString(), '0')
  assert.deepEqual(parseDevices('emulator-5554          device product:x model:Pixel_9 device:y\n'), [
    { serial: 'emulator-5554', state: 'device', model: 'Pixel 9' }
  ])
  assert.equal(parsePackages('package:a.b uid:10123\n').get('a.b'), '10123')
  assert.equal(uidNumber('u0_a123'), '10123')
  assert.equal(
    main.keepUids('1.0 u0_a5  1  2 D T : x\n1.0 root  1  2 D T : y\n', new Set(['10005'])),
    '1.0 1  2 D T : x\n'
  )
})

test('exports text that Android Studio and the import read', () => {
  const entries = [parseLine('1700000000.123  1234  5678 E My Tag  : a: b')!, parseLine('1700000001.000  1  2 D T : ')!, parseLine('1700000002.000  1  1 I         : swap')!]
  const text = toText(entries)
  // The pattern in Android Studio 2026.2's LogcatFileIo.
  const studio = /^\d\d-\d\d \d\d:\d\d:\d\d\.\d\d\d +\d+ +\d+ [VDIWEAF] .+?(?=: ): .*$/
  for (const line of text.slice(0, -1).split('\n')) assert.match(line, studio)
  assert.deepEqual(parseFile(text, 2023), entries)
  const json = JSON.stringify({ logcatMessages: [{ header: { logLevel: 'ASSERT', pid: 1, tid: 2, tag: 'T', timestamp: { seconds: 5, nanos: 7000000 } }, message: 'x\ny' }] })
  assert.deepEqual(parseFile(json).map((e: any) => [e.time, e.level, e.message]), [['5.007', 'F', 'x'], ['5.007', 'F', 'y']])
  assert.throws(() => parseFile('hello'), /No logcat lines/)
})

test('steps through stack frames and counts wrapped rows', () => {
  const lines = ['boom', '\tat a.B.c(B.kt:1)', '\tat a.B.d(B.kt:2)', 'x'].map((message) => ({ message }))
  assert.equal(nextFrame(lines, 4, -1), 2)
  assert.equal(nextFrame(lines, 2, -1), 1)
  assert.equal(nextFrame(lines, 2, 1), -1)
  assert.equal(countRows('', 100, 10, () => 20), 1)
  assert.equal(countRows('x'.repeat(21), 100, 10, () => 20), 3)
  assert.equal(countRows('한'.repeat(6), 100, 10, () => 20), 2)
})

test('trimmed rows keep the measured heights of the rest', () => {
  assert.deepEqual(trimTops([0, 18, 54, 72, 126], 2), [0, 18, 72])
  assert.deepEqual(trimTops([0, 18, 54], 2), [0])
  assert.deepEqual(trimTops([0, 18, 54], 0), [0, 18, 54])
  // Nothing measured (wrap is off), or less than what left.
  assert.deepEqual(trimTops([0], 1_000), [0])
  assert.deepEqual(trimTops([0, 18, 54], 3), [0])
})

test('the app list is asked for at most once per gap', async () => {
  let runs = 0
  const apps = paced(() => void runs++, 100)
  for (let i = 0; i < 5; i++) apps.ask()
  assert.equal(runs, 1)
  // A device change does not wait, and starts the gap again.
  apps.run()
  assert.equal(runs, 2)
  apps.ask()
  assert.equal(runs, 2)
  await sleep(130)
  assert.equal(runs, 2)
  apps.ask()
  assert.equal(runs, 3)
})

test('coming back too soon asks once later, so a new uid is not missed', async () => {
  let runs = 0
  const apps = paced(() => void runs++, 100)
  const check = () => apps.askLater(check)
  check()
  for (let i = 0; i < 5; i++) check()
  assert.equal(runs, 1)
  await sleep(160)
  assert.equal(runs, 2)
  // Another run meanwhile already has the answer.
  check()
  apps.run()
  assert.equal(runs, 3)
  await sleep(160)
  assert.equal(runs, 3)
})

test('retraces obfuscated traces', () => {
  const mapping = new Mapping(`# compiler: R8
com.example.Repo -> a.a:
# {"id":"sourceFile","fileName":"Repo.kt"}
    1:3:void load(int):40:42 -> a
    4:4:void com.example.Api.check():9:9 -> a
    4:4:void load(int):43 -> a
com.example.AppError -> a.b:
`)
  const head = '1.000  1  1 E AndroidRuntime: '
  assert.deepEqual(mapping.retrace(`${head}\tat a.a.a(SourceFile:2)`), [`${head}\tat com.example.Repo.load(Repo.kt:41)`])
  assert.deepEqual(mapping.retrace(`${head}\tat a.a.a(SourceFile:4)`), [
    `${head}\tat com.example.Api.check(Api.java:9)`, `${head}\tat com.example.Repo.load(Repo.kt:43)`
  ])
  assert.deepEqual(mapping.retrace(`${head}Caused by: a.b: bad`), [`${head}Caused by: com.example.AppError: bad`])
  assert.deepEqual(mapping.retrace(`${head}hello a.b`), [`${head}hello a.b`])
})

test('reads the colors edited in Android Studio', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-'))
  const dir = join(root, 'AndroidStudio2026.2')
  mkdirSync(join(dir, 'options'), { recursive: true })
  writeFileSync(join(dir, 'options/colors.scheme.xml'), '<global_color_scheme name="Islands Dark" />')
  assert.equal(await readStudioColors(root), null)
  mkdirSync(join(dir, 'colors'))
  writeFileSync(join(dir, 'colors/_@user_Islands Dark.icls'), `<scheme name="_@user_Islands Dark" version="142" parent_scheme="Islands Dark">
  <attributes>
    <option name="LOGCAT_V2_LEVEL_INFO"><value><option name="FOREGROUND" value="ff" /><option name="BACKGROUND" value="6a8759" /></value></option>
    <option name="LOGCAT_V2_MESSAGE_INFO">
      <value>
        <option name="FOREGROUND" value="FF00FF" />
      </value>
    </option>
  </attributes></scheme>`)
  const colors = await readStudioColors(root)
  assert.deepEqual(colors, { dark: true, levels: { I: { message: '#ff00ff', text: '#0000ff', background: '#6a8759' } } })
  assert.match(studioCss(colors), /^\.dark \.I \.message \{ color: #ff00ff; \}/)
})

test('tells one phone on USB and Wi-Fi apart', () => {
  const wifi = { serial: 'adb-SERIAL1-abc._adb-tls-connect._tcp', model: 'Pixel 6' }
  const usb = { serial: 'SERIAL1', model: 'Pixel 6' }
  const other = { serial: 'emulator-5554', model: 'Pixel 9' }
  assert.deepEqual(deviceNames([wifi, usb, other]), ['Pixel 6 (Wi-Fi)', 'Pixel 6 (USB)', 'Pixel 9'])
  assert.deepEqual(deviceNames([usb, { serial: 'SERIAL2', model: 'Pixel 6' }]), ['Pixel 6 (SERIAL1)', 'Pixel 6 (SERIAL2)'])
  assert.equal(firstDevice([wifi, usb]), usb)
  assert.equal(firstDevice([wifi]), wifi)
})

test('adb runs only while a panel is pulling', async () => {
  // A stand-in adb that writes its pid, so the test can see whether it is alive.
  const dir = mkdtempSync(join(tmpdir(), 'logcat-'))
  const adb = join(dir, 'adb')
  writeFileSync(
    adb,
    `#!/bin/sh
case "$1" in
  track-devices) echo $$ > ${dir}/track; printf '0016S1 device model:Pixel\\n\\n' ;;
  *) echo $$ > ${dir}/logcat; echo '1.000  1  1 D T : hello' ;;
esac
exec sleep 60
`
  )
  chmodSync(adb, 0o755)
  const alive = (name: string) => {
    try {
      process.kill(Number(readFileSync(join(dir, name), 'utf8')), 0)
      return true
    } catch {
      return false
    }
  }
  const worker = await mountWorker(main, { host: mockHost({ settings: { adbPath: adb } }) })
  const pull = (rev: number, serial: string | null) =>
    worker.request('logcat.pull', { view: 'a', stream: 's', serial, pkg: null, level: 'V', since: null, rev }) as Promise<any>

  const first = await pull(0, null)
  assert.equal(first.devices[0].serial, 'S1')
  const second = await pull(first.rev, 'S1')
  assert.match(second.text, /hello/)
  // Orca refuses an answer that JSON cannot hold, such as an undefined field.
  assert.deepEqual(JSON.parse(JSON.stringify(second)), second)
  assert.ok(!Object.values(second).includes(undefined))
  assert.ok(alive('track') && alive('logcat'))

  await sleep(2_500)
  assert.ok(!alive('track') && !alive('logcat'))
  await worker.deactivate()
})

/** A stand-in adb: `cases` are shell case branches on the arguments after `-s S1`. */
function fakeAdb(cases: string) {
  const dir = mkdtempSync(join(tmpdir(), 'logcat-'))
  const adb = join(dir, 'adb')
  writeFileSync(adb, `#!/bin/sh
D=${dir}
if [ "$1" = track-devices ]; then printf '0016S1 device model:Pixel\\n\\n'; exec sleep 60; fi
shift 2
case "$*" in
${cases}
esac
`)
  chmodSync(adb, 0o755)
  return { adb, dir, has: (name: string) => existsSync(join(dir, name)) }
}
const until = async (ready: () => unknown) => {
  for (let i = 0; i < 100 && !ready(); i++) await sleep(30)
  assert.ok(ready())
}

test('a recording that cannot be copied stays on the device', async () => {
  // The pull writes part of the file, notes where, and fails.
  const fake = fakeAdb(`pull*) echo part > "$3"; echo "$3" > $D/local; echo 'adb: error: device offline' >&2; exit 1 ;;
  *'rm -f'*) touch $D/removed ;;`)
  const capture = createCapture(() => {})
  capture.record(fake.adb, 'S1')
  await until(() => !capture.recording())
  await sleep(200)
  assert.ok(!fake.has('removed'))
  assert.ok(!existsSync(readFileSync(join(fake.dir, 'local'), 'utf8').trim()))
  assert.equal(capture.saved(), null)
  assert.match(capture.failed()!.remote!, /^\/data\/local\/tmp\/orca-logcat-\d+\.mp4$/)
})

test('a recording that never started says why', async () => {
  const fake = fakeAdb(`*screenrecord*) echo 'Unable to get output buffers' >&2; exit 1 ;;
  pull*) echo 'adb: error: failed to stat remote object: No such file or directory' >&2; exit 1 ;;`)
  const capture = createCapture(() => {})
  capture.record(fake.adb, 'S1')
  await until(() => capture.failed())
  assert.equal(capture.failed()!.message, 'Unable to get output buffers')
  assert.equal(capture.failed()!.remote, null)
})

test('a worker that stops leaves the recording to the next one', async () => {
  const fake = fakeAdb(`*'pkill -2'*) touch $D/stopped ;;
  *screenrecord*) while [ ! -f $D/stopped ]; do sleep 0.05; done ;;
  pull*) echo "$3" > $D/local; if [ -f $D/fast ]; then echo video > "$3"; else echo part > "$3"; exec sleep 5; fi ;;`)
  let kept: Pending[] = []
  const store = { get: async () => kept, set: async (next: Pending[]) => void (kept = structuredClone(next)) }
  const local = () => readFileSync(join(fake.dir, 'local'), 'utf8').trim()

  // Stopped while recording: the device is told, and nothing is copied any more.
  const first = createCapture(() => {}, store)
  first.record(fake.adb, 'S1')
  await sleep(200)
  let at = Date.now()
  await first.quit()
  assert.ok(Date.now() - at < 1_900)
  assert.ok(fake.has('stopped'))
  await until(() => !first.recording())
  assert.ok(!fake.has('local'))
  assert.equal(kept.length, 1)

  // Stopped while copying: no partial file stays, and the recording is still to be fetched.
  const second = createCapture(() => {}, store)
  await second.recover(fake.adb, ['OTHER'])
  assert.ok(!fake.has('local'))
  void second.recover(fake.adb, ['S1'])
  await until(() => fake.has('local') && existsSync(local()) && readFileSync(local(), 'utf8'))
  at = Date.now()
  await second.quit()
  assert.ok(Date.now() - at < 1_900)
  assert.ok(!existsSync(local()))
  assert.equal(second.failed(), null)
  assert.equal(kept.length, 1)

  writeFileSync(join(fake.dir, 'fast'), '')
  const third = createCapture(() => {}, store)
  await third.recover(fake.adb, ['S1'])
  assert.equal(readFileSync(third.saved()!.path, 'utf8'), 'video\n')
  assert.deepEqual(kept, [])
})

test('fetches each recording that was left once', async () => {
  const fake = fakeAdb(`pull*) echo "$2" >> $D/pulls; sleep 0.1; echo video > "$3" ;;`)
  let kept: Pending[] = ['a', 'b', 'c'].map((remote) => ({ serial: 'S1', remote }))
  const capture = createCapture(() => {}, { get: async () => kept, set: async (next) => void (kept = structuredClone(next)) })
  await Promise.all([capture.recover(fake.adb, ['S1']), capture.recover(fake.adb, ['S1'])])
  assert.deepEqual(readFileSync(join(fake.dir, 'pulls'), 'utf8').trim().split('\n').sort(), ['a', 'b', 'c'])
  assert.deepEqual(kept, [])
})

test('captures of one second do not replace each other', async () => {
  const fake = fakeAdb(`*screencap*) printf '\\211PNG\\r\\n\\032\\n'; echo $$ ;;`)
  const capture = createCapture(() => {})
  const paths = new Set<string>()
  for (let i = 0; i < 4; i++) {
    await capture.screenshot(fake.adb, 'S1')
    paths.add(capture.saved()!.path)
  }
  assert.equal(paths.size, 4)
  assert.equal(new Set([...paths].map((path) => readFileSync(path, 'latin1'))).size, 4)
})

test('two mappings loaded at once do not mix', async () => {
  const data: Record<string, unknown> = {}
  const storage = { get: async (key: string) => data[key] ?? null, set: async (key: string, value: unknown) => void (data[key] = value) }
  const mapping = createMapping({ storage } as any)
  const send = (upload: string, text: string, first: boolean, last: boolean) => mapping.receive({ upload, name: upload, text, first, last })
  const head = '01-01 10:00:00.000  1  1 E T : '
  const name = async () => (await mapping.load())!.retrace(`${head}Caused by: a.b: bad`)[0]
  await Promise.all([
    send('A', 'com.a.One -> a.b:\n', true, false), send('B', 'com.b.One -> a.b:\n', true, false),
    send('A', 'com.a.Two -> a.c:\n', false, false), send('B', 'com.b.Two -> a.c:\n', false, true)
  ])
  assert.equal(mapping.name(), 'B')
  assert.match(await name(), /com\.b\.One/)
  await send('A', 'com.a.Three -> a.d:\n', false, true)
  assert.equal(mapping.name(), 'A')
  assert.match(await name(), /com\.a\.One/)
  assert.equal((await mapping.load())!.size, 3)
  await assert.rejects(send('C', 'late', false, true), /interrupted/)
  await mapping.receive({ name: null, text: '', first: true, last: true })
})

test('refuses a level or time that is none', async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings: { adbPath: '/nowhere/adb' } }) })
  const pull = (input: object) => worker.request('logcat.pull', { view: 'a', stream: 's', serial: 'S1', pkg: null, level: 'V', since: null, rev: 0, ...input } as any)
  assert.equal(((await pull({ since: '1700000000.123' })) as any).status, 'no-adb')
  for (const bad of [{ level: 'V *:S' }, { since: '-c' }]) await assert.rejects(pull(bad))
  await worker.deactivate()
})

test('finds the PNG after a multiple-display warning', () => {
  const png = Buffer.from('89504e470d0a1a0a00', 'hex')
  assert.deepEqual(pngFrom(Buffer.concat([Buffer.from('[Warning] Multiple displays\n'), png])), png)
  assert.throws(() => pngFrom(Buffer.alloc(0)), /no screenshot/)
  assert.throws(() => pngFrom(Buffer.from('error: closed')), /error: closed/)
})

const FRAME = "echo '1.000  1  1 E T : at a.a.a(SourceFile:2)'"
const puller = (worker: any, view: string, pkg: string | null = null) => (rev: number, serial: string | null = 'S1') =>
  worker.request('logcat.pull', { view, stream: view, serial, pkg, level: 'V', since: null, rev }) as Promise<any>

test('a settings change answers the waiting pull', async () => {
  const { adb } = fakeAdb('logcat*) exec sleep 60 ;;')
  let orca: any
  const module = { ...main, default: (api: any) => main.default((orca = api)) }
  const worker = await mountWorker(module, { host: mockHost({ settings: { adbPath: adb } }) })
  const pull = puller(worker, 'a')
  const { rev } = await pull(0, null)
  const waiting = pull(rev)
  await sleep(300)
  const at = Date.now()
  await orca.settings.set('adbPath', `${adb} `)
  assert.ok(await waiting)
  assert.ok(Date.now() - at < 1_000)
  await worker.deactivate()
})

test('a mapping reaches every running stream', async () => {
  const { adb } = fakeAdb(`logcat*) ${FRAME}; exec sleep 60 ;;`)
  const worker = await mountWorker(main, { host: mockHost({ settings: { adbPath: adb } }) })
  const panes = [puller(worker, 'a'), puller(worker, 'b')]
  const { rev } = await panes[0](0, null)
  for (const pull of panes) assert.match((await pull(rev)).text, /a\.a\.a\(/)
  const text = 'com.example.Repo -> a.a:\n    1:3:void load(int):40:42 -> a\n'
  const { mappingRev } = (await worker.request('logcat.mapping', { name: 'm.txt', text, first: true, last: true })) as any
  for (const pull of panes) {
    const told = await pull(rev)
    assert.equal(told.mappingRev, mappingRev)
    assert.match(told.text || (await pull(told.rev)).text, /com\.example\.Repo\.load/)
  }
  await worker.request('logcat.mapping', { name: null, text: '', first: true, last: true })
  await worker.deactivate()
})

test('an app installed again keeps its logs', async () => {
  const { adb, dir } = fakeAdb(`*'pm list packages'*) echo "package:a.b uid:$(cat $D/uid)"; echo --- ;;
  *'logcat --help'*) echo ' --uid=UIDS' ;;
  logcat*) echo "1.000  1  1 D T : $*"; exec sleep 60 ;;`)
  writeFileSync(join(dir, 'uid'), '10001')
  const worker = await mountWorker(main, { host: mockHost({ settings: { adbPath: adb } }) })
  const pull = puller(worker, 'a', 'a.b')
  const { rev } = await pull(0, null)
  assert.match((await pull(rev)).text, /--uid=10001/)
  writeFileSync(join(dir, 'uid'), '10002')
  await worker.request('logcat.packages', { serial: 'S1' })
  assert.match((await pull(rev)).text, /--uid=10002/)
  await worker.deactivate()
})
