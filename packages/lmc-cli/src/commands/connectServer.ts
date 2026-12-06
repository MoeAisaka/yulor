import chalk from 'chalk'
import os from 'node:os'
import { configuration, normalizeSelfHostedOrigin } from '@/configuration'
import {
  clearCredentials,
  clearMachineId,
  readCredentials,
  readSettings,
  updateSettings,
} from '@/persistence'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { stopDaemon } from '@/daemon/controlClient'
import { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning'
import { revokeDeviceLogin } from '@/api/lmcLogout'
import { printCliReadinessSummary } from './cliReadiness'

const VENDOR_SUBCOMMANDS = new Set(['codex', 'claude', 'gemini', 'status', 'help'])

export function looksLikeServerUrl(value: string | undefined): boolean {
  if (!value) return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('-')) return false
  if (VENDOR_SUBCOMMANDS.has(trimmed.toLowerCase())) return false
  if (/^https?:\/\//i.test(trimmed)) return true
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(trimmed)) return true
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/.*)?$/i.test(trimmed)
}

export function extractServerUrlFromArgs(args: string[]): { serverUrl?: string; rest: string[] } {
  const rest: string[] = []
  let serverUrl: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--server' || arg === '-s') {
      const next = args[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing URL after --server')
      }
      serverUrl = next
      i++
      continue
    }
    if (arg.startsWith('--server=')) {
      serverUrl = arg.slice('--server='.length)
      continue
    }
    if (!serverUrl && looksLikeServerUrl(arg)) {
      serverUrl = arg
      continue
    }
    rest.push(arg)
  }
  return { serverUrl, rest }
}

async function checkCenterReachable(origin: string): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(`${origin}/health`, { signal: controller.signal })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Cannot reach Yulor center at ${origin} (${detail}). Verify the center is running and reachable from this machine.`
    )
  } finally {
    clearTimeout(timer)
  }
}

export async function handleConnectServer(rawUrl: string | undefined, args: string[]): Promise<void> {
  const force = args.includes('--force') || args.includes('-f')
  const noDaemon = args.includes('--no-daemon')
  const skipHealth = args.includes('--skip-health')
  const quietReadiness = args.includes('--quiet-readiness')

  const settings = await readSettings()
  const targetOrigin = rawUrl
    ? normalizeSelfHostedOrigin(rawUrl)
    : normalizeSelfHostedOrigin(configuration.serverUrl)

  if (!skipHealth) {
    console.log(chalk.gray(`Checking Yulor center at ${targetOrigin}...`))
    await checkCenterReachable(targetOrigin)
  }

  const previousOrigin = settings.serverUrl ? normalizeSelfHostedOrigin(settings.serverUrl) : undefined
  const originChanged = Boolean(previousOrigin && previousOrigin !== targetOrigin)

  if (process.env.LMC_SERVER_URL) {
    try {
      const envOrigin = normalizeSelfHostedOrigin(process.env.LMC_SERVER_URL)
      if (envOrigin !== targetOrigin) {
        console.log(
          chalk.yellow(
            `⚠️  LMC_SERVER_URL is currently set in your shell (${envOrigin}). Unset it or update it so future commands use ${targetOrigin}.`
          )
        )
      }
    } catch {
      // Ignore malformed shell env warning; configuration already validated at startup.
    }
  }

  if (originChanged || force) {
    if (originChanged) {
      console.log(chalk.yellow(`Switching Yulor center: ${previousOrigin} → ${targetOrigin}`))
    }
    const previousCredentials = await readCredentials()
    if (previousCredentials) {
      await revokeDeviceLogin(previousCredentials.token).catch(() => {})
    }
    await stopDaemon().catch(() => {})
    await clearCredentials()
    await clearMachineId()
  }

  // Persist endpoints so future `yulor` commands need no LMC_SERVER_URL env vars.
  await updateSettings(current => ({
    ...current,
    serverUrl: targetOrigin,
    webappUrl: targetOrigin,
  }))
  configuration.setEndpoints(targetOrigin, targetOrigin)

  const existingCreds = await readCredentials()
  const freshSettings = await readSettings()

  let machineId = freshSettings.machineId
  if (!existingCreds || !machineId || force || originChanged) {
    const result = await authAndSetupMachineIfNeeded()
    machineId = result.machineId
  } else {
    console.log(chalk.green(`✓ Already paired with ${targetOrigin}`))
  }

  if (!noDaemon) {
    await ensureDaemonRunning()
  }

  console.log('')
  console.log(chalk.green(`✓ Connected to ${targetOrigin}`))
  if (machineId) {
    console.log(chalk.gray(`  Machine ID: ${machineId} (${os.hostname()})`))
  }
  console.log(chalk.gray(`  Config saved: ${configuration.settingsFile}`))
  if (!noDaemon) {
    console.log(chalk.green('✓ Background daemon is running'))
  }
  if (!quietReadiness) {
    const isZh = (process.env.LC_ALL || process.env.LANG || '').toLowerCase().startsWith('zh')
    printCliReadinessSummary(isZh)
    console.log('')
    console.log(chalk.bold('Next steps:'))
    console.log('  yulor daemon install  # Optional: auto-start daemon on login (no sudo)')
    console.log('  yulor                 # Start Claude Code')
    console.log('  yulor codex           # Start OpenAI Codex')
    console.log('  yulor agy             # Start Google Antigravity')
    console.log('  yulor doctor          # Verify engines and connectivity')
  }
}
