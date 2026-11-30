/**
 * Script for landing.ejs
 */
// Requirements
const { URL }                 = require('url')
const {
    MojangRestAPI,
    getServerStatus
}                             = require('helios-core/mojang')
const {
    RestResponseStatus,
    isDisplayableError,
    validateLocalFile
}                             = require('helios-core/common')
const {
    FullRepair,
    DistributionIndexProcessor,
    MojangIndexProcessor,
    downloadFile
}                             = require('helios-core/dl')
const {
    validateSelectedJvm,
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    discoverBestJvmInstallation,
    latestOpenJDK,
    extractJdk
}                             = require('helios-core/java')

// Internal Requirements
const DiscordWrapper          = require('./assets/js/discordwrapper')
const ProcessBuilder          = require('./assets/js/processbuilder')

// Launch Elements
const launch_content          = document.getElementById('launch_content')
const launch_details          = document.getElementById('launch_details')
const launch_progress         = document.getElementById('launch_progress')
const launch_progress_label   = document.getElementById('launch_progress_label')
const launch_details_text     = document.getElementById('launch_details_text')
const server_selection_button = document.getElementById('server_selection_button')
const user_text               = document.getElementById('user_text')

const loggerLanding = LoggerUtil.getLogger('Landing')

/* Launch Progress Wrapper Functions */

/**
 * Show/hide the loading area.
 * 
 * @param {boolean} loading True if the loading area should be shown, otherwise false.
 */
function toggleLaunchArea(loading){
    if(loading){
        launch_details.style.display = 'flex'
        launch_content.style.display = 'none'
    } else {
        launch_details.style.display = 'none'
        launch_content.style.display = 'inline-flex'
    }
}

/**
 * Set the details text of the loading area.
 * 
 * @param {string} details The new text for the loading details.
 */
function setLaunchDetails(details){
    launch_details_text.innerHTML = details
}

/**
 * Set the value of the loading progress bar and display that value.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setLaunchPercentage(percent){
    launch_progress.setAttribute('max', 100)
    launch_progress.setAttribute('value', percent)
    launch_progress_label.innerHTML = percent + '%'
}

/**
 * Set the value of the OS progress bar and display that on the UI.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setDownloadPercentage(percent){
    remote.getCurrentWindow().setProgressBar(percent/100)
    setLaunchPercentage(percent)
}

/**
 * Enable or disable the launch button.
 * 
 * @param {boolean} val True to enable, false to disable.
 */
function setLaunchEnabled(val){
    document.getElementById('launch_button').disabled = !val
}

// Bind launch button
document.getElementById('launch_button').addEventListener('click', async e => {
    loggerLanding.info('Launching game..')
    try {
        const servId = ConfigManager.getSelectedServer()
        const distro = await DistroAPI.getDistribution()
        const server = distro.getServerById(servId) || distro.getMainServer()
        if (server) {
            ConfigManager.ensureJavaConfig(servId, server.effectiveJavaOptions, ConfigManager.serverRam(server.rawServer))
        }
        const jExe = ConfigManager.getJavaExecutable(servId)
        if(jExe == null){
            await asyncSystemScan(server.effectiveJavaOptions)
        } else {

            setLaunchDetails(Lang.queryJS('landing.launch.pleaseWait'))
            toggleLaunchArea(true)
            setLaunchPercentage(0, 100)

            const details = await validateSelectedJvm(ensureJavaDirIsRoot(jExe), server.effectiveJavaOptions.supported)
            if(details != null){
                loggerLanding.info('Jvm Details', details)
                await dlAsync()

            } else {
                await asyncSystemScan(server.effectiveJavaOptions)
            }
        }
    } catch(err) {
        loggerLanding.error('Unhandled error in during launch process.', err)
        showLaunchFailure(Lang.queryJS('landing.launch.failureTitle'), Lang.queryJS('landing.launch.failureText'))
    }
})

// Bind settings button
document.getElementById('settingsMediaButton').onclick = async e => {
    try {
        await prepareSettings()
    } catch(err) {
        loggerLanding.error('Error preparing settings:', err)
    }
    switchView(getCurrentView(), VIEWS.settings)
}

// Bind avatar overlay button.
document.getElementById('avatarOverlay').onclick = async e => {
    try {
        await prepareSettings()
    } catch(err) {
        loggerLanding.error('Error preparing settings:', err)
    }
    switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
        settingsNavItemListener(document.getElementById('settingsNavAccount'), false)
    })
}

// Bind selected account
function updateSelectedAccount(authUser){
    let username = Lang.queryJS('landing.selectedAccount.noAccountSelected')
    if(authUser != null){
        if(authUser.displayName != null){
            username = authUser.displayName
        }
        if(authUser.uuid != null){
            const avatarEl = document.getElementById('avatarContainer')
            require('./assets/js/skinhead').headFor(authUser, 128).then(url => {
                if (url && ConfigManager.getSelectedAccount()?.uuid === authUser.uuid) {
                    avatarEl.style.backgroundImage = `url('${url}')`
                }
            })
        }
    }
    user_text.innerHTML = username
}
updateSelectedAccount(ConfigManager.getSelectedAccount())

// Bind selected server
// The entry the panel gives when the player has no server code yet: not a real server.
function rxIsPlaceholder(serv){
    return serv != null && serv.rawServer.id === 'rxcorp-mc-default'
}

