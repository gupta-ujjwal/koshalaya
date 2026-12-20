#!/usr/bin/env node
// Markdown bundle-size report for a PR: base vs head first-load JS, from two
// JSON files written by `check-bundle-size.mjs --json`. Prints to stdout.
// Usage: node scripts/bundle-report.mjs <base.json> <head.json>

import { readFile } from 'node:fs/promises'

const [basePath, headPath] = process.argv.slice(2)
const base = JSON.parse(await readFile(basePath, 'utf8'))
const head = JSON.parse(await readFile(headPath, 'utf8'))

const kb = (n) => `${n.toFixed(1)} KB`
const delta = head.initialGzipKb - base.initialGzipKb
const pct = base.initialGzipKb ? (delta / base.initialGzipKb) * 100 : 0
const sign = delta > 0.05 ? '+' : delta < -0.05 ? '−' : '±'
const headroom = head.budgetKb - head.initialGzipKb
const status = head.failures.length ? '❌ over budget' : headroom < head.budgetKb * 0.05 ? '⚠️ under 5% headroom' : '✅ within budget'

console.log(`### Bundle size

| | Base | This PR | Change |
| --- | --- | --- | --- |
| First-load JS (gzip) | ${kb(base.initialGzipKb)} | ${kb(head.initialGzipKb)} | ${sign}${kb(Math.abs(delta))} (${sign}${Math.abs(pct).toFixed(1)}%) |
| Budget | ${kb(base.budgetKb)} | ${kb(head.budgetKb)} | ${kb(headroom)} left · ${status} |
`)
if (head.failures.length) console.log(head.failures.map((f) => `- ${f}`).join('\n') + '\n')
console.log('<sub>First-load closure from the Vite manifest; lazy chunks are excluded. Budget lives in `scripts/check-bundle-size.mjs`.</sub>')
