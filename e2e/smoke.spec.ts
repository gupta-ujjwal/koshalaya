import { expect, test, type Page } from '@playwright/test'
import ExcelJS from 'exceljs'

// Golden-path smoke tests over the built app. Every request that is not to the
// local preview server is intercepted: Frankfurter (the one allowed runtime
// host, R10) gets a stubbed rate, and anything else fails the test, a runtime
// counterpart to scripts/check-egress.mjs.

const FX_HOST = 'api.frankfurter.dev'

type Guard = { blocked: string[]; errors: string[] }

async function guard(page: Page): Promise<Guard> {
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

/** A Vested export in the current layout (issue #82): metadata sheets first. */
async function vestedExport(currency: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('User Details').addRow(['Period', 'User', 'Govt Id', 'DriveWealth Account Number', 'Email'])
  wb.addWorksheet('Summary').addRow(['Currency', 'Current Equity Value', 'Total Amount Invested'])
  const ws = wb.addWorksheet('Holdings')
  ws.addRow(['Name', 'Ticker', 'Currency', 'Total Shares Held', 'Current Price', 'Current Value', 'Average Cost'])
  ws.addRow(['Apple, Inc.', 'AAPL', currency, 2.7, 298.87, 806.95, 215.72])
  ws.addRow(['Vanguard S&P 500 ETF', 'VOO', currency, 1.5, 610.1, 915.15, 480.5])
  return Buffer.from(await wb.xlsx.writeBuffer())
}

async function uploadVested(page: Page, file: Buffer) {
  await page.goto('./')
  await expect(page).toHaveURL(/\/koshalaya\/import$/)
  await page.getByRole('button', { name: /Vested/ }).click()
  await page.getByRole('button', { name: 'I have the file →' }).click()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'Vested Holdings US Stocks ETFs.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: file,
  })
}

test('first run: import a Vested export and land on the dashboard', async ({ page }) => {
  const g = await guard(page)
  await uploadVested(page, await vestedExport('USD'))

  await expect(page.getByRole('heading', { name: 'Review changes' })).toBeVisible()
  await expect(page.getByText('Apple, Inc.').first()).toBeVisible()
  await expect(page.getByText('Vanguard S&P 500 ETF').first()).toBeVisible()
  await page.getByRole('button', { name: 'Commit changes →' }).click()

  await expect(page.getByRole('heading', { name: 'Import complete' })).toBeVisible()
  await page.getByRole('button', { name: 'Go to Today →' }).click()
  await expect(page).toHaveURL(/\/koshalaya\/overview$/)
  // The Net worth section renders only once holdings exist (not on the empty state).
  await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible()

  expect(g.blocked, 'requests to hosts outside the allowlist').toEqual([])
  expect(g.errors, 'console errors / uncaught exceptions').toEqual([])
})

test('a Vested export priced in INR is rejected with an explanation', async ({ page }) => {
  const g = await guard(page)
  await uploadVested(page, await vestedExport('INR'))

  await expect(page.getByText('Parse failed')).toBeVisible()
  await expect(page.getByText(/lists prices in INR/)).toBeVisible()

  expect(g.blocked).toEqual([])
  expect(g.errors).toEqual([])
})
