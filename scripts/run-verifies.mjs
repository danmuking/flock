#!/usr/bin/env node
/**
 * Unified runner for repository verification scripts (`scripts/verify-*.mjs`)
 * and optional desktop unit test scripts (`apps/desktop/package.json` `test:*`).
 *
 * Implements T8.2 + concurrency hardening:
 * - Zero hardcoded `/tmp` paths; each script gets a fresh isolated `FLOCK_TEST_TMPDIR`.
 * - Dynamic ephemeral loopback ports (`FLOCK_TEST_PORT`, `FLOCK_TEST_CDP_PORT`,
 *   `FLOCK_TEST_DAEMON_PORT`, `PORT`) so concurrent runs across git worktrees never collide.
 * - Hard per-suite timeout (`FLOCK_VERIFY_TIMEOUT_MS`, default 120s) with POSIX process-group
 *   cleanup (SIGTERM -> SIGKILL) so orphan `chrome-headless-shell` or dev servers cannot hang.
 * - Aggregates pass/fail summary and exits non-zero on any failure or timeout.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const scriptsDir = resolve(repoRoot, 'scripts')

const DEFAULT_TIMEOUT_MS = 120_000
const KILL_GRACE_MS = 2_000
const isPosix = process.platform !== 'win32'

function parseTimeoutMs() {
  const flagIdx = process.argv.indexOf('--timeout')
  if (flagIdx !== -1 && process.argv[flagIdx + 1]) {
    const parsed = Number(process.argv[flagIdx + 1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  const envVal = Number(process.env.FLOCK_VERIFY_TIMEOUT_MS)
  if (Number.isFinite(envVal) && envVal > 0) return envVal
  return DEFAULT_TIMEOUT_MS
}

const SUITE_TIMEOUT_MS = parseTimeoutMs()

/**
 * Reserves `count` distinct free ephemeral TCP ports on 127.0.0.1 simultaneously
 * so two allocated ports within the same run can never duplicate each other.
 */
async function allocateFreePorts(count) {
  const servers = []
  try {
    for (let i = 0; i < count; i += 1) {
      const server = net.createServer()
      await new Promise((res, rej) => {
        server.once('error', rej)
        server.listen(0, '127.0.0.1', res)
      })
      servers.push(server)
    }
    return servers.map((s) => s.address().port)
  } finally {
    await Promise.all(
      servers.map(
        (s) =>
          new Promise((res) => {
            s.close(() => res())
          })
      )
    )
  }
}

const activeChildren = new Set()

function killProcessGroup(child, signal) {
  if (!child || child.pid === undefined) return
  try {
    if (isPosix) {
      // Negative PID targets the entire detached process group (including chrome-headless-shell).
      process.kill(-child.pid, signal)
    } else {
      child.kill(signal)
    }
  } catch {
    // Process group already exited.
  }
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  killProcessGroup(child, 'SIGTERM')
  await new Promise((res) => {
    const timer = setTimeout(() => {
      killProcessGroup(child, 'SIGKILL')
      res()
    }, KILL_GRACE_MS)
    timer.unref?.()
    child.once('exit', () => {
      clearTimeout(timer)
      res()
    })
  })
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const child of activeChildren) {
      killProcessGroup(child, 'SIGTERM')
      setTimeout(() => killProcessGroup(child, 'SIGKILL'), KILL_GRACE_MS).unref?.()
    }
    process.exit(128 + (sig === 'SIGINT' ? 2 : 15))
  })
}

