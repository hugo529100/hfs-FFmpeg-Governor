'use strict'

// HFS loads this file, not the repository root's tests or documentation.
// Metadata fields marked static by HFS intentionally use double-quoted JSON
// literals here.
exports.repo = "hugo529100/hfs-FFmpeg-Governor"
exports.version = 2.0
exports.apiRequired = 14
exports.description = "Unified, priority-aware FFmpeg queue for seven HFS media plugins with CPU Guard on Windows and Linux. Caps all guarded FFmpeg processes together at 50% CPU by default without changing those plugins."
exports.changelog = [
    { "version": 2.0, "message": "Fix Linux CPU Guard undercount for multi-threaded FFmpeg: read whole-thread-group /proc/<pid>/stat CPU time instead of the leader-thread-only /proc/<pid>/schedstat. Shared total limits now apply to real decoders such as multi-threaded soxr DSF conversion." },
    { "version": 1.9, "message": "HFS 3.5.0-beta4 / Bun 1.5 compatibility: define facade fields as writable own properties (readonly getters), and pass the helper PID-file path as a --pid-file CLI argument instead of environment variables, which Bun normalizes differently." },
    { "version": 1.8, "message": "Make plugin discovery manual-only: startup restores only the saved IDs added by Scan now and never scans automatically; remove timers and plugin events. Reset Completed/Failed/cancelled counters and recent completions daily at 00:00 local time." },
    { "version": 1.7, "message": "Add Debug logging option, off by default. Startup, discovery, queue/CPU Guard diagnostics and error logging now emit to the HFS console only while debug is enabled. Add the toggle to Backend settings." },
    { "version": 1.6, "message": "Merge priority weights into one Managed plugins & priority order list with auto-saving up/down arrows. Add read-only automatic discovery of additional installed HFS plugins that launch FFmpeg asynchronously; newly found plugins are appended at the bottom and governed automatically." },
    { "version": 1.5, "message": "Change CPU Guard from a per-process ceiling to one shared total ceiling across all guarded FFmpeg processes: a named Windows Job Object shared by helpers, and one Linux token bucket for all guarded PIDs. The 50% default now means 50% in total, not 50% each." },
    { "version": 1.4, "message": "Add an admin Backend settings panel with auto-saving priority ranking, CPU Guard scope, concurrent-process slider and CPU ceiling slider. Add an admin-only validated updateSettings endpoint." },
    { "version": 1.3, "message": "Make MVfiles-covers the unique highest-priority default at 100. Musicplayer becomes 95; all other plugin priorities are unchanged." },
    { "version": 1.2, "message": "CPU Guard is now enabled by default for all managed FFmpeg jobs at a 50% ceiling of total server CPU per guarded process. Adds a Linux /proc + SIGSTOP/SIGCONT token-bucket backend alongside the Windows Job Object backend." },
    { "version": 1.1, "message": "Add an opt-in CPU Guard backed by Windows Job Objects. It can cap newly started background artwork/thumbnail jobs, or all guarded jobs, without BES thread suspension. Default remains off." },
    { "version": 1.0, "message": "Initial release: global FFmpeg process cap, priority queue, and live admin dashboard." }
]
exports.admin_js = 'admin.js'

const path = require('path')
const {
    TARGETS,
    DEFAULT_MAX_CONCURRENT,
    MAX_CONCURRENT_LIMIT,
    MIN_PRIORITY,
    MAX_PRIORITY,
    CPU_GUARD_MODES,
    DEFAULT_CPU_GUARD_MODE,
    DEFAULT_CPU_LIMIT_PERCENT,
    MIN_CPU_LIMIT_PERCENT,
    MAX_CPU_LIMIT_PERCENT,
    priorityConfigKey,
    createGovernor,
} = require('./lib/governor')
const { discoverFfmpegPlugins } = require('./lib/plugin-discovery')

