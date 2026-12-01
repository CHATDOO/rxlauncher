const { DistributionAPI, HeliosDistribution } = require('helios-core/common')
const fs = require('fs-extra')
const path = require('path')
const ConfigManager = require('./configmanager')
const LoaderMeta = require('./loadermeta')

// Query the distribution for the player's saved server code.
// No code = public placeholder distribution (no real server is exposed without its code)
const code = (ConfigManager.isLoaded && ConfigManager.isLoaded()) ? ConfigManager.getServerCode() : ''
exports.REMOTE_DISTRO_URL = code
    ? `https://panel.rxcorp.me/api/launcher/distribution/${encodeURIComponent(code)}`
    : 'https://panel.rxcorp.me/api/launcher/distribution'

const api = new DistributionAPI(
    ConfigManager.getLauncherDirectory(),
    null, // Injected forcefully by the preloader.
    null, // Injected forcefully by the preloader.
    exports.REMOTE_DISTRO_URL,
    false
)

// Preserve existing server instances when writing distribution to disk
const originalWrite = api.writeDistributionToDisk.bind(api)
api.writeDistributionToDisk = async function(distribution) {
    try {
        if (await fs.pathExists(this.distroPath)) {
            const existing = await fs.readJson(this.distroPath)
            if (existing && Array.isArray(existing.servers) && Array.isArray(distribution.servers)) {
                const mergedServers = [...existing.servers]
                for (const newServ of distribution.servers) {
                    const idx = mergedServers.findIndex(s => s.id === newServ.id)
                    if (idx >= 0) {
                        mergedServers[idx] = newServ
                    } else {
                        mergedServers.push(newServ)
                    }
                }
                distribution.servers = mergedServers
            }
        }
    } catch (e) {
        // Fallback to normal write if read/merge fails
    }
    await LoaderMeta.apply(distribution, ConfigManager.getCommonDirectory())
    return await originalWrite(distribution)
}

/**
 * Add or update a server instance from Pelican Panel server code
 * Ensures instance directory, config, and distribution are updated in memory and on disk.
 */
api.addServerInstance = async function(targetRaw, serverCode, fullDistroData = null) {
    const launcherDir = ConfigManager.getLauncherDirectory()
    const instanceBaseDir = ConfigManager.getInstanceDirectory()
    const distroFilePath = this.distroPath || path.join(launcherDir, 'distribution.json')

    // Read current raw distribution
    let currentRaw = this.rawDistribution
    if (!currentRaw && (await fs.pathExists(distroFilePath))) {
        try {
            currentRaw = await fs.readJson(distroFilePath)
        } catch (e) {
            currentRaw = null
        }
    }

    if (!currentRaw || !Array.isArray(currentRaw.servers)) {
        currentRaw = {
            version: fullDistroData?.version || '1.0.0',
            rss: fullDistroData?.rss || 'https://rxcorp.me/launcher/distribution/rss.xml',
            discord: fullDistroData?.discord || { clientId: '1086936373057040995', smallImageText: 'RXLauncher', smallImageKey: 'icon' },
            servers: []
        }
    }

    // The Discord application shown in the player's status belongs to the server just refreshed:
    // take the panel's answer, not the block saved from an earlier server.
    if (fullDistroData?.discord?.clientId) {
        currentRaw.discord = fullDistroData.discord
    }

    // Merge server into current servers array
    const existingIndex = currentRaw.servers.findIndex(s => s.id === targetRaw.id)
    if (existingIndex >= 0) {
        currentRaw.servers[existingIndex] = targetRaw
    } else {
        currentRaw.servers.push(targetRaw)
    }

    // Mark as mainServer for active selection
    currentRaw.servers.forEach(s => {
        s.mainServer = (s.id === targetRaw.id)
    })

    // Ensure physical instance directory exists on disk
    const targetInstanceDir = path.join(instanceBaseDir, targetRaw.id)
    await fs.ensureDir(targetInstanceDir)
    await fs.ensureDir(path.join(targetInstanceDir, 'mods'))
    await fs.ensureDir(path.join(targetInstanceDir, 'config'))

    // Write instance metadata file
    const instanceMetaFile = path.join(targetInstanceDir, 'instance.json')
    const instanceMeta = {
        id: targetRaw.id,
        name: targetRaw.name,
        code: serverCode,
        minecraftVersion: targetRaw.minecraftVersion,
        address: targetRaw.address,
        updatedAt: new Date().toISOString()
    }
    await fs.writeJson(instanceMetaFile, instanceMeta, { spaces: 2 })

    // Save updated distribution to disk
    await LoaderMeta.apply(currentRaw, ConfigManager.getCommonDirectory())
    await fs.writeJson(distroFilePath, currentRaw, { spaces: 2 })

    // Force update in-memory distribution models
    this.rawDistribution = currentRaw
    this.distribution = new HeliosDistribution(currentRaw, this.commonDir || ConfigManager.getCommonDirectory(), this.instanceDir || instanceBaseDir)

    const serverObj = this.distribution.getServerById(targetRaw.id)
    if (serverObj) {
        ConfigManager.ensureJavaConfig(targetRaw.id, serverObj.effectiveJavaOptions, ConfigManager.serverRam(targetRaw))
    }
    return serverObj
}

// The panel answers with this entry when no code is given. It is not a real server: the launcher
// keeps it only so the list is never empty, and shows "add your server" instead of it.
exports.PLACEHOLDER_ID = 'rxcorp-mc-default'
const PLACEHOLDER_SERVER = {
    id: exports.PLACEHOLDER_ID,
    name: 'RXCORP',
    description: '',
    icon: 'https://rxcorp.me/launcher/distribution/icon.png',
    version: '1.0.0',
    address: 'rxcorp.me:25565',
    minecraftVersion: '1.20.1',
    javaOptions: { supported: '>=17.0.0 <18.0.0', suggestedMajor: 17 },
    mainServer: true,
    autoconnect: true,
    modules: []
}

