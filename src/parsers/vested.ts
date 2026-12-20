import type { AssetClass, CanonicalHolding } from '../storage/holdings'
import type { ParseResult } from './types'
import { ParseError } from './types'
import {
  cellNumberOrUndefined,
  cellString,
  findSheetBySignature,
  mapHeaderColumns,
  previewAllSheets,
} from './xlsx-utils'

const HEADER_SIGNATURE = ['Name', 'Ticker'] as const

/**
 * Accepted header strings per logical column, matched exactly. Vested dropped
 * the `(USD)` suffix and added a `Currency` column in late 2026 (issue #82);
 * both layouts stay supported so a user's older exports still import. Matching
 * is deliberately exact rather than fuzzy: a future `Average Cost (INR)` must
 * fail loudly, not import as a USD cost.
 */
const COLUMNS = {
  name: ['Name'],
  ticker: ['Ticker'],
  quantity: ['Total Shares Held'],
  avgCost: ['Average Cost', 'Average Cost (USD)'],
  currentPrice: ['Current Price', 'Current Price (USD)'],
  currency: ['Currency'],
} as const satisfies Record<string, readonly string[]>

const REQUIRED = ['name', 'ticker', 'quantity', 'avgCost'] as const

/** Vested only lists US securities; a holding in any other currency would be
 *  misfiled as a different market (currency is the market key). */
const SUPPORTED_CURRENCY = 'USD'
const LEGACY_USD_SUFFIX = ' (USD)'

/** First alias present in the header, with its column index. */
function resolveColumn(
  colIndexByName: Map<string, number>,
  aliases: readonly string[],
): { header: string; index: number } | undefined {
  for (const header of aliases) {
    const index = colIndexByName.get(header)
    if (index !== undefined) return { header, index }
  }
  return undefined
}

export async function parseVested(file: ArrayBuffer): Promise<ParseResult> {
  // Dynamic import: exceljs is a heavy dependency needed only inside the
  // import wizard, so it must not sit in the app's main JS chunk.
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(file)
  } catch (e) {
    throw new ParseError('vested', {
      kind: 'unparseable',
      detail: e instanceof Error ? e.message : String(e),
    })
  }

  if (wb.worksheets.length === 0) {
    throw new ParseError('vested', { kind: 'empty-file' })
  }

  const found = findSheetBySignature(wb, HEADER_SIGNATURE)
  if (!found) {
    throw new ParseError('vested', {
      kind: 'header-not-found',
      expected: HEADER_SIGNATURE.join(' + '),
      foundFirstCells: wb.worksheets.map((w) => `sheet "${w.name}"`),
      firstRowsPreview: previewAllSheets(wb),
    })
  }

  const { ws, headerRowIndex } = found
  const colIndexByName = mapHeaderColumns(ws.getRow(headerRowIndex))
  const missingColumn = (aliases: readonly string[]) =>
    new ParseError('vested', {
      kind: 'missing-column',
      expected: [...aliases],
      found: [...colIndexByName.keys()],
      firstRowsPreview: previewAllSheets(wb),
    })

  for (const key of REQUIRED) {
    if (!resolveColumn(colIndexByName, COLUMNS[key])) throw missingColumn(COLUMNS[key])
  }
  const nameCol = resolveColumn(colIndexByName, COLUMNS.name)!.index
  const tickerCol = resolveColumn(colIndexByName, COLUMNS.ticker)!.index
  const qtyCol = resolveColumn(colIndexByName, COLUMNS.quantity)!.index
  const avgCost = resolveColumn(colIndexByName, COLUMNS.avgCost)!
  // Optional: current per-unit price. A Vested export without it still
  // imports, the holding just lands with no `currentPrice`.
  const currentPriceCol = resolveColumn(colIndexByName, COLUMNS.currentPrice)?.index
  // Currency comes from the data, never assumed: the per-row `Currency` column
  // in the current layout, the `(USD)` header suffix in the legacy one.
  const currencyCol = resolveColumn(colIndexByName, COLUMNS.currency)?.index
  if (currencyCol === undefined && !avgCost.header.endsWith(LEGACY_USD_SUFFIX)) {
    throw missingColumn(COLUMNS.currency)
  }

  const rows: CanonicalHolding[] = []
  let skipped = 0
  const importedAt = Date.now()
  const unsupported = new Set<string>()

  for (let i = headerRowIndex + 1; i <= ws.rowCount; i++) {
    const row = ws.getRow(i)
    const name = cellString(row.getCell(nameCol))
    const ticker = cellString(row.getCell(tickerCol))
    const quantity = cellNumberOrUndefined(row.getCell(qtyCol))
    const avgBuyPrice = cellNumberOrUndefined(row.getCell(avgCost.index))
    const currentPrice =
      currentPriceCol === undefined
        ? undefined
        : cellNumberOrUndefined(row.getCell(currentPriceCol))

    const ghost = !name || quantity === undefined || quantity === 0
    if (ghost) {
      if (name || ticker) skipped++
      continue
    }
    if (!ticker) {
      skipped++
      continue
    }
    // A garbage/empty cell in a required numeric column (e.g. a broker export
    // glitch) must be rejected, not silently coerced to 0 — a 0 avgBuyPrice
    // would understate invested capital with no signal (dsl.md R1: absence
    // never collapses to a sentinel).
    if (avgBuyPrice === undefined) {
      skipped++
      continue
    }
    if (currencyCol !== undefined) {
      const currency = cellString(row.getCell(currencyCol)).trim().toUpperCase()
      // An empty cell is absence, not USD (dsl.md R1) — skip the row.
      if (!currency) {
        skipped++
        continue
      }
      if (currency !== SUPPORTED_CURRENCY) unsupported.add(currency)
    }

    rows.push({
      name,
      source: 'vested',
      sourceSymbol: ticker,
      quantity,
      avgBuyPrice,
      currency: 'USD',
      assetClass: assetClassFromVested(name),
      importedAt,
      ...(currentPrice !== undefined && { currentPrice }),
    })
  }

  // Reject the whole file rather than skip rows: the currency is a per-export
  // display setting, so skipping would yield an unexplained empty import.
  if (unsupported.size > 0) {
    throw new ParseError('vested', {
      kind: 'unsupported-currency',
      found: [...unsupported],
      supported: [SUPPORTED_CURRENCY],
    })
  }

  return { rows, skipped }
}

function assetClassFromVested(name: string): AssetClass {
  const upperName = name.toUpperCase()
  if (/\bETF\b|\bTRUST\b|\bFUND\b/.test(upperName)) return 'etf'
  return 'equity'
}
