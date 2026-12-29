# FFmpeg Governor

A priority-aware FFmpeg process queue and shared CPU limiter for HFS 3.

FFmpeg Governor sits between HFS media plugins and their FFmpeg child
processes. It limits how many FFmpeg processes may run at once, dispatches
waiting work by plugin priority, and applies one shared total CPU ceiling to
the guarded group. Managed plugins are not edited and do not need any changes
to their calls.

- Version: **2.0**
- HFS API: **14** (HFS 3.5)
- Runtime dependencies: none beyond HFS
- Admin interface: English
- License: MIT

## Features

- A global process queue across HFS plugins with strict priority and FIFO for
  equal priorities.
- A shared CPU Guard total, not a per-process allowance.
- Native Windows Job Object CPU rate control through a small bundled helper.
- Linux `/proc` CPU accounting with process-group pause and resume.
- Compatibility with both Node 24 and the Bun 1.5 / Node 26 compatibility
  runtime used by newer HFS releases.
- One merged managed-plugin and priority-order panel with up/down arrows that
  save immediately.
- Manual-only discovery of additional installed HFS plugins that call FFmpeg
  asynchronously.
- Auto-saved backend settings with no separate Save button.
- Debug logging off by default.
- Daily reset of completed, failed, cancelled and recent statistics at local
  midnight.
- Full ChildProcess-compatible facade preserving pipes, callbacks, events,
  exit status and cancellation behavior.

## Requirements and compatibility

| Component | Supported or verified |
| --- | --- |
| HFS | HFS 3.5.x with plugin API 14 |
| Windows | Windows 10 or newer, x64; bundled CPU Guard helper is a .NET Framework executable |
| Linux | Node or HFS runtime with `/proc`; no helper binary or compiler needed |
| Node runtime | Node 24 |
| Bun runtime | Bun 1.5.0 with Node compatibility 26 |
| Additional runtime dependencies | none |

CPU Guard is available on Windows and Linux. On other platforms the process
queue and priorities still work; the dashboard reports CPU Guard unavailable.

## Installation

1. Copy the `FFmpeg-Governor` folder into the HFS `plugins` folder, next to
   `hfs.exe` or the HFS launcher and `config.yaml`.
2. Open HFS Admin and go to **Plugins -> Installed**.
3. Enable **FFmpeg Governor**.
4. Open the **FFmpeg Governor** tab in Admin to see the live dashboard.
5. Adjust settings directly in the **Backend settings** panel.

No restart of HFS is required after installation. No managed media plugin is
modified.

On an upgrade, replace the plugin files with the new release. If a browser was
open during a frontend or plugin update, reload the admin page.

## Managed plugins and default priorities

The following plugins are built-in managed targets.

| Plugin folder | Default priority | Typical work |
| --- | ---: | --- |
| `MVfiles-covers` | 100 | Covers, GIF palettes and thumbnails |
| `Musicplayer` | 95 | Audio transcoding and audio cache generation |
| `Videos-player` | 90 | Built-in video transcoding |
| `videojs-player` | 80 | Fallback video transcoding |
| `unsupported-videos` | 70 | Compatibility decoding |
| `MusicBroadcast` | 60 | Broadcast, casting and media processing |
| `Notes` | 20 | Artwork and thumbnails |

Higher numbers run first. Equal priorities are dispatched in arrival order.
Priorities are integers from 1 to 100. The defaults are chosen so artwork
preparation has the highest priority and background Notes work has the lowest.

### Manual plugin discovery

Discovery is intentionally manual. Governor never scans plugin folders on
startup, on a timer, or on HFS plugin events.

Press **Scan now** in **Managed plugins & priority order** to perform a
read-only static scan of installed plugin JavaScript. A plugin is added only
when its code contains `child_process` and an asynchronous `spawn(...)` or
`execFile(...)` call whose executable is FFmpeg or a tracked FFmpeg alias.

- Browser `public/`, storage, tests, minified bundles and comments are ignored.
- Synchronous-only launches and process-monitoring tools are ignored.
- Newly found plugins are appended at the bottom with the next lower weight.
- Discovered IDs and their weights are persisted so they are restored after a
  reload without rescanning source.
- A folder must still exist to be restored.
- A fresh install shows only the seven built-ins until an administrator scans.

Removing a plugin folder removes its row on the next reload. Clearing
`manualPlugins` in the native Options dialog and reloading returns the list to
the seven built-ins until another manual scan.

## Backend settings

The **Backend settings** panel is part of the FFmpeg Governor admin tab.
Changes are saved automatically.

| Setting | Default | Range or values | Behavior |
| --- | ---: | --- | --- |
| CPU Guard scope | All jobs | All, Background only, Off | Controls which newly started jobs join the guarded CPU group |
| Maximum concurrent FFmpeg processes | 2 | 1-64 | Shared process slots across all managed plugins |
| Total CPU ceiling | 50% | 10-95% | Combined CPU share for all guarded FFmpeg together |
| Debug logging | Off | Off, On | Enables Governor diagnostics on the HFS console |
| Built-in plugin priorities | See table above | 1-100 | Higher runs first |

