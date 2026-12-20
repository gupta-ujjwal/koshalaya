#!/usr/bin/env node
// Bundle budget: what the first page load downloads, read from Vite's build
// manifest (the entry chunk plus its static imports, the same closure Vite
// modulepreloads). Lazy chunks are excluded; they are paid for on demand.
// Also enforces that heavy, import-wizard-only libraries stay lazy.
//
// Flags (used by CI's bundle report):
//   --dist <dir>   build to measure (default: dist)
//   --json <file>  also write the measurement as JSON
//   --no-fail      report only; exit 0 even when over budget

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'

const { values: args } = parseArgs({
  options: {
    dist: { type: 'string', default: 'dist' },
    json: { type: 'string' },
    'no-fail': { type: 'boolean', default: false },
  },
})
const DIST = args.dist
/** Gzipped JS on first load. Raise deliberately, in the PR that needs it. */
const INITIAL_JS_GZIP_BUDGET_KB = 215
/** Must never be in the first-load closure (see src/parsers/vested.ts). */
const MUST_BE_LAZY = [/exceljs/i]

const manifest = JSON.parse(await readFile(join(DIST, '.vite', 'manifest.json'), 'utf8'))

const initial = new Set()
const visit = (key) => {
  const chunk = manifest[key]
  if (!chunk || initial.has(key)) return
  initial.add(key)
  for (const dep of chunk.imports ?? []) visit(dep)
}
for (const [key, chunk] of Object.entries(manifest)) if (chunk.isEntry) visit(key)

let totalGzip = 0
const rows = []
for (const key of initial) {
  const { file } = manifest[key]
  const gz = gzipSync(await readFile(join(DIST, file))).length
  totalGzip += gz
  rows.push({ file, gz })
}

const failures = []
for (const { file } of rows) {
  for (const re of MUST_BE_LAZY) if (re.test(file)) failures.push(`${file} must load lazily, but is in the first-load closure`)
}
const totalKb = totalGzip / 1024
if (totalKb > INITIAL_JS_GZIP_BUDGET_KB) {
  failures.push(`first-load JS is ${totalKb.toFixed(1)} KB gzip, over the ${INITIAL_JS_GZIP_BUDGET_KB} KB budget`)
}

if (args.json) {
  const chunks = rows.map(({ file, gz }) => ({ file, gzipKb: +(gz / 1024).toFixed(2) }))
  await writeFile(
    args.json,
    JSON.stringify({ initialGzipKb: +totalKb.toFixed(2), budgetKb: INITIAL_JS_GZIP_BUDGET_KB, chunks, failures }, null, 2),
  )
}

for (const { file, gz } of rows) console.log(`  ${(gz / 1024).toFixed(1).padStart(7)} KB  ${file}`)
console.log(`bundle: first-load JS ${totalKb.toFixed(1)} / ${INITIAL_JS_GZIP_BUDGET_KB} KB gzip`)
if (failures.length) {
  for (const f of failures) console.error(`bundle: ${f}`)
  if (!args['no-fail']) process.exit(1)
}
