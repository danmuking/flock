#!/usr/bin/env node
/**
 * Unified runner for repository verification scripts (`scripts/verify-*.mjs`)
 * and optional desktop unit test scripts (`apps/desktop/package.json` `test:*`).
 *
 * Implements T8.2:
 * - Zero hardcoded `/tmp` paths; each script gets a fresh isolated `FLOCK_TEST_TMPDIR`.
 * - Aggregates pass/fail summary and exits non-zero on the first or any failure.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const scriptsDir = resolve(repoRoot, 'scripts')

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
    executed += 1
    console.log(`\n[test:verify] Running @flock/desktop ${scriptName}...`)
    const res = spawnSync('pnpm', ['--filter', '@flock/desktop', scriptName], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env
    })
    if (res.status !== 0) {
      console.error(`[test:verify] FAILED: @flock/desktop ${scriptName} (exit ${res.status})`)
      failures += 1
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
  executed += 1
  console.log(`\n[test:verify] Running scripts/${file}...`)
  try {
    const res = spawnSync(process.execPath, [fullPath], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        FLOCK_TEST_TMPDIR: isolatedTmp
      }
    })
    if (res.status !== 0) {
      console.error(`[test:verify] FAILED: scripts/${file} (exit ${res.status})`)
      failures += 1
    }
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