function updateSelectedServer(serv){
    if(getCurrentView() === VIEWS.settings){
        fullSettingsSave()
    }
    ConfigManager.setSelectedServer(serv != null ? serv.rawServer.id : null)
    ConfigManager.save()
    // No server yet: ask for a code instead of offering to play on a server that does not exist.
    const noServer = serv == null || rxIsPlaceholder(serv)
    document.getElementById('landingContainer').classList.toggle('rx4-no-server', noServer)
    server_selection_button.textContent = noServer ? Lang.queryJS('rx.noServer.title') : serv.rawServer.name
    const rxMeta = document.getElementById('rxServerMeta')
    if (rxMeta) {
        // "Serveur Pelican towhee (Forge 1.21)" -> "Forge 1.21"; fallback to the MC version
        const m = !noServer ? /\(([^)]+)\)\s*$/.exec(serv.rawServer.description || '') : null
        rxMeta.textContent = noServer ? Lang.queryJS('rx.noServer.hint') : (m ? m[1] : `Minecraft ${serv.rawServer.minecraftVersion}`)
    }
    if(getCurrentView() === VIEWS.settings){
        animateSettingsTabRefresh()
    }
    refreshPlayMode(serv)
    setLaunchEnabled(!noServer)
}

// Multiplayer / Solo choice next to the Play button. Multiplayer joins the server when the game
// starts; Solo opens the game without connecting. A server owner can switch Solo off.
const rxPlayMode = document.getElementById('rxPlayMode')
let rxPlayModeServer = null
function refreshPlayMode(serv = rxPlayModeServer){
    rxPlayModeServer = serv
    const soloAllowed = !(serv != null && serv.rawServer.rx && serv.rawServer.rx.allowSolo === false)
    const multi = !soloAllowed || ConfigManager.getAutoConnect()
    for(const button of rxPlayMode.querySelectorAll('button[data-mode]')){
        const isMulti = button.dataset.mode === 'multi'
        button.classList.toggle('active', isMulti === multi)
        button.disabled = !isMulti && !soloAllowed
    }
}
rxPlayMode.addEventListener('click', e => {
    const button = e.target.closest('button[data-mode]')
    if(button == null || button.disabled) return
    ConfigManager.setAutoConnect(button.dataset.mode === 'multi')
    ConfigManager.save()
    refreshPlayMode()
})
// The same value can be changed in the settings.
window.addEventListener('focus', () => refreshPlayMode())

// Real text is set in uibinder.js on distributionIndexDone.
server_selection_button.innerHTML = '&#8226; ' + Lang.queryJS('landing.selectedServer.loading')
server_selection_button.onclick = async e => {
    e.target.blur()
    await toggleServerSelection(true)
}

// Update Mojang Status Color
const refreshMojangStatuses = async function(){
    loggerLanding.info('Refreshing Mojang Statuses..')

    let status = 'grey'
    let tooltipEssentialHTML = ''
    let tooltipNonEssentialHTML = ''

    const response = await MojangRestAPI.status()
    let statuses
    if(response.responseStatus === RestResponseStatus.SUCCESS) {
        statuses = response.data
    } else {
        loggerLanding.warn('Unable to refresh Mojang service status.')
        statuses = MojangRestAPI.getDefaultStatuses()
    }
    
    greenCount = 0
    greyCount = 0

    for(let i=0; i<statuses.length; i++){
        const service = statuses[i]

        const tooltipHTML = `<div class="mojangStatusContainer">
            <span class="mojangStatusIcon" style="color: ${MojangRestAPI.statusToHex(service.status)};">&#8226;</span>
            <span class="mojangStatusName">${service.name}</span>
        </div>`
        if(service.essential){
            tooltipEssentialHTML += tooltipHTML
        } else {
            tooltipNonEssentialHTML += tooltipHTML
        }

        if(service.status === 'yellow' && status !== 'red'){
            status = 'yellow'
        } else if(service.status === 'red'){
            status = 'red'
        } else {
            if(service.status === 'grey'){
                ++greyCount
            }
            ++greenCount
        }

    }

    if(greenCount === statuses.length){
        if(greyCount === statuses.length){
            status = 'grey'
        } else {
            status = 'green'
        }
    }
    
    document.getElementById('mojangStatusEssentialContainer').innerHTML = tooltipEssentialHTML
    document.getElementById('mojangStatusNonEssentialContainer').innerHTML = tooltipNonEssentialHTML
    document.getElementById('mojang_status_icon').style.color = MojangRestAPI.statusToHex(status)
}

const refreshServerStatus = async (fade = false) => {
    loggerLanding.info('Refreshing Server Status')
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    if(serv == null || rxIsPlaceholder(serv)) return

    let pLabel = Lang.queryJS('landing.serverStatus.server')
    let pVal = Lang.queryJS('landing.serverStatus.offline')

    try {

        const servStat = await getServerStatus(47, serv.hostname, serv.port)
        console.log(servStat)
        pLabel = Lang.queryJS('landing.serverStatus.players')
        pVal = servStat.players.online + '/' + servStat.players.max

    } catch (err) {
        loggerLanding.warn('Unable to refresh server status, assuming offline.')
        loggerLanding.debug(err)
    }
    if(fade){
        $('#server_status_wrapper').fadeOut(250, () => {
            document.getElementById('landingPlayerLabel').innerHTML = pLabel
            document.getElementById('player_count').innerHTML = pVal
            $('#server_status_wrapper').fadeIn(500)
        })
    } else {
        document.getElementById('landingPlayerLabel').innerHTML = pLabel
        document.getElementById('player_count').innerHTML = pVal
    }
    
}

