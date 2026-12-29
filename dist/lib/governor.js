'use strict'

// FFmpeg Governor's backend has no HFS-specific dependencies. It intercepts
// ChildProcess.prototype.spawn so plugins that captured `spawn` before this
// plugin loaded are governed too. Launches attributed to a built-in target or
// an auto-discovered HFS plugin are replaced; every other ChildProcess goes
// through the original Node path.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { PassThrough } = require('stream')
const { createLinuxCpuThrottleGroup, linuxCpuCount } = require('./linux-cpu-throttle')

const DEFAULT_MAX_CONCURRENT = 2
const MAX_CONCURRENT_LIMIT = 64
const MIN_PRIORITY = 1
const MAX_PRIORITY = 100
const RECENT_LIMIT = 8
const WRAPPER_MARKER = Symbol.for('hfs.ffmpeg-governor.prototype-spawn')
const CPU_GUARD_MODES = Object.freeze(['off', 'background', 'all'])
const CPU_GUARD_BACKGROUND_PLUGINS = new Set(['MVfiles-covers', 'Notes'])
const DEFAULT_CPU_GUARD_MODE = 'all'
const DEFAULT_CPU_LIMIT_PERCENT = 50
const MIN_CPU_LIMIT_PERCENT = 10
const MAX_CPU_LIMIT_PERCENT = 95
const CPU_GUARD_EXECUTABLE = path.resolve(__dirname, '..', 'bin', 'FFmpegGovernor.CpuGuard.exe')

// Higher numbers are served first. MVfiles-covers is the explicit top
// priority; interactive playback follows it, ahead of background notes work.
const TARGETS = Object.freeze([
    Object.freeze({ id: 'MVfiles-covers', defaultPriority: 100 }),
    Object.freeze({ id: 'Musicplayer', defaultPriority: 95 }),
    Object.freeze({ id: 'Videos-player', defaultPriority: 90 }),
    Object.freeze({ id: 'videojs-player', defaultPriority: 80 }),
    Object.freeze({ id: 'unsupported-videos', defaultPriority: 70 }),
    Object.freeze({ id: 'MusicBroadcast', defaultPriority: 60 }),
    Object.freeze({ id: 'Notes', defaultPriority: 20 }),
])

const BUILTIN_IDS = new Set(TARGETS.map(target => target.id))

function priorityConfigKey(pluginId) {
    if (BUILTIN_IDS.has(pluginId))
        return 'priority_' + pluginId.replace(/[^a-zA-Z0-9]/g, '_')
    // Keep automatically discovered ids collision-free even if two plugin
    // folder names differ only by punctuation.
    return 'priority_auto_' + Buffer.from(pluginId, 'utf8').toString('base64url')
}

function pathPrefixes(value) {
    const resolved = path.resolve(value)
    let real = resolved
    try {
        real = fs.realpathSync.native(resolved)
    }
    catch {}
    // V8 stack traces may use either the path HFS loaded or its long-name /
    // symlink-resolved form. On Windows both comparisons are case-insensitive.
    const variants = new Set([resolved, real].map(item => {
        item = process.platform === 'win32' ? item.toLowerCase() : item
        return item.endsWith(path.sep) ? item : item + path.sep
    }))
    return Array.from(variants)
}

function executableName(file) {
    return path.basename(String(file || '')).toLowerCase()
}

function isFfmpegExecutable(file) {
    const name = executableName(file)
    return name === 'ffmpeg' || name === 'ffmpeg.exe'
}

// videojs-player uses `nice -n 10 <ffmpeg> ...` on non-Windows systems.
// The job is still one FFmpeg invocation and is queued before `nice` starts.
function isNiceExecutable(file) {
    const name = executableName(file)
    return name === 'nice' || name === 'nice.exe'
}

function findFfmpegInNiceArgs(args) {
    if (!Array.isArray(args))
        return undefined
    // options.args contains argv0 at [0].
    let index = 1
    while (index < args.length) {
        const value = String(args[index])
        if (value === '--') {
            index++
            break
        }
        if (value === '-n' || value === '--adjustment') {
            index += 2
            continue
        }
        if (value.startsWith('--adjustment=') || /^-\d+$/.test(value))
            index++
        else if (value === '-k' || value === '--context') {
            index += 2
            continue
        }
        else
            break
    }
    return args[index]
}

