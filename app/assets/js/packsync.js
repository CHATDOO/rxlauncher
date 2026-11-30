/**
 * Installs the pack's scripts and settings prepared by the server owner on the panel.
 *
 * A modded server only lets a player in when the player's game has the same scripts (KubeJS
 * creates items and blocks) and settings as the server. The panel offers them as archives with
 * a revision number; they are installed again each time that number changes.
 */
const fs = require('fs-extra')
const path = require('path')
const os = require('os')
const { pipeline } = require('stream/promises')

const RECORD = '.rxlauncher-pack.json'
// Root archive: only these folders. The "config" archive goes under config/ whatever it holds.
const ROOT_FOLDERS = ['kubejs', 'defaultconfigs']
// kubejs sub-folders the server owns: replaced as a whole so a deleted script does not linger.
const REPLACED_KUBEJS = ['startup_scripts', 'server_scripts', 'data', 'assets']

async function download(url, file) {
    const got = require('got')
    await pipeline(got.stream(url, { timeout: { request: 600000 }, retry: { limit: 2 } }), fs.createWriteStream(file))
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
            onProgress('download', i, pack.parts.length)
            const file = path.join(tmpDir, `part-${i}.zip`)
            await download(part.url, file)
            archives.push({ zip: new AdmZip(file), into: part.into })
        }

        onProgress('install', 0, 1)
        for (const { zip, into } of archives) {
            const base = path.join(instanceDir, into)
            const entries = zip.getEntries().filter(entry => {
                const name = entry.entryName.replace(/\\/g, '/')
                if (name.startsWith('/') || name.split('/').includes('..')) return false
                return into !== '' || ROOT_FOLDERS.includes(name.split('/')[0])
            })

            if (into === '') {
                for (const folder of REPLACED_KUBEJS) {
                    if (entries.some(entry => entry.entryName.replace(/\\/g, '/').startsWith(`kubejs/${folder}/`))) {
                        await fs.remove(path.join(instanceDir, 'kubejs', folder))
                    }
                }
            }

            for (const entry of entries) {
                const target = path.join(base, entry.entryName)
                if (!target.startsWith(base + path.sep)) continue
                if (entry.isDirectory) {
                    await fs.ensureDir(target)
                } else {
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