refreshMojangStatuses()
// Server Status is refreshed in uibinder.js on distributionIndexDone.

// Refresh statuses every hour. The status page itself refreshes every day so...
let mojangStatusListener = setInterval(() => refreshMojangStatuses(true), 60*60*1000)
// Set refresh rate to once every 5 minutes.
let serverStatusListener = setInterval(() => refreshServerStatus(true), 300000)

/**
 * Shows an error overlay, toggles off the launch area.
 * 
 * @param {string} title The overlay title.
 * @param {string} desc The overlay description.
 */
function showLaunchFailure(title, desc){
    setOverlayContent(
        title,
        desc,
        Lang.queryJS('landing.launch.okay')
    )
    setOverlayHandler(null)
    toggleOverlay(true)
    toggleLaunchArea(false)
}

/* System (Java) Scan */

/**
 * Asynchronously scan the system for valid Java installations.
 * 
 * @param {boolean} launchAfter Whether we should begin to launch after scanning. 
 */
async function asyncSystemScan(effectiveJavaOptions, launchAfter = true){

    setLaunchDetails(Lang.queryJS('landing.systemScan.checking'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)

    const jvmDetails = await discoverBestJvmInstallation(
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.supported
    )

    if(jvmDetails == null) {
        // If the result is null, no valid Java installation was found.
        // Show this information to the user.
        setOverlayContent(
            Lang.queryJS('landing.systemScan.noCompatibleJava'),
            Lang.queryJS('landing.systemScan.installJavaMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
            Lang.queryJS('landing.systemScan.installJava'),
            Lang.queryJS('landing.systemScan.installJavaManually')
        )
        setOverlayHandler(() => {
            setLaunchDetails(Lang.queryJS('landing.systemScan.javaDownloadPrepare'))
            toggleOverlay(false)
            
            try {
                downloadJava(effectiveJavaOptions, launchAfter)
            } catch(err) {
                loggerLanding.error('Unhandled error in Java Download', err)
                showLaunchFailure(Lang.queryJS('landing.systemScan.javaDownloadFailureTitle'), Lang.queryJS('landing.systemScan.javaDownloadFailureText'))
            }
        })
        setDismissHandler(() => {
            $('#overlayContent').fadeOut(250, () => {
                //$('#overlayDismiss').toggle(false)
                setOverlayContent(
                    Lang.queryJS('landing.systemScan.javaRequired', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredDismiss'),
                    Lang.queryJS('landing.systemScan.javaRequiredCancel')
                )
                setOverlayHandler(() => {
                    toggleLaunchArea(false)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false, true)

                    asyncSystemScan(effectiveJavaOptions, launchAfter)
                })
                $('#overlayContent').fadeIn(250)
            })
        })
        toggleOverlay(true, true)
    } else {
        // Java installation found, use this to launch the game.
        const javaExec = javaExecFromRoot(jvmDetails.path)
        ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), javaExec)
        ConfigManager.save()

        // We need to make sure that the updated value is on the settings UI.
        // Just incase the settings UI is already open.
        settingsJavaExecVal.value = javaExec
        await populateJavaExecDetails(settingsJavaExecVal.value)

        // TODO Callback hell, refactor
        // TODO Move this out, separate concerns.
        if(launchAfter){
            await dlAsync()
        }
    }

}

async function downloadJava(effectiveJavaOptions, launchAfter = true) {

    // TODO Error handling.
    // asset can be null.
    const asset = await latestOpenJDK(
        effectiveJavaOptions.suggestedMajor,
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.distribution)

    if(asset == null) {
        throw new Error(Lang.queryJS('landing.downloadJava.findJdkFailure'))
    }

    let received = 0
    await downloadFile(asset.url, asset.path, ({ transferred }) => {
        received = transferred
        setDownloadPercentage(Math.trunc((transferred/asset.size)*100))
    })
    setDownloadPercentage(100)

    if(received != asset.size) {
        loggerLanding.warn(`Java Download: Expected ${asset.size} bytes but received ${received}`)
        if(!await validateLocalFile(asset.path, asset.algo, asset.hash)) {
            log.error(`Hashes do not match, ${asset.id} may be corrupted.`)
            // Don't know how this could happen, but report it.
            throw new Error(Lang.queryJS('landing.downloadJava.javaDownloadCorruptedError'))
        }
    }

    // Extract
    // Show installing progress bar.
    remote.getCurrentWindow().setProgressBar(2)

    // Wait for extration to complete.
    const eLStr = Lang.queryJS('landing.downloadJava.extractingJava')
    let dotStr = ''
    setLaunchDetails(eLStr)
    const extractListener = setInterval(() => {
        if(dotStr.length >= 3){
            dotStr = ''
        } else {
            dotStr += '.'
        }
        setLaunchDetails(eLStr + dotStr)
    }, 750)

    const newJavaExec = await extractJdk(asset.path)

    // Extraction complete, remove the loading from the OS progress bar.
    remote.getCurrentWindow().setProgressBar(-1)

    // Extraction completed successfully.
    ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), newJavaExec)
    ConfigManager.save()

    clearInterval(extractListener)
    setLaunchDetails(Lang.queryJS('landing.downloadJava.javaInstalled'))

    // TODO Callback hell
    // Refactor the launch functions
    asyncSystemScan(effectiveJavaOptions, launchAfter)

}

