import { expect, type Page } from '@playwright/test'

// A synthetic portfolio, loaded through the app's own Settings → Restore so
// the test exercises the real write path. Three holdings across both markets,
// five weekly snapshots (enough for every history chart), two budget months
// and 30/40/30 allocation targets. No real portfolio data is committed.

const DAY = 86_400_000
const FX = 85

type SeedHolding = {
  name: string
  source: 'vested' | 'groww'
  sourceSymbol: string
  quantity: number
  avgBuyPrice: number
  currency: 'USD' | 'INR'
  assetClass: 'equity' | 'etf'
  price: number
}

const HOLDINGS: SeedHolding[] = [
  { name: 'Apple, Inc.', source: 'vested', sourceSymbol: 'AAPL', quantity: 2.7, avgBuyPrice: 215.72, currency: 'USD', assetClass: 'equity', price: 290 },
  { name: 'Vanguard S&P 500 ETF', source: 'vested', sourceSymbol: 'VOO', quantity: 1.5, avgBuyPrice: 480.5, currency: 'USD', assetClass: 'etf', price: 600 },
  { name: 'INFOSYS LIMITED', source: 'groww', sourceSymbol: 'INE009A01021', quantity: 10, avgBuyPrice: 1450.5, currency: 'INR', assetClass: 'equity', price: 1500 },
]

/** Price multipliers per weekly snapshot, oldest first; the last is "now". */
const DRIFTS = [0.94, 0.97, 0.95, 1.0, 1.03]

/** Net worth (INR) the seed produces: Σ quantity × price × last drift × FX. */
export const SEED_NET_WORTH = '₹1,62,796.65'

const dateKey = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const monthKey = (ts: number) => dateKey(ts).slice(0, 7)

/** "Dec 2026"-style label of the newest seeded budget month (the current month). */
export function newestBudgetMonthLabel(now = Date.now()): string {
  return new Date(now).toLocaleString('en-US', { month: 'short', year: 'numeric' })
}

export function seedBackup(now = Date.now()): Buffer {
  const holdingAt = (h: SeedHolding, ts: number, drift: number) => {
    const { price, ...rest } = h
    const rate = h.currency === 'USD' ? FX : 1
    const currentPrice = +(price * drift).toFixed(2)
    return {
      ...rest,
      importedAt: ts,
      currentPrice,
      fxRate: rate,
      fxAsOf: ts,
      avgBuyPriceBase: +(h.avgBuyPrice * rate).toFixed(2),
      currentPriceBase: +(currentPrice * rate).toFixed(2),
    }
  }
  const history = DRIFTS.map((drift, i) => {
    const ts = now - (DRIFTS.length - 1 - i) * 7 * DAY
    return { date: dateKey(ts), capturedAt: ts, baseCurrency: 'INR', holdings: HOLDINGS.map((h) => holdingAt(h, ts, drift)), assets: [] }
  })
  const lastMonth = new Date(now)
  lastMonth.setDate(1)
  lastMonth.setMonth(lastMonth.getMonth() - 1)
  const budgetMonths = [now, lastMonth.getTime()].map((ts, i) => ({
    month: monthKey(ts),
    income: [{ category: 'Salary', amount: 250_000 }],
    expenses: [{ category: 'Rent', amount: 60_000 }, { category: 'Groceries', amount: 18_000 + i * 2_000 }],
    invested: 90_000,
    createdAt: now,
    updatedAt: now,
  }))
  return Buffer.from(
    JSON.stringify({
      exportedAt: new Date(now).toISOString(),
      schemaVersion: 5,
      holdings: history.at(-1)!.holdings,
      assets: [],
      budgetMonths,
      budgetTags: [],
      history,
      settings: {
        name: 'E2E',
        baseCurrency: 'INR',
        numberLocale: 'en-IN',
        lastFxRate: FX,
        lastFxAsOf: now,
        allocationTargets: [
          { riskBand: 'safe', pct: 30 },
          { riskBand: 'moderate', pct: 40 },
          { riskBand: 'high', pct: 30 },
        ],
      },
    }),
  )
}

export async function restoreSeed(page: Page) {
  await page.goto('settings')
  await page.locator('input[type="file"][accept*="json"]').setInputFiles({
    name: 'koshalaya-backup.json',
    mimeType: 'application/json',
    buffer: seedBackup(),
  })
  await page.getByRole('button', { name: 'Replace all data' }).click()
  // Restore reloads the page when it is done; the count reads 3 only after.
  await expect(page.getByText(/^3 holdings on this device/)).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('load')
}
