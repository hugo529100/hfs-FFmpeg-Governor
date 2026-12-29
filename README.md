# FFmpeg Governor v2.0 and Musicplayer Enhancement Validation Report

**Date:** 2026-12-29  
**Scope:** FFmpeg Governor on Windows and Linux, HFS runtime compatibility, Musicplayer DSD/WAV playback diagnosis, and Musicplayer enhancement lazy-detach fixes  
**Overall result:** All implemented fixes are deployed on `192.168.1.223` and `192.168.1.129`. The final Musicplayer playback test with the patched enhancements is reported as normal by the operator.

## 1. Executive Summary

| Area | Result |
| --- | --- |
| FFmpeg Governor on Windows `.223` | v2.0 installed and loaded; Debug logging off; 11 managed targets on the validated Windows configuration; no admin-console errors |
| FFmpeg Governor on Linux `.129` | v2.0 installed; Linux multi-thread CPU accounting defect fixed and verified with a real DSF transcode |
| Windows HFS `3.5.0-beta4` / Bun `1.5.0` | v1.9 added compatibility with getter-only `ChildProcess` fields and rebuilt the Windows helper with a `--pid-file` argument |
| Linux HFS `3.5.0-beta4` / Node `26.15.1` | v2.0 now uses whole-thread-group `/proc/<pid>/stat` CPU time instead of the leader-only `schedstat` file |
| DSD to WAV conversion | Full-length Linux-cached WAV and a fresh Windows FFmpeg conversion are bit-for-bit identical |
| Audio crackling while playing through `.129` | Content and conversion were excluded; the residual issue was caused by the Exciter and Surround frontends remaining attached to the audio bus while their effects were OFF |
| Musicplayer-EQ | Unchanged at 3.91 |
| Musicplayer-Exciter | Patched and deployed as 2.16 on both servers |
| Musicplayer-3DSurround | Patched and deployed as 1.11 on both servers |
| Test coverage | 33 automated tests pass under Node 24.23.0 and Bun 1.5.0 / Node compatibility 26.12.1 |

No passwords or authentication material are included in this report.

## 2. Deployed Versions and Locations

### 2.1 Windows server `192.168.1.223`

| Item | Installed value |
| --- | --- |
| HFS installation | `C:\0THER\HFS3` |
| HFS runtime | `3.5.0-beta4`, Bun `1.5.0`, Node compatibility `26.12.1` |
| HFS process at validation | PID `11584`, responding |
| Governor folder | `C:\0THER\HFS3\plugins\FFmpeg-Governor` |
| Governor version | `2.0` (`package.json` version `2.0.0`) |
| Governor status | `debug:false`, 11 managed targets, no running FFmpeg at the final check |
| Governor admin console | No captured console errors or exceptions |
| Exciter version | `2.16` |
| Surround version | `1.11` |
| EQ version | `3.91`, unchanged |

### 2.2 Linux server `192.168.1.129`

| Item | Installed or observed value |
| --- | --- |
| HFS data directory | `/mnt/extcard/hfs-data` |
| Platform | Alpine Linux `3.25.1` |
| Hardware | Intel Atom x5-Z8350, 4 logical CPUs, about 1.9 GB RAM |
| HFS runtime | `3.5.0-beta4`, unbundled Node `26.15.1` |
| HFS process during final diagnostics | PID `3486`, responding |
| Governor folder | `/mnt/extcard/hfs-data/plugins/FFmpeg-Governor` |
| Governor version | `2.0` |
| Governor settings observed | `maxConcurrent: 1`, `cpuGuardMode: all`, `cpuGuardPercent: 50`, `debug: false` at the final configuration check |
| Earlier diagnostic setting | `maxConcurrent: 1`, `cpuGuardMode: all`, `cpuGuardPercent: 18` |
| FFmpeg | `/usr/bin/ffmpeg`, version `9.1`, built with gcc `15.2.1`, shared Alpine build |
| Exciter version | `2.16` |
| Surround version | `1.11` |
| EQ version | `3.91`, unchanged |

