import os from 'os'
import { execFile } from 'child_process'

const PROBE_TTL_MS = 15_000
const IOREG_TIMEOUT_MS = 3_000
const DISPLAY_TIMEOUT_MS = 10_000

let cachedLidClosed = false
// Default to true (fail-open) until a closed-lid display probe confirms no external display,
// so an Apple Silicon MacBook docked to a monitor is never stuck offline while probing.
let cachedExternalDisplay = true
let lastProbeAt = 0
let probeInFlight = false

export function hasNetworkConnectivity(): boolean {
    const interfaces = os.networkInterfaces()
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name] || []) {
            if (!iface.internal && iface.family === 'IPv4') return true
        }
    }
    return false
}

/** Parses `system_profiler SPDisplaysDataType -json` output across Intel and Apple Silicon Macs. */
export function parseExternalDisplayFromSystemProfilerJson(output: string): boolean | null {
    try {
        const data = JSON.parse(output) as { SPDisplaysDataType?: Array<{ spdisplays_ndrvs?: Array<Record<string, unknown>> }> }
        const gpus = Array.isArray(data?.SPDisplaysDataType) ? data.SPDisplaysDataType : []
        let sawAnyDisplay = false
        for (const gpu of gpus) {
            const displays = Array.isArray(gpu?.spdisplays_ndrvs) ? gpu.spdisplays_ndrvs : []
            for (const display of displays) {
                sawAnyDisplay = true
                const isBuiltIn =
                    display?.spdisplays_builtin === 'spdisplays_yes' ||
                    display?.spdisplays_connection_type === 'spdisplays_internal'
                if (!isBuiltIn) return true
            }
        }
        return sawAnyDisplay ? false : null
    } catch {
        return null
    }
}

/**
 * Triggers a non-blocking background refresh of macOS clamshell & external-display state.
 * Never calls `execSync`, preventing event-loop freezes during WebSocket reconnect ticks.
 * Uses `system_profiler SPDisplaysDataType -json` asynchronously only when the lid is closed,
 * which works reliably on both Apple Silicon (arm64) and Intel Macs; fails open if probing fails.
 */
function refreshMacLidStateAsync(now = Date.now()): void {
    if (process.platform !== 'darwin') return
    if (probeInFlight || (lastProbeAt > 0 && now - lastProbeAt < PROBE_TTL_MS)) return
    probeInFlight = true
    execFile('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4'], { timeout: IOREG_TIMEOUT_MS, encoding: 'utf-8' }, (err, stdout) => {
        const lidClosed = !err && typeof stdout === 'string' && stdout.includes('"AppleClamshellState" = Yes')
        cachedLidClosed = lidClosed
        if (!lidClosed) {
            cachedExternalDisplay = true
            lastProbeAt = Date.now()
            probeInFlight = false
            return
        }
        execFile('system_profiler', ['SPDisplaysDataType', '-json'], { timeout: DISPLAY_TIMEOUT_MS, encoding: 'utf-8' }, (dispErr, dispOut) => {
            if (!dispErr && typeof dispOut === 'string') {
                const parsed = parseExternalDisplayFromSystemProfilerJson(dispOut)
                // Fail open (true) if output is unparseable or empty so a docked Mac never stalls offline.
                cachedExternalDisplay = parsed === null ? true : parsed
            } else {
                cachedExternalDisplay = true
            }
            lastProbeAt = Date.now()
            probeInFlight = false
        })
    })
}

export function isLidClosed(): boolean {
    if (process.platform !== 'darwin') return false
    refreshMacLidStateAsync()
    return cachedLidClosed
}

export function hasExternalDisplay(): boolean {
    if (process.platform !== 'darwin') return false
    refreshMacLidStateAsync()
    return cachedExternalDisplay
}

export function shouldReconnect(): boolean {
    if (!hasNetworkConnectivity()) return false
    if (isLidClosed() && !hasExternalDisplay()) return false
    return true
}

export function __resetLidStateCacheForTest(): void {
    cachedLidClosed = false
    cachedExternalDisplay = true
    lastProbeAt = 0
    probeInFlight = false
}