exports.config = {
    maxConcurrent: {
        type: 'number',
        label: 'Maximum concurrent FFmpeg processes',
        helperText: 'Default: 2. This is the total across all seven managed plugins, not a per-plugin limit. Lowering it never stops jobs that are already running.',
        defaultValue: DEFAULT_MAX_CONCURRENT,
        min: 1,
        max: MAX_CONCURRENT_LIMIT,
        xs: 4,
    },
    cpuGuardMode: {
        type: 'select',
        label: 'CPU Guard scope',
        options: {
            'Off (process-count limit only)': 'off',
            'All managed FFmpeg jobs (default)': 'all',
            'Background artwork and thumbnails only': 'background',
        },
        defaultValue: DEFAULT_CPU_GUARD_MODE,
        helperText: 'Works on Windows and Linux. Default: all managed FFmpeg jobs. Windows shares one named Job Object total CPU-rate ceiling across guarded helpers. Linux shares one /proc CPU-time token bucket across guarded PIDs. Background scope selects only newly started MVfiles-covers and Notes jobs for the shared total; real-time playback stays unthrottled. Scope changes apply to newly started jobs; existing guarded jobs keep their membership until exit.',
        xs: 12,
    },
    cpuGuardPercent: {
        type: 'number',
        label: 'Total CPU ceiling for guarded FFmpeg processes (%)',
        helperText: 'Default: ' + DEFAULT_CPU_LIMIT_PERCENT + '. Combined maximum share of the whole server CPU for ALL guarded FFmpeg processes together (' + MIN_CPU_LIMIT_PERCENT + '-' + MAX_CPU_LIMIT_PERCENT + '). This is a shared total, not a per-process allowance. Changing it updates the existing guarded Windows Job Object or Linux token bucket immediately.',
        defaultValue: DEFAULT_CPU_LIMIT_PERCENT,
        min: MIN_CPU_LIMIT_PERCENT,
        max: MAX_CPU_LIMIT_PERCENT,
        xs: 4,
    },
    debug: {
        type: 'boolean',
        label: 'Debug logging',
        helperText: 'Off by default. When enabled, print FFmpeg Governor startup, plugin discovery, queue/CPU Guard diagnostics and error messages to the HFS console.',
        defaultValue: false,
    },
    manualPlugins: {
        type: 'array',
        label: 'Manually scanned plugins',
        helperText: 'Plugin IDs added by the manual Scan now action. They are restored on reload without scanning the plugin folder. Clear this list in Options and reload to remove manually discovered rows.',
        defaultValue: [],
        xs: 12,
    },
    ...Object.fromEntries(TARGETS.map(target => [
        priorityConfigKey(target.id),
        {
            type: 'number',
            label: target.id + ' priority',
            helperText: 'Higher numbers run first (' + MIN_PRIORITY + '–' + MAX_PRIORITY + '). Ties run in arrival order. Default: ' + target.defaultPriority + '.',
            defaultValue: target.defaultPriority,
            min: MIN_PRIORITY,
            max: MAX_PRIORITY,
            xs: 4,
        },
    ])),
}
exports.configDialog = { maxWidth: '52em' }

