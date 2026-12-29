'use strict'

// Linux CPU Guard for the whole set of guarded FFmpeg processes.
//
// Linux has no per-HFS-process CPU-rate Job Object equivalent that works for
// an unprivileged process on every distribution. This controller therefore
// uses one shared token bucket for every guarded PID: it reads their combined
// CPU time from /proc and, only when the group outruns its total allowance,
// sends SIGSTOP/SIGCONT to the member PIDs. Work that fits in the total
// allowance (for example one busy core on a 4-CPU host with a 50% total cap)
// is never paused.

const fs = require('fs')
const os = require('os')

const PROC_TICKS_PER_SECOND = 100

function parseSchedstat(text) {
    const fields = String(text || '').trim().split(/\s+/)
    if (!fields[0])
        return null
    const nanoseconds = Number(fields[0])
    return Number.isFinite(nanoseconds) && nanoseconds >= 0 ? nanoseconds / 1e9 : null
}

function parseStat(text) {
    text = String(text || '')
    const closeParen = text.lastIndexOf(')')
    if (closeParen < 0)
        return null
    // Field 3 (state) is index 0 after the command name. utime/stime are
    // fields 14 and 15, hence indexes 11 and 12 here.
    const fields = text.slice(closeParen + 2).trim().split(/\s+/)
    if (fields.length < 13)
        return null
    const utime = Number(fields[11])
    const stime = Number(fields[12])
    if (!Number.isFinite(utime) || !Number.isFinite(stime))
        return null
    return (utime + stime) / PROC_TICKS_PER_SECOND
}

function readLinuxCpuSeconds(pid, fsImpl = fs) {
    try {
        // /proc/<pid>/stat utime+stime is the whole thread group's accumulated
        // CPU time. Do not use /proc/<pid>/schedstat here: that file accounts
        // for the leader thread only. A multi-threaded FFmpeg can have 10
        // threads while its leader uses almost no CPU, which would defeat the
        // shared budget. The stat totals also retain CPU time of threads that
        // have already exited while the process is still alive.
        return parseStat(fsImpl.readFileSync('/proc/' + pid + '/stat', 'utf8'))
    }
    catch {}
    return null
}

function linuxCpuCount() {
    try {
        const count = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
        if (Number.isInteger(count) && count > 0)
            return count
    }
    catch {}
    return 1
}

/**
 * Create one shared token bucket for all Linux PIDs admitted by CPU Guard.
 *
 * The configured percent is the total CPU share of the whole machine for the
 * sum of all members. CPU consumed below that total allowance never triggers a
 * signal. When the members together exceed it, all current members are paused
 * with SIGSTOP; once the shared bucket refills they all receive SIGCONT.
 */