/**
 * Take a server out of the player's list. The game folder of the server (worlds, screenshots,
 * settings) stays on disk: typing the code again brings everything back.
 *
 * @returns {Promise<string|null>} id of the server to show next, or null if nothing changed.
 */
api.removeServerInstance = async function(serverId) {
    const instanceBaseDir = ConfigManager.getInstanceDirectory()
    const distroFilePath = this.distroPath || path.join(ConfigManager.getLauncherDirectory(), 'distribution.json')
    const raw = this.rawDistribution || await fs.readJson(distroFilePath)
    if (!raw || !Array.isArray(raw.servers) || serverId === exports.PLACEHOLDER_ID) return null
    if (!raw.servers.some(s => s.id === serverId)) return null

    const instanceFile = path.join(instanceBaseDir, serverId, 'instance.json')
    let removedCode = null
    try { removedCode = (await fs.readJson(instanceFile)).code } catch (_e) { /* no code file */ }
    // Without its code file the server is no longer one of the player's servers at next start.
    await fs.remove(instanceFile)

    raw.servers = raw.servers.filter(s => s.id !== serverId)
    const real = raw.servers.filter(s => s.id !== exports.PLACEHOLDER_ID)
    if (raw.servers.length === 0) raw.servers.push({ ...PLACEHOLDER_SERVER })
    const next = real[0] || raw.servers[0]
    raw.servers.forEach(s => { s.mainServer = (s.id === next.id) })

    // The saved code is the one asked to the panel at every start: it must not be the removed one.
    if (removedCode && String(ConfigManager.getServerCode() || '').toUpperCase() === String(removedCode).toUpperCase()) {
        let nextCode = ''
        try { nextCode = (await fs.readJson(path.join(instanceBaseDir, next.id, 'instance.json'))).code || '' } catch (_e) { /* placeholder */ }
        ConfigManager.setServerCode(nextCode)
    }
    if (ConfigManager.getSelectedServer() === serverId) ConfigManager.setSelectedServer(next.id)
    ConfigManager.save()

    await fs.writeJson(distroFilePath, raw, { spaces: 2 })
    this.rawDistribution = raw
    this.distribution = new HeliosDistribution(raw, this.commonDir || ConfigManager.getCommonDirectory(), this.instanceDir || instanceBaseDir)
    return next.id
}

/**
 * Ask the panel for the current content of one server (files, loader, owner's options) with the
 * code the player entered for it. Called at every Play, so a mod added on the server reaches the
 * players without them typing the code again.
 *
 * @returns {Promise<boolean>} true when the server was refreshed; false when the panel could not
 * be reached or no longer knows it (the last known content is kept).
 */
api.refreshServer = async function(serverId) {
    let code = null
    try {
        code = (await fs.readJson(path.join(ConfigManager.getInstanceDirectory(), serverId, 'instance.json'))).code
    } catch (_e) { /* not a server added by code */ }
    if (!code) return false

    const res = await fetch(`https://panel.rxcorp.me/api/launcher/distribution/${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
    if (!res.ok) return false
    const data = await res.json()
    const fresh = (data.servers || []).find(s => s.id === serverId)
    if (!fresh) return false

    await this.addServerInstance(fresh, code, data)
    return true
}

/**
 * Drop every locally cached server the player has no valid code for.
 * Older builds merged the panel's public listing into distribution.json, so a
 * player could still see other people's servers. Each kept server must have an
 * instance.json with a code that the panel still accepts.
 *
 * @returns {Promise<boolean>} true if the local list changed.
 */
api.pruneUnauthorizedServers = async function() {
    const launcherDir = ConfigManager.getLauncherDirectory()
    const instanceBaseDir = ConfigManager.getInstanceDirectory()
    const distroFilePath = this.distroPath || path.join(launcherDir, 'distribution.json')
    if (!(await fs.pathExists(distroFilePath))) return false

    let raw
    try { raw = await fs.readJson(distroFilePath) } catch (e) { return false }
    if (!raw || !Array.isArray(raw.servers)) return false

    const kept = []
    for (const s of raw.servers) {
        if (s.id === 'rxcorp-mc-default') { kept.push(s); continue }
        let code = null
        try { code = (await fs.readJson(path.join(instanceBaseDir, s.id, 'instance.json'))).code } catch (e) { /* no instance.json */ }
        if (!code) continue
        try {
            const res = await fetch(`https://panel.rxcorp.me/api/launcher/distribution/${encodeURIComponent(code)}`)
            if (res.status === 404 || res.status === 403) continue        // code revoked/invalid
            if (res.ok) {
                const data = await res.json()
                const fresh = (data.servers || [])[0]
                kept.push(fresh && fresh.id === s.id ? Object.assign(fresh, { mainServer: s.mainServer }) : s)
                continue
            }
        } catch (e) { /* offline: keep what the player legitimately synced */ }
        kept.push(s)
    }

    if (kept.length === raw.servers.length && kept.every((s, i) => s.id === raw.servers[i].id)) return false
    raw.servers = kept
    await LoaderMeta.apply(raw, ConfigManager.getCommonDirectory())
    await fs.writeJson(distroFilePath, raw, { spaces: 2 })
    this.rawDistribution = raw
    this.distribution = new HeliosDistribution(raw, this.commonDir || ConfigManager.getCommonDirectory(), this.instanceDir || instanceBaseDir)
    return true
}

exports.DistroAPI = api