// Keep reference to Minecraft Process
let proc
// Is DiscordRPC enabled
let hasRPC = false
// Joined server regex
// Change this if your server uses something different.
const GAME_JOINED_REGEX = /\[.+\]: Sound engine started/
const GAME_LAUNCH_REGEX = /(?:MinecraftForge .+ Initialized|ModLauncher .+ starting|Loading Minecraft .+ with Fabric Loader|Backend library: LWJGL|Setting user: |OpenAL initialized|Sound engine started|Environment: Environment\[|Loaded \d+ mods|LWJGL Version:)/i
const MIN_LINGER = 4000

async function dlAsync(login = true) {

    // Login parameter is temporary for debug purposes. Allows testing the validation/downloads without
    // launching the game.

    const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')

    setLaunchDetails(Lang.queryJS('landing.dlAsync.loadingServerInfo'))

    let distro

    try {
        distro = await DistroAPI.refreshDistributionOrFallback()
        onDistroRefresh(distro)
    } catch(err) {
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.fatalError'), Lang.queryJS('landing.dlAsync.unableToLoadDistributionIndex'))
        return
    }

    // Current files and options of the selected server, straight from the panel.
    try {
        if(await DistroAPI.refreshServer(ConfigManager.getSelectedServer())){
            distro = await DistroAPI.getDistribution()
            onDistroRefresh(distro)
        }
    } catch(err) {
        loggerLaunchSuite.warn('Could not refresh the server from the panel, using the last known content.', err)
    }

    const serv = distro.getServerById(ConfigManager.getSelectedServer())

    if(login) {
        if(ConfigManager.getSelectedAccount() == null){
            loggerLanding.error('You must be logged into an account.')
            return
        }
    }

    const rx = serv.rawServer.rx || {}

    // Maintenance switched on by the server owner: nothing is downloaded or started.
    if(rx.maintenance && rx.maintenance.on){
        const note = document.createElement('span')
        note.textContent = rx.maintenance.message || Lang.queryJS('rx.maintenance.text')
        showLaunchFailure(Lang.queryJS('rx.maintenance.title'), note.innerHTML)
        return
    }

    // Drop the files this launcher installed that the server no longer lists (removed or replaced mods).
    if(ConfigManager.getCleanRemovedFiles()) try {
        const removed = await require('./assets/js/instancefiles').prune(serv.rawServer, require('path').join(ConfigManager.getInstanceDirectory(), serv.rawServer.id))
        if(removed.length > 0) loggerLaunchSuite.info(`Removed ${removed.length} file(s) no longer on the server's list.`, removed)
    } catch(err) {
        loggerLaunchSuite.warn('Could not clean the files no longer listed.', err)
    }

    setLaunchDetails(Lang.queryJS('landing.dlAsync.pleaseWait'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)

    // Scripts and settings of the pack (same as the server's, or the server refuses the player).
    try {
        const installed = await require('./assets/js/packsync').sync(serv.rawServer, require('path').join(ConfigManager.getInstanceDirectory(), serv.rawServer.id), (step, done, total) => {
            setLaunchDetails(Lang.queryJS(`rx.pack.${step}`))
            setLaunchPercentage(step === 'download' ? Math.round((done / total) * 80) : 90)
        })
        if(installed) loggerLaunchSuite.info('Pack scripts and settings installed.')
    } catch(err) {
        loggerLaunchSuite.error('Could not install the pack scripts and settings.', err)
        showLaunchFailure(Lang.queryJS('rx.pack.failedTitle'), Lang.queryJS('rx.pack.failedText'))
        return
    }
    setLaunchDetails(Lang.queryJS('landing.dlAsync.pleaseWait'))
    setLaunchPercentage(0, 100)

    const fullRepairModule = new FullRepair(
        ConfigManager.getCommonDirectory(),
        ConfigManager.getInstanceDirectory(),
        ConfigManager.getLauncherDirectory(),
        ConfigManager.getSelectedServer(),
        DistroAPI.isDevMode()
    )

    fullRepairModule.spawnReceiver()

    fullRepairModule.childProcess.on('error', (err) => {
        loggerLaunchSuite.error('Error during launch', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), err.message || Lang.queryJS('landing.dlAsync.errorDuringLaunchText'))
    })
    fullRepairModule.childProcess.on('close', (code, _signal) => {
        if(code !== 0){
            loggerLaunchSuite.error(`Full Repair Module exited with code ${code}, assuming error.`)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
        }
    })

    loggerLaunchSuite.info('Validating files.')
    setLaunchDetails(Lang.queryJS('landing.dlAsync.validatingFileIntegrity'))
    let invalidFileCount = 0
    try {
        invalidFileCount = await fullRepairModule.verifyFiles(percent => {
            setLaunchPercentage(percent)
        })
        setLaunchPercentage(100)
    } catch (err) {
        loggerLaunchSuite.error('Error during file validation.')
        showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileVerificationTitle'), err.displayable || Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
        return
    }
    

    if(invalidFileCount > 0) {
        loggerLaunchSuite.info('Downloading files.')
        setLaunchDetails(Lang.queryJS('landing.dlAsync.downloadingFiles'))
        setLaunchPercentage(0)
        try {
            await fullRepairModule.download(percent => {
                setDownloadPercentage(percent)
            })
            setDownloadPercentage(100)
        } catch(err) {
            loggerLaunchSuite.error('Error during file download.')
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileDownloadTitle'), err.displayable || Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
            return
        }
    } else {
        loggerLaunchSuite.info('No invalid files, skipping download.')
    }

    // Remove download bar.
    remote.getCurrentWindow().setProgressBar(-1)

    fullRepairModule.destroyReceiver()

    setLaunchDetails(Lang.queryJS('landing.dlAsync.preparingToLaunch'))

    const mojangIndexProcessor = new MojangIndexProcessor(
        ConfigManager.getCommonDirectory(),
        serv.rawServer.minecraftVersion)
    const distributionIndexProcessor = new DistributionIndexProcessor(
        ConfigManager.getCommonDirectory(),
        distro,
        serv.rawServer.id
    )

    const modLoaderData = await distributionIndexProcessor.loadModLoaderVersionJson(serv)
    const versionData = await mojangIndexProcessor.getVersionJson()

    if(login) {
        const authUser = ConfigManager.getSelectedAccount()
        loggerLaunchSuite.info(`Sending selected account (${authUser.displayName}) to ProcessBuilder.`)
        let pb = new ProcessBuilder(serv, versionData, modLoaderData, authUser, remote.app.getVersion())
        setLaunchDetails(Lang.queryJS('landing.dlAsync.launchingGame'))

        const SERVER_JOINED_REGEX = new RegExp(`\\[.+\\]: \\[CHAT\\] ${authUser.displayName} joined the game`)

        let launchFinished = false
        let launchSafetyTimeout = null

        const onLoadComplete = () => {
            if(launchFinished) return
            launchFinished = true
            if(launchSafetyTimeout){
                clearTimeout(launchSafetyTimeout)
                launchSafetyTimeout = null
            }
            toggleLaunchArea(false)
            if(hasRPC && proc && proc.stdout){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.loading'))
                proc.stdout.on('data', gameStateChange)
            }
            if(proc && proc.stdout){
                proc.stdout.removeListener('data', tempListener)
            }
            if(proc && proc.stderr){
                proc.stderr.removeListener('data', gameErrorListener)
            }
        }
        const start = Date.now()

        // Attach a temporary listener to the client output.
        // Will wait for a certain bit of text meaning that
        // the client application has started, and we can hide
        // the progress bar stuff.
        const tempListener = function(data){
            const str = data ? data.toString() : ''
            const lines = str.trim().split(/\r?\n/)
            for(const line of lines){
                if(GAME_LAUNCH_REGEX.test(line)){
                    const diff = Date.now()-start
                    if(diff < MIN_LINGER) {
                        setTimeout(onLoadComplete, MIN_LINGER-diff)
                    } else {
                        onLoadComplete()
                    }
                    return
                }
            }
        }

        // Listener for Discord RPC.
        const gameStateChange = function(data){
            const str = data ? data.toString() : ''
            const lines = str.trim().split(/\r?\n/)
            for(const line of lines){
                if(SERVER_JOINED_REGEX.test(line)){
                    DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joined'))
                } else if(GAME_JOINED_REGEX.test(line)){
                    DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joining'))
                }
            }
        }

        const gameErrorListener = function(data){
            const str = data ? data.toString() : ''
            if(str.indexOf('Could not find or load main class net.minecraft.launchwrapper.Launch') > -1){
                loggerLaunchSuite.error('Game launch failed, LaunchWrapper was not downloaded properly.')
                showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.launchWrapperNotDownloaded'))
            }
        }

        try {
            // Build Minecraft process.
            proc = pb.build()
            if (window.rxBackdrop) window.rxBackdrop.pause() // no video decoding while the game runs
            if(ConfigManager.getMinimizeOnLaunch()) remote.getCurrentWindow().minimize()

            // Restart asked by the server owner (after a mod update): warn, then close the game and
            // start it again so the new files get installed. Only in multiplayer: closing a solo
            // world from outside could lose the last minutes played.
            const playsOnServer = rx.allowSolo === false || ConfigManager.getAutoConnect()
            let restartTimer = null
            let restartAsked = false
            const stopServerWatch = require('./assets/js/serverwatch').watch(rx.state, restart => {
                if(proc == null) return
                const note = document.createElement('span')
                if(!playsOnServer || !ConfigManager.getAcceptServerRestart()){
                    note.textContent = restart.message || Lang.queryJS('rx.restart.notice')
                } else {
                    note.textContent = (restart.message ? restart.message + ' ' : '') + Lang.queryJS('rx.restart.text', { seconds: restart.delay })
                    restartTimer = setTimeout(() => {
                        restartAsked = true
                        loggerLaunchSuite.info('Restart asked by the server: closing the game.')
                        if(proc != null) proc.kill()
                    }, restart.delay * 1000)
                }
                setOverlayContent(Lang.queryJS('rx.restart.title'), note.innerHTML, Lang.queryJS('rx.restart.okay'))
                setOverlayHandler(null)
                toggleOverlay(true)
            })

            // Safety timeout: restore Play button after 8 seconds if game launch pattern wasn't captured in stdout
            launchSafetyTimeout = setTimeout(() => {
                loggerLaunchSuite.info('Launch complete safety timeout reached, restoring launch button.')
                onLoadComplete()
            }, 8000)

            // Bind listeners to stdout.
            proc.stdout.on('data', tempListener)
            proc.stderr.on('data', gameErrorListener)

            // ALWAYS listen for process close and exit to restore the Play button
            const onProcessExit = (code, signal) => {
                loggerLaunchSuite.info(`Game process terminated (code: ${code}, signal: ${signal}).`)
                if(!launchFinished){
                    onLoadComplete()
                }
                toggleLaunchArea(false)
                setLaunchDetails('')
                if(hasRPC){
                    loggerLaunchSuite.info('Shutting down Discord Rich Presence..')
                    DiscordWrapper.shutdownRPC()
                    hasRPC = false
                }
                stopServerWatch()
                if(restartTimer != null) clearTimeout(restartTimer)
                const wasRunning = proc != null // 'close' and 'exit' both end up here
                proc = null
                if(restartAsked && wasRunning){
                    if(isOverlayVisible()) toggleOverlay(false)
                    setLaunchDetails(Lang.queryJS('rx.restart.restarting'))
                    dlAsync()
                }
            }
            proc.on('close', onProcessExit)
            proc.on('exit', onProcessExit)
            proc.on('exit', () => { if (window.rxBackdrop) window.rxBackdrop.resume() })

            setLaunchDetails(Lang.queryJS('landing.dlAsync.doneEnjoyServer'))

            // Init Discord Hook
            if(distro.rawDistribution.discord != null && serv.rawServer.discord != null){
                DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                hasRPC = true
            }

        } catch(err) {
            if(launchSafetyTimeout) clearTimeout(launchSafetyTimeout)
            toggleLaunchArea(false)
            loggerLaunchSuite.error('Error during launch', err)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.checkConsoleForDetails'))
        }
    }

}

/**
 * News Loading Functions
 */

// DOM Cache
const newsContent                   = document.getElementById('newsContent')
const newsArticleTitle              = document.getElementById('newsArticleTitle')
const newsArticleDate               = document.getElementById('newsArticleDate')
const newsArticleAuthor             = document.getElementById('newsArticleAuthor')
const newsArticleComments           = document.getElementById('newsArticleComments')
const newsNavigationStatus          = document.getElementById('newsNavigationStatus')
const newsArticleContentScrollable  = document.getElementById('newsArticleContentScrollable')
const nELoadSpan                    = document.getElementById('nELoadSpan')

// News slide caches.
let newsActive = false
let newsGlideCount = 0

/**
 * Show the news UI via a slide animation.
 * 
 * @param {boolean} up True to slide up, otherwise false. 
 */
function slide_(up){
    // RXCORP layout: the hero/top bar animate out via CSS (.rx4-news-open),
    // the news panel slides in, and the news button docks at the top as "close".
    const landingContainer = document.getElementById('landingContainer')
    const newsContainer = document.querySelector('#landingContainer > #newsContainer')

    newsGlideCount++
    setTimeout(() => { newsGlideCount-- }, 2000)

    landingContainer.classList.toggle('rx4-news-open', up)
    newsContainer.style.top = up ? '0px' : '100%'
}

// Bind news button.
document.getElementById('newsButton').onclick = () => {
    // Toggle tabbing.
    if(newsActive){
        $('#landingContainer *').removeAttr('tabindex')
        $('#newsContainer *').attr('tabindex', '-1')
    } else {
        $('#landingContainer *').attr('tabindex', '-1')
        $('#newsContainer, #newsContainer *, #lower, #lower .rx4-news, #lower .rx4-news *').removeAttr('tabindex')
        if(newsAlertShown){
            $('#newsButtonAlert').fadeOut(2000)
            newsAlertShown = false
            ConfigManager.setNewsCacheDismissed(true)
            ConfigManager.save()
        }
    }
    slide_(!newsActive)
    newsActive = !newsActive
}

// Array to store article meta.
let newsArr = null

// News load animation listener.
let newsLoadingListener = null

/**
 * Set the news loading animation.
 * 
 * @param {boolean} val True to set loading animation, otherwise false.
 */
function setNewsLoading(val){
    if(val){
        const nLStr = Lang.queryJS('landing.news.checking')
        let dotStr = '..'
        nELoadSpan.innerHTML = nLStr + dotStr
        newsLoadingListener = setInterval(() => {
            if(dotStr.length >= 3){
                dotStr = ''
            } else {
                dotStr += '.'
            }
            nELoadSpan.innerHTML = nLStr + dotStr
        }, 750)
    } else {
        if(newsLoadingListener != null){
            clearInterval(newsLoadingListener)
            newsLoadingListener = null
        }
    }
}

// Bind retry button.
newsErrorRetry.onclick = () => {
    $('#newsErrorFailed').fadeOut(250, () => {
        initNews()
        $('#newsErrorLoading').fadeIn(250)
    })
}

newsArticleContentScrollable.onscroll = (e) => {
    if(e.target.scrollTop > Number.parseFloat($('.newsArticleSpacerTop').css('height'))){
        newsContent.setAttribute('scrolled', '')
    } else {
        newsContent.removeAttribute('scrolled')
    }
}

/**
 * Reload the news without restarting.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
function reloadNews(){
    return new Promise((resolve, reject) => {
        $('#newsContent').fadeOut(250, () => {
            $('#newsErrorLoading').fadeIn(250)
            initNews().then(() => {
                resolve()
            })
        })
    })
}

let newsAlertShown = false

/**
 * Show the news alert indicating there is new news.
 */
function showNewsAlert(){
    newsAlertShown = true
    $(newsButtonAlert).fadeIn(250)
}

async function digestMessage(str) {
    const msgUint8 = new TextEncoder().encode(str)
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgUint8)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const hashHex = hashArray
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    return hashHex
}