Lowering the process limit never kills work that is already running. Raising
the limit starts eligible waiters immediately. Priority changes reorder
waiting work immediately.

Changing the CPU percentage updates the existing guarded group immediately.
Changing the scope affects jobs that start afterward; existing members remain
guarded until they exit.

### Managed plugins & priority order

One list replaces separate priority and managed-plugin panels. It shows:

- Rank and plugin ID.
- Current stored weight.
- Live `run` and `wait` counts.
- A `MANUAL` badge for plugins added by scanning.
- Up and down arrow buttons for each row.

Clicking an arrow moves the plugin one rank and commits the new order
immediately. With distinct weights the adjacent weights are swapped. If legacy
equal weights exist, the list is normalized to unique descending integers.
The first row's up button and the last row's down button are disabled.

### Saving behavior

There is no Save button. Dragging a slider shows **Saving changes...** and
coalesces rapid moves. Releasing the pointer, key or a 220 ms pause commits the
latest draft. An arrow click saves immediately.

Successful saves show **Saved to HFS**. A failed save shows an error with a
Retry button.

The admin status and update endpoints require HFS administrator access.
Settings are validated before any value is written. Multi-key updates are
buffered so queue reordering happens once atomically.

## CPU Guard

CPU Guard limits the combined CPU use of all guarded FFmpeg processes. It is
not an allowance per process.

Example: on a four-logical-CPU server, a 50% total ceiling allows about two
fully busy cores across the entire guarded group.

| Scope | Jobs included |
| --- | --- |
| All jobs | Every guarded managed FFmpeg job |
| Background only | `MVfiles-covers` and `Notes` only |
| Off | No CPU Guard; process count and priority still apply |

CPU Guard is enabled by default at All jobs and 50% total.

### Windows backend

Each guarded launch uses the bundled `FFmpegGovernor.CpuGuard.exe` helper.
Helpers in one HFS process share a named Job Object. Windows applies a hard
scheduler CPU-rate cap to that job.

Each helper also creates a nested per-launch lifetime job with
`KILL_ON_JOB_CLOSE`. Terminating one helper therefore kills only its own
FFmpeg tree; sibling guarded jobs remain alive.

The helper relays stdin, stdout and stderr and writes the real FFmpeg PID to a
PID file. The Core includes this file path in the helper's `--pid-file`
argument. This works under both Node and Bun.

Changing the percentage calls the helper's `--set-limit` operation to update
the existing shared job. The Windows helper is small and exists only for the
lifetime of a guarded launch.

If the helper is unavailable or the OS rejects CPU rate control, the process
queue still works and the dashboard reports CPU Guard unavailable.

### Linux backend

Governor starts FFmpeg directly and uses one in-process token bucket shared
by every guarded PID.

1. Each timer tick reads `utime + stime` from `/proc/<pid>/stat`. This is the
   accumulated CPU time of the whole thread group, including FFmpeg worker
   threads. Leader-only `/proc/<pid>/schedstat` is not used for enforcement.
2. The allowance accrues at `available logical CPUs * percent` CPU-seconds per
   wall-clock second.
3. Work below the shared allowance is not signalled. When the combined group
   exceeds its allowance, Governor sends `SIGSTOP` to its member PIDs.
4. When the bucket refills, every member receives `SIGCONT`.
5. A process joining an already over-budget group is stopped immediately.
6. Removing or cancelling a job sends `SIGCONT` to its PID before removal.
   The timer stops when no members remain.

The Linux backend needs no compiler, cgroup delegation, root permission,
`cpulimit`, or extra executable.

The Linux guard uses stop and resume signals. It has real-time jitter risk:
an audio stream throttled below its required real-time budget can produce
dropped or crackling output even when the average CPU limit is correct.

On a low-power system running Musicplayer:

- `All jobs` at a low percentage such as 18% can be insufficient for
  multi-threaded high-precision DSD conversion.
- Prefer **Background artwork and thumbnails only** for live playback.
- Keep **Maximum concurrent FFmpeg processes** at 1. A DSF request can also
  start a background WAV cache transcode; one slot makes it wait behind the
  live stream.
- If All jobs must remain enabled, start around 35-40% total and verify both
  listening quality and CPU load.

If HFS is terminated with `SIGKILL`, a process currently paused by Governor
may remain stopped. Normal plugin unload and process exit send `SIGCONT`.

## Debug logging and console messages

Debug logging is off by default. While off, FFmpeg Governor does not call the
HFS console logger for normal messages or handled errors.

While enabled, the plugin may print:

- Startup summary and version.
- Manual plugin scan results.
- Queue and CPU Guard diagnostics.
- Handled failures from plugin scanning, settings or queue operations.

The setting is available in **Backend settings** and in the native HFS Options
dialog. It is stored as the boolean `debug`.

HFS core messages such as `Loading plugin`, `Reloading plugin`, and warnings
from HFS's own bundled dependencies are outside plugin control.

## Daily statistics

Governor resets its statistics at **00:00 local server time**:

- `started`, `finished`, `succeeded`, `failed`, `cancelled`
- recent completion rows

