# android Logcat

Live Android Logcat in an Orca editor tab. Stream `adb logcat`, filter by device, app, level, tag, message or PID, inspect crash traces, and capture screenshots or screen recordings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
  <img src="docs/screenshot-light.png" width="880" alt="The Logcat tab: device, app and level pickers, a filter, the toolbar, colored log lines and the stack trace of a selected crash" />
</picture>

- Device, app and minimum level pickers. App and level are filtered on the device.
- Filter: words, `tag:` `message:` `pid:`; `=:` exact, `~:` regular expression, `-` to exclude,
  quotes for spaces. Example: `tag:OkHttp -message:"200 OK"`.
- Click a line for its full message or stack trace.
- Toolbar, in Android Studio's order: clear (also the device's buffer), pause, restart, scroll to
  end, up/down the stack trace, soft-wrap, import, export, formatting, split, Proguard mapping,
  screenshot, screen recording. Captures are saved to Downloads. A recording cut short because Orca quit
  is copied the next time the tab is open with that device connected.
- Export writes `threadtime` text; import reads that and Android Studio's `.logcat` files.

Level colors follow the editor color scheme chosen in Android Studio, edits included, and are read when
the tab opens or regains focus. Without edits they are Android Studio's defaults.

adb is found from the plugin's `adb path` setting, `ANDROID_HOME`, the default SDK folder or `PATH`.

## Install

```sh
orca plugin install skaengus2012/orca-android-logcat
```

The first run installs nothing: the plugin runs its own code, so Orca lists the access it asks for and
prints the same command with an approval code. Check the list, then run that command:

```sh
orca plugin install skaengus2012/orca-android-logcat --approve <code Orca printed>
```

It asks to run its own Node.js process, which starts adb, and to keep its own storage and settings. The
code belongs to that exact version, so use the one Orca prints for you.

## Open

Pick **Logcat** in the tab bar's + menu or the command palette. It opens as an editor tab; drag the tab
to the bottom edge of the editor area to dock it there, as in Android Studio. Low and wide, the pickers
and filter share one row and details open beside the log.

The tab is an empty `.logcat` file in the workspace; delete it or ignore it in Git as you like. A
`.logcat` file with logs, such as Android Studio's export, opens with those logs.

## Power use

adb runs only while the tab is on screen. It keeps one `logcat.pull` request waiting; when
they stop (tab switched or closed, window hidden or minimized, paused), the worker kills its adb
processes within about 6 seconds. Showing the tab again reads what was missed from the device's
own buffer. Devices are watched with `adb track-devices`, not polled. A screen
recording is the exception: it goes on while hidden, for at most 3 minutes. The shared adb server is left
running, since Android Studio uses it too.

## Develop

`src/worker.ts` runs adb, `panel/` draws. No build step.

```sh
orca plugin test .
orca plugin dev watch .
orca plugin install .   # after changes, to update the installed copy
```

## License

[MIT](LICENSE)
