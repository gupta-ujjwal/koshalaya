import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { parseVested } from './vested'
import { ParseError, type ParseErrorReason } from './types'

type Cell = string | number | null

async function toBuffer(wb: ExcelJS.Workbook): Promise<ArrayBuffer> {
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

/** Holdings-only workbook with the given header and data rows. */
async function holdingsWorkbook(header: Cell[], rows: Cell[][]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Holdings')
  ws.addRow(header)
  for (const r of rows) ws.addRow(r)
  return toBuffer(wb)
}

async function expectParseError(buf: ArrayBuffer): Promise<ParseErrorReason> {
  const err = await parseVested(buf).catch((e: unknown) => e)
  expect(err).toBeInstanceOf(ParseError)
  expect((err as ParseError).source).toBe('vested')
  return (err as ParseError).reason
}

const LEGACY_HEADER = [
  'Name', 'Ticker', 'Total Shares Held', 'Current Price (USD)', 'Current Value (USD)',
  'Average Cost (USD)', 'Total Amount Invested (USD)', 'Investment Returns (USD)',
  'Investment Returns (%)', 'Daily Change (USD)', 'Daily Change (%)',
]

/** The layout from issue #82: no `(USD)` suffixes, a `Currency` column. */
const CURRENT_HEADER = [
  'Name', 'Ticker', 'Currency', 'Total Shares Held', 'Current Price', 'Current Value',
  'Average Cost', 'Total Amount Invested', 'Investment Returns', 'Investment Returns (%)',
  'Daily Change', 'Daily Change (%)',
]

function legacyRow(name: string, ticker: string, qty: Cell, price: Cell, avg: Cell): Cell[] {
  return [name, ticker, qty, price, null, avg, null, null, null, null, null]
}

function currentRow(
  name: string, ticker: string, currency: Cell, qty: Cell, price: Cell, avg: Cell,
): Cell[] {
  return [name, ticker, currency, qty, price, null, avg, null, null, null, null, null]
}

/** Full current-layout export: metadata sheets precede Holdings, as Vested ships it. */
async function currentExport(rows: Cell[][]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('User Details').addRow(['Period', 'User', 'Govt Id', 'DriveWealth Account Number', 'Email'])
  const summary = wb.addWorksheet('Summary')
  summary.addRow(['Currency', 'Current Equity Value', 'Total Amount Invested', 'Investment Returns', 'Investment Returns (%)'])
  summary.addRow(['USD', 1000, 900, 100, 11.1])
  const ws = wb.addWorksheet('Holdings')
  ws.addRow(CURRENT_HEADER)
  for (const r of rows) ws.addRow(r)
  return toBuffer(wb)
}

describe('parseVested — legacy layout ("(USD)" headers, no Currency column)', () => {
  it('imports rows as USD with price, cost, fractional quantity and asset class', async () => {
    const buf = await holdingsWorkbook(LEGACY_HEADER, [
      legacyRow('Apple, Inc.', 'AAPL', 2.7, 298.87, 215.72),
      legacyRow('Vanguard S&P 500 ETF', 'VOO', 0.925, 610.1, 480.5),
    ])
    const { rows, skipped } = await parseVested(buf)
    expect(skipped).toBe(0)
    expect(rows).toHaveLength(2)
    const [aapl, voo] = rows
    expect(aapl).toMatchObject({
      name: 'Apple, Inc.', source: 'vested', sourceSymbol: 'AAPL', quantity: 2.7,
      avgBuyPrice: 215.72, currentPrice: 298.87, currency: 'USD', assetClass: 'equity',
    })
    expect(voo).toMatchObject({ sourceSymbol: 'VOO', quantity: 0.925, assetClass: 'etf' })
  })
})

describe('parseVested — current layout (issue #82)', () => {
  it('imports a full export with metadata sheets, finding Holdings by signature', async () => {
    const buf = await currentExport([
      currentRow('Apple, Inc.', 'AAPL', 'USD', 2.7, 298.87, 215.72),
      currentRow('Microsoft Corporation', 'MSFT', 'USD', 1.5, 410.2, 330.0),
    ])
    const { rows, skipped } = await parseVested(buf)
    expect(skipped).toBe(0)
    expect(rows.map((r) => r.sourceSymbol)).toEqual(['AAPL', 'MSFT'])
    expect(rows[0]).toMatchObject({
      quantity: 2.7, avgBuyPrice: 215.72, currentPrice: 298.87, currency: 'USD',
    })
  })

  it('normalises currency cells (whitespace, case)', async () => {
    const buf = await currentExport([currentRow('Apple, Inc.', 'AAPL', ' usd ', 2.7, 298.87, 215.72)])
    const { rows } = await parseVested(buf)
    expect(rows).toHaveLength(1)
    expect(rows[0].currency).toBe('USD')
  })

  it('rejects the whole file when any row is in an unsupported currency', async () => {
    const buf = await currentExport([
      currentRow('Apple, Inc.', 'AAPL', 'USD', 2.7, 298.87, 215.72),
      currentRow('Microsoft Corporation', 'MSFT', 'INR', 1.5, 34000, 27000),
    ])
    const reason = await expectParseError(buf)
    expect(reason).toEqual({ kind: 'unsupported-currency', found: ['INR'], supported: ['USD'] })
  })

  it('skips a row with an empty Currency cell instead of assuming USD', async () => {
    const buf = await currentExport([
      currentRow('Apple, Inc.', 'AAPL', 'USD', 2.7, 298.87, 215.72),
      currentRow('Microsoft Corporation', 'MSFT', null, 1.5, 410.2, 330.0),
    ])
    const { rows, skipped } = await parseVested(buf)
    expect(rows.map((r) => r.sourceSymbol)).toEqual(['AAPL'])
    expect(skipped).toBe(1)
  })
})

describe('parseVested — optional current-price column', () => {
  it('leaves currentPrice undefined (not 0) when no Current Price column exists', async () => {
    const buf = await holdingsWorkbook(
      ['Name', 'Ticker', 'Currency', 'Total Shares Held', 'Average Cost'],
      [['Apple, Inc.', 'AAPL', 'USD', 2.7, 215.72]],
    )
    const { rows } = await parseVested(buf)
    expect(rows).toHaveLength(1)
    expect(rows[0].currentPrice).toBeUndefined()
  })
})

describe('parseVested — required-column garbage cells', () => {
  it('skips a row with an unparseable Average Cost cell instead of importing avgBuyPrice: 0', async () => {
    const buf = await holdingsWorkbook(
      ['Name', 'Ticker', 'Total Shares Held', 'Average Cost (USD)'],
      [['Apple, Inc.', 'AAPL', 2.7, 'N/A']],
    )
    const result = await parseVested(buf)
    expect(result.rows).toHaveLength(0)
    expect(result.skipped).toBe(1)
  })

  it('skips a row with an unparseable Total Shares Held cell', async () => {
    const buf = await holdingsWorkbook(
      ['Name', 'Ticker', 'Total Shares Held', 'Average Cost (USD)'],
      [['Apple, Inc.', 'AAPL', 'garbled', 215.72]],
    )
    const result = await parseVested(buf)
    expect(result.rows).toHaveLength(0)
    expect(result.skipped).toBe(1)
  })
})

describe('parseVested — failure modes', () => {
  it('names every accepted alias when the Average Cost column is missing', async () => {
    const buf = await holdingsWorkbook(['Name', 'Ticker', 'Currency', 'Total Shares Held'], [])
    const reason = await expectParseError(buf)
    expect(reason).toMatchObject({
      kind: 'missing-column',
      expected: ['Average Cost', 'Average Cost (USD)'],
    })
  })

  it('requires a Currency column when the cost header carries no "(USD)" suffix', async () => {
    const buf = await holdingsWorkbook(
      ['Name', 'Ticker', 'Total Shares Held', 'Average Cost'],
      [['Apple, Inc.', 'AAPL', 2.7, 215.72]],
    )
    const reason = await expectParseError(buf)
    expect(reason).toMatchObject({ kind: 'missing-column', expected: ['Currency'] })
  })

  it('throws ParseError when fed a Groww-shaped file', async () => {
    // Groww's metadata band starts "Name | <client>", so it may get past sheet
    // detection; either rejection path is fine, silent mystery rows are not.
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Sheet1')
    ws.addRow(['Name', 'Client Name'])
    ws.addRow([])
    ws.addRow(['Stock Name', 'ISIN', 'Quantity', 'Average buy price', 'Closing price'])
    ws.addRow(['ASIAN PAINTS LIMITED', 'INE021A01026', 22, 2410.04, 2617.6])
    const reason = await expectParseError(await toBuffer(wb))
    expect(['header-not-found', 'missing-column']).toContain(reason.kind)
  })

  it('throws ParseError for an empty buffer', async () => {
    await expectParseError(new ArrayBuffer(0))
  })
})