The Linux host was using Wi-Fi interface `mlan0`; `eth0` was up but had no carrier. This is relevant to real-time playback diagnostics and is discussed in Section 6.

## 3. FFmpeg Governor v2.0

### 3.1 Linux CPU Guard defect and fix

#### Root cause

FFmpeg is multi-threaded. The DSF test used a 10-thread FFmpeg process. The v1.9 Linux token bucket read `/proc/<pid>/schedstat`, whose first field accounted only for the leader thread.

Observed on one real DSF transcode:

| Measurement | CPU seconds |
| --- | ---: |
| Leader `/proc/<pid>/schedstat` | about `0.144` |
| Whole-process `/proc/<pid>/stat` | about `27.4` |
| Sum of all per-thread schedstat values | about `27.4` |

The old reader therefore accounted for only about 0.5% of actual CPU usage. The shared token bucket barely decreased and never sent `SIGSTOP`. Under `18% total`, the actual process consumed about `2.4` CPU cores, approximately `60%` of total server CPU.

#### v2.0 change

`readLinuxCpuSeconds()` now reads `utime + stime` from `/proc/<pid>/stat`. That value covers the whole thread group, including worker threads and CPU time of threads that exited while the process was still alive. `parseSchedstat()` remains exported and tested for compatibility, but the live process reader no longer uses it.

### 3.2 Real Linux validation

Test command source: a two-channel DSD256 DSF streamed through the real Musicplayer `?ffmpeg` endpoint:

```text
/usr/bin/ffmpeg -i <DSF>
  -vn -map 0:a:0
  -af aresample=resampler=soxr:precision=20:osr=48000
  -c:a aac -b:a 320k -ar 48000 -ac 2 -f adts pipe:1
```

Configuration during the comparison: `All jobs`, `18% total`, `maxConcurrent: 1`.

| Metric | v1.9 before fix | v2.0 after fix |
| --- | ---: | ---: |
| Process state | Always running or sleeping; no `T` samples | Alternated running and stopped |
| Average CPU of total server | About 60% | 16.4% during a 10.09-second requested stream |
| Typical sampled range | About 55-66% total | About 15-24% total; peak sample 23.7% |
| CPU of one core | About 240% | About 65% average |
| Stopped-state samples | 0 | 16 of 26 samples during play |
| Requested 320 kbit/s AAC output | About 96 KB/s natural capacity | About 21-22 KB/s |

The v2.0 average was calculated from 6.6 CPU-seconds over 10.09 wall-seconds on four logical CPUs. The short-window samples and the average differ because the implementation is a signal-based token bucket that periodically pauses and resumes the process; averages over longer windows are the meaningful enforcement figure.

### 3.3 Why real-time playback still failed at 18%

The natural, unthrottled workload produced about 96 KB/s of AAC, roughly 2.4 times the 40 KB/s required by a 320 kbit/s stream. It consumed about 60% of total CPU on this Atom.

Once v2.0 correctly enforced 18%, output fell to about 21-22 KB/s, approximately 55% of real time. At that allowance the decoder plus soxr plus AAC encoder cannot provide uninterrupted real-time audio. That is an insufficient real-time budget, not a failure of the updated limiter.

### 3.4 Tuning guidance for real-time DSF

1. **Safest setting:** `CPU Guard scope = Background artwork and thumbnails only`. Keep `maxConcurrent: 1`. Musicplayer's live stream is excluded from stop/resume throttling, while the process queue and background artwork/throttle rules remain active.
2. **If All jobs must remain enabled:** 18% was too low on the Atom. Start around `35-40% total` and validate by listening and by checking output throughput. The natural workload used about 60% total.
3. **Keep one slot:** A DSF request also starts a background WAV cache job. With one process slot, the AAC stream has the slot and the cache job waits. With two or more slots, both real FFmpeg processes can compete on the Atom, increasing the risk of crackle.
4. Even with sufficient average throughput, periodic stop/resume can add real-time jitter. Background-only is therefore preferable for live audio.

