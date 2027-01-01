# android Logcat (AI Agent Guide)

An Orca plugin that shows live Android Logcat in an editor tab. [README.md](README.md) describes what
it does for the person using it; read it before changing behavior, and keep it true.
See [CONTRIBUTING.md](CONTRIBUTING.md) for branch naming, pull requests, and repository rulesets.

## Layout

| Path | Role |
|---|---|
| `orca-plugin.json` | Manifest: version, settings, custom editor, capabilities |
| `src/worker.ts` | Runs in Orca's Node.js process: log streams, device watch, `logcat.*` panel handlers |
| `src/adb.ts` | Finds adb and parses its output |
| `src/capture.ts` | Screenshots and screen recordings |
| `src/mapping.ts`, `src/retrace.ts` | Proguard/R8 mapping upload and retracing |
| `src/studio.ts` | Reads the Logcat colors set in Android Studio |
| `src/logcat.test.ts` | All tests, for the worker and for `panel/logs.js` |
| `panel/panel.js` | The editor UI, plain JavaScript |
| `panel/logs.js` | Parsing and filtering, free of the DOM so they can be tested in Node |
| `panel/text.js` | UI strings (English and Korean) and icons |

There is no build step and no `package.json`. Code imports only Node.js built-ins, `orca/*` and
local files.

## Commands

```sh
orca plugin test .       # run the tests (unsandboxed)
orca plugin validate .   # check the manifest and files the way Orca loads them
orca plugin dev watch .  # load into Orca, reload on change, stream logs
orca plugin install .    # update the installed copy
orca plugin types .      # write .orca/types, which tsconfig.json extends (ignored by Git)
```

Run `test` and `validate` before calling a change done.

## Rules that are easy to break

- **adb runs only while the tab is on screen.** A stream lives while its panel keeps a
  `logcat.pull` waiting, and its adb is killed `LEASE_MS` after the last one ends. A screen recording
  is the one exception. Do not add polling: devices come from `adb track-devices`.
- **Do not stop the adb server.** Android Studio shares it.
- **One message holds 1 MiB of JSON.** Output is sent in batches and mappings in pieces; keep new
  data within the limit. Fields set to `undefined` are not JSON to Orca.
- **Validate what becomes an adb argument**, as `logcat.pull` does for the level and time.
- **Log lines are untrusted.** Any app on the phone writes them. Put them in the panel with
  `textContent`, and avoid regular expressions that backtrack on hostile input.
- **Drawing stays cheap.** Only visible rows exist in the DOM, and they are redrawn only when
  something changed.
- **A stopping worker has two seconds.** A recording not yet copied stays in storage for the next
  worker to fetch; never delete the device's copy before the local one is whole.

## Conventions

- Code, comments and commit messages are in English. Every UI string goes in both `en` and `ko` in
  `panel/text.js`.
- Comments say why, not what.
- A release changes `version` in `orca-plugin.json` in a `Release X.Y.Z` commit, tagged `vX.Y.Z`.