The reset does not affect active jobs, queued jobs, priorities, CPU Guard
settings, installed plugins, or discovered-plugin membership.

The status snapshot exposes:

```text
statistics.lastResetAt
statistics.nextResetAt
statistics.resetHour       -> 0
statistics.resetTimeZone   -> "local"
```

Reloading the plugin also starts a fresh statistics window.

## Dashboard

The FFmpeg Governor admin tab shows:

- Running process count and available slots.
- Waiting requests.
- Completed count and failed or cancelled count for the current day.
- CPU Guard backend, requested and effective scope, total percentage, and
  guarded-running count.
- Running jobs with plugin, priority, PID and runtime.
- Exact waiting queue order.
- Managed plugin priority and live counts.
- Recent completed jobs.

The browser page refreshes while it is open. No FFmpeg command-line
arguments, file paths or media URLs are exposed by the status endpoint.

## Scope and limitations

- Only asynchronous FFmpeg launches from managed HFS plugins are governed.
- FFprobe, non-FFmpeg programs and unrelated applications are not counted.
- `spawnSync` and other synchronous launches are not queued.
- A launch inside a native addon or hidden behind a shell command is not
  recognized as a direct FFmpeg launch.
- Governed APIs include asynchronous `spawn` and `execFile`, and other
  asynchronous Node launch paths that use `ChildProcess.prototype.spawn`.
- Each HFS process has its own Governor instance. There is no cross-host
  control.
- The CPU ceiling is a managed-group limit, not a system-wide OS cap.
- CPU Guard can lengthen FFmpeg wall time. Do not throttle time-sensitive
  playback below its real-time requirement.

## Settings reference

| Key | Type | Default |
| --- | --- | --- |
| `maxConcurrent` | integer | 2 |
| `cpuGuardMode` | `all`, `background`, `off` | `all` |
| `cpuGuardPercent` | integer | 50 |
| `debug` | boolean | false |
| `manualPlugins` | string array | empty |
| `priority_MVfiles_covers` | integer | 100 |
| `priority_Musicplayer` | integer | 95 |
| `priority_Videos_player` | integer | 90 |
| `priority_videojs_player` | integer | 80 |
| `priority_unsupported_videos` | integer | 70 |
| `priority_MusicBroadcast` | integer | 60 |
| `priority_Notes` | integer | 20 |

Manually discovered priorities use collision-free
`priority_auto_<base64url>` keys.

## Runtime compatibility notes

- Node 24 exposes facade properties as writable fields.
- Bun 1.5 exposes `connected`, `stdin`, `stdout`, `stderr` and `stdio` as
  getter-only prototype properties. Governor defines writable own data
  properties for the facade.
- Bun normalizes spawn environments differently. The Windows helper PID
  handshake therefore uses an explicit `--pid-file` argument.
- JavaScriptCore can omit very small or optimized wrapper frames from
  `Error.stack`. Managed plugins normally call from substantial handlers whose
  frames are present. A future plugin that hides FFmpeg in a tiny hot wrapper
  could be missed; it is not crashed or attributed to another plugin.

## Testing

The project has 33 tests across five files:

```text
tests/governor.test.js
tests/linux-cpu-throttle.test.js
tests/settings-api.test.js
tests/plugin-discovery.test.js
tests/manual-discovery.test.js
```

Run with Node 24:

```text
node --test tests/governor.test.js tests/linux-cpu-throttle.test.js tests/settings-api.test.js tests/plugin-discovery.test.js tests/manual-discovery.test.js
```

Run with Bun 1.5:

```text
bun test --timeout 30000 tests/governor.test.js tests/linux-cpu-throttle.test.js tests/settings-api.test.js tests/plugin-discovery.test.js tests/manual-discovery.test.js
```

Coverage includes:

- Concurrency limits, strict priority, FIFO and live queue reordering.
- `spawn` and `execFile` facade streams, callbacks, stdin and stderr relay.
- Cancellation, timeout kills and process cleanup.
- Shared Windows Job Object CPU Guard and independent sibling cancellation.
- Linux shared token bucket and whole-thread-group CPU accounting.
- Backend authorization, atomic validation and settings persistence.
- Manual-only discovery with no startup scan.
- Scanner true positives and false positives.
- Daily statistics reset and next-midnight calculations.

## Project layout

| Path | Purpose |
| --- | --- |
| `plugin.js` | HFS plugin entry, config schema, settings API, discovery and status |
| `lib/governor.js` | Process interception, facade streams, queue, accounting and snapshot |
| `lib/plugin-discovery.js` | Read-only installed-plugin source scanner |
| `lib/linux-cpu-throttle.js` | Linux token bucket and `/proc` CPU accounting |
| `native/CpuGuard.cs` | Windows Job Object helper source |
| `bin/FFmpegGovernor.CpuGuard.exe` | Bundled Windows helper |
| `scripts/build-cpu-guard.ps1` | Windows helper build and self-test |
| `public/admin.js` | English admin dashboard and auto-saving settings UI |
| `tests/` | Automated tests and controllable child fixture |
| `docs/` | Dashboard and settings screenshots |

## License

MIT. See [LICENSE](LICENSE).