/**
 * Initialize News UI. This will load the news and prepare
 * the UI accordingly.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
async function initNews(){

    setNewsLoading(true)

    const news = await loadNews()

    newsArr = news?.articles || null

    if(newsArr == null){
        // News Loading Failed
        setNewsLoading(false)

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorFailed').fadeIn(250).promise()

    } else if(newsArr.length === 0) {
        // No News Articles
        setNewsLoading(false)

        ConfigManager.setNewsCache({
            date: null,
            content: null,
            dismissed: false
        })
        ConfigManager.save()

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorNone').fadeIn(250).promise()
    } else {
        // Success
        setNewsLoading(false)

        const lN = newsArr[0]
        const cached = ConfigManager.getNewsCache()
        let newHash = await digestMessage(lN.content)
        let newDate = new Date(lN.date)
        let isNew = false

        if(cached.date != null && cached.content != null){

            if(new Date(cached.date) >= newDate){

                // Compare Content
                if(cached.content !== newHash){
                    isNew = true
                    showNewsAlert()
                } else {
                    if(!cached.dismissed){
                        isNew = true
                        showNewsAlert()
                    }
                }

            } else {
                isNew = true
                showNewsAlert()
            }

        } else {
            isNew = true
            showNewsAlert()
        }

        if(isNew){
            ConfigManager.setNewsCache({
                date: newDate.getTime(),
                content: newHash,
                dismissed: false
            })
            ConfigManager.save()
        }

        const switchHandler = (forward) => {
            let cArt = parseInt(newsContent.getAttribute('article'))
            let nxtArt = forward ? (cArt >= newsArr.length-1 ? 0 : cArt + 1) : (cArt <= 0 ? newsArr.length-1 : cArt - 1)
    
            displayArticle(newsArr[nxtArt], nxtArt+1)
        }

        document.getElementById('newsNavigateRight').onclick = () => { switchHandler(true) }
        document.getElementById('newsNavigateLeft').onclick = () => { switchHandler(false) }
        await $('#newsErrorContainer').fadeOut(250).promise()
        displayArticle(newsArr[0], 1)
        await $('#newsContent').fadeIn(250).promise()
    }


}

/**
 * Add keyboard controls to the news UI. Left and right arrows toggle
 * between articles. If you are on the landing page, the up arrow will
 * open the news UI.
 */
