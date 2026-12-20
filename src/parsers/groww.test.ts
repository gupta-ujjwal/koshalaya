import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { parseGroww } from './groww'
import { ParseError } from './types'

/** A Groww holdings statement as Groww ships it: client metadata and a
 *  summary band above the header, `NA` ghost rows, and a mix of equity, MF,
 *  ETF and InvIT holdings. Built inline so no real portfolio file is committed. */
async function growwStatement(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  ws.addRow(['Name', 'Test User'])
  ws.addRow(['Unique Client Code', '0000000000'])
  ws.addRow([])
  ws.addRow(['Holdings Summary'])
  ws.addRow(['Invested Value', 100000])
  ws.addRow([])
  ws.addRow(['Stock Name', 'ISIN', 'Quantity', 'Average buy price', 'Buy value', 'Closing price', 'Closing value', 'Unrealised P&L'])
  ws.addRow(['ASIAN PAINTS LIMITED', 'INE021A01026', 22, 2410.04, null, 2617.6, null, null])
  ws.addRow(['INFOSYS LIMITED', 'INE009A01021', 10, 1450.5, null, 1520.25, null, null])
  ws.addRow(['NIPPON INDIA ETF NIFTY BEES', 'INF204KB14I2', 50, 240.1, null, 262.3, null, null])
  ws.addRow(['PARAG PARIKH FLEXI CAP FUND', 'INF879O01027', 120.456, 62.4, null, 78.9, null, null])
  ws.addRow(['INDIA GRID TRUST INVIT', 'INE219X23014', 100, 135.2, null, 141.0, null, null])
  ws.addRow(['NA', 'NA', 0, 0, null, null, null, null])
  ws.addRow(['NA', 'NA', 0, 0, null, null, null, null])
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

/** A Vested-shaped workbook, for the cross-broker rejection test. */
async function vestedWorkbook(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Holdings')
  ws.addRow(['Name', 'Ticker', 'Currency', 'Total Shares Held', 'Current Price', 'Average Cost'])
  ws.addRow(['Apple, Inc.', 'AAPL', 'USD', 2.7, 298.87, 215.72])
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

/** A minimal Groww-shaped workbook missing the optional `Closing price`
 *  column — exercises the column-absent path without a binary fixture. */
async function growwWorkbookWithoutClosingPrice(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  ws.addRow(['Stock Name', 'ISIN', 'Quantity', 'Average buy price'])
  ws.addRow(['ASIAN PAINTS LIMITED', 'INE021A01026', 22, 2410.04])
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

/** Groww-shaped workbook with a valid name/ISIN/quantity but an unparseable
 *  `Average buy price` cell — exercises the required-column garbage-cell path. */
async function growwWorkbookWithGarbagePrice(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  ws.addRow(['Stock Name', 'ISIN', 'Quantity', 'Average buy price'])
  ws.addRow(['ASIAN PAINTS LIMITED', 'INE021A01026', 22, '#N/A'])
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

describe('parseGroww — representative statement', () => {
  it('parses the Groww holdings statement', async () => {
    const buf = await growwStatement()
    const result = await parseGroww(buf)
    expect(result.rows.length).toBe(5)
    expect(result.skipped).toBe(2)
    for (const row of result.rows) {
      expect(row.source).toBe('groww')
      expect(row.currency).toBe('INR')
      expect(row.sourceSymbol).toMatch(/^IN[EF]\w+$/)
      expect(row.quantity).toBeGreaterThan(0)
    }
  })

  it('tags asset classes from the sample', async () => {
    const buf = await growwStatement()
    const result = await parseGroww(buf)
    const byClass = new Map<string, string[]>()
    for (const row of result.rows) {
      const list = byClass.get(row.assetClass) ?? []
      list.push(row.name)
      byClass.set(row.assetClass, list)
    }
    expect(byClass.has('equity')).toBe(true)
    expect(byClass.has('mf')).toBe(true)
    expect(byClass.has('etf')).toBe(true)
    expect(byClass.has('invit')).toBe(true)
    expect(byClass.get('invit')!.some((n) => /INVIT/i.test(n))).toBe(true)
    expect(byClass.get('etf')!.some((n) => /ETF|BEES/i.test(n))).toBe(true)
  })

  it('skips NA-ghost rows', async () => {
    const buf = await growwStatement()
    const result = await parseGroww(buf)
    for (const row of result.rows) {
      expect(row.name).not.toBe('NA')
      expect(row.quantity).not.toBe(0)
    }
  })

  it('uses ISIN as sourceSymbol, not stock name', async () => {
    const buf = await growwStatement()
    const result = await parseGroww(buf)
    const asianPaints = result.rows.find((r) => r.name === 'ASIAN PAINTS LIMITED')
    expect(asianPaints).toBeDefined()
    expect(asianPaints!.sourceSymbol).toBe('INE021A01026')
  })

  it('captures the current price from the "Closing price" column', async () => {
    const buf = await growwStatement()
    const result = await parseGroww(buf)
    const asianPaints = result.rows.find((r) => r.name === 'ASIAN PAINTS LIMITED')
    expect(asianPaints!.currentPrice).toBe(2617.6)
    // every row in this sample has a closing price
    for (const row of result.rows) {
      expect(row.currentPrice).toBeGreaterThan(0)
    }
  })
})

describe('parseGroww — optional current-price column', () => {
  it('leaves currentPrice undefined (not 0) when "Closing price" is absent', async () => {
    const result = await parseGroww(await growwWorkbookWithoutClosingPrice())
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].currentPrice).toBeUndefined()
  })
})

describe('parseGroww — required-column garbage cells', () => {
  it('skips a row with an unparseable Average buy price cell instead of importing avgBuyPrice: 0', async () => {
    const result = await parseGroww(await growwWorkbookWithGarbagePrice())
    expect(result.rows).toHaveLength(0)
    expect(result.skipped).toBe(1)
  })
})

describe('parseGroww — failure modes', () => {
  it('throws ParseError when fed a Vested file', async () => {
    const buf = await vestedWorkbook()
    await expect(parseGroww(buf)).rejects.toBeInstanceOf(ParseError)
    try {
      await parseGroww(buf)
    } catch (e) {
      const err = e as ParseError
      expect(err.source).toBe('groww')
      expect(err.reason.kind).toBe('header-not-found')
    }
  })

  it('throws ParseError for an empty buffer', async () => {
    const empty = new ArrayBuffer(0)
    await expect(parseGroww(empty)).rejects.toBeInstanceOf(ParseError)
    try {
      await parseGroww(empty)
    } catch (e) {
      const err = e as ParseError
      expect(err.source).toBe('groww')
      expect(err.reason.kind).toBe('unparseable')
    }
  })
})
