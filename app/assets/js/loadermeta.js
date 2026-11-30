/**
 * Mod loader setup built by the launcher itself, the way PolyMC/Prism do it.
 *
 * The panel only has to say which loader and version a server runs (plus its mod list).
 * Libraries, installer and launch arguments come from the loader's published metadata,
 * so nothing about the launch is hand-written on the panel side.
 */
const fs = require('fs-extra')
const path = require('path')
const crypto = require('crypto')

const META_URL = 'https://meta.prismlauncher.org/v1'
const FORGEWRAPPER_MAIN = 'io.github.zekerzhayard.forgewrapper.installer.Main'

const LOADERS = {
    'net.neoforged:neoforge': {
        kind: 'neoforge',
        uid: 'net.neoforged',
        // 21.1.268 -> meta version 21.1.268, maven version 21.1.268
        metaVersion: v => v,
        installer: v => ({
            path: `net/neoforged/neoforge/${v}/neoforge-${v}-installer.jar`,
            url: `https://maven.neoforged.net/releases/net/neoforged/neoforge/${v}/neoforge-${v}-installer.jar`
        })
    },
    'net.minecraftforge:forge': {
        kind: 'forge',
        uid: 'net.minecraftforge',
        // 1.20.1-47.4.10 -> meta version 47.4.10
        metaVersion: v => (v.includes('-') ? v.split('-')[1] : v),
        installer: v => ({
            path: `net/minecraftforge/forge/${v}/forge-${v}-installer.jar`,
            url: `https://maven.minecraftforge.net/net/minecraftforge/forge/${v}/forge-${v}-installer.jar`
        })
    }
}

/**
 * Loader metadata, from the local cache when present (a published loader version never changes).
 */
async function loadMeta(commonDir, uid, version) {
    const cacheFile = path.join(commonDir, 'meta', uid, `${version}.json`)
    try {
        const cached = await fs.readJson(cacheFile)
        if (cached && Array.isArray(cached.libraries)) return cached
    } catch (_e) { /* not cached yet */ }

    const res = await fetch(`${META_URL}/${uid}/${encodeURIComponent(version)}.json`, { signal: AbortSignal.timeout(10000) })
    if (!res.ok) throw new Error(`Loader metadata ${uid} ${version}: HTTP ${res.status}`)
    const meta = await res.json()
    if (!meta || !Array.isArray(meta.libraries)) throw new Error(`Loader metadata ${uid} ${version}: unexpected content`)
    await fs.outputJson(cacheFile, meta)
    return meta
}

/**
 * Keep only the loader's own options (--launchTarget, --fml.*); the launcher adds the usual
 * Minecraft ones (username, gameDir...) itself.
 */
function loaderGameArgs(minecraftArguments) {
    const tokens = String(minecraftArguments || '').trim().split(/\s+/)
    const args = []
    for (let i = 0; i < tokens.length - 1; i++) {
        if (tokens[i] === '--launchTarget' || tokens[i].startsWith('--fml.')) {
            args.push(tokens[i], tokens[++i])
        }
    }
    return args
}

function librarySubModules(entries, classpath) {
    const out = []
    for (const lib of entries || []) {
        const art = (lib.downloads && lib.downloads.artifact) || {}
        if (!lib.name || !art.url) continue
        const parts = lib.name.split(':')
        const sub = {
            id: lib.name,
            name: parts.length >= 2 ? parts[1] : lib.name,
            type: 'Library',
            classpath,
            artifact: { size: Number(art.size) || 0, url: art.url }
        }
        if (art.path) sub.artifact.path = art.path
        out.push(sub)
    }
    return out
}

/**
 * Rebuild one server's Forge/NeoForge module from the loader metadata.
 * Returns false (server left as the panel sent it) when the loader is not one we handle.
 */
async function applyToServer(rawServer, commonDir) {
    if (!rawServer || !Array.isArray(rawServer.modules)) return false
    const mod = rawServer.modules.find(m => m && m.type === 'ForgeHosted' && typeof m.id === 'string')
    if (!mod) return false

    const [group, artifact, mavenVersion] = mod.id.split(':')
    const loader = LOADERS[`${group}:${artifact}`]
    if (!loader || !mavenVersion) return false

    const version = loader.metaVersion(mavenVersion)
    const meta = await loadMeta(commonDir, loader.uid, version)
    // Old Forge (before 1.13) starts differently and does not go through ForgeWrapper.
    if (meta.mainClass !== FORGEWRAPPER_MAIN) return false

    const gameArgs = loaderGameArgs(meta.minecraftArguments)
    if (!gameArgs.includes('--launchTarget')) return false

    const mc = rawServer.minecraftVersion
    const installer = loader.installer(mavenVersion)
    const manifestId = `${mc}-${loader.kind}-${version}`
    const manifest = {
        id: manifestId,
        inheritsFrom: mc,
        mainClass: meta.mainClass,
        arguments: {
            game: gameArgs,
            jvm: [
                '-Dforgewrapper.librariesDir=${library_directory}',
                '-Dforgewrapper.installer=${library_directory}/' + installer.path,
                '-Dforgewrapper.minecraft=${library_directory}/../versions/' + mc + '/' + mc + '.jar'
            ]
        },
        libraries: []
    }

    // The manifest is written here, so the file check finds it valid and never downloads one.
    const manifestJson = JSON.stringify(manifest)
    await fs.outputFile(path.join(commonDir, 'versions', manifestId, `${manifestId}.json`), manifestJson)

    const installerEntry = (meta.mavenFiles || []).find(f => String(f.name || '').includes('installer'))
    const installerSize = Number(installerEntry && installerEntry.downloads && installerEntry.downloads.artifact && installerEntry.downloads.artifact.size) || 0

    mod.artifact = Object.assign({}, mod.artifact, installer, installerSize ? { size: installerSize } : {})
    mod.subModules = [
        {
            id: manifestId,
            name: `${meta.name || loader.kind} (${version})`,
            type: 'VersionManifest',
            artifact: {
                size: Buffer.byteLength(manifestJson),
                MD5: crypto.createHash('md5').update(manifestJson).digest('hex'),
                url: `${META_URL}/${loader.uid}/${encodeURIComponent(version)}.json`
            }
        },
        ...librarySubModules(meta.libraries, true),
        ...librarySubModules(meta.mavenFiles, false)
    ]
    return true
}

/**
 * Apply to every server of a raw distribution, in place. A server whose metadata cannot be
 * read (offline, first time) keeps what the panel sent.
 */
exports.apply = async function(rawDistribution, commonDir, logger = console) {
    if (!rawDistribution || !Array.isArray(rawDistribution.servers)) return
    for (const server of rawDistribution.servers) {
        try {
            await applyToServer(server, commonDir)
        } catch (err) {
            logger.warn(`Loader metadata unavailable for ${server && server.id}, keeping the panel's setup.`, err)
        }
    }
}

exports.loaderGameArgs = loaderGameArgs