document.addEventListener('keydown', (e) => {
    if(newsActive){
        if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
            document.getElementById(e.key === 'ArrowRight' ? 'newsNavigateRight' : 'newsNavigateLeft').click()
        }
        // Interferes with scrolling an article using the down arrow.
        // Not sure of a straight forward solution at this point.
        // if(e.key === 'ArrowDown'){
        //     document.getElementById('newsButton').click()
        // }
    } else {
        if(getCurrentView() === VIEWS.landing){
            if(e.key === 'ArrowUp'){
                document.getElementById('newsButton').click()
            }
        }
    }
})

/**
 * Display a news article on the UI.
 * 
 * @param {Object} articleObject The article meta object.
 * @param {number} index The article index.
 */
function displayArticle(articleObject, index){
    newsArticleTitle.innerHTML = articleObject.title
    newsArticleTitle.href = articleObject.link
    newsArticleAuthor.innerHTML = Lang.queryJS('rx.news.by', { author: articleObject.author })
    newsArticleDate.innerHTML = articleObject.date
    // The news feed has no comments: no "0 Comments" link.
    newsArticleComments.style.display = 'none'
    newsArticleContentScrollable.innerHTML = '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div>' + articleObject.content + '<div class="newsArticleSpacerBot"></div></div>'
    Array.from(newsArticleContentScrollable.getElementsByClassName('bbCodeSpoilerButton')).forEach(v => {
        v.onclick = () => {
            const text = v.parentElement.getElementsByClassName('bbCodeSpoilerText')[0]
            text.style.display = text.style.display === 'block' ? 'none' : 'block'
        }
    })
    newsNavigationStatus.innerHTML = Lang.query('ejs.landing.newsNavigationStatus', {currentPage: index, totalPages: newsArr.length})
    newsContent.setAttribute('article', index-1)
}

