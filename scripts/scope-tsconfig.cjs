#!/usr/bin/env node
/**
 * Scope each h1bot package's `tsc` config to `src/` only. Tests are executed by
 * bun (which understands `bun:test`) rather than type-checked by tsc, so stub
 * tests do not need `@types/bun` to be installed.
 */
const fs = require('node:fs')
const path = require('node:path')

const dirs = [
  'apps/web',
  'apps/api',
  'apps/desktop',
  'packages/contracts',
  'packages/design-tokens',
  'packages/runtime',
  'packages/harness-adapter',
  'packages/safety',
  'packages/runtime-server',
  'packages/automation',
]

for (const dir of dirs) {
  const file = path.join(process.cwd(), dir, 'tsconfig.json')
  if (!fs.existsSync(file)) {
    console.log(`skip (missing): ${file}`)
    continue
  }
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  json.include = ['src/**/*.ts']
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n')
  console.log(`updated: ${path.relative(process.cwd(), file)}`)
}
