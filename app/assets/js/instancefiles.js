/**
 * Keeps a server's game folder in step with the list the panel sends.
 *
 * The launcher remembers which mods, resource packs and shader packs it installed itself
 * (.rxlauncher-files.json in the game folder). When one of them leaves the server's list
 * (removed, or replaced by a new version with another file name) it is deleted, so the game
 * never starts with two versions of the same mod. Files the player added by hand were never
 * recorded, so they are never touched.
 */
const fs = require('fs-extra')
const path = require('path')

const RECORD = '.rxlauncher-files.json'
const MANAGED_DIRS = ['mods/', 'resourcepacks/', 'shaderpacks/']

/**
 * @param {object} rawServer   Server entry of the distribution.
 * @param {string} instanceDir Game folder of that server.
 * @returns {Promise<string[]>} Relative paths that were removed.
 */
exports.prune = async function(rawServer, instanceDir) {
    const listed = (rawServer.modules || [])
        .filter(m => m && m.type === 'File' && m.artifact && typeof m.artifact.path === 'string')
        .map(m => m.artifact.path.replace(/\\/g, '/'))
        .filter(p => !p.includes('..') && MANAGED_DIRS.some(d => p.startsWith(d)))

    const recordFile = path.join(instanceDir, RECORD)
    let previous = []
    try {
        previous = (await fs.readJson(recordFile)).files || []
    } catch (_e) { /* first launch with this version: nothing recorded yet */ }

    const keep = new Set(listed)
    const removed = []
    // An empty list is never a reason to wipe a folder (panel or node not answering).
    if (listed.length > 0) {
        for (const rel of previous) {
            if (typeof rel !== 'string' || keep.has(rel) || rel.includes('..') || !MANAGED_DIRS.some(d => rel.startsWith(d))) continue
            try {
                await fs.remove(path.join(instanceDir, rel))
                removed.push(rel)
            } catch (_e) { /* in use or already gone */ }
        }
        await fs.outputJson(recordFile, { files: listed })
    }
    return removed
}