function createLinuxCpuThrottleGroup({
    percent,
    cpuCount = linuxCpuCount(),
    readCpuSeconds = currentPid => readLinuxCpuSeconds(currentPid),
    nowNs = () => process.hrtime.bigint(),
    sendSignal = (targetPid, signal) => process.kill(targetPid, signal),
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    onError = () => {},
    intervalMs = 25,
    burstSeconds = 0.1,
    missingLimit = 4,
}) {
    percent = Number(percent)
    cpuCount = Math.max(1, Number(cpuCount) || 1)
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100)
        throw new Error('Linux CPU Guard percentage must be in (0, 100]')
    const burst = Math.max(0.02, Number(burstSeconds) || 0.1)
    const minimumInterval = 5
    intervalMs = Math.max(minimumInterval, Number(intervalMs) || 25)
    let allowedCpuSecondsPerWallSecond = cpuCount * percent / 100
    let maximumTokens = allowedCpuSecondsPerWallSecond * burst
    let tokens = maximumTokens
    let lastNowNs = nowNs()
    let paused = false
    let closed = false
    let timer = null
    const members = new Map()

    function clearTimer() {
        if (timer != null) {
            try { clearIntervalFn(timer) } catch {}
            timer = null
        }
    }

    function ensureTimer() {
        if (timer != null || closed || members.size === 0)
            return
        timer = setIntervalFn(tick, intervalMs)
        if (timer && typeof timer.unref === 'function')
            timer.unref()
    }

    function removeSilently(pid) {
        members.delete(pid)
        if (members.size === 0) {
            clearTimer()
            paused = false
        }
    }

    function signalMember(pid, signalName) {
        try {
            sendSignal(pid, signalName)
            return true
        }
        catch (error) {
            if (error && error.code === 'ESRCH') {
                removeSilently(pid)
                return false
            }
            onError(error, pid)
            // Without permission to signal this PID, leave it out of the
            // group so it cannot consume the allowance of controllable jobs.
            removeSilently(pid)
            return false
        }
    }

    function tick() {
        if (closed)
            return
        if (members.size === 0) {
            clearTimer()
            paused = false
            return
        }
        const now = nowNs()
        let elapsed = (Number(now) - Number(lastNowNs)) / 1e9
        if (!Number.isFinite(elapsed) || elapsed < 0)
            elapsed = 0
        lastNowNs = now
        tokens = Math.min(maximumTokens, tokens + allowedCpuSecondsPerWallSecond * elapsed)

        for (const [pid, member] of Array.from(members.entries())) {
            const cpuSeconds = readCpuSeconds(pid)
            if (cpuSeconds == null) {
                member.missingReads++
                if (member.missingReads >= missingLimit)
                    removeSilently(pid)
                continue
            }
            member.missingReads = 0
            const used = cpuSeconds - member.lastCpuSeconds
            // A negative delta means the PID disappeared or was reused. Never
            // manufacture token credit from it.
            if (used > 0)
                tokens -= used
            member.lastCpuSeconds = cpuSeconds
        }
        if (members.size === 0)
            return

        if (!paused && tokens < 0) {
            let stoppedAny = false
            for (const [pid, member] of Array.from(members.entries())) {
                if (signalMember(pid, 'SIGSTOP')) {
                    member.stopped = true
                    stoppedAny = true
                }
            }
            if (stoppedAny && members.size > 0)
                paused = true
            return
        }
        if (paused && tokens >= 0) {
            for (const pid of Array.from(members.keys())) {
                if (signalMember(pid, 'SIGCONT')) {
                    const member = members.get(pid)
                    if (member)
                        member.stopped = false
                }
            }
            paused = false
        }
    }

    function add(pid) {
        if (closed)
            throw new Error('Linux CPU Guard is closed')
        pid = Number(pid)
        if (!Number.isInteger(pid) || pid <= 0)
            throw new Error('Linux CPU Guard requires a positive PID')
        if (members.has(pid))
            throw new Error('Linux CPU Guard PID is already registered: ' + pid)
        let initialCpuSeconds = readCpuSeconds(pid)
        if (initialCpuSeconds == null)
            initialCpuSeconds = 0
        const member = {
            lastCpuSeconds: initialCpuSeconds,
            missingReads: 0,
            stopped: false,
        }
        members.set(pid, member)
        // A process joining while the group is over budget must not run until
        // the whole group earns its next token, otherwise a burst of new jobs
        // could overshoot the total limit.
        if (paused) {
            if (signalMember(pid, 'SIGSTOP'))
                member.stopped = true
        }
        ensureTimer()
        return {
            pid,
            stop() {
                const current = members.get(pid)
                if (!current)
                    return
                const shouldResume = paused || current.stopped
                members.delete(pid)
                if (shouldResume) {
                    try { sendSignal(pid, 'SIGCONT') } catch {}
                }
                if (members.size === 0) {
                    clearTimer()
                    paused = false
                }
            },
        }
    }

    function setPercent(newPercent) {
        newPercent = Number(newPercent)
        if (!Number.isFinite(newPercent) || newPercent <= 0 || newPercent > 100)
            throw new Error('Linux CPU Guard percentage must be in (0, 100]')
        percent = newPercent
        allowedCpuSecondsPerWallSecond = cpuCount * percent / 100
        maximumTokens = allowedCpuSecondsPerWallSecond * burst
        tokens = Math.min(tokens, maximumTokens)
    }

    function stop() {
        if (closed)
            return
        closed = true
        clearTimer()
        const pids = Array.from(members.keys())
        const wasPaused = paused
        for (const member of members.values())
            member.stopped = false
        members.clear()
        paused = false
        if (wasPaused) {
            for (const pid of pids) {
                try { sendSignal(pid, 'SIGCONT') } catch {}
            }
        }
    }

    return {
        add,
        setPercent,
        stop,
        tick,
        get paused() { return paused },
        get tokens() { return tokens },
        get memberCount() { return members.size },
        get percent() { return percent },
    }
}

module.exports = {
    parseSchedstat,
    parseStat,
    readLinuxCpuSeconds,
    linuxCpuCount,
    createLinuxCpuThrottleGroup,
}