### 3.5 Governor feature state in v2.0

- **Merged managed list:** `Managed plugins & priority order` shows built-in and manually discovered plugins in one list with weights and live running/waiting counts. Up/down arrows reorder adjacent rows and save immediately.
- **Manual-only discovery:** No scan occurs on startup, by timer, or by HFS plugin events. Only `Scan now` scans installed plugin source. Discovered IDs and their weights are persisted in `manualPlugins` and `priority_auto_*`.
- **Fresh-install default:** Only the seven built-ins appear until an administrator scans. On the Windows validation configuration, four additional installed callers were manually discovered: `automatic-tiles`, `CloudMusics`, `Radio`, and `subtitles`, at weights 19, 18, 17, and 16 below the built-in `Notes` weight of 20.
- **Debug logging:** Off by default. Startup, discovery, error and CPU Guard diagnostic messages from Governor go through one debug logger. HFS core lifecycle lines are outside plugin control.
- **Daily statistics reset:** Started, finished, succeeded, failed, and cancelled totals, plus recent rows, reset at 00:00 local server time. Status exposes `statistics.lastResetAt`, `nextResetAt`, `resetHour: 0`, and `resetTimeZone: local`.
- **Process/CPU settings:** Default process limit is 2; the live Linux configuration uses 1. Default CPU Guard is All jobs at 50% shared total. Percent changes update the existing Linux token bucket immediately.

### 3.6 Windows runtime compatibility added in v1.9

HFS beta4 moved the Windows executable to Bun 1.5.0 with Node compatibility 26.12.1.

- Bun exposes `connected`, `stdin`, `stdout`, `stderr`, and `stdio` as getter-only properties. v1.9 creates writable own data properties on the facade with `Object.defineProperty` before relaying events and streams.
- Bun normalizes spawn environments differently and had already applied the child environment before `prototype.spawn`. The old environment-only PID handshake could not reach the CPU Guard helper through Bun.
- The Windows helper now accepts `--pid-file PATH` in its argv. The Core passes the path there, and the helper writes the real FFmpeg PID to that file. The environment variable remains a helper-side fallback only.
- Native helper binary rebuilt from `native/CpuGuard.cs`. The rebuilt helper's self-test passed.

### 3.7 Architecture boundary

Governor is an in-process `ChildProcess.prototype.spawn` hook. It governs asynchronous FFmpeg launches attributed to built-in or manually discovered installed HFS plugins. It does not govern a separate manually started FFmpeg, another service, another HFS host, `spawnSync`, or an FFmpeg launched indirectly through a shell command. Its CPU limit is a managed-group ceiling, not a system-wide OS cap.

## 4. Musicplayer Enhancement Plugins

### 4.1 Affected plugins and original behavior

- `Musicplayer-EQ` version `3.91` was already acceptable on the affected low-power playback path and was not modified.
- `Musicplayer-Exciter` version `2.15`: its master OFF state still left its AudioWorklet or ScriptProcessor attached to the shared audio hub and copied input to output.
- `Musicplayer-3DSurround` version `1.09`: its OFF state still left its processor on the shared bus in bypass.
- Closing an editor panel never meant disabling the DSP. The panel visibility and the master switch are separate controls.

The shared Web Audio path was:

```text
MediaElementAudioSourceNode
  -> hub head GainNode
  -> shared processors in priority order
  -> hub tail GainNode
  -> AudioContext destination
```

Even OFF worklets execute on the audio thread to copy input to output. On the low-power `.129` playback environment, that residual real-time work caused crackle. Enabling only EQ did not trigger it; enabling Exciter or Surround while their masters remained OFF did.

### 4.2 Lazy-detach changes

Only the server plugin metadata and the frontend `public/main.js` attachment logic changed. DSP algorithms, presets, stored settings, UI layout, and P2P behavior were not redesigned.

New behavior for both patched plugins:

