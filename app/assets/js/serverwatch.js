/**
 * Watches a server's state on the panel while the game runs.
 *
 * The owner of a server can ask the players' games to restart (after a mod update for
 * example). The panel then gives a new restart id; the first id seen is the reference, a
 * higher one means "restart".
 */

/**
 * @param {string} stateUrl Address given by the panel for this server (rawServer.rx.state).
 * @param {(restart: {id: number, delay: number, message: string}) => void} onRestart Called once.
 * @param {number} intervalMs
 * @returns {() => void} Stops the watch.
 */
exports.watch = function(stateUrl, onRestart, intervalMs = 30000) {
    if (typeof stateUrl !== 'string' || !stateUrl.startsWith('https://')) return () => {}

    let reference = null
    let stopped = false

    const check = async () => {
        try {
            const res = await fetch(stateUrl, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
            if (!res.ok || stopped) return
            const state = await res.json()
            const id = Number(state && state.restart && state.restart.id) || 0
            if (reference === null) {
                reference = id
            } else if (id > reference) {
                stopped = true
                clearInterval(timer)
                onRestart({
                    id,
                    delay: Math.min(600, Math.max(10, Number(state.restart.delay) || 60)),
                    message: String(state.restart.message || '')
                })
            }
        } catch (_e) { /* panel unreachable: try again at the next tick */ }
    }

    const timer = setInterval(check, intervalMs)
    check()

    return () => {
        stopped = true
        clearInterval(timer)
    }
}