/**
 * Load news information from the RSS feed specified in the
 * distribution index.
 */
async function loadNews(){

    const distroData = await DistroAPI.getDistribution()
    if(!distroData.rawDistribution.rss) {
        loggerLanding.debug('No RSS feed provided.')
        return null
    }

    const promise = new Promise((resolve, reject) => {
        
        const newsFeed = distroData.rawDistribution.rss
        const newsHost = new URL(newsFeed).origin + '/'
        $.ajax({
            url: newsFeed,
            success: (data) => {
                const items = $(data).find('item')
                const articles = []

                for(let i=0; i<items.length; i++){
                // JQuery Element
                    const el = $(items[i])

                    // Resolve date.
                    const date = new Date(el.find('pubDate').text()).toLocaleDateString(Lang.getSystemLanguage() === 'fr' ? 'fr-FR' : 'en-US', {month: 'long', day: 'numeric', year: 'numeric'})

                    // Resolve comments.
                    let comments = el.find('slash\\:comments').text() || '0'
                    comments = comments + ' Comment' + (comments === '1' ? '' : 's')

                    // Fix relative links in content.
                    let content = el.find('content\\:encoded').text() || el.find('description').text() || ''
                    let regex = /src="(?!http:\/\/|https:\/\/)(.+?)"/g
                    let matches
                    while((matches = regex.exec(content))){
                        content = content.replace(`"${matches[1]}"`, `"${newsHost + matches[1]}"`)
                    }

                    let link   = el.find('link').text()
                    let title  = el.find('title').text()
                    let author = el.find('dc\\:creator').text() || el.find('author').text() || 'RXCORP Team'

                    // Generate article.
                    articles.push(
                        {
                            link,
                            title,
                            date,
                            author,
                            content,
                            comments,
                            commentsLink: link + '#comments'
                        }
                    )
                }
                resolve({
                    articles
                })
            },
            timeout: 2500
        }).catch(err => {
            resolve({
                articles: null
            })
        })
    })

    return await promise
}

