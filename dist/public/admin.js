'use strict'; {
    const { h, React } = HFS
    const { useState, useEffect, useRef } = React

    const palette = {
        surface: 'rgba(127, 127, 127, 0.08)',
        surfaceStrong: 'rgba(127, 127, 127, 0.13)',
        border: 'rgba(127, 127, 127, 0.24)',
        good: '#2e9d67',
        bad: '#d65a5a',
        warn: '#d69a32',
        info: '#4ea5e0',
    }

    function errorText(error) {
        return String(error && (error.message || error) || 'Request failed')
    }

    function formatDuration(ms) {
        const value = Math.max(0, Number(ms) || 0)
        if (value < 1000)
            return Math.round(value) + ' ms'
        if (value < 60000)
            return (value / 1000).toFixed(value < 10000 ? 1 : 0) + ' s'
        const minutes = Math.floor(value / 60000)
        const seconds = Math.floor((value % 60000) / 1000)
        if (minutes < 60)
            return minutes + 'm ' + seconds + 's'
        const hours = Math.floor(minutes / 60)
        return hours + 'h ' + (minutes % 60) + 'm'
    }

    function formatTime(iso) {
        const date = new Date(iso)
        if (Number.isNaN(date.getTime()))
            return '—'
        return date.toLocaleTimeString([], { hour12: false })
    }

    function panelStyle(extra) {
        return {
            border: '1px solid ' + palette.border,
            borderRadius: 10,
            background: palette.surface,
            padding: '14px 16px',
            minWidth: 0,
            ...extra,
        }
    }

    function Panel({ title, subtitle, children }) {
        return h('section', { style: panelStyle({ padding: 0, overflow: 'hidden' }) },
            h('div', { style: { padding: '15px 16px 9px' } },
                h('h3', { style: { margin: 0, fontSize: '1rem', fontWeight: 650, letterSpacing: '.01em' } }, title),
                subtitle && h('p', { style: { margin: '4px 0 0', opacity: .64, fontSize: '.82rem', lineHeight: 1.45 } }, subtitle)),
            h('div', { style: { overflowX: 'auto' } }, children))
    }

    function Table({ columns, rows, empty }) {
        if (!rows.length)
            return h('div', { style: { padding: '10px 16px 18px', opacity: .62, fontSize: '.88rem' } }, empty)
        return h('table', { style: { width: '100%', minWidth: 720, borderCollapse: 'collapse', fontSize: '.86rem' } },
            h('thead', {},
                h('tr', {},
                    columns.map(column => h('th', {
                        key: column.key,
                        style: {
                            textAlign: column.align || 'left',
                            padding: '8px 16px',
                            borderTop: '1px solid ' + palette.border,
                            borderBottom: '1px solid ' + palette.border,
                            fontSize: '.69rem',
                            fontWeight: 650,
                            textTransform: 'uppercase',
                            letterSpacing: '.07em',
                            opacity: .58,
                            whiteSpace: 'nowrap',
                        },
                    }, column.label)))),
            h('tbody', {}, rows.map((row, rowIndex) => h('tr', { key: row.key || rowIndex },
                columns.map((column, columnIndex) => h('td', {
                    key: column.key,
                    style: {
                        padding: '10px 16px',
                        borderBottom: rowIndex === rows.length - 1 ? 'none' : '1px solid ' + palette.border,
                        textAlign: column.align || 'left',
                        whiteSpace: column.nowrap ? 'nowrap' : 'normal',
                        fontVariantNumeric: column.numeric ? 'tabular-nums' : undefined,
                        verticalAlign: 'middle',
                    },
                }, column.render ? column.render(row) : row[column.key]))))))
    }

    function Metric({ label, value, detail, accent }) {
        return h('div', { style: panelStyle({ padding: '13px 15px' }) },
            h('div', { style: { fontSize: '.69rem', fontWeight: 650, letterSpacing: '.07em', textTransform: 'uppercase', opacity: .58 } }, label),
            h('div', { style: { marginTop: 5, fontSize: '1.55rem', lineHeight: 1.15, fontWeight: 650, color: accent || 'inherit', fontVariantNumeric: 'tabular-nums' } }, value),
            detail && h('div', { style: { marginTop: 4, fontSize: '.76rem', opacity: .6, lineHeight: 1.35 } }, detail))
    }

    function PriorityBadge({ value }) {
        return h('span', {
            style: {
                display: 'inline-block',
                minWidth: 32,
                padding: '2px 8px',
                borderRadius: 999,
                background: palette.surfaceStrong,
                border: '1px solid ' + palette.border,
                fontSize: '.78rem',
                fontWeight: 650,
                textAlign: 'center',
                fontVariantNumeric: 'tabular-nums',
            },
        }, value)
    }

    function outcomeLabel(value) {
        return value === 'succeeded' ? 'Completed' : value === 'cancelled' ? 'Cancelled' : 'Failed'
    }

    function outcomeColor(value) {
        return value === 'succeeded' ? palette.good : value === 'cancelled' ? palette.warn : palette.bad
    }

    function settingsFromSnapshot(snapshot) {
        const priorities = {}
        for (const target of snapshot.targets || []) {
            const value = snapshot.settings.priorities && snapshot.settings.priorities[target.id]
            priorities[target.id] = Number(value == null ? target.priority : value)
        }
        return {
            maxConcurrent: Number(snapshot.settings.maxConcurrent),
            cpuGuardMode: snapshot.settings.cpuGuardMode || 'off',
            cpuGuardPercent: Number(snapshot.settings.cpuGuardPercent),
            debug: snapshot.settings.debug === true,
            priorities,
        }
    }

    function RangeSlider({ label, value, min, max, step, display, help, onChange, onCommit }) {
        return h('div', { style: { marginTop: 14 } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 } },
                h('label', { style: { fontSize: '.84rem', fontWeight: 600, lineHeight: 1.35 } }, label),
                h('span', {
                    style: {
                        flex: '0 0 auto', minWidth: 54, textAlign: 'right',
                        color: palette.info, fontWeight: 700, fontSize: '.84rem',
                        fontVariantNumeric: 'tabular-nums',
                    },
                }, display)),
            h('input', {
                type: 'range',
                min, max, step,
                value,
                'aria-label': label,
                onChange: event => onChange(Number(event.target.value)),
                onPointerUp: onCommit,
                onTouchEnd: onCommit,
                onKeyUp: onCommit,
                onBlur: onCommit,
                style: {
                    display: 'block', width: '100%', margin: '8px 0 3px',
                    accentColor: palette.info, cursor: 'pointer',
                },
            }),
            help && h('div', { style: { fontSize: '.75rem', opacity: .6, lineHeight: 1.45 } }, help))
    }

    function SettingsPanel({ data, onSnapshot }) {
        const [draft, setDraft] = useState(() => settingsFromSnapshot(data))
        const draftRef = useRef(draft)
        const revisionRef = useRef(0)
        const sentRevisionRef = useRef(0)
        const timerRef = useRef(null)
        const savingRef = useRef(false)
        const dirtyRef = useRef(false)
        const mountedRef = useRef(true)
        const [saveState, setSaveState] = useState({ kind: 'idle', text: 'Auto-save on' })
        const draftSignature = JSON.stringify(settingsFromSnapshot(data))

        useEffect(() => {
            if (!dirtyRef.current && !savingRef.current) {
                const next = settingsFromSnapshot(data)
                draftRef.current = next
                setDraft(next)
            }
        }, [draftSignature])

        useEffect(() => () => {
            mountedRef.current = false
            if (timerRef.current) {
                clearTimeout(timerRef.current)
                timerRef.current = null
            }
        }, [])

        async function flushNow() {
            if (timerRef.current) {
                clearTimeout(timerRef.current)
                timerRef.current = null
            }
            if (savingRef.current)
                return
            const revision = revisionRef.current
            if (revision === sentRevisionRef.current)
                return
            sentRevisionRef.current = revision
            savingRef.current = true
            setSaveState({ kind: 'saving', text: 'Saving changes…' })
            try {
                const next = await HFS.customRestCall('updateSettings', draftRef.current)
                if (!mountedRef.current)
                    return
                if (next && next.settings)
                    onSnapshot(next)
                if (revisionRef.current === revision) {
                    dirtyRef.current = false
                    setSaveState({ kind: 'saved', text: 'Saved to HFS' })
                }
            }
            catch (error) {
                sentRevisionRef.current = -1
                if (mountedRef.current)
                    setSaveState({ kind: 'error', text: 'Save failed: ' + errorText(error) })
            }
            finally {
                savingRef.current = false
                if (mountedRef.current && sentRevisionRef.current >= 0 &&
                    revisionRef.current !== sentRevisionRef.current)
                    flushNow()
            }
        }

        function queueSave(nextDraft) {
            draftRef.current = nextDraft
            dirtyRef.current = true
            revisionRef.current++
            setDraft(nextDraft)
            setSaveState({ kind: 'pending', text: 'Saving changes…' })
            if (timerRef.current)
                clearTimeout(timerRef.current)
            timerRef.current = setTimeout(() => {
                timerRef.current = null
                flushNow()
            }, 220)
        }

        function commitNow() {
            if (timerRef.current) {
                clearTimeout(timerRef.current)
                timerRef.current = null
            }
            flushNow()
        }

        function changeSetting(key, value) {
            queueSave({ ...draftRef.current, [key]: value })
        }

        const ranked = (data.targets || []).map((target, index) => ({
            id: target.id,
            index,
            priority: Number(draft.priorities[target.id]),
        })).sort((left, right) => right.priority - left.priority || left.index - right.index)
        const targetById = {}
        for (const target of data.targets || [])
            targetById[target.id] = target
        const rankById = {}
        let previousPriority = null
        let previousRank = 0
        ranked.forEach((row, index) => {
            if (row.priority !== previousPriority) {
                previousPriority = row.priority
                previousRank = index + 1
            }
            rankById[row.id] = previousRank
        })

        function movePriority(pluginId, direction) {
            const rows = ranked
            const index = rows.findIndex(row => row.id === pluginId)
            const adjacent = index + direction
            if (index < 0 || adjacent < 0 || adjacent >= rows.length)
                return
            const order = rows.map(row => row.id)
            ;[order[index], order[adjacent]] = [order[adjacent], order[index]]
            // Normally all weights are distinct, so the arrows simply swap the
            // two weights. If legacy/equal weights exist, renormalize this
            // ordered list to unique descending integers so the move is real.
            let weights = rows.map(row => row.priority).sort((left, right) => right - left)
            if (new Set(weights).size !== weights.length) {
                weights = order.map((_, position) => order.length < 2 ? 100
                    : Math.max(1, 100 - Math.floor(position * 99 / (order.length - 1))))
            }
            const priorities = {}
            order.forEach((id, position) => { priorities[id] = weights[position] })
            queueSave({ ...draftRef.current, priorities })
            commitNow()
        }

        async function rescanNow() {
            setSaveState({ kind: 'saving', text: 'Scanning installed plugins…' })
            try {
                const next = await HFS.customRestCall('rescanPlugins', {})
                if (!mountedRef.current)
                    return
                if (next && next.settings)
                    onSnapshot(next)
                setSaveState({ kind: 'saved', text: 'Plugin scan complete' })
            }
            catch (error) {
                if (mountedRef.current)
                    setSaveState({ kind: 'error', text: 'Scan failed: ' + errorText(error) })
            }
        }

        const saveColor = saveState.kind === 'error' ? palette.bad
            : saveState.kind === 'saved' ? palette.good
                : saveState.kind === 'pending' || saveState.kind === 'saving' ? palette.info
                    : 'inherit'

        return h(Panel, {
            title: 'Backend settings',
            subtitle: 'Live settings stored in the HFS backend. Every slider, arrow move or scope change saves automatically; there is no separate Save button.',
        },
            h('div', {
                style: {
                    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                    padding: '9px 16px', borderTop: '1px solid ' + palette.border,
                    borderBottom: '1px solid ' + palette.border, fontSize: '.79rem',
                },
            },
                h('span', { 'aria-hidden': true, style: { width: 6, height: 6, borderRadius: '50%', background: saveColor, opacity: saveState.kind === 'idle' ? .45 : 1 } }),
                h('span', { role: 'status', style: { color: saveColor, fontWeight: 600 } }, saveState.text),
                saveState.kind === 'error' && h('button', {
                    type: 'button',
                    onClick: commitNow,
                    style: {
                        padding: '2px 9px', borderRadius: 5, border: '1px solid ' + palette.bad,
                        background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '.76rem',
                    },
                }, 'Retry'),
                h('span', { style: { opacity: .52 } }, 'Changes save immediately. CPU percentage updates the shared guarded group; scope changes apply when a job starts.')),
            h('div', {
                style: {
                    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
                    gap: 26, padding: '10px 16px 20px',
                },
            },
                h('div', { style: { minWidth: 0 } },
                    h('div', { style: { fontSize: '.69rem', fontWeight: 650, letterSpacing: '.07em', textTransform: 'uppercase', opacity: .58 } }, 'CPU and concurrency'),
                    h('div', { style: { marginTop: 12 } },
                        h('label', { style: { display: 'block', fontSize: '.84rem', fontWeight: 600, marginBottom: 6 } }, 'CPU Guard scope'),
                        h('select', {
                            value: draft.cpuGuardMode,
                            'aria-label': 'CPU Guard scope',
                            onChange: event => {
                                changeSetting('cpuGuardMode', event.target.value)
                                commitNow()
                            },
                            style: {
                                width: '100%', padding: '7px 9px', borderRadius: 6,
                                border: '1px solid ' + palette.border, background: palette.surfaceStrong,
                                color: 'inherit', font: 'inherit', fontSize: '.84rem', cursor: 'pointer',
                            },
                        },
                            h('option', { value: 'all' }, 'All managed FFmpeg jobs (default)'),
                            h('option', { value: 'background' }, 'Background artwork and thumbnails only'),
                            h('option', { value: 'off' }, 'Off (process-count limit only)'))),
                    h(RangeSlider, {
                        label: 'Maximum concurrent FFmpeg processes',
                        value: draft.maxConcurrent,
                        min: 1, max: 64, step: 1,
                        display: draft.maxConcurrent + (draft.maxConcurrent === 1 ? ' slot' : ' slots'),
                        help: 'Total active FFmpeg processes across all managed plugins. Lowering this never terminates work that is already running.',
                        onChange: value => changeSetting('maxConcurrent', value),
                        onCommit: commitNow,
                    }),
                    h(RangeSlider, {
                        label: 'Total CPU ceiling for guarded FFmpeg processes',
                        value: draft.cpuGuardPercent,
                        min: 10, max: 95, step: 1,
                        display: draft.cpuGuardPercent + '% total',
                        help: 'Combined share of the whole server CPU allowed for all guarded FFmpeg processes together. Not per process. Existing guarded processes move to the new total immediately.',
                        onChange: value => changeSetting('cpuGuardPercent', value),
                        onCommit: commitNow,
                    }),
                    h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 9, marginTop: 16, cursor: 'pointer' } },
                        h('input', {
                            type: 'checkbox',
                            checked: draft.debug,
                            'aria-label': 'Debug logging',
                            onChange: event => {
                                changeSetting('debug', event.target.checked)
                                commitNow()
                            },
                            style: { marginTop: 2, accentColor: palette.info, cursor: 'pointer' },
                        }),
                        h('span', {},
                            h('span', { style: { display: 'block', fontSize: '.84rem', fontWeight: 600 } }, 'Debug logging'),
                            h('span', { style: { display: 'block', marginTop: 3, fontSize: '.75rem', opacity: .6, lineHeight: 1.45 } },
                                'Off by default. While enabled, startup, plugin discovery, queue/CPU Guard diagnostics and errors are written to the HFS console.')))),
                h('div', { style: { minWidth: 0 } },
                    h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 } },
                        h('div', { style: { fontSize: '.69rem', fontWeight: 650, letterSpacing: '.07em', textTransform: 'uppercase', opacity: .58 } }, 'Managed plugins & priority order'),
                        h('span', { style: { fontSize: '.75rem', opacity: .55 } }, ranked.length + ' managed · top runs first')),
                    h('div', { style: { marginTop: 8 } },
                        ranked.map((row, index) => {
                            const target = targetById[row.id] || { running: 0, waiting: 0, builtin: true }
                            const priority = row.priority
                            const rank = rankById[row.id]
                            const canMoveUp = index > 0
                            const canMoveDown = index < ranked.length - 1
                            const arrowStyle = enabled => ({
                                width: 26, height: 26, padding: 0, borderRadius: 5,
                                border: '1px solid ' + (enabled ? palette.border : 'transparent'),
                                background: enabled ? palette.surfaceStrong : 'transparent',
                                color: 'inherit', opacity: enabled ? 1 : .25,
                                cursor: enabled ? 'pointer' : 'default',
                                fontWeight: 700, lineHeight: 1, fontSize: '.84rem',
                            })
                            return h('div', {
                                key: row.id,
                                style: {
                                    display: 'flex', alignItems: 'center', gap: 7,
                                    padding: '5px 0', borderBottom: '1px solid ' + palette.border,
                                },
                            },
                                h('span', {
                                    title: 'Current priority rank' + (rank === 1 ? ' (highest)' : ''),
                                    style: {
                                        flex: '0 0 27px', height: 23, borderRadius: 6,
                                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                        fontSize: '.72rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums',
                                        color: rank === 1 ? palette.good : 'inherit',
                                        background: rank === 1 ? 'rgba(46, 157, 103, .12)' : palette.surfaceStrong,
                                    },
                                }, '#' + rank),
                                h('span', {
                                    style: {
                                        flex: '1 1 145px', minWidth: 0, fontSize: '.82rem',
                                        fontWeight: rank === 1 ? 650 : 500,
                                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                    },
                                    title: row.id,
                                }, row.id),
                                target.builtin === false && h('span', {
                                    title: 'Added by the manual scan; managed at the bottom of the list',
                                    style: {
                                        flex: '0 0 auto', padding: '1px 5px', borderRadius: 4,
                                        border: '1px solid ' + palette.border, fontSize: '.61rem',
                                        fontWeight: 650, letterSpacing: '.04em', opacity: .72,
                                    },
                                }, 'MANUAL'),
                                h('span', {
                                    title: 'Current live counts',
                                    style: {
                                        flex: '0 0 72px', textAlign: 'right', fontSize: '.69rem',
                                        opacity: .6, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
                                    },
                                }, (target.running || 0) + ' run · ' + (target.waiting || 0) + ' wait'),
                                h('button', {
                                    type: 'button',
                                    disabled: !canMoveUp,
                                    onClick: () => movePriority(row.id, -1),
                                    'aria-label': 'Move ' + row.id + ' up',
                                    title: canMoveUp ? 'Move ' + row.id + ' up one rank (saves immediately)' : row.id + ' is already first',
                                    style: arrowStyle(canMoveUp),
                                }, '↑'),
                                h('button', {
                                    type: 'button',
                                    disabled: !canMoveDown,
                                    onClick: () => movePriority(row.id, 1),
                                    'aria-label': 'Move ' + row.id + ' down',
                                    title: canMoveDown ? 'Move ' + row.id + ' down one rank (saves immediately)' : row.id + ' is already last',
                                    style: arrowStyle(canMoveDown),
                                }, '↓'),
                                h('span', {
                                    title: 'Stored priority weight',
                                    style: {
                                        flex: '0 0 29px', textAlign: 'right', fontWeight: 700,
                                        fontSize: '.8rem', color: palette.info, fontVariantNumeric: 'tabular-nums',
                                    },
                                }, priority))
                        })),
                    h('div', {
                        style: {
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            gap: 10, flexWrap: 'wrap', marginTop: 10, fontSize: '.75rem', opacity: .68,
                        },
                    },
                        h('span', { style: { maxWidth: 340, lineHeight: 1.45 } },
                            'Arrows reorder and save immediately. Scan now manually reads installed plugin files without executing them; newly found FFmpeg callers join at the bottom and enter the governed scope. Startup never scans automatically.'),
                        h('button', {
                            type: 'button',
                            onClick: rescanNow,
                            title: 'Scan installed plugin folders now. Discovery is manual only: startup, timers and HFS plugin events never scan automatically.',
                            style: {
                                padding: '4px 9px', borderRadius: 6, border: '1px solid ' + palette.border,
                                background: palette.surfaceStrong, color: 'inherit', cursor: 'pointer',
                                fontSize: '.75rem', fontWeight: 600,
                            },
                        }, 'Scan now')))))
    }

    function FFmpegGovernorPage() {
        const [data, setData] = useState(null)
        const [error, setError] = useState('')
        const [tick, setTick] = useState(0)

        useEffect(() => {
            let cancelled = false
            let inFlight = false
            async function refresh() {
                if (inFlight)
                    return
                inFlight = true
                try {
                    const next = await HFS.customRestCall('status', {})
                    if (!cancelled) {
                        setData(previous => previous && previous.generatedAt > next.generatedAt ? previous : next)
                        setError('')
                    }
                }
                catch (e) {
                    if (!cancelled)
                        setError(errorText(e))
                }
                finally {
                    inFlight = false
                }
            }
            refresh()
            const timer = setInterval(refresh, 1000)
            return () => {
                cancelled = true
                clearInterval(timer)
            }
        }, [tick])

        if (!data)
            return h('div', { style: { padding: '14px 0', maxWidth: 1100 } },
                error
                    ? h('div', { style: panelStyle({ borderColor: palette.bad }) },
                        h('strong', {}, 'Could not load FFmpeg Governor status'),
                        h('p', { style: { margin: '6px 0 10px', opacity: .75 } }, error),
                        h('button', { type: 'button', onClick: () => setTick(value => value + 1), style: { padding: '6px 12px', cursor: 'pointer' } }, 'Retry'))
                    : h('div', { style: { opacity: .65, padding: '12px 0' } }, 'Loading FFmpeg Governor status…'))

        const { settings, counts, stats } = data
        const busy = counts.running >= settings.maxConcurrent
        const cpuGuard = data.cpuGuard || {
            available: true, effectiveMode: 'all', requestedMode: settings.cpuGuardMode || 'all',
            percent: settings.cpuGuardPercent || 50, guardedRunning: 0,
        }
        const cpuMode = cpuGuard.effectiveMode
        const cpuRequested = cpuGuard.requestedMode || settings.cpuGuardMode || 'off'
        const cpuUnavailable = !cpuGuard.available && cpuRequested !== 'off'
        const cpuActive = cpuMode !== 'off'
        let cpuPillText = 'CPU Guard off'
        let cpuPillColor = null
        const cpuBackend = cpuGuard.backend === 'linux-token-bucket' ? 'Linux CPU-time token-bucket limiter' : 'Windows Job Object CPU ceiling'
        let cpuMessage = 'CPU Guard is off. Only the process count is limited; a running FFmpeg may use the CPU normally. Enable CPU Guard in Options to apply a shared total ceiling to guarded FFmpeg processes on Windows or Linux.'
        if (cpuUnavailable) {
            cpuPillText = 'CPU Guard unavailable'
            cpuPillColor = palette.bad
            cpuMessage = 'CPU Guard is configured, but its Windows helper is unavailable. No CPU ceiling is being applied. Install the complete plugin including bin/FFmpegGovernor.CpuGuard.exe on Windows 10 or newer.'
        }
        else if (cpuActive) {
            cpuPillText = 'CPU Guard: ' + (cpuMode === 'background' ? 'background only' : 'all jobs') + ' · ' + cpuGuard.percent + '% total'
            cpuPillColor = palette.info
            const guardedCount = Number(cpuGuard.guardedRunning || 0)
            const linuxSuffix = cpuGuard.backend === 'linux-token-bucket'
                ? ' Linux enforces this shared total by pausing/resuming the guarded group with SIGSTOP/SIGCONT when it exceeds its allowance.'
                : ''
            cpuMessage = cpuMode === 'background'
                ? cpuBackend + ' active: all guarded MVfiles-covers and Notes FFmpeg processes together may use at most ' + cpuGuard.percent + '% of total server CPU. ' + guardedCount + ' guarded process' + (guardedCount === 1 ? ' is' : 'es are') + ' running now. Real-time playback stays unthrottled; all other plugins are not CPU-capped.' + linuxSuffix
                : cpuBackend + ' active: all guarded managed FFmpeg processes together may use at most ' + cpuGuard.percent + '% of total server CPU. ' + guardedCount + ' guarded process' + (guardedCount === 1 ? ' is' : 'es are') + ' running now. Caution: this scope includes real-time playback and can delay timing-sensitive work.' + linuxSuffix
        }
        const statusText = counts.waiting
            ? 'All process slots are busy. Waiting jobs will start in priority order as slots become available.'
            : busy
                ? 'All process slots are busy. A new request will wait in the priority queue.'
                : counts.available + ' process slot' + (counts.available === 1 ? ' is' : 's are') + ' available.'

        const runningRows = data.running.map(job => ({
            key: job.id,
            id: job.id,
            pluginId: job.pluginId,
            priority: job.priority,
            pid: job.pid == null ? '—' : String(job.pid),
            cpuGuarded: !!job.cpuGuarded,
            cpuLimitPercent: job.cpuLimitPercent,
            runtimeMs: job.runtimeMs,
        }))
        const queueRows = data.queue.map(job => ({
            key: job.id,
            order: String(job.order),
            id: job.id,
            pluginId: job.pluginId,
            priority: job.priority,
            waitedMs: job.waitedMs,
        }))
        const recentRows = data.recent.slice(0, 5).map((job, index) => ({
            key: job.id + '-' + job.finishedAt + '-' + index,
            id: job.id,
            pluginId: job.pluginId,
            outcome: job.outcome,
            durationMs: job.durationMs,
            finishedAt: job.finishedAt,
        }))

        return h('div', { style: { padding: '4px 0 36px', maxWidth: 1120, color: 'inherit' } },
            h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 16 } },
                h('div', {},
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' } },
                        h('h2', { style: { margin: 0, fontSize: '1.45rem', lineHeight: 1.25, fontWeight: 650 } }, 'FFmpeg Governor'),
                        h('span', {
                            style: {
                                display: 'inline-flex', alignItems: 'center', gap: 5,
                                padding: '2px 9px', borderRadius: 999,
                                fontSize: '.72rem', fontWeight: 650,
                                color: palette.good,
                                border: '1px solid rgba(46, 157, 103, .38)',
                                background: 'rgba(46, 157, 103, .1)',
                            },
                        }, h('span', { 'aria-hidden': true, style: { width: 6, height: 6, borderRadius: '50%', background: 'currentColor' } }), 'Limiter active'),
                        h('span', {
                            title: 'CPU Guard applies a shared total CPU ceiling to managed FFmpeg processes on Windows or Linux. It is never a global all-applications BES rule.',
                            style: {
                                display: 'inline-flex', alignItems: 'center',
                                padding: '2px 9px', borderRadius: 999,
                                fontSize: '.72rem', fontWeight: 650,
                                color: cpuPillColor || 'inherit',
                                opacity: cpuPillColor ? 1 : .68,
                                border: '1px solid ' + (cpuPillColor || palette.border),
                                background: cpuPillColor ? 'rgba(127, 127, 127, .08)' : 'transparent',
                            },
                        }, cpuPillText)),
                    h('p', { style: { margin: '6px 0 0', opacity: .66, fontSize: '.9rem', maxWidth: 720, lineHeight: 1.5 } },
                        'One queue, one process ceiling and one shared CPU budget for FFmpeg work launched by managed HFS plugins. Higher priority runs first; equal priorities run in arrival order.')),
                h('button', {
                    type: 'button',
                    onClick: () => setTick(value => value + 1),
                    title: 'Refresh now; this page also refreshes automatically every second.',
                    style: {
                        padding: '7px 14px', borderRadius: 7, border: '1px solid ' + palette.border,
                        background: palette.surface, color: 'inherit', cursor: 'pointer', fontWeight: 600,
                    },
                }, 'Refresh')),

            error && h('div', {
                role: 'status',
                style: panelStyle({ borderColor: palette.bad, padding: '9px 13px', marginBottom: 12, fontSize: '.84rem' }),
            }, 'Refresh failed. Showing the last snapshot: ' + error),

            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10, marginBottom: 12 } },
                h(Metric, { label: 'Running now', value: counts.running + ' / ' + settings.maxConcurrent, detail: 'Active FFmpeg processes / allowed slots' }),
                h(Metric, { label: 'Waiting', value: counts.waiting, detail: 'Requests queued for a slot', accent: counts.waiting ? palette.warn : undefined }),
                h(Metric, { label: 'Completed', value: stats.succeeded, detail: 'Finished successfully since the last 00:00 local reset' }),
                h(Metric, { label: 'Failed or cancelled', value: stats.failed + stats.cancelled, detail: stats.failed + ' failed, ' + stats.cancelled + ' cancelled since the last 00:00 reset' })),

            h('div', {
                role: 'status',
                style: {
                    display: 'flex', gap: 9, alignItems: 'flex-start',
                    padding: '10px 13px', borderRadius: 8, marginBottom: 14,
                    border: '1px solid ' + (busy ? palette.warn : palette.border),
                    background: busy ? 'rgba(214, 154, 50, .09)' : palette.surface,
                    fontSize: '.85rem', lineHeight: 1.45,
                },
            }, h('span', { 'aria-hidden': true, color: busy ? palette.warn : palette.good, fontWeight: 800 }, '●'), h('span', {}, statusText)),

            h('div', {
                style: {
                    display: 'flex', gap: 9, alignItems: 'flex-start',
                    padding: '9px 13px', borderRadius: 8, marginBottom: 14,
                    border: '1px solid ' + (cpuUnavailable ? palette.bad : cpuActive ? palette.info : palette.border),
                    background: cpuActive ? 'rgba(78, 165, 224, .08)' : palette.surface,
                    fontSize: '.83rem', lineHeight: 1.5,
                },
            },
                h('strong', { style: { color: cpuUnavailable ? palette.bad : cpuActive ? palette.info : 'inherit', whiteSpace: 'nowrap' } }, 'CPU Guard'),
                h('span', {}, cpuMessage)),

            h('div', { style: { marginBottom: 14 } },
                h(SettingsPanel, {
                    data,
                    onSnapshot: next => setData(previous =>
                        previous && previous.generatedAt > next.generatedAt ? previous : next),
                })),

            h('div', { style: { display: 'grid', gap: 14 } },
                h(Panel, {
                    title: 'Running now',
                    subtitle: 'Processes occupying one of the ' + settings.maxConcurrent + ' configured slots.',
                }, h(Table, {
                    columns: [
                        { key: 'id', label: 'Job', nowrap: true },
                        { key: 'pluginId', label: 'Plugin' },
                        { key: 'priority', label: 'Priority', render: row => h(PriorityBadge, { value: row.priority }) },
                        {
                            key: 'cpuGuarded', label: 'CPU Guard', nowrap: true,
                            render: row => row.cpuGuarded
                                ? h('span', { style: { color: palette.info, fontWeight: 650 } }, row.cpuLimitPercent + '% cap')
                                : h('span', { style: { opacity: .45 } }, '—'),
                        },
                        { key: 'pid', label: 'PID', numeric: true, nowrap: true },
                        { key: 'runtimeMs', label: 'Running for', numeric: true, nowrap: true, render: row => formatDuration(row.runtimeMs) },
                    ],
                    rows: runningRows,
                    empty: 'No FFmpeg processes are running right now.',
                })),

                h(Panel, {
                    title: 'Waiting queue',
                    subtitle: 'Dispatch order: priority from highest to lowest, then first in, first out. The order updates live when priorities change.',
                }, h(Table, {
                    columns: [
                        { key: 'order', label: 'Next', numeric: true, nowrap: true },
                        { key: 'id', label: 'Job', nowrap: true },
                        { key: 'pluginId', label: 'Plugin' },
                        { key: 'priority', label: 'Priority', render: row => h(PriorityBadge, { value: row.priority }) },
                        { key: 'waitedMs', label: 'Waiting for', numeric: true, nowrap: true, render: row => formatDuration(row.waitedMs) },
                    ],
                    rows: queueRows,
                    empty: 'The queue is empty. Nothing is waiting for an FFmpeg slot.',
                })),

                h(Panel, {
                    title: 'Recently finished',
                    subtitle: 'The last ' + data.recent.length + ' job' + (data.recent.length === 1 ? '' : 's') + ' recorded since the last daily reset. Counters and this list reset automatically at 00:00 local server time.',
                }, h(Table, {
                    columns: [
                        { key: 'id', label: 'Job', nowrap: true },
                        { key: 'pluginId', label: 'Plugin' },
                        {
                            key: 'outcome', label: 'Outcome', nowrap: true,
                            render: row => h('span', { style: { color: outcomeColor(row.outcome), fontWeight: 650 } }, outcomeLabel(row.outcome)),
                        },
                        { key: 'durationMs', label: 'Ran for', numeric: true, nowrap: true, render: row => formatDuration(row.durationMs) },
                        { key: 'finishedAt', label: 'Finished at', numeric: true, nowrap: true, render: row => formatTime(row.finishedAt) },
                    ],
                    rows: recentRows,
                    empty: 'No jobs have finished since the plugin loaded.',
                })),

                h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', opacity: .65, fontSize: '.79rem', lineHeight: 1.55, padding: '2px 2px 0' } },
                    h('span', { style: { maxWidth: 720 } },
                        'Scope: async FFmpeg launches from the listed managed plugins and manually scanned installed FFmpeg callers. FFprobe, other plugins, other HFS processes, and unrelated applications are not counted. CPU Guard percentage updates the shared guarded group immediately; scope changes apply when a job starts.'),
                    h('span', {},
                        'Change slots, priorities, and CPU Guard in ',
                        h('a', { href: '#/plugins', style: { color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 2 } }, 'Plugins'),
                        ' → Installed → FFmpeg-Governor → Options.'))),
        )
    }

    HFS.admin.addPluginsTab({
        id: 'governor',
        label: 'FFmpeg Governor',
        component: FFmpegGovernorPage,
    })
}
