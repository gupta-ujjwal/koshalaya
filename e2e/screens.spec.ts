import { expect, test, type Locator, type Page } from '@playwright/test'
import { assertClean, guard, type Guard } from './support/guard'
import { newestBudgetMonthLabel, restoreSeed, SEED_NET_WORTH } from './support/seed'

// Behaviour of the main screens over a seeded portfolio: the charts and their
// tooltips, and the interactions whose state handling is easy to break
// (saving settings, autofocus, render-time state fallbacks).

let g: Guard
test.beforeEach(async ({ page }) => {
  g = await guard(page)
  await restoreSeed(page)
})
test.afterEach(() => assertClean(g))

/** Sweep the cursor across a chart so Recharts sees real mousemove events. */
async function hoverChart(page: Page, chart: Locator) {
  await chart.scrollIntoViewIfNeeded()
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + 5, box.y + box.height / 2)
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.45, { steps: 12 })
  return chart.locator('.recharts-tooltip-wrapper')
}

test('Today: net worth and the net-worth-by-class tooltip', async ({ page }) => {
  await page.goto('overview')
  await expect(page.getByRole('region', { name: 'Net worth' })).toContainText(SEED_NET_WORTH)
  const tip = await hoverChart(page, page.locator('[role="img"][aria-label^="Stacked area of net worth"]'))
  await expect(tip).toContainText('Equity')
  await expect(tip).toContainText('Total')
})

test('Portfolio: value and P&L chart tooltips', async ({ page }) => {
  await page.goto('portfolio')
  const value = await hoverChart(page, page.locator('[aria-label^="Line chart of portfolio value"]'))
  await expect(value).toContainText('Invested')
  await expect(value).toContainText('P&L')
  // Mixed-currency portfolio: no benchmark line, so no benchmark row.
  await expect(value.locator('dt')).toHaveCount(3)

  const pnl = await hoverChart(page, page.locator('[aria-label^="Area chart of portfolio profit"]'))
  await expect(pnl).toContainText(/₹[\d,]+\.\d\d/)
})

test('Portfolio: inline edit focuses the Name field', async ({ page }) => {
  await page.goto('portfolio')
  await page.getByRole('button', { name: /^Actions for Apple/ }).first().click()
  await page.getByRole('menuitem', { name: /Edit/ }).first().click()
  await expect(page.locator('input[name="name"]')).toBeFocused()
  await expect(page.locator('input[name="name"]')).toHaveValue('Apple, Inc.')
})

test('Cash flow: opens on the newest month', async ({ page }) => {
  await page.goto('budget')
  await expect(page.getByRole('heading', { name: newestBudgetMonthLabel() })).toBeVisible()
  await expect(page.getByText('Groceries').first()).toBeVisible()
})

test('Plan: bulk invest splits by target weights', async ({ page }) => {
  await page.goto('planning')
  await page.getByPlaceholder('e.g. 1000000').fill('500000')
  const card = page.getByRole('region', { name: 'Bulk invest' })
  await expect(card).toContainText('₹1,50,000.00')
  await expect(card).toContainText('₹2,00,000.00')
})

test('Settings: saving a name persists it and updates the greeting', async ({ page }) => {
  await page.goto('settings')
  const name = page.locator('input[name="name"]')
  await name.fill('E2E renamed')
  await page.getByRole('button', { name: /Save|Refresh FX/ }).first().click()
  await expect(page.getByText('Hello, E2E renamed')).toBeVisible()
  await expect(name).toHaveValue('E2E renamed')
  await page.reload()
  await expect(name).toHaveValue('E2E renamed')
})