function ffmpegCandidate(options) {
    if (!options || typeof options !== 'object')
        return undefined
    if (isFfmpegExecutable(options.file))
        return String(options.file)
    if (isNiceExecutable(options.file)) {
        const inner = findFfmpegInNiceArgs(options.args)
        if (inner && isFfmpegExecutable(inner))
            return String(inner)
    }
    return undefined
}

// Returns which of stdin/stdout/stderr should be represented by PassThrough
// streams, or null for stdio shapes this proxy does not need to support.
function getPipeFlags(stdio) {
    if (stdio == null || stdio === 'pipe' || stdio === 'overlapped')
        return [true, true, true]
    if (stdio === 'ignore' || stdio === 'inherit')
        return [false, false, false]
    if (!Array.isArray(stdio))
        return null
    // Extra descriptors and IPC channels are intentionally left untouched.
    for (let i = 3; i < stdio.length; i++) {
        if (stdio[i] != null && stdio[i] !== 'ignore')
            return null
    }
    const flags = []
    for (let i = 0; i < 3; i++) {
        const entry = stdio[i]
        if (entry == null || entry === 'pipe' || entry === 'overlapped')
            flags.push(true)
        else if (entry === 'ignore' || entry === 'inherit' || Number.isInteger(entry))
            flags.push(false)
        else
            return null
    }
    return flags
}

function integerInRange(value, fallback, min, max) {
    const number = Number(value)
    if (!Number.isFinite(number))
        return fallback
    return Math.min(max, Math.max(min, Math.trunc(number)))
}

function normalizeCpuGuardMode(value) {
    return CPU_GUARD_MODES.includes(value) ? value : DEFAULT_CPU_GUARD_MODE
}

function nextLocalMidnight(timestamp = Date.now()) {
    const date = new Date(timestamp)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0).getTime()
}

function signalName(sig) {
    if (sig === undefined)
        return 'SIGTERM'
    if (typeof sig === 'number') {
        if (sig === 0)
            return 0
        for (const [name, value] of Object.entries(os.constants.signals)) {
            if (value === sig)
                return name
        }
        return sig
    }
    sig = String(sig)
    if (sig === '0')
        return 0
    if (!Object.prototype.hasOwnProperty.call(os.constants.signals, sig)) {
        const error = new TypeError('Unknown signal: ' + sig)
        error.code = 'ERR_UNKNOWN_SIGNAL'
        throw error
    }
    return sig
}

function compareQueue(a, b) {
    return b.priority - a.priority || a.seq - b.seq
}

