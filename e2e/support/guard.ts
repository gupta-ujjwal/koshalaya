import { expect, type Page } from '@playwright/test'

// Every request that is not to the local preview server is intercepted:
// Frankfurter (the one allowed runtime host, R10) gets a stubbed rate, and
// anything else is recorded and aborted, a runtime counterpart to
// scripts/check-egress.mjs. Console errors and uncaught exceptions are
// recorded too; `assertClean` fails the test on either.

const FX_HOST = 'api.frankfurter.dev'

export type Guard = { blocked: string[]; errors: string[] }

export async function guard(page: Page): Promise<Guard> {
  const g: Guard = { blocked: [], errors: [] }
  await page.route(
    (url) => url.hostname !== 'localhost',
    async (route) => {
      const url = new URL(route.request().url())
      if (url.hostname === FX_HOST) {
        await route.fulfill({ json: { amount: 1, base: 'USD', date: '2026-12-18', rates: { INR: 85 } } })
        return
      }
      g.blocked.push(url.href)
      await route.abort()
    },
  )
  page.on('pageerror', (err) => g.errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') g.errors.push(msg.text())
  })
  return g
}

export function assertClean(g: Guard) {
  expect(g.blocked, 'requests to hosts outside the allowlist').toEqual([])
  expect(g.errors, 'console errors / uncaught exceptions').toEqual([])
}