// ==========================================
// NAVBAR SERVER CODE SYNCHRONIZATION
// ==========================================

const navServerCodeInput = document.getElementById('navServerCodeInput')
const navServerCodeSyncBtn = document.getElementById('navServerCodeSyncBtn')
const navServerCodeStatus = document.getElementById('navServerCodeStatus')

async function syncServerFromNavbarCode(codeVal) {
    const code = (codeVal || '').trim()
    if (!code) return

    if (navServerCodeStatus) {
        navServerCodeStatus.style.display = 'inline'
        navServerCodeStatus.style.color = 'rgba(255, 255, 255, 0.85)'
        navServerCodeStatus.textContent = Lang.queryJS('rx.code.connecting')
    }

    try {
        const response = await fetch(`https://panel.rxcorp.me/api/launcher/distribution/${encodeURIComponent(code)}`)
        if (!response.ok) throw new Error('Code introuvable')
        const data = await response.json()
        if (!data.servers || data.servers.length === 0) throw new Error('Aucun serveur')

        const targetRaw = data.servers[0]
        loggerLanding.info(`Server resolved via navbar code: ${targetRaw.name} (${targetRaw.id})`)

        // Create or merge server instance into distribution & disk
        const serv = await DistroAPI.addServerInstance(targetRaw, code, data)

        // Persist code and selection in ConfigManager
        ConfigManager.setServerCode(code)
        ConfigManager.setSelectedServer(serv.rawServer.id)
        ConfigManager.save()

        if (serv) {
            updateSelectedServer(serv)
            if (typeof refreshServerStatus === 'function') {
                refreshServerStatus(true)
            }
        }

        const overlayInput = document.getElementById('serverSelectCodeInput')
        if (overlayInput) overlayInput.value = code
        if (typeof populateServerListings === 'function') {
            populateServerListings().then(() => {
                if (typeof setServerListingHandlers === 'function') setServerListingHandlers()
            }).catch(() => {})
        }

        if (navServerCodeStatus) {
            navServerCodeStatus.style.display = 'inline'
            navServerCodeStatus.style.color = '#10b981'
            navServerCodeStatus.textContent = Lang.queryJS('rx.code.ready', { name: targetRaw.name })
            setTimeout(() => {
                if (navServerCodeStatus) navServerCodeStatus.style.display = 'none'
            }, 5000)
        }
    } catch (err) {
        loggerLanding.error('Error synchronizing via navbar code', err)
        if (navServerCodeStatus) {
            navServerCodeStatus.style.display = 'inline'
            navServerCodeStatus.style.color = '#ef4444'
            navServerCodeStatus.textContent = Lang.queryJS('rx.code.invalid')
            setTimeout(() => {
                if (navServerCodeStatus) navServerCodeStatus.style.display = 'none'
            }, 4000)
        }
    }
}

if (navServerCodeInput) {
    // Populate with saved server code
    const savedCode = ConfigManager.getServerCode ? ConfigManager.getServerCode() : ''
    navServerCodeInput.value = savedCode

    navServerCodeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault()
            syncServerFromNavbarCode(navServerCodeInput.value)
        }
    })
}

if (navServerCodeSyncBtn) {
    navServerCodeSyncBtn.onclick = () => {
        if (navServerCodeInput) {
            syncServerFromNavbarCode(navServerCodeInput.value)
        }
    }
}