function createGovernor({
    pluginsRoot,
    api,
    log = () => {},
    version = '1.0',
    cpuGuardExecutable = CPU_GUARD_EXECUTABLE,
    runtimeDir = os.tmpdir(),
}) {
    if (!pluginsRoot)
        throw new Error('FFmpeg Governor: pluginsRoot is required')
    if (!api || typeof api.ctxAdminAccess !== 'function')
        throw new Error('FFmpeg Governor: HFS API 14 or newer is required')

    const childProcess = require('child_process')
    const ChildProcess = childProcess.ChildProcess
    const prototype = ChildProcess && ChildProcess.prototype
    const originalSpawn = prototype && prototype.spawn
    if (typeof originalSpawn !== 'function')
        throw new Error('FFmpeg Governor: this Node.js runtime does not expose ChildProcess.prototype.spawn')
    if (prototype[WRAPPER_MARKER])
        throw new Error('FFmpeg Governor is already active in this HFS process')

    const cpuGuardBackend = process.platform === 'win32' ? 'windows-job-object'
        : process.platform === 'linux' ? 'linux-token-bucket' : null
    let cpuGuardAvailable = !!cpuGuardBackend
    if (cpuGuardAvailable) {
        try {
            fs.mkdirSync(runtimeDir, { recursive: true })
        }
        catch {
            cpuGuardAvailable = false
        }
    }
    if (cpuGuardAvailable && process.platform === 'win32' && !fs.existsSync(cpuGuardExecutable))
        cpuGuardAvailable = false
    if (cpuGuardAvailable && process.platform === 'win32') {
        // Ask the helper to create a real guard job for itself. This catches
        // an unsupported Windows build or a blocked/missing executable before
        // the dashboard ever reports CPU Guard as available.
        const probe = childProcess.spawnSync(cpuGuardExecutable, ['--self-test'], {
            windowsHide: true,
            encoding: 'utf8',
            timeout: 5000,
        })
        if (probe.error || probe.status !== 0)
            cpuGuardAvailable = false
    }
    let linuxCpus = 0
    if (cpuGuardAvailable && process.platform === 'linux') {
        try {
            linuxCpus = linuxCpuCount()
            cpuGuardAvailable = linuxCpus > 0 && fs.existsSync('/proc/self/stat')
        }
        catch {
            cpuGuardAvailable = false
        }
    }

    const ownPluginId = path.basename(path.resolve(__dirname, '..'))
    const managed = new Map()
    const watches = []
    for (const target of TARGETS) {
        managed.set(target.id, { id: target.id, defaultPriority: target.defaultPriority, builtin: true })
        watches.push({
            id: target.id,
            prefixes: pathPrefixes(path.join(pluginsRoot, target.id)),
        })
    }

    let config = {
        maxConcurrent: DEFAULT_MAX_CONCURRENT,
        priorities: Object.fromEntries(TARGETS.map(target => [target.id, target.defaultPriority])),
        cpuGuardMode: DEFAULT_CPU_GUARD_MODE,
        cpuGuardPercent: DEFAULT_CPU_LIMIT_PERCENT,
    }
    const active = new Set()
    let waiting = []
    let nextJobId = 1
    let nextSeq = 1
    let pumping = false
    let unloaded = false
    let draining = false
    let linuxThrottleGroup = null
    let linuxThrottleErrorLogged = false
    let configApplied = false
    const cpuGuardJobName = 'Local\\FFmpegGovernor-' + process.pid
    const recent = []
    const stats = { started: 0, finished: 0, succeeded: 0, failed: 0, cancelled: 0 }
    let lastStatsResetAt = Date.now()
    let nextStatsResetAt = nextLocalMidnight(lastStatsResetAt)
    let statsResetTimer = null

    function ownerFromStack() {
        const previousLimit = Error.stackTraceLimit
        let stack = ''
        try {
            Error.stackTraceLimit = Math.max(Number(previousLimit) || 10, 40)
            stack = String(new Error().stack || '')
        }
        catch {
            return undefined
        }
        finally {
            Error.stackTraceLimit = previousLimit
        }
        if (process.platform === 'win32')
            stack = stack.replace(/\//g, '\\').toLowerCase()
        let best
        let bestIndex = Infinity
        for (const watch of watches) {
            for (const prefix of watch.prefixes) {
                const index = stack.indexOf(prefix)
                if (index !== -1 && index < bestIndex) {
                    best = watch
                    bestIndex = index
                }
            }
        }
        return best && managed.get(best.id)
    }

    function addDiscoveredTargets(pluginIds, savedValues = {}) {
        if (unloaded || !Array.isArray(pluginIds))
            return []
        const additions = []
        const candidates = Array.from(new Set(pluginIds))
            .filter(id => typeof id === 'string' && id && id !== ownPluginId &&
                id !== '.' && id !== '..' && !/[\\/]/.test(id) && !managed.has(id))
            .sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }))
        for (const id of candidates) {
            const directory = path.join(pluginsRoot, id)
            try {
                if (!fs.statSync(directory).isDirectory())
                    continue
            }
            catch {
                continue
            }
            const key = priorityConfigKey(id)
            let priority
            if (savedValues && Object.prototype.hasOwnProperty.call(savedValues, key)) {
                const saved = Number(savedValues[key])
                if (Number.isInteger(saved) && saved >= MIN_PRIORITY && saved <= MAX_PRIORITY)
                    priority = saved
            }
            if (priority === undefined) {
                const lowest = Math.min(...Object.values(config.priorities))
                priority = Math.max(MIN_PRIORITY, lowest - 1)
            }
            managed.set(id, { id, defaultPriority: priority, builtin: false })
            watches.push({ id, prefixes: pathPrefixes(directory) })
            config.priorities[id] = priority
            additions.push({ id, priority, configKey: key })
        }
        return additions
    }

    function hasTarget(id) {
        return managed.has(id)
    }

    function queueState() {
        return waiting.slice().sort(compareQueue)
    }

    function shouldCpuGuard(pluginId) {
        if (draining || !cpuGuardAvailable || config.cpuGuardMode === 'off')
            return false
        if (config.cpuGuardMode === 'all')
            return true
        return CPU_GUARD_BACKGROUND_PLUGINS.has(pluginId)
    }

    function guardedLaunchOptions(job, options) {
        const percent = config.cpuGuardPercent
        const pidFile = path.join(runtimeDir, 'ffmpeg-governor-' + process.pid + '-' + job.seq + '.pid')
        try {
            fs.unlinkSync(pidFile)
        }
        catch {}
        const originalArgs = Array.isArray(options.args) ? options.args : []
        job.cpuGuarded = true
        job.cpuLimitPercent = percent
        job.pidFile = pidFile
        const guardedOptions = {
            ...options,
            file: cpuGuardExecutable,
            args: [
                cpuGuardExecutable,
                '--cpu',
                String(percent),
                '--job-name',
                cpuGuardJobName,
                '--pid-file',
                pidFile,
                '--',
                options.file,
                ...originalArgs.slice(1),
            ],
            // CpuGuard.exe is a console-subsystem helper; hiding it also hides
            // the console it would create for its child.
            windowsHide: true,
        }
        return guardedOptions
    }

    function refreshFfmpegPid(job) {
        if (!job.cpuGuarded || job.ffmpegPid || !job.pidFile)
            return
        try {
            const value = fs.readFileSync(job.pidFile, 'utf8').trim()
            if (!/^\d{1,10}$/.test(value))
                return
            const pid = Number(value)
            if (Number.isSafeInteger(pid) && pid > 0)
                job.ffmpegPid = pid
        }
        catch {}
    }

    function stopThrottle(job) {
        if (!job.throttle)
            return
        const throttle = job.throttle
        job.throttle = null
        try {
            throttle.stop()
        }
        catch (error) {
            log('Unable to stop the Linux CPU Guard for PID ' + job.ffmpegPid + ':', error)
        }
    }

    function startLinuxThrottle(job) {
        const percent = config.cpuGuardPercent
        job.cpuGuarded = true
        job.cpuLimitPercent = percent
        job.ffmpegPid = job.actual.pid
        try {
            if (!linuxThrottleGroup) {
                linuxThrottleGroup = createLinuxCpuThrottleGroup({
                    percent,
                    cpuCount: linuxCpus,
                    onError: (error, pid) => {
                        if (!linuxThrottleErrorLogged) {
                            linuxThrottleErrorLogged = true
                            log('Linux CPU Guard cannot signal the shared group (PID ' + pid + '):', error)
                        }
                    },
                })
            }
            job.throttle = linuxThrottleGroup.add(job.actual.pid)
        }
        catch (error) {
            job.cpuGuarded = false
            job.cpuLimitPercent = null
            log('Unable to start the Linux CPU Guard for PID ' + job.actual.pid + ':', error)
        }
    }

    function cleanupPidFile(job) {
        if (!job.pidFile)
            return
        try {
            fs.unlinkSync(job.pidFile)
        }
        catch {}
        job.pidFile = null
    }

    function recentEntry(job, outcome) {
        const finishedAt = Date.now()
        return {
            id: job.publicId,
            pluginId: job.pluginId,
            priority: job.priority,
            outcome,
            finishedAt: new Date(finishedAt).toISOString(),
            durationMs: job.startedAt ? Math.max(0, finishedAt - job.startedAt) : 0,
            exitCode: job.exitCode ?? null,
            signal: job.signal || null,
            cpuGuarded: !!job.cpuGuarded,
            cpuLimitPercent: job.cpuGuarded ? job.cpuLimitPercent : null,
        }
    }

    function remember(job, outcome) {
        if (job.recorded)
            return
        job.recorded = true
        recent.unshift(recentEntry(job, outcome))
        if (recent.length > RECENT_LIMIT)
            recent.length = RECENT_LIMIT
    }

    function armStatisticsReset(delay) {
        if (statsResetTimer)
            clearTimeout(statsResetTimer)
        statsResetTimer = setTimeout(onStatisticsTimer, Math.max(1, delay))
        if (typeof statsResetTimer.unref === 'function')
            statsResetTimer.unref()
    }

    function resetStatistics(now = Date.now()) {
        for (const key of Object.keys(stats))
            stats[key] = 0
        recent.length = 0
        lastStatsResetAt = now
        nextStatsResetAt = nextLocalMidnight(now)
        if (!unloaded)
            armStatisticsReset(nextStatsResetAt - now)
    }

    function onStatisticsTimer() {
        statsResetTimer = null
        if (unloaded)
            return
        const now = Date.now()
        if (now < nextStatsResetAt) {
            armStatisticsReset(nextStatsResetAt - now)
            return
        }
        resetStatistics(now)
    }

    function recordCancelledWhileWaiting(job) {
        stats.finished++
        stats.cancelled++
        job.state = 'done'
        job.finishedAt = Date.now()
        remember(job, 'cancelled')
    }

    function releaseActive(job) {
        if (job.released)
            return
        job.released = true
        stopThrottle(job)
        active.delete(job)
        job.state = 'done'
        job.finishedAt = Date.now()
        cleanupPidFile(job)
        stats.finished++
        const outcome = job.killRequested ? 'cancelled'
            : !job.spawnFailed && job.exitCode === 0 && !job.signal ? 'succeeded'
                : 'failed'
        if (outcome === 'succeeded')
            stats.succeeded++
        else if (outcome === 'cancelled')
            stats.cancelled++
        else
            stats.failed++
        remember(job, outcome)
        pump()
    }

    function removeWaiting(job) {
        const index = waiting.indexOf(job)
        if (index !== -1)
            waiting.splice(index, 1)
    }

    function destroyFacadeStreams(facade) {
        for (const key of ['stdin', 'stdout', 'stderr']) {
            const stream = facade[key]
            if (stream && !stream.destroyed)
                stream.destroy()
        }
    }

    function cancelWaiting(job, sig, facade) {
        if (job.state !== 'waiting')
            return false
        removeWaiting(job)
        facade.killed = true
        facade.exitCode = null
        facade.signalCode = sig
        job.signal = sig
        job.exitCode = null
        recordCancelledWhileWaiting(job)
        process.nextTick(() => {
            try {
                facade.emit('exit', null, sig)
            }
            finally {
                destroyFacadeStreams(facade)
                process.nextTick(() => facade.emit('close', null, sig))
            }
        })
        return true
    }

    function killFacade(job, sig) {
        const facade = job.facade
        const signal = signalName(sig)
        if (signal === 0)
            return true
        if (job.state === 'waiting')
            return cancelWaiting(job, signal, facade)
        if (job.state === 'active' && job.actual) {
            // Linux CPU Guard may currently have FFmpeg in SIGSTOP. Resume it
            // before delivering the caller's termination signal.
            stopThrottle(job)
            const result = job.actual.kill(signal)
            if (result) {
                facade.killed = true
                job.killRequested = true
            }
            return result
        }
        return false
    }

    function forwardReadable(source, destination) {
        if (!source || !destination)
            return
        let waitingForDrain = false
        source.on('data', chunk => {
            if (destination.destroyed || destination.writableEnded)
                return
            let canContinue = true
            try {
                canContinue = destination.write(chunk)
            }
            catch {}
            if (!canContinue) {
                waitingForDrain = true
                source.pause()
            }
        })
        destination.on('drain', () => {
            if (waitingForDrain && !source.destroyed) {
                waitingForDrain = false
                source.resume()
            }
        })
        source.on('end', () => {
            if (!destination.destroyed && !destination.writableEnded)
                destination.end()
        })
        source.on('error', error => {
            if (!destination.destroyed)
                destination.destroy(error)
        })
        // If a caller destroys its facade stream (for example after killing a
        // timed-out execFile), keep draining the real pipe so FFmpeg cannot
        // block forever on a full OS pipe.
        destination.on('close', () => {
            if (!source.destroyed)
                source.resume()
        })
    }

    function bridgeStreams(job) {
        const { actual, facade } = job
        if (facade.stdin && actual.stdin) {
            facade.stdin.pipe(actual.stdin)
            // A queued stdin may already have ended or been destroyed.
            if (facade.stdin.destroyed && !actual.stdin.destroyed)
                actual.stdin.destroy()
        }
        forwardReadable(actual.stdout, facade.stdout)
        forwardReadable(actual.stderr, facade.stderr)
    }

    function unbridgeStdin(job) {
        const { actual, facade } = job
        try {
            if (facade.stdin && actual && actual.stdin)
                facade.stdin.unpipe(actual.stdin)
        }
        catch {}
    }

    function endFacadeOutputs(facade) {
        for (const key of ['stdout', 'stderr']) {
            const stream = facade[key]
            if (stream && !stream.destroyed && !stream.writableEnded) {
                try {
                    stream.end()
                }
                catch {}
            }
        }
    }

    function activate(job) {
        if (job.state !== 'waiting' || unloaded)
            return false
        removeWaiting(job)
        job.state = 'active'
        job.startedAt = Date.now()
        active.add(job)

        const { facade } = job
        let launchOptions = job.options
        const guardJob = shouldCpuGuard(job.pluginId)
        if (guardJob && process.platform === 'win32')
            launchOptions = guardedLaunchOptions(job, job.options)
        const actual = new ChildProcess()
        job.actual = actual

        let exitSeen = false

        actual.on('spawn', () => {
            stats.started++
            facade.pid = actual.pid
            facade.emit('spawn')
        })
        actual.on('error', error => {
            facade.exitCode = actual.exitCode
            facade.signalCode = actual.signalCode
            facade.emit('error', error)
        })
        actual.on('exit', (code, signal) => {
            exitSeen = true
            job.exitCode = code
            job.signal = signal
            job.spawnFailed = false
            facade.exitCode = actual.exitCode
            facade.signalCode = actual.signalCode
            releaseActive(job)
            facade.emit('exit', code, signal)
        })
        actual.on('close', (code, signal) => {
            unbridgeStdin(job)
            endFacadeOutputs(facade)
            if (!exitSeen) {
                job.exitCode = actual.exitCode
                job.signal = actual.signalCode
                job.spawnFailed = actual.pid === undefined || actual.exitCode < 0
                facade.exitCode = actual.exitCode
                facade.signalCode = actual.signalCode
                releaseActive(job)
            }
            process.nextTick(() => facade.emit('close', code, signal))
        })

        let spawnError
        try {
            originalSpawn.call(actual, launchOptions)
        }
        catch (error) {
            spawnError = error
        }
        if (spawnError) {
            job.spawnFailed = true
            job.exitCode = null
            job.signal = null
            releaseActive(job)
            // A synchronous throw from the original spawn is rethrown to the
            // caller when this activation happened inside the spawn call.
            // When a queued job is activated later there is no caller left to
            // catch it, so report it through the ChildProcess error event.
            if (job.inRequest)
                throw spawnError
            process.nextTick(() => {
                facade.emit('error', spawnError)
                process.nextTick(() => facade.emit('close', null, null))
            })
            return false
        }

        facade.pid = actual.pid
        bridgeStreams(job)
        if (guardJob && process.platform === 'linux')
            startLinuxThrottle(job)
        if (job.refWanted === false && typeof actual.unref === 'function')
            actual.unref()
        return true
    }

    function pump() {
        if (pumping || unloaded)
            return
        pumping = true
        try {
            while (!unloaded && waiting.length && active.size < config.maxConcurrent) {
                const job = queueState()[0]
                if (!job)
                    break
                let started = false
                try {
                    started = activate(job)
                }
                catch (error) {
                    // The immediate caller receives the exception. A queued
                    // activation has already emitted its error asynchronously.
                    if (job.inRequest)
                        throw error
                    log('Unable to start a queued FFmpeg process:', error)
                }
                if (!started && job.state === 'waiting')
                    break // Defensive: never spin on an unfinishable job.
            }
        }
        finally {
            pumping = false
        }
    }

    function createFacade(facade, options, pipeFlags) {
        // Node 24 exposes these as writable own fields; Bun 1.5 / Node 26
        // compatibility exposes connected and stdio entries as getter-only
        // properties on the prototype. Define our facade state as own
        // writable data properties so both runtimes behave identically.
        const define = (key, value) => {
            Object.defineProperty(facade, key, {
                value,
                writable: true,
                configurable: true,
                enumerable: true,
            })
        }
        define('spawnfile', options.file)
        define('spawnargs', options.args)
        define('pid', undefined)
        define('exitCode', null)
        define('signalCode', null)
        define('killed', false)
        define('connected', false)
        const stdin = pipeFlags[0] ? new PassThrough() : null
        const stdout = pipeFlags[1] ? new PassThrough() : null
        const stderr = pipeFlags[2] ? new PassThrough() : null
        define('stdin', stdin)
        define('stdout', stdout)
        define('stderr', stderr)
        define('stdio', [stdin, stdout, stderr])
    }

    function governedSpawn(options) {
        const facade = this
        const candidate = ffmpegCandidate(options)
        if (!candidate)
            return originalSpawn.call(facade, options)
        const owner = ownerFromStack()
        if (!owner)
            return originalSpawn.call(facade, options)
        const pipeFlags = getPipeFlags(options.stdio)
        if (!pipeFlags)
            return originalSpawn.call(facade, options)

        createFacade(facade, options, pipeFlags)
        const seq = nextSeq++
        const job = {
            id: nextJobId++,
            publicId: 'FF-' + String(nextJobId - 1).padStart(4, '0'),
            seq,
            pluginId: owner.id,
            priority: config.priorities[owner.id],
            enqueuedAt: Date.now(),
            startedAt: 0,
            finishedAt: 0,
            state: 'waiting',
            options,
            facade,
            actual: null,
            inRequest: true,
            released: false,
            recorded: false,
            spawnFailed: false,
            killRequested: false,
            refWanted: undefined,
            exitCode: null,
            signal: null,
            cpuGuarded: false,
            cpuLimitPercent: null,
            ffmpegPid: null,
            pidFile: null,
            throttle: null,
        }
        facade.kill = sig => killFacade(job, sig)
        facade.ref = () => {
            job.refWanted = true
            if (job.actual && typeof job.actual.ref === 'function')
                job.actual.ref()
            return facade
        }
        facade.unref = () => {
            job.refWanted = false
            if (job.actual && typeof job.actual.unref === 'function')
                job.actual.unref()
            return facade
        }

        waiting.push(job)
        try {
            pump()
        }
        finally {
            job.inRequest = false
        }
        return undefined
    }

    function configure(values) {
        if (unloaded || !values || typeof values !== 'object')
            return
        const previousPercent = config.cpuGuardPercent
        config = {
            maxConcurrent: integerInRange(values.maxConcurrent, DEFAULT_MAX_CONCURRENT, 1, MAX_CONCURRENT_LIMIT),
            priorities: Object.fromEntries(Array.from(managed.values()).map(target => [
                target.id,
                integerInRange(values[priorityConfigKey(target.id)], target.defaultPriority, MIN_PRIORITY, MAX_PRIORITY),
            ])),
            cpuGuardMode: normalizeCpuGuardMode(values.cpuGuardMode),
            cpuGuardPercent: integerInRange(
                values.cpuGuardPercent, DEFAULT_CPU_LIMIT_PERCENT, MIN_CPU_LIMIT_PERCENT, MAX_CPU_LIMIT_PERCENT),
        }
        if (linuxThrottleGroup && config.cpuGuardPercent !== previousPercent)
            linuxThrottleGroup.setPercent(config.cpuGuardPercent)
        if (config.cpuGuardPercent !== previousPercent) {
            for (const job of active) {
                if (job.cpuGuarded)
                    job.cpuLimitPercent = config.cpuGuardPercent
            }
        }
        if (cpuGuardAvailable && process.platform === 'win32' &&
            (!configApplied || config.cpuGuardPercent !== previousPercent)) {
            const update = childProcess.spawnSync(cpuGuardExecutable, [
                '--set-limit', cpuGuardJobName, String(config.cpuGuardPercent),
            ], { windowsHide: true, encoding: 'utf8', timeout: 5000 })
            if (update.error || update.status !== 0)
                log('Unable to update the shared Windows CPU Guard job:', update.error || update.stderr || update.status)
        }
        configApplied = true
        for (const job of waiting)
            job.priority = config.priorities[job.pluginId]
        waiting.sort(compareQueue)
        pump()
    }

    function publicJob(job, now) {
        refreshFfmpegPid(job)
        const hostPid = job.actual ? job.actual.pid ?? null : null
        return {
            id: job.publicId,
            pluginId: job.pluginId,
            priority: config.priorities[job.pluginId],
            pid: job.cpuGuarded ? job.ffmpegPid ?? hostPid : hostPid,
            hostPid: job.cpuGuarded ? hostPid : null,
            cpuGuarded: !!job.cpuGuarded,
            cpuLimitPercent: job.cpuGuarded ? job.cpuLimitPercent : null,
            startedAt: new Date(job.startedAt).toISOString(),
            runtimeMs: Math.max(0, now - job.startedAt),
        }
    }

    function snapshot() {
        const now = Date.now()
        const running = Array.from(active)
            .sort((a, b) => a.startedAt - b.startedAt || a.seq - b.seq)
            .map(job => publicJob(job, now))
        const queue = queueState().map((job, index) => ({
            order: index + 1,
            id: job.publicId,
            pluginId: job.pluginId,
            priority: job.priority,
            enqueuedAt: new Date(job.enqueuedAt).toISOString(),
            waitedMs: Math.max(0, now - job.enqueuedAt),
        }))
        const runningCounts = new Map()
        const waitingCounts = new Map()
        for (const job of active)
            runningCounts.set(job.pluginId, (runningCounts.get(job.pluginId) || 0) + 1)
        for (const job of waiting)
            waitingCounts.set(job.pluginId, (waitingCounts.get(job.pluginId) || 0) + 1)
        return {
            version,
            generatedAt: new Date(now).toISOString(),
            statistics: {
                lastResetAt: new Date(lastStatsResetAt).toISOString(),
                nextResetAt: new Date(nextStatsResetAt).toISOString(),
                resetHour: 0,
                resetTimeZone: 'local',
            },
            settings: {
                maxConcurrent: config.maxConcurrent,
                priorities: { ...config.priorities },
                cpuGuardMode: config.cpuGuardMode,
                cpuGuardPercent: config.cpuGuardPercent,
            },
            counts: {
                running: active.size,
                waiting: waiting.length,
                available: Math.max(0, config.maxConcurrent - active.size),
            },
            stats: { ...stats },
            cpuGuard: {
                available: cpuGuardAvailable,
                backend: cpuGuardAvailable ? cpuGuardBackend : null,
                effectiveMode: cpuGuardAvailable ? config.cpuGuardMode : 'off',
                requestedMode: config.cpuGuardMode,
                percent: config.cpuGuardPercent,
                guardedRunning: Array.from(active).filter(job => job.cpuGuarded).length,
                backgroundPlugins: Array.from(CPU_GUARD_BACKGROUND_PLUGINS),
            },
            running,
            queue,
            recent: recent.map(entry => ({ ...entry })),
            targets: Array.from(managed.values()).map(target => ({
                id: target.id,
                priority: config.priorities[target.id],
                running: runningCounts.get(target.id) || 0,
                waiting: waitingCounts.get(target.id) || 0,
                builtin: !!target.builtin,
            })),
        }
    }

    function resumeThrottlesOnExit() {
        // process 'exit' listeners must be synchronous. SIGCONT is harmless
        // for non-Linux jobs, which do not own a throttle object.
        for (const job of active) {
            const throttle = job.throttle
            job.throttle = null
            if (!throttle)
                continue
            try { throttle.stop() } catch {}
        }
    }

    function unload() {
        if (unloaded)
            return
        if (statsResetTimer) {
            clearTimeout(statsResetTimer)
            statsResetTimer = null
        }
        draining = true
        process.removeListener('exit', resumeThrottlesOnExit)
        for (const job of active)
            stopThrottle(job)
        if (linuxThrottleGroup) {
            linuxThrottleGroup.stop()
            linuxThrottleGroup = null
        }
        if (prototype.spawn === governedSpawn)
            prototype.spawn = originalSpawn
        if (prototype[WRAPPER_MARKER] === governedSpawn)
            delete prototype[WRAPPER_MARKER]

        // Disabling or hot-reloading the plugin must not strand requests that
        // were already waiting. Start them in priority order without the old
        // cap; jobs intercepted later are no longer governed.
        const pending = queueState()
        waiting = []
        pumping = true
        try {
            for (const job of pending) {
                job.inRequest = false
                try {
                    activate(job)
                }
                catch (error) {
                    log('Unable to release a queued FFmpeg process during unload:', error)
                }
            }
        }
        finally {
            pumping = false
            unloaded = true
        }
    }

    // Install only after every closure is ready.
    prototype.spawn = governedSpawn
    Object.defineProperty(prototype, WRAPPER_MARKER, {
        value: governedSpawn,
        configurable: true,
        enumerable: false,
        writable: true,
    })
    process.once('exit', resumeThrottlesOnExit)
    armStatisticsReset(nextStatsResetAt - Date.now())

    return { configure, snapshot, unload, addDiscoveredTargets, hasTarget, resetStatistics }
}

module.exports = {
    TARGETS,
    DEFAULT_MAX_CONCURRENT,
    MAX_CONCURRENT_LIMIT,
    MIN_PRIORITY,
    MAX_PRIORITY,
    CPU_GUARD_MODES,
    CPU_GUARD_BACKGROUND_PLUGINS,
    DEFAULT_CPU_GUARD_MODE,
    DEFAULT_CPU_LIMIT_PERCENT,
    MIN_CPU_LIMIT_PERCENT,
    MAX_CPU_LIMIT_PERCENT,
    CPU_GUARD_EXECUTABLE,
    priorityConfigKey,
    isFfmpegExecutable,
    getPipeFlags,
    nextLocalMidnight,
    createGovernor,
}
