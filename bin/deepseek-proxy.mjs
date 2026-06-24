#!/usr/bin/env node
// CLI entry point - just delegates to src/index.ts via tsx.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const entry = join(__dirname, '..', 'src', 'index.ts')

const result = spawnSync('npx', ['tsx', entry, ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: join(__dirname, '..'),
})
process.exit(result.status ?? 0)