exports.init = api => {
    // Optional test hook; production always scans the real sibling HFS plugins.
    const pluginsRoot = process.env.FFMPEG_GOVERNOR_PLUGINS_ROOT || path.dirname(__dirname)
    let debugLogging = api.getConfig('debug') === true
    const debugLog = (...args) => {
        if (debugLogging)
            api.log(...args)
    }
    const governor = createGovernor({
        pluginsRoot,
        api,
        log: debugLog,
        version: String(exports.version),
        runtimeDir: api.storageDir,
    })

    const configKeys = [
        'maxConcurrent',
        ...TARGETS.map(target => priorityConfigKey(target.id)),
        'cpuGuardMode',
        'cpuGuardPercent',
        'debug',
        'manualPlugins',
    ]
    let unsubscribeConfig
    let stopped = false
    let settingsBatchDepth = 0
    let deferredConfig = null
    const applyConfig = values => {
        const wasDebug = debugLogging
        debugLogging = values.debug === true
        if (debugLogging && !wasDebug)
            api.log('Debug logging enabled for FFmpeg Governor.')
        if (settingsBatchDepth > 0) {
            deferredConfig = values
            return
        }
        governor.configure(values)
    }
    function subscribeToConfig() {
        if (unsubscribeConfig) {
            unsubscribeConfig()
            unsubscribeConfig = null
        }
        unsubscribeConfig = api.subscribeConfig(configKeys.slice(), applyConfig)
    }

    // Restore only IDs that were explicitly added by the manual Scan now
    // action. Startup never scans plugin folders, timers, or HFS events.
    const manualSetting = api.getConfig('manualPlugins')
    const savedManual = Array.isArray(manualSetting)
        ? Array.from(new Set(manualSetting.filter(id => typeof id === 'string' && id))) : []
    if (savedManual.length) {
        const restored = governor.addDiscoveredTargets(savedManual, api.getConfig())
        for (const addition of restored) {
            if (!configKeys.includes(addition.configKey))
                configKeys.push(addition.configKey)
        }
        if (restored.length)
            debugLog('Restored manually scanned plugins without scanning: ' +
                restored.map(addition => addition.id + ' (' + addition.priority + ')').join(', '))
    }

    try {
        subscribeToConfig()
    }
    catch (error) {
        governor.unload()
        throw error
    }

    function assertAdmin(ctx) {
        if (!ctx || !api.ctxAdminAccess(ctx))
            throw new Error('Forbidden: administrator access is required.')
    }

    function readInteger(value, minimum, maximum, label) {
        const number = Number(value)
        if (!Number.isInteger(number) || number < minimum || number > maximum)
            throw new Error(label + ' must be an integer from ' + minimum + ' to ' + maximum + '.')
        return number
    }

    function currentSnapshot() {
        const snapshot = governor.snapshot()
        snapshot.settings.debug = debugLogging
        return snapshot
    }

    function updateSettings(params, ctx) {
        assertAdmin(ctx)
        if (!params || typeof params !== 'object' || Array.isArray(params))
            throw new Error('Invalid settings payload.')

        const changes = []
        if (Object.prototype.hasOwnProperty.call(params, 'maxConcurrent'))
            changes.push(['maxConcurrent', readInteger(params.maxConcurrent, 1, MAX_CONCURRENT_LIMIT,
                'Maximum concurrent FFmpeg processes')])
        if (Object.prototype.hasOwnProperty.call(params, 'cpuGuardMode')) {
            if (!CPU_GUARD_MODES.includes(params.cpuGuardMode))
                throw new Error('CPU Guard scope must be off, all, or background.')
            changes.push(['cpuGuardMode', params.cpuGuardMode])
        }
        if (Object.prototype.hasOwnProperty.call(params, 'cpuGuardPercent'))
            changes.push(['cpuGuardPercent', readInteger(params.cpuGuardPercent,
                MIN_CPU_LIMIT_PERCENT, MAX_CPU_LIMIT_PERCENT, 'CPU Guard ceiling')])
        if (Object.prototype.hasOwnProperty.call(params, 'debug')) {
            if (typeof params.debug !== 'boolean')
                throw new Error('Debug logging must be a boolean.')
            changes.push(['debug', params.debug])
        }
        if (Object.prototype.hasOwnProperty.call(params, 'priorities')) {
            const priorities = params.priorities
            if (!priorities || typeof priorities !== 'object' || Array.isArray(priorities))
                throw new Error('Priorities must be an object keyed by managed plugin id.')
            for (const [pluginId, value] of Object.entries(priorities)) {
                if (!governor.hasTarget(pluginId))
                    throw new Error('Unknown managed plugin: ' + pluginId)
                changes.push([priorityConfigKey(pluginId), readInteger(value,
                    MIN_PRIORITY, MAX_PRIORITY, pluginId + ' priority')])
            }
        }
        if (!changes.length)
            return currentSnapshot()

        // HFS applies setConfig one key at a time. Buffer subscription updates
        // so a multi-key priority change becomes one atomic queue re-order.
        settingsBatchDepth++
        deferredConfig = null
        try {
            for (const [key, value] of changes)
                api.setConfig(key, value)
            deferredConfig = api.getConfig()
        }
        finally {
            settingsBatchDepth--
            if (settingsBatchDepth === 0) {
                const latest = deferredConfig || api.getConfig()
                deferredConfig = null
                governor.configure(latest)
            }
        }
        return currentSnapshot()
    }

    function scanForNewPlugins() {
        if (stopped)
            return []
        let candidates
        try {
            candidates = discoverFfmpegPlugins(pluginsRoot)
                .filter(pluginId => !governor.hasTarget(pluginId))
        }
        catch (error) {
            debugLog('FFmpeg Governor plugin scan failed:', error)
            return []
        }
        if (!candidates.length)
            return []
        const additions = governor.addDiscoveredTargets(candidates, api.getConfig())
        if (!additions.length)
            return []
        let keysChanged = false
        try {
            const currentManual = api.getConfig('manualPlugins')
            const manualIds = Array.isArray(currentManual)
                ? currentManual.filter(id => typeof id === 'string' && id) : []
            for (const addition of additions) {
                if (!configKeys.includes(addition.configKey)) {
                    configKeys.push(addition.configKey)
                    keysChanged = true
                }
                // Store bottom-of-list weights in HFS config so they survive
                // a restart while remaining absent from the built-in Options
                // form (the merged admin list owns their arrows).
                if (api.getConfig(addition.configKey) == null)
                    api.setConfig(addition.configKey, addition.priority)
            }
            const updatedManual = Array.from(new Set([...manualIds, ...additions.map(addition => addition.id)]))
            api.setConfig('manualPlugins', updatedManual)
            if (keysChanged)
                subscribeToConfig()
            governor.configure(api.getConfig())
            debugLog('Manually scanned plugin(s) added at the bottom of the priority list: ' +
                additions.map(addition => addition.id + ' (' + addition.priority + ')').join(', '))
        }
        catch (error) {
            debugLog('FFmpeg Governor could not persist a discovered plugin:', error)
        }
        return additions
    }

    function rescanPlugins(_params, ctx) {
        assertAdmin(ctx)
        scanForNewPlugins()
        return currentSnapshot()
    }

    const settings = governor.snapshot().settings
    const managedCount = governor.snapshot().targets.length
    debugLog('FFmpeg Governor ' + exports.version + ' is active: up to ' + settings.maxConcurrent +
        ' concurrent FFmpeg process' + (settings.maxConcurrent === 1 ? '' : 'es') +
        ' across ' + managedCount + ' media plugins. CPU Guard: ' + settings.cpuGuardMode +
        (settings.cpuGuardMode === 'off' ? '.' : ' at ' + settings.cpuGuardPercent + '% shared total.'))

    return {
        customRest: {
            status(_params, ctx) {
                assertAdmin(ctx)
                return currentSnapshot()
            },
            updateSettings,
            rescanPlugins,
        },
        unload() {
            stopped = true
            try {
                if (unsubscribeConfig) {
                    unsubscribeConfig()
                    unsubscribeConfig = null
                }
            }
            finally {
                governor.unload()
            }
        },
    }
}
