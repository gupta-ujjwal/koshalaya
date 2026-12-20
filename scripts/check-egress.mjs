#!/usr/bin/env node
// Egress allowlist for the built app (CLAUDE.md: privacy first, no telemetry,
// no third-party scripts). Collects every absolute URL host that appears in
// dist/ and fails on any host not listed below, so a new network destination,
// whether from our code or a dependency, needs a deliberate review.
//
// Limits: this sees literal URLs only. A host assembled at runtime from
// fragments would slip past it; code review still owns that case.

import { readdir, readFile } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'

const DIST = 'dist'

/** Hosts the app may contact at runtime, with the data each call carries. */
const NETWORK = {
  'api.frankfurter.dev': 'USD/INR reference rate. Sends a currency pair only (R10 exemption).',
}

/** Hosts that appear only as inert strings: XML namespaces and links in
 *  library error messages or comments. Never fetched. */
const INERT = {
  'schemas.openxmlformats.org': 'exceljs: OOXML namespaces',
  'schemas.microsoft.com': 'exceljs: OOXML namespaces',
  'purl.org': 'exceljs: Dublin Core namespaces',
  'www.w3.org': 'XML / SVG namespaces',
  'stuk.github.io': 'jszip (inside exceljs): license link',
  'github.com': 'library error-message links; app repo link',
  'react.dev': 'React error-message links',
  'reactrouter.com': 'React Router error-message links',
  'redux.js.org': 'Redux (via recharts) error-message links',
  'redux-toolkit.js.org': 'Redux Toolkit (via recharts) error-message links',
  'tailwindcss.com': 'Tailwind CSS license banner',
  'rolldown.rs': 'bundler runtime comment',
  'bit.ly': 'library error-message short link',
  localhost: 'library defaults for URL parsing',
}

const ALLOWED = new Set([...Object.keys(NETWORK), ...Object.keys(INERT)])
const SCANNED = new Set(['.js', '.mjs', '.html', '.css', '.json', '.webmanifest', '.svg'])
const URL_RE = /\b(?:https?|wss?):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)/gi

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else if (SCANNED.has(extname(entry.name))) yield path
  }
}

const unknown = new Map() // host -> Set<file>
for await (const file of walk(DIST)) {
  const text = await readFile(file, 'utf8')
  for (const [, rawHost] of text.matchAll(URL_RE)) {
    const host = rawHost.toLowerCase()
    if (ALLOWED.has(host)) continue
    if (!unknown.has(host)) unknown.set(host, new Set())
    unknown.get(host).add(relative(DIST, file))
  }
}

// index.html must not pull in anything from another origin.
const html = await readFile(join(DIST, 'index.html'), 'utf8')
const externalTags = [...html.matchAll(/<(script|link|img|iframe)\b[^>]*\b(?:src|href)=["']?(?:https?:)?\/\//gi)]

if (unknown.size === 0 && externalTags.length === 0) {
  console.log(`egress: ok, ${ALLOWED.size} allowlisted hosts (${Object.keys(NETWORK).join(', ')} contacted at runtime)`)
  process.exit(0)
}
for (const [host, files] of unknown) {
  console.error(`egress: unlisted host "${host}" in ${[...files].join(', ')}`)
}
for (const [tag] of externalTags) {
  console.error(`egress: index.html loads a cross-origin resource: ${tag}`)
}
console.error(
  '\nEvery host in the bundle must be reviewed against the privacy constraint in CLAUDE.md.\n' +
    'If it is expected, add it to NETWORK (contacted at runtime: say what data it receives)\n' +
    'or INERT (never fetched) in scripts/check-egress.mjs.',
)
process.exit(1)
