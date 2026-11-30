/**
 * Installs the pack's scripts and settings prepared by the server owner on the panel.
 *
 * A modded server only lets a player in when the player's game has the same scripts (KubeJS
 * creates items and blocks) and settings as the server. The panel lists archives with a
 * revision; they are installed again each time the revision changes:
 *  - the original modpack's archive (its "overrides" folder: the complete player set), then
 *  - the server's own scripts and settings on top, so what the owner changed wins.
 */
const fs = require('fs-extra')
const path = require('path')
const os = require('os')
const { pipeline } = require('stream/promises')

const RECORD = '.rxlauncher-pack.json'
// Server archives: only these root folders ("config" archives go under config/ whatever they hold).
const ROOT_FOLDERS = ['kubejs', 'defaultconfigs']
// kubejs sub-folders owned by the pack: replaced as a whole so a deleted script does not linger.
const REPLACED_KUBEJS = ['startup_scripts', 'server_scripts', 'client_scripts', 'data', 'assets']
// The player's own choices: installed once from the pack, never overwritten afterwards.
const KEEP_IF_PRESENT = ['options.txt', 'servers.dat', 'optionsof.txt', 'optionsshaders.txt']

async function download(url, file) {
    const got = require('got')
    await pipeline(got.stream(url, { timeout: { request: 900000 }, retry: { limit: 2 } }), fs.createWriteStream(file))
}

/**
 * Path of an archive entry inside the game folder, or null when the entry is not for us.
 * part.strip keeps only the entries under that folder of the archive (a modpack's "overrides/").
 */
function entryPath(entryName, part) {
    let name = entryName.replace(/\\/g, '/')
    if (part.strip) {
        if (!name.startsWith(part.strip)) return null
        name = name.substring(part.strip.length)
    }
    if (name === '' || name.startsWith('/') || name.split('/').includes('..')) return null
    if (!part.strip && part.into === '' && !ROOT_FOLDERS.includes(name.split('/')[0])) return null
    return name
}

/**
 * @param {object} rawServer   Server entry of the distribution (reads rawServer.rx.pack).
 * @param {string} instanceDir Game folder of that server.
 * @param {(step: string, done: number, total: number) => void} [onProgress] step: 'download' | 'install'
 * @returns {Promise<boolean>} true when something was installed.
 */
exports.sync = async function(rawServer, instanceDir, onProgress = () => {}) {
    const pack = rawServer && rawServer.rx && rawServer.rx.pack
    if (!pack || !pack.revision || !Array.isArray(pack.parts) || pack.parts.length === 0) return false

    const recordFile = path.join(instanceDir, RECORD)
    try {
        if ((await fs.readJson(recordFile)).revision === pack.revision) return false
    } catch (_e) { /* never installed */ }

    const AdmZip = require('adm-zip')
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rxlauncher-pack-'))
    try {
        // Everything is downloaded before anything is replaced.
        const archives = []
        for (const [i, part] of pack.parts.entries()) {
            if (typeof part.url !== 'string' || !part.url.startsWith('https://')) throw new Error('Unexpected pack address')
            if (part.into !== '' && part.into !== 'config') throw new Error('Unexpected pack destination')
            if (part.strip != null && (typeof part.strip !== 'string' || !/^[A-Za-z0-9_-]+\/$/.test(part.strip))) throw new Error('Unexpected pack folder')
            onProgress('download', i, pack.parts.length)
            const file = path.join(tmpDir, `part-${i}.zip`)
            await download(part.url, file)
            const zip = new AdmZip(file)
            const entries = []
            for (const entry of zip.getEntries()) {
                const name = entryPath(entry.entryName, part)
                if (name != null) entries.push({ entry, name: path.posix.join(part.into, name) })
            }
            archives.push(entries)
        }

        onProgress('install', 0, 1)

        // Pack-owned script folders present in any archive are emptied once, then refilled in order.
        for (const folder of REPLACED_KUBEJS) {
            if (archives.some(entries => entries.some(e => e.name.startsWith(`kubejs/${folder}/`)))) {
                await fs.remove(path.join(instanceDir, 'kubejs', folder))
            }
        }

        for (const entries of archives) {
            for (const { entry, name } of entries) {
                const target = path.join(instanceDir, name)
                if (!target.startsWith(instanceDir + path.sep)) continue
                if (entry.isDirectory) {
                    await fs.ensureDir(target)
                } else if (!(KEEP_IF_PRESENT.includes(name) && await fs.pathExists(target))) {
                    await fs.outputFile(target, entry.getData())
                }
            }
        }

        await fs.outputJson(recordFile, { revision: pack.revision })
        return true
    } finally {
        await fs.remove(tmpDir).catch(() => {})
    }
}