async function runSuite({ label, command, args, env }) {
  const start = Date.now()
  return await new Promise((resolveRun) => {
    let settled = false
    let timedOut = false

    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: 'inherit',
      env,
      detached: isPosix
    })
    activeChildren.add(child)

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      console.error(
        `[test:verify] TIMEOUT: ${label} exceeded ${SUITE_TIMEOUT_MS}ms; terminating process group...`
      )
      void terminateChild(child).finally(() => {
        if (!settled) {
          settled = true
          activeChildren.delete(child)
          resolveRun({ ok: false, timedOut: true, code: null, signal: 'SIGKILL', elapsedMs: Date.now() - start })
        }
      })
    }, SUITE_TIMEOUT_MS)
    timeoutTimer.unref?.()

    child.once('error', (err) => {
      clearTimeout(timeoutTimer)
      activeChildren.delete(child)
      if (!settled) {
        settled = true
        console.error(`[test:verify] ERROR: ${label} failed to spawn: ${err.message}`)
        resolveRun({ ok: false, timedOut: false, code: null, signal: null, elapsedMs: Date.now() - start })
      }
    })

    child.once('exit', (code, signal) => {
      clearTimeout(timeoutTimer)
      activeChildren.delete(child)
      // Ensure no orphaned descendants (e.g. chrome-headless-shell) outlive the suite.
      killProcessGroup(child, 'SIGTERM')
      if (!settled) {
        settled = true
        const ok = !timedOut && code === 0
        if (!ok && !timedOut) {
          console.error(
            `[test:verify] FAILED: ${label} (exit ${code ?? 'null'}${signal ? `, signal ${signal}` : ''})`
          )
        }
        resolveRun({ ok, timedOut, code, signal, elapsedMs: Date.now() - start })
      }
    })
  })
}

async function main() {
  let failures = 0
  let executed = 0

  // 1. Run any `test:*` scripts declared in apps/desktop/package.json
  const desktopPkgPath = join(repoRoot, 'apps', 'desktop', 'package.json')
  if (existsSync(desktopPkgPath)) {
    const pkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'))
    const testScripts = Object.keys(pkg.scripts || {})
      .filter((name) => name.startsWith('test:'))
      .sort()
    for (const scriptName of testScripts) {
      const isolatedTmp = mkdtempSync(join(tmpdir(), 'flock-verify-'))
      const [httpPort, cdpPort, daemonPort] = await allocateFreePorts(3)
      executed += 1
      console.log(
        `\n[test:verify] Running @flock/desktop ${scriptName} (port=${httpPort}, cdp=${cdpPort}, daemon=${daemonPort}, timeout=${SUITE_TIMEOUT_MS}ms)...`
      )
      try {
        const res = await runSuite({
          label: `@flock/desktop ${scriptName}`,
          command: 'pnpm',
          args: ['--filter', '@flock/desktop', scriptName],
          env: {
            ...process.env,
            FLOCK_TEST_TMPDIR: isolatedTmp,
            FLOCK_TEST_PORT: String(httpPort),
            FLOCK_TEST_CDP_PORT: String(cdpPort),
            FLOCK_TEST_DAEMON_PORT: String(daemonPort),
            PORT: String(httpPort)
          }
        })
        if (!res.ok) failures += 1
      } finally {
        rmSync(isolatedTmp, { recursive: true, force: true })
      }
    }
  }

  // 2. Discover and execute all `scripts/verify-*.mjs` scripts
  const verifyFiles = existsSync(scriptsDir)
    ? readdirSync(scriptsDir)
        .filter((f) => /^verify-.*\.mjs$/.test(f))
        .sort()
    : []

  for (const file of verifyFiles) {
    const fullPath = join(scriptsDir, file)
    const isolatedTmp = mkdtempSync(join(tmpdir(), 'flock-verify-'))
    const [httpPort, cdpPort, daemonPort] = await allocateFreePorts(3)
    executed += 1
    console.log(
      `\n[test:verify] Running scripts/${file} (port=${httpPort}, cdp=${cdpPort}, daemon=${daemonPort}, timeout=${SUITE_TIMEOUT_MS}ms)...`
    )
    try {
      const res = await runSuite({
        label: `scripts/${file}`,
        command: process.execPath,
        args: [fullPath],
        env: {
          ...process.env,
          FLOCK_TEST_TMPDIR: isolatedTmp,
          FLOCK_TEST_PORT: String(httpPort),
          FLOCK_TEST_CDP_PORT: String(cdpPort),
          FLOCK_TEST_DAEMON_PORT: String(daemonPort),
          PORT: String(httpPort)
        }
      })
      if (!res.ok) failures += 1
    } finally {
      rmSync(isolatedTmp, { recursive: true, force: true })
    }
  }

  if (executed === 0) {
    console.log('[test:verify] No desktop test:* or scripts/verify-*.mjs scripts found yet (0 failed).')
    process.exit(0)
  }

  console.log(
    `\n[test:verify] Completed ${executed} suite(s): ${executed - failures} passed, ${failures} failed.`
  )
  process.exit(failures > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('[test:verify] Fatal runner error:', err)
  process.exit(1)
})
