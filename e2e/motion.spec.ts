import { expect, test } from '@playwright/test'
import { assertClean, guard, type Guard } from './support/guard'
import { restoreSeed, SEED_NET_WORTH } from './support/seed'

// Animation behaviour, made deterministic with Playwright's clock: tests move
// time forward explicitly instead of sampling a real-time animation, so a slow
// CI runner cannot make them flaky. These guard framer-motion upgrades (the
// carousel, hover lift and count-up are its only uses) and the reduced-motion
// paths.

const AUTOPLAY_MS = 4500 // FeatureCarousel
const COUNT_UP_MS = 1100 // AnimatedNumber default duration

let g: Guard
test.beforeEach(async ({ page }) => {
  g = await guard(page)
})
test.afterEach(() => assertClean(g))

const currentSlide = (page: import('@playwright/test').Page) =>
  page.locator('button[aria-current="true"][aria-label^="Show: "]')
const slides = (page: import('@playwright/test').Page) => page.locator('.relative.h-20 > div')

/** With the clock paused, the lazy carousel's Suspense reveal waits on a timer:
 *  step time in small increments until it mounts (its autoplay interval starts
 *  then, so the next tick is AUTOPLAY_MS away, give or take one step). */
async function mountCarousel(page: import('@playwright/test').Page) {
  for (let i = 0; i < 50 && (await currentSlide(page).count()) === 0; i++) {
    await page.clock.runFor(100)
  }
  await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Two markets, one view')
}

test.describe('motion allowed', () => {
  test('carousel autoplays exactly one slide per tick', async ({ page }) => {
    // Paused before load, so page-load time cannot advance the autoplay timer.
    await page.clock.install()
    await page.clock.pauseAt(Date.now() + 1_000)
    await page.goto('./')
    await mountCarousel(page)

    await page.clock.runFor(AUTOPLAY_MS)
    await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Everything stays on this device')
    await page.clock.runFor(AUTOPLAY_MS)
    await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Import once, own the data')
    await page.clock.runFor(AUTOPLAY_MS)
    await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Two markets, one view') // wraps
  })

  test('carousel transition completes: one slide left, fully visible', async ({ page }) => {
    // Real time on purpose: framer-motion may run this fade on the browser's
    // animation timeline, which Playwright's clock does not drive. A manual
    // jump needs no timer, and every assertion waits for the end state.
    await page.goto('./')
    await page.getByRole('button', { name: 'Show: Import once, own the data' }).click()
    await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Import once, own the data')
    await expect(slides(page)).toHaveCount(1)
    await expect(slides(page)).toContainText('Import once, own the data')
    await expect(slides(page)).toHaveCSS('opacity', '1')
  })

  test('hover lifts a source tile and releases it', async ({ page }) => {
    await page.goto('./')
    const button = page.getByRole('button', { name: /Vested/ })
    const tile = button.locator('xpath=..')
    await expect(tile).toHaveCSS('transform', 'none')
    await button.hover()
    // lift variant: y -3px, scale 1.015 (spring, so poll for the settled value)
    await expect
      .poll(() => tile.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a))
      .toBeCloseTo(1.015, 3)
    await page.mouse.move(2, 2)
    await expect(tile).toHaveCSS('transform', 'none')
  })

  test('net worth counts up from zero and lands on the exact value', async ({ page }) => {
    await restoreSeed(page)
    await page.clock.install()
    await page.clock.pauseAt(Date.now() + 1_000)
    await page.goto('overview')
    const hero = page.getByRole('region', { name: 'Net worth' }).locator('span.inline-flex').first()
    await expect(hero).toHaveText(/^₹\s*0\.00$/)

    await page.clock.runFor(COUNT_UP_MS / 3)
    const mid = (await hero.innerText()).replace(/\s+/g, '')
    expect(mid).not.toBe('₹0.00')
    expect(mid).not.toBe(SEED_NET_WORTH)

    await page.clock.runFor(COUNT_UP_MS)
    await expect
      .poll(async () => (await hero.innerText()).replace(/\s+/g, ''))
      .toBe(SEED_NET_WORTH)
  })
})

test.describe('prefers-reduced-motion', () => {
  test.use({ reducedMotion: 'reduce' })

  test('carousel does not autoplay', async ({ page }) => {
    await page.clock.install()
    await page.clock.pauseAt(Date.now() + 1_000)
    await page.goto('./')
    await mountCarousel(page)
    await page.clock.runFor(AUTOPLAY_MS * 3)
    await expect(currentSlide(page)).toHaveAttribute('aria-label', 'Show: Two markets, one view')
  })

  test('hover does not lift tiles', async ({ page }) => {
    await page.goto('./')
    const button = page.getByRole('button', { name: /Vested/ })
    await button.hover()
    await page.waitForTimeout(500)
    await expect(button.locator('xpath=..')).toHaveCSS('transform', 'none')
  })

  test('net worth renders its final value immediately', async ({ page }) => {
    await restoreSeed(page)
    await page.clock.install()
    await page.clock.pauseAt(Date.now() + 1_000)
    await page.goto('overview')
    await expect(page.getByRole('region', { name: 'Net worth' })).toContainText(SEED_NET_WORTH)
  })
})
