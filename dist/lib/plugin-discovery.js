'use strict'

// Read-only static scan for installed HFS plugins that launch FFmpeg through
// an asynchronous child_process API Governor can intercept. It never imports
// or executes third-party plugin code.

const fs = require('fs')
const path = require('path')

const SOURCE_EXTENSIONS = new Set(['.js', '.cjs', '.mjs'])
const SKIP_DIRECTORIES = new Set([
    '.git', '.github', 'node_modules', 'public', 'storage', 'tests', 'test',
    'docs', 'doc', 'reference', 'references', 'backup', 'backups', '_backups',
    'vendor', 'dist',
])
const MAX_SOURCE_BYTES = 4 * 1024 * 1024

function stripComments(source) {
    // Keep string literals intact; this only removes block and line comments
    // so changelog prose mentioning ffmpeg cannot create a false positive.
    return String(source)
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1')
}

function asyncFfmpegCalls(source) {
    const code = stripComments(source)
    if (!/child_process/.test(code))
        return []
    if (!/\b(?:spawn|execFile)\b/.test(code))
        return []

    // Track simple aliases such as `const ffmpeg = radioFfmpegPath()` or
    // `const ff = api.getConfig('ffmpeg_path') || 'ffmpeg'`.
    const ffmpegAliases = new Set()
    const declaration = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^\r\n;]{1,500})/g
    let match
    while ((match = declaration.exec(code))) {
        if (/ffmpeg/i.test(match[2]))
            ffmpegAliases.add(match[1])
    }

    const hits = []
    const invocation = /\b(spawn|execFile)\s*\(\s*([^,\r\n)]{1,180})/g
    while ((match = invocation.exec(code))) {
        const target = match[2].trim()
        if (/ffmpeg/i.test(target)) {
            hits.push(match[1] + ':' + target.slice(0, 90))
            continue
        }
        const identifiers = target.match(/[A-Za-z_$][\w$]*/g) || []
        if (identifiers.some(identifier => ffmpegAliases.has(identifier)))
            hits.push(match[1] + ':' + target.slice(0, 90))
    }
    return hits
}

function sourceFilesIn(directory, fsImpl = fs) {
    const files = []
    function walk(current) {
        let entries
        try {
            entries = fsImpl.readdirSync(current, { withFileTypes: true })
        }
        catch {
            return
        }
        for (const entry of entries) {
            if (entry.isDirectory()) {
                if (!SKIP_DIRECTORIES.has(entry.name.toLowerCase()))
                    walk(path.join(current, entry.name))
                continue
            }
            if (!entry.isFile())
                continue
            const extension = path.extname(entry.name).toLowerCase()
            if (!SOURCE_EXTENSIONS.has(extension) || /\.min\.(?:js|cjs|mjs)$/i.test(entry.name))
                continue
            const fullPath = path.join(current, entry.name)
            try {
                if (fsImpl.statSync(fullPath).size > MAX_SOURCE_BYTES)
                    continue
                files.push(fullPath)
            }
            catch {}
        }
    }
    walk(directory)
    return files
}

function pluginLaunchEvidence(pluginDirectory, fsImpl = fs) {
    const evidence = []
    for (const file of sourceFilesIn(pluginDirectory, fsImpl)) {
        let source
        try {
            source = fsImpl.readFileSync(file, 'utf8')
        }
        catch {
            continue
        }
        for (const call of asyncFfmpegCalls(source))
            evidence.push({ file: path.relative(pluginDirectory, file), call })
        if (evidence.length)
            break
    }
    return evidence
}

function discoverFfmpegPlugins(pluginsRoot, { fsImpl = fs } = {}) {
    let entries
    try {
        entries = fsImpl.readdirSync(pluginsRoot, { withFileTypes: true })
    }
    catch {
        return []
    }
    const found = []
    for (const entry of entries) {
        if (!entry.isDirectory())
            continue
        const directory = path.join(pluginsRoot, entry.name)
        if (pluginLaunchEvidence(directory, fsImpl).length)
            found.push(entry.name)
    }
    return found.sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }))
}

module.exports = {
    stripComments,
    asyncFfmpegCalls,
    pluginLaunchEvidence,
    discoverFfmpegPlugins,
}