1. While the effect master is OFF, do not call `HfsMusicAudioHub.ensure()` and do not create an AudioWorkletNode or ScriptProcessorNode.
2. `play` and `playing` listeners only attach when `app.state.enabled === true`.
3. Panel open/close still leaves the effect state unchanged. If ON, the persistent effect remains attached while the editor is hidden. If OFF, no processor is attached.
4. Turning the master ON attaches the processor on the next monitor pass, within about 250 ms, or immediately from the toggle handler.
5. Turning the master OFF removes the processor from the shared hub, disconnects it, closes its message port, clears the runtime node/engine/loading state, and updates status.
6. After an asynchronous `audioWorklet.addModule()` await, code rechecks both the active audio element and `app.state.enabled`; if the effect was switched OFF during loading, the node is not inserted.
7. A MediaElementSource already created by a plugin cannot be converted back into a never-touched native audio element. Lazy attach prevents that creation entirely while the effect remains OFF. Other active processors, such as EQ when it is explicitly ON, may still appear as `hfseq` on their own.

### 4.3 Versions and deployment

| Plugin | Old version | Patched version | `.129` | `.223` |
| --- | ---: | ---: | --- | --- |
| Musicplayer-Exciter | 2.15 | 2.16 | Installed; enable and hard-refresh the browser page to load | Installed and loaded during browser validation |
| Musicplayer-3DSurround | 1.09 | 1.11 | Installed; enable and hard-refresh the browser page to load | Installed and loaded during browser validation |
| Musicplayer-EQ | 3.91 | unchanged | Active during testing | Unmodified |

The version chosen for Surround is 1.11, not a numeric value that could be interpreted as lower than 1.09.

Backups of the original files:

- Linux: `/mnt/extcard/hfs-data/backups/enhancement-lazy-attach-pre-fix/`
- Windows: `ffmpeg-governor-work\enhancement-lazy-attach\windows-backup\`

Each backup contains the original `plugin.js` and `public/main.js` for both plugins.

### 4.4 Browser validation on `.223`

A real headless Chrome instance loaded the patched live HFS frontend with `--autoplay-policy=no-user-gesture-required` and played a real cached WAV. The test created a fresh temporary device profile and later removed its test record. Results:

| Step | Exciter state | Surround state | Playing audio processor order |
| --- | --- | --- | --- |
| Initial page, before play | `ready:false`, `engine:none` | `ready:false`, `engine:none` | New test audio not yet present |
| After creating and playing the test audio, both masters OFF | `ready:false`, `engine:none` | `ready:false`, `engine:none` | `[]`; neither `hfsx` nor `hfs3d` |
| Click EXCITER ON | `ready:true`, `engine:worklet`, order `["hfsx","hfseq"]` | OFF | `hfsx` present |
| Click EXCITER OFF | `ready:false`, `engine:none` | OFF | `hfsx` removed; only `hfseq` remained |
| Click 3D ON | OFF | `ready:true`, `engine:worklet`, lite profile, IR taps 64, early taps 4, order `["hfseq","hfs3d"]` | `hfs3d` present after EQ |
| Click 3D OFF | OFF | `ready:false`, `engine:none` | `hfs3d` removed; only `hfseq` remained |

`hfseq` was the separately enabled EQ processor and was not modified by this patch.

All four patched JavaScript files passed `node --check`.

### 4.5 Important limit of the fix

The patch makes OFF truly zero-attach for Exciter and Surround. It does not make their active DSP free.

When explicitly ON, Exciter still runs its studio/classic harmonic-generation processing, including oversampling paths. Surround still runs its spatial/convolution processing; the low-power profile in the validation above used the lite 64-tap IR and four early taps. On the Atom client these may still be too expensive and produce crackle while ON. If so, keep those effects OFF on `.129`; EQ or OFF states are the appropriate low-power configuration.

The final live report from the operator after the patch was: all normal.

## 5. Cross-Platform DSD to WAV Verification

### 5.1 Compared builds

| Platform | FFmpeg build |
| --- | --- |
| Linux `.129` | FFmpeg `9.1`, gcc `15.2.1`, Alpine shared dynamic build |
| Windows `.223` | HFS bundled `ffmpeg.exe`, `N-123046-g2e7078cda6-20260227`, gcc `15.2.0`, static MinGW build |

These are different builds, so the difference hypothesis was tested directly.

### 5.2 Source and parameters

Source file:

```text
04_Dialoghi_Yarlung-Records_YAR78876DSD_2ch256.dsf
```

FFmpeg parameters:

```text
-vn -map 0:a:0
-af aresample=resampler=soxr:precision=33:osr=176400
-c:a pcm_s24le -ar 176400 -sample_fmt s32
-fflags +bitexact -write_xing 0 -f wav
```

The Windows run read the original DSF directly from the Linux HFS over HTTP. The Linux comparison used the Musicplayer cache WAV and a fresh Linux FFmpeg reference conversion.

### 5.3 Twenty-second comparison

The complete 20-second WAV files from Linux and Windows, including headers, had the same SHA-256:

```text
4fd60e14686ec060ef12354abb47d778dc5b7381055b0797fb0dd249f6d70db0
```

Raw PCM bytes for 20 seconds:

```text
bytes: 21,168,000
SHA-256: d0b57d29a7f93bce284e6f21b60f792cf5724e7ff3451c8a5269a58439a5f149
```

The first 20 seconds of the actual Linux Musicplayer full-track cache matched the same PCM hash.

### 5.4 Full-track comparison

Windows FFmpeg full conversion elapsed about 41.6 seconds.

| Source | Size | Full-file SHA-256 |
| --- | ---: | --- |
| Windows fresh full conversion | 180,252,790 bytes | `163d641d932813aa77407f326bc5b62024b4b027b47cea69c6f425709d9cc507` |
| Linux Musicplayer cached WAV | 180,252,790 bytes | `163d641d932813aa77407f326bc5b62024b4b027b47cea69c6f425709d9cc507` |

The full WAVs are identical, including headers. Therefore the hypothesis that Linux FFmpeg/soxr generated degraded samples was disproved for this source and configuration.

### 5.5 Cached WAV integrity statistics

| Property | Value |
| --- | --- |
| Codec | `pcm_s24le`, signed 24-bit little-endian |
| Sample format exposed by FFmpeg | `s32` |
| Sample rate | 176,400 Hz |
| Channels | 2, stereo |
| Duration | 170.306667 seconds |
| Samples per channel | 30,042,096 |
| Peak level | -4.48 dBFS |
| RMS level | -25.25 dB |
| Flat factor | 0 (no flat-top clipping) |
| DC offset | about -0.000002 |
| Bit depth | 23/24 bits observed |

These checks do not prove perceptual perfection, but combined with bit identity between platforms they exclude clipping, truncation, dropped samples, and platform-dependent conversion as explanations for the audible artifact.

### 5.6 File swap observation

| WAV origin | Playback location | Result |
| --- | --- | --- |
| `.129` | `.129` | Slight crackle |
| `.223` | `.129` | Slight crackle |
| `.129` | `.223` | Normal |
| `.223` | `.223` | Normal |

The bad result followed the playback path, not the WAV origin. A downloaded copy played locally was normal. This isolated the residual issue to the `.129` playback environment.

## 6. Other Playback and Host Observations

### 6.1 Network path

On `.129`:

- `eth0` was UP but had no carrier and zero traffic.
- `mlan0` held address `192.168.1.129` and was the active Wi-Fi interface.
- Wireless quality reported by `/proc/net/wireless` was 70.
- `mlan0` RX dropped counter was 2,403 at the time of inspection; TX errors/dropped were 0/0.

From `.223`, 40 ICMP pings to `.129`:

| Metric | Value |
| --- | ---: |
| Sent / received | 40 / 40 |
| Loss | 0% |
| Minimum RTT | 2 ms |
| Maximum RTT | 99 ms |
| Average RTT | 17 ms |

The jitter was large enough to be relevant to real-time uncompressed WAV streaming at 8.47 Mbit/s, but it was not the primary cause of the reproducible crackle: disabling Exciter and Surround on `.129` made playback normal, and the final issue was traced to their always-attached frontend processors. Wi-Fi jitter remains a secondary risk for real-time playback and is worth an Ethernet A/B test if crackle ever returns.

### 6.2 Power path

The `.129` host uses 5 V power. The following were checked:

- Uptime was about 8,038 seconds at the inspection, about 2 hours 14 minutes, with no observed reboot.
- Kernel messages showed no under-voltage, VRM fault, thermal-throttle, USB reset, over-current, MMC I/O error, ext4 error, or soft-lockup report.
- Only normal perf interrupt sample-rate notices were present.
- This Atom platform does not expose Raspberry Pi style undervoltage telemetry, so normal logs do not prove rail quality.

Power quality could affect a directly attached analog/USB/HDMI audio device or Wi-Fi rail stability under load. It cannot explain a full WAV whose SHA-256 matches an independent Windows conversion. A 5 V supply of adequate current and low ripple is still required.

### 6.3 HFS and other-plugin messages

- `Loading plugin ...`, `Reloading plugin ...`, and the HFS console prompt are HFS core messages and are not emitted by Governor.
- The Windows beta4 warning `crypto.pseudoRandomBytes is deprecated` comes from HFS bundled `tsscmp`, `keygrip`, `cookies`, and `koa-session` code under Node compatibility 26.12.1. It occurs before Governor loads. It is a non-fatal upstream deprecation warning; replacing that API in HFS core is outside Governor.
- A separate beta4 issue appeared on another Windows host at `D:\HFS3`: Windows loader reported missing `ClosePseudoConsole`. This API requires a newer Windows 10/Server release and is required by the Bun-built beta4 executable. It is an upstream minimum-OS issue, not a plugin issue. Recovery is to restore the previous `old-hfs.exe`, back up the beta4 executable, update the installed archive from `hfs-previous.zip` if present, and prevent LAN-Upgrade from re-broadcasting beta4 to that host until HFS fixes the runtime requirement. That host was not remotely reachable for repair during this work.
- The HFS core `ERR_HTTP_HEADERS_SENT` / koa-session error observed earlier on `.129` was from HFS session handling, not Governor.

## 7. Automated Test Results

The FFmpeg Governor v2.0 suite contains 33 tests across five files:

```text
tests/governor.test.js
tests/linux-cpu-throttle.test.js
tests/settings-api.test.js
tests/plugin-discovery.test.js
tests/manual-discovery.test.js
```

### 7.1 Node 24

Environment: Node `24.23.0`.

Result: **33 passed, 0 failed**.

This includes the real Windows CPU Guard helper on Windows, facade behavior, queue priorities, cancellation, CPU group sharing, manual discovery, daily reset statistics, and the new Linux whole-thread-group regression.

### 7.2 Bun 1.5

Environment: downloaded official Bun `1.5.0`, Node compatibility `26.12.1`, Windows x64.

Command:

```text
bun test --timeout 30000 tests/governor.test.js tests/linux-cpu-throttle.test.js tests/settings-api.test.js tests/plugin-discovery.test.js tests/manual-discovery.test.js
```

Result: **33 passed, 0 failed**. The suite included real Windows helper processes and real guarded children under Bun.

The Linux test fixtures use the current runtime executable as the controllable `ffmpeg.exe` hardlink. Under Bun, tiny strict/optimized wrappers can lose their stack frame, so test fixture callers are deliberately non-strict named functions with an eval guard that prevents inlining. Actual managed installed plugins call from substantial handlers and were observed live.

### 7.3 Packaged archive verification

The v2.0 release archive was extracted to a clean directory, every file hash was compared with the source folder, and the extracted suite passed under both Node 24 and Bun 1.5.

The Linux fix was also verified live through the real HFS and Musicplayer request path, not only through the packaged tests.

## 8. Release Artifacts

| Artifact | Notes |
| --- | --- |
| [FFmpeg-Governor v2.0](README.md) | Current source documentation and live Linux measurements |
| `deliverables/FFmpeg-Governor-2.0.zip` | Governor release archive |
| `deliverables/Musicplayer-Enhancements-Lazy-Detach-2.16-1.11.zip` | Patched Exciter and Surround plugin files plus verification notes |
| `FFmpeg-Governor/lib/linux-cpu-throttle.js` | Whole-thread-group Linux CPU accounting fix |
| `FFmpeg-Governor/tests/linux-cpu-throttle.test.js` | Regression test against leader-only schedstat undercount |
| `ffmpeg-governor-work/enhancement-lazy-attach/README.md` | Enhancement patch details and browser evidence |

FFmpeg Governor v2.0 archive SHA-256:

```text
82945c2f0eedf407395c406c277ca6990e8d60cd7c492da043dd0cb77bffe7cc
```

Musicplayer enhancements patch archive SHA-256:

```text
a5a8d95dd342f5c2e31e6151f336d17b835a8cfe1a84598137466d4ace03c4a2
```

## 9. Operational Recommendations

1. Keep FFmpeg Governor `Debug logging` OFF during normal operation. Turn it on only while diagnosing a specific plugin or CPU Guard issue.
2. On the Atom Linux host, use Governor scope `Background artwork and thumbnails only` for live Musicplayer playback, or raise an All-jobs ceiling to the validated 35-40% range. Keep `maxConcurrent: 1`.
3. Keep Musicplayer-EQ at its current 3.91 version unless a separate change is explicitly requested.
4. Hard-refresh the browser page after enabling or updating frontend plugins. Existing tabs can retain the old JavaScript and old AudioWorklets even after the HFS plugin is disabled.
5. On the low-power `.129` client, leave Exciter and Surround OFF. With the lazy-detach patch, their OFF state and disabled-plugin state no longer leave an AudioWorklet attached. Explicitly ON still runs their real DSP and may exceed the client's budget.
6. If crackle returns, read the actual plugin audio status before blaming the limiter or WAV:
   - `HFS_EXCITER.getAudioStatus()`
   - `HFS_3DSURROUND.getAudioStatus()`
   - EQ/hub processor order.
   A disabled effect should report `ready:false`, `engine:"none"`, and must not appear in `processorOrder`.
7. Use wired Ethernet for `.129` if real-time streaming reliability becomes critical. A 5 V power supply should have adequate current margin and low ripple, especially if a DAC or USB audio device shares that rail.
8. Do not broadcast HFS beta4 to older Windows hosts until the upstream `ClosePseudoConsole` minimum-OS requirement is addressed. Keep the previous HFS executable and archive for recovery.

## 10. Rollback Information

### FFmpeg Governor

- Linux original v1.9 Governor files are under `/mnt/extcard/hfs-data/backups/ffmpeg-governor-v1.9-linux-pre-thread-fix/`.
- Previous release archives remain under `deliverables/`: v1.9 is the last version before the Linux CPU accounting fix, and v1.8 is the last version before the Bun compatibility patch.
- Both HFS hosts are currently on v2.0.

### Musicplayer enhancements

- Restore the original `plugin.js` and `public/main.js` from the backup paths listed in Section 4.3, then reload or restart the HFS plugin and hard-refresh the browser.
- The original versions were Exciter 2.15 and Surround 1.09.
- EQ was never modified and requires no rollback.

## 11. Final Conclusion

The Governor release is **v2.0**. Its Linux CPU Guard now enforces the configured whole-group budget for multi-threaded FFmpeg, and its Windows/Bun compatibility issue is fixed. The independent DSD/WAV conversion test proved Linux and Windows produce bit-identical WAV data for the full track.

The remaining slight crackle was caused by **Musicplayer-Exciter** and **Musicplayer-3DSurround** frontends remaining attached while bypassed on the low-power `.129` playback environment. Their patched versions, **2.16** and **1.11**, now lazily attach only after explicit ON and completely remove the processor after OFF. Both servers have the patch. The operator's final test after the fix reported that everything is normal.
