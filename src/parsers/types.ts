import type { CanonicalHolding, Source } from '../storage/holdings'

export type ParseResult = {
  rows: CanonicalHolding[]
  skipped: number
}

export type ParseErrorReason =
  | {
      kind: 'header-not-found'
      expected: string
      foundFirstCells: string[]
      firstRowsPreview?: string
    }
  | {
      kind: 'missing-column'
      /** Accepted header names; any one of them satisfies the column. */
      expected: string[]
      found: string[]
      firstRowsPreview?: string
    }
  | { kind: 'unsupported-currency'; found: string[]; supported: string[] }
  | { kind: 'empty-file' }
  | { kind: 'unparseable'; detail: string }

export class ParseError extends Error {
  readonly source: Source
  readonly reason: ParseErrorReason

  constructor(source: Source, reason: ParseErrorReason) {
    super(formatMessage(source, reason))
    this.name = 'ParseError'
    this.source = source
    this.reason = reason
  }
}

function formatMessage(source: Source, reason: ParseErrorReason): string {
  const label = source === 'vested' ? 'Vested' : 'Groww'
  switch (reason.kind) {
    case 'header-not-found': {
      const cells = reason.foundFirstCells.map((s) => `"${s}"`).join(', ')
      const preview = reason.firstRowsPreview ? `\n\nFirst rows seen:\n${reason.firstRowsPreview}` : ''
      return `${label} export format not recognised: expected header containing "${reason.expected}", found first cells [${cells}].${preview}`
    }
    case 'missing-column': {
      const found = reason.found.map((s) => `"${s}"`).join(', ')
      const preview = reason.firstRowsPreview ? `\n\nFirst rows seen:\n${reason.firstRowsPreview}` : ''
      const expected = reason.expected.map((s) => `"${s}"`).join(' or ')
      return `${label} export schema changed: missing expected column ${expected}. Found columns: [${found}].${preview}`
    }
    case 'unsupported-currency': {
      const found = reason.found.join(', ')
      const supported = reason.supported.join(', ')
      return `This ${label} export lists prices in ${found}. Koshalaya imports ${label} holdings in ${supported} only. If ${label} lets you change the display currency, switch it to ${supported} and export again.`
    }
    case 'empty-file':
      return `${label} export appears to be empty or contains no data rows.`
    case 'unparseable':
      return `${label} export could not be parsed: ${reason.detail}`
  }
}
