import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useFetcher, useLoaderData } from 'react-router-dom'
import type { BudgetLine, BudgetMonth } from '../storage/budget'
import type { BudgetTag, BudgetTagKind } from '../storage/budgetTags'
import { tagDedupeKey } from '../storage/budgetTags'
import type { HistoryRecord } from '../storage/history'
import type { Settings } from '../storage/settings'
import {
  monthlyAverages,
  monthOverMonth,
  summarizeAll,
  summarizeMonth,
  type BudgetSummary,
} from '../lib/budget'
import { investedDeltaForMonth } from '../lib/analytics'
import { formatMoney } from '../lib/format'
import { formatMonthKey } from '../components/charts/chartTheme'
import { MonthStrip } from '../components/charts/MonthStrip'
import { CardSpotlight } from '../components/decor/CardSpotlight'
import { HoverTile } from '../components/decor/HoverTile'
import { Sparkline } from '../components/decor/Sparkline'
import { FEATURE_BUDGET_TAGS } from '../featureFlags'

// The two donuts pull in Recharts (~100KB+); keep them out of the initial bundle
// by lazy-loading them exactly as Overview/Equity do (productContext/dsl.md §
// dsl-decision-guide). The month strip above stays eager — it is plain markup.
const BudgetCharts = lazy(() => import('../components/charts/BudgetCharts'))
// Per-tag line charts across months — also Recharts, same lazy bulkhead.
const TagTrends = lazy(() => import('../components/charts/TagTrends'))
// Purely decorative — lazy so a slow chunk load never delays the real figures.
const AmbientBackground = lazy(() => import('../components/decor/AmbientBackground'))

/** A per-tag trend needs at least this many logged months to read as a line
 *  rather than a lone dot. Below it the section is hidden entirely. */
const MIN_MONTHS_FOR_TAG_TRENDS = 2

/** Action response from `budgetAction`. */
export type BudgetActionResult =
  | { ok: true; mode: 'saved' | 'deleted' }
  | { ok: true; mode: 'tag-created'; tag: BudgetTag }
  | { ok: true; mode: 'tag-deleted' }
  | { ok: false; error: string }

type LoaderData = {
  months: BudgetMonth[]
  settings: Settings
  tags: BudgetTag[]
  history: HistoryRecord[]
}

type Line = { id: number; category: string; amount: string }

let lineSeq = 0
function toLines(items: BudgetLine[]): Line[] {
  return items.map((l) => ({ id: lineSeq++, category: l.category, amount: String(l.amount) }))
}

function currentMonthKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function BudgetRoute() {
  const { months, settings, tags, history } = useLoaderData() as LoaderData
  const base = settings.baseCurrency

  // `focused` is the month key in view; `null` means the add-a-month form. On a
  // fresh (empty) budget we land straight in add mode. `editing` swaps the
  // focused-month panel between its read view and the inline line editor.
  const [focused, setFocused] = useState<string | null>(months[0]?.month ?? null)
  const [editing, setEditing] = useState<boolean>(months.length === 0)

  const all = useMemo(() => summarizeAll(months), [months])
  const averages = useMemo(() => monthlyAverages(months), [months])

  // Resolve the focused month and its chronological predecessor. `months` is
  // newest-first (loader sort), so the previous month is the *next* index.
  const focusedIndex = focused === null ? -1 : months.findIndex((m) => m.month === focused)
  const focusedMonth = focusedIndex >= 0 ? months[focusedIndex] : undefined
  const prevSummary =
    focusedIndex >= 0 && focusedIndex + 1 < months.length
      ? summarizeMonth(months[focusedIndex + 1])
      : undefined

  // If the focused month vanished (deleted, and revalidation dropped it), fall
  // back to the newest remaining month in read mode rather than the add form.
  // Adjusted during render (not in an effect) so the stale month never paints;
  // converges because the fallback is either present in `months` or null.
  if (!editing && focused !== null && focusedIndex < 0) {
    setFocused(months[0]?.month ?? null)
  }

  const focusMonth = (m: string) => {
    setFocused(m)
    setEditing(false)
  }
  const startAdd = () => {
    setFocused(null)
    setEditing(true)
  }
  const onSaved = (savedMonth: string) => {
    setFocused(savedMonth)
    setEditing(false)
  }
  const cancelEdit = () => {
    setEditing(false)
    if (focused === null) setFocused(months[0]?.month ?? null)
  }

  const showEditor = editing || !focusedMonth

  return (
    <div className="space-y-8">
      <PageHead
        title="Budget"
        caption="Monthly cash flow — income, expenses, and what you invested"
      />

      {months.length > 0 && <AggregateSummary all={all} averages={averages} base={base} />}

      {months.length > 0 && (
        <MonthStrip
          months={months}
          base={base}
          focused={showEditor && focused === null ? null : focused}
          onFocus={focusMonth}
          onAdd={startAdd}
        />
      )}

      {showEditor ? (
        <BudgetEditor
          key={focused ?? 'new'}
          base={base}
          tags={tags}
          history={history}
          existing={focusedMonth}
          onSaved={onSaved}
          onCancel={months.length > 0 ? cancelEdit : undefined}
        />
      ) : (
        <FocusedMonthView
          month={focusedMonth}
          months={months}
          prevSummary={prevSummary}
          base={base}
          onEdit={() => setEditing(true)}
        />
      )}

      {FEATURE_BUDGET_TAGS && months.length >= MIN_MONTHS_FOR_TAG_TRENDS && (
        <Suspense fallback={<ChartsFallback />}>
          <TagTrends months={months} baseCurrency={base} />
        </Suspense>
      )}
    </div>
  )
}

/** Demoted "across all months" summary — one quiet line, not the old 4-tile grid.
 *  The per-month bars in the strip carry the trend; this answers "what's my
 *  typical month" over the whole history. */
function AggregateSummary({
  all,
  averages,
  base,
}: {
  all: BudgetSummary
  averages: ReturnType<typeof monthlyAverages>
  base: Settings['baseCurrency']
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 border-l-2 border-bone-100/10 pl-4 font-mono text-[11px] text-bone-400">
      <span>
        lifetime income{' '}
        <span className="tabular-nums whitespace-nowrap text-bone-100">{formatMoney(all.totalIncome, base)}</span>
      </span>
      <span>
        invested{' '}
        <span className="tabular-nums whitespace-nowrap text-jade-300">{formatMoney(all.invested, base)}</span>
      </span>
      {averages && (
        <span>
          avg savings rate{' '}
          <span className="tabular-nums whitespace-nowrap text-bone-100">
            {averages.savingsRate === undefined ? '—' : `${Math.round(averages.savingsRate * 100)}%`}
          </span>{' '}
          <span className="text-bone-500">· avg of {averages.months} mo</span>
        </span>
      )}
    </div>
  )
}

function FocusedMonthView({
  month,
  months,
  prevSummary,
  base,
  onEdit,
}: {
  month: BudgetMonth
  months: BudgetMonth[]
  prevSummary: BudgetSummary | undefined
  base: Settings['baseCurrency']
  onEdit: () => void
}) {
  const fetcher = useFetcher()
  const s = summarizeMonth(month)
  const delta = monthOverMonth(s, prevSummary)

  // Oldest→newest, matching Overview's hero sparklines — `months` is
  // newest-first (loader sort). Each KPI sparklines against its own unit
  // (Income is absolute, the other three are % of income), independently
  // scaled, so mixing units across the 4 tiles is fine.
  const series = [...months].reverse().map((m) => summarizeMonth(m))

  return (
    <section aria-label={`${formatMonthKey(month.month)} detail`} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h3 className="font-display text-xl tabular-nums text-bone-50">
            {formatMonthKey(month.month)}
          </h3>
          {!delta && (
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-bone-500">
              first month · no prior to compare
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onEdit}
            className="rounded-full border border-bone-100/15 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-300 transition hover:border-act-400 hover:text-act-400"
          >
            Edit
          </button>
          <fetcher.Form method="post" action="/budget">
            <input type="hidden" name="intent" value="deleteMonth" />
            <input type="hidden" name="month" value={month.month} />
            <button
              type="submit"
              onClick={(e) => {
                if (!window.confirm(`Delete budget for ${formatMonthKey(month.month)}?`))
                  e.preventDefault()
              }}
              className="rounded-full border border-bone-100/15 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-300 transition hover:border-ember-400 hover:text-ember-400"
            >
              Delete
            </button>
          </fetcher.Form>
        </div>
      </div>

      <section
        aria-label="This month"
        className="relative isolate overflow-hidden rounded-2xl border border-bone-100/10 bg-bone-100/10"
      >
        <Suspense fallback={null}>
          <AmbientBackground />
        </Suspense>
        <CardSpotlight className="grid grid-cols-2 gap-px sm:grid-cols-4">
          <Stat
            label={`Income · ${base}`}
            value={formatMoney(s.totalIncome, base)}
            sub={deltaText(delta?.income, base)}
            tone="tick"
            sparkline={series.length > 1 && <Sparkline values={series.map((r) => r.totalIncome)} tone="accent" />}
          />
          <Stat
            label="Spent"
            value={pct(s.spentPct)}
            sub={deltaText(delta?.expenses, base)}
            tone="ember"
            sparkline={series.length > 1 && <Sparkline values={series.map((r) => r.spentPct ?? 0)} tone="loss" />}
          />
          <Stat
            label="Invested"
            value={pct(s.investedPct)}
            sub={deltaText(delta?.invested, base)}
            tone="jade"
            sparkline={series.length > 1 && <Sparkline values={series.map((r) => r.investedPct ?? 0)} tone="gain" />}
          />
          <Stat
            label="Remaining"
            value={pct(s.remainingPct)}
            sub={deltaText(delta?.remaining, base)}
            tone={s.remaining >= 0 ? 'mute' : 'ember'}
            sparkline={
              series.length > 1 && <Sparkline values={series.map((r) => r.remainingPct ?? 0)} tone="accent" />
            }
          />
        </CardSpotlight>
      </section>

      <Suspense fallback={<ChartsFallback />}>
        <BudgetCharts month={month} summary={s} baseCurrency={base} />
      </Suspense>

      <div className="grid gap-5 sm:grid-cols-2">
        <LineDetails title="Income" lines={month.income} base={base} />
        <LineDetails title="Expenses" lines={month.expenses} base={base} />
      </div>
    </section>
  )
}

/** Signed month-over-month movement for a stat's sub-line. `undefined` delta
 *  (no prior month) renders nothing; the panel header carries the "first month"
 *  note instead. `±0` is honest for a genuine no-change. */
function deltaText(n: number | undefined, base: Settings['baseCurrency']): string | undefined {
  if (n === undefined) return undefined
  if (n === 0) return '±0 vs last mo'
  const arrow = n > 0 ? '▲' : '▼'
  return `${arrow} ${formatMoney(Math.abs(n), base)} vs last mo`
}

function LineDetails({
  title,
  lines,
  base,
}: {
  title: string
  lines: BudgetLine[]
  base: Settings['baseCurrency']
}) {
  const total = lines.reduce((s, l) => s + l.amount, 0)
  return (
    <HoverTile className="rounded-2xl border border-bone-100/10 bg-ink-900 p-4">
      <div className="flex items-baseline justify-between">
        <h4 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">{title}</h4>
         <span className="font-mono text-[11px] tabular-nums whitespace-nowrap text-bone-300">
          {formatMoney(total, base)}
        </span>
      </div>
      {lines.length === 0 ? (
        <p className="mt-3 font-sans text-xs text-bone-500">No {title.toLowerCase()} lines.</p>
      ) : (
        <ul className="mt-3 space-y-1.5">
          {lines.map((l, i) => (
            <li
              key={`${l.category}-${i}`}
              className="flex items-center justify-between gap-3 font-sans text-sm"
            >
              <span className="min-w-0 flex-1 truncate text-bone-200">{l.category}</span>
              <span className="shrink-0 font-mono text-[13px] tabular-nums whitespace-nowrap text-bone-300">
                {formatMoney(l.amount, base)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </HoverTile>
  )
}

function BudgetEditor({
  base,
  tags,
  history,
  existing,
  onSaved,
  onCancel,
}: {
  base: Settings['baseCurrency']
  tags: BudgetTag[]
  history: HistoryRecord[]
  existing: BudgetMonth | undefined
  onSaved: (month: string) => void
  onCancel: (() => void) | undefined
}) {
  const fetcher = useFetcher<BudgetActionResult>()
  // A separate fetcher for tag create/delete — these are independent of the
  // month save (no nested <form>), and the route loader revalidates after each
  // so the new/removed tag flows back into the picker.
  const tagFetcher = useFetcher()
  const incomeTags = useMemo(() => tags.filter((t) => t.kind === 'income'), [tags])
  const expenseTags = useMemo(() => tags.filter((t) => t.kind === 'expense'), [tags])

  const onCreateTag = (label: string, kind: BudgetTagKind) => {
    tagFetcher.submit({ intent: 'createTag', label, kind }, { method: 'post', action: '/budget' })
  }
  const onDeleteTag = (id: string) => {
    tagFetcher.submit({ intent: 'deleteTag', id }, { method: 'post', action: '/budget' })
  }

  const [month, setMonth] = useState(existing?.month ?? currentMonthKey())
  const [income, setIncome] = useState<Line[]>(
    existing ? toLines(existing.income) : [{ id: lineSeq++, category: '', amount: '' }],
  )
  const [expenses, setExpenses] = useState<Line[]>(
    existing ? toLines(existing.expenses) : [{ id: lineSeq++, category: '', amount: '' }],
  )
  const [invested, setInvested] = useState(existing ? String(existing.invested) : '')

  // #4: an honest read-only hint — how much the holdings cost basis moved across
  // history snapshots bracketing this month. Not an auto-fill; `undefined` (no
  // hint) when snapshots don't cleanly bracket the month.
  const investedHint = useMemo(
    () => investedDeltaForMonth(history, base, month),
    [history, base, month],
  )

  // Live running totals over the in-progress lines — the same "non-empty
  // category + finite amount" semantics as the save payload, so the balance
  // figure always agrees with what Save will persist. Pure client state, no
  // round-trip.
  const liveIncome = useMemo(() => sumSavedLines(income), [income])
  const liveExpenses = useMemo(() => sumSavedLines(expenses), [expenses])
  const liveBalance = liveIncome - liveExpenses
  const balanceTone: Tone = liveBalance > 0 ? 'jade' : liveBalance < 0 ? 'ember' : 'mute'

  // Client-side amount gate (see `amountError`); the action's own parsing
  // stays as the backstop.
  const hasInvalidLines = [...income, ...expenses].some((l) => amountError(l) !== undefined)

  const incomeJson = JSON.stringify(linesToPayload(income))
  const expensesJson = JSON.stringify(linesToPayload(expenses))
  const saving = fetcher.state !== 'idle'
  const saved = fetcher.state === 'idle' && fetcher.data?.ok === true && fetcher.data.mode === 'saved'

  // Edit-in-place is a *view* concern only: the save writes through the unchanged
  // `budgetAction`/`storage/budget` path (no new write path, no data-model risk).
  // Once the save lands, hand the saved month back so the parent drops to the
  // read view focused on it.
  useEffect(() => {
    if (saved) onSaved(month)
    // `month` is stable across the in-flight save; `onSaved` is a fresh closure
    // each render but only fires on the save→idle edge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved])

  return (
    <section
      aria-label={existing ? `Edit ${existing.month}` : 'Add month'}
      className="relative isolate overflow-hidden rounded-2xl border border-act-400/30 bg-ink-900"
    >
      {/* Spotlight hover like the read view's "This month" panel — marks the
          editor as the active flow, and its tinted border breaks it out of
          the page's usual hairline chrome. */}
      <CardSpotlight>
        <fetcher.Form
          method="post"
          action="/budget"
          onSubmit={(e) => {
            if (hasInvalidLines) e.preventDefault()
          }}
          className="grid min-w-0 gap-6 p-5 sm:p-6"
        >
          <input type="hidden" name="intent" value="saveMonth" />
          <input type="hidden" name="incomeJson" value={incomeJson} />
          <input type="hidden" name="expensesJson" value={expensesJson} />

          {/* Display-weight heading (the read view styles the same month name
              at text-xl) with a mono kicker; Cancel rides header-right as the
              same quiet pill FocusedMonthView uses for its actions. */}
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-act-400">
                {existing ? 'Editing' : 'New month'}
              </span>
              <h3 className="font-display text-xl leading-none tabular-nums text-bone-50">
                {existing ? `Edit ${formatMonthKey(existing.month)}` : 'Add month'}
              </h3>
            </div>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="rounded-full border border-bone-100/15 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-300 transition hover:border-act-400 hover:text-act-400"
              >
                Cancel
              </button>
            )}
          </header>

          {/* Month + live balance share one band: the figure sits beside the
              control it reacts to instead of floating across the full form
              width under it. Balance stays visible above both grids, before
              any save — label rail and number tone are unchanged. */}
          <div className="rounded-xl border border-bone-100/10 bg-ink-850 p-4 sm:p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
              <label className="grid w-full min-w-0 gap-1.5 sm:max-w-[12rem]">
                <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">
                  Month
                </span>
                <input
                  type="month"
                  name="month"
                  required
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  className="field"
                />
              </label>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 sm:flex-col sm:items-end sm:gap-1.5">
                <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">
                  <span className={`h-px w-3 ${toneRail[balanceTone]}`} />
                  Balance this month · {base}
                </span>
                <span
                  className={`font-display text-2xl leading-none tabular-nums whitespace-nowrap ${toneText[balanceTone]}`}
                >
                  {formatMoney(liveBalance, base)}
                </span>
              </div>
            </div>
          </div>

          {/* Side-by-side on wide viewports. The read view's LineDetails pair
              splits at sm:, but editor rows carry inputs (amount + remove
              controls), so the columns need one step up to stay usable. Each
              grid is its own bordered sub-card so the two voices read as
              distinct sections, not one wall of controls. */}
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <LineEditor
              title="Income"
              kind="income"
              lines={income}
              onChange={setIncome}
              base={base}
              tags={incomeTags}
              onCreateTag={onCreateTag}
              onDeleteTag={onDeleteTag}
            />
            <LineEditor
              title="Expenses"
              kind="expense"
              lines={expenses}
              onChange={setExpenses}
              base={base}
              tags={expenseTags}
              onCreateTag={onCreateTag}
              onDeleteTag={onDeleteTag}
            />
          </div>

          {fetcher.data && !fetcher.data.ok && (
            <div role="alert" className="rounded-lg border border-ember-400/40 bg-ember-900/30 p-3 font-sans text-xs text-ember-300">
              {fetcher.data.error}
            </div>
          )}

          {/* Footer band — invested drifts left under the separator, the
              primary action anchors right. The 11px hint gets the app's
              quiet border-left treatment instead of competing with Save. */}
          <div className="hairline-t pt-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
              <label className="grid w-full min-w-0 gap-1.5 sm:max-w-[16rem]">
                <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">
                  Invested this month · {base}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  name="invested"
                  value={invested}
                  onChange={(e) => setInvested(e.target.value)}
                  placeholder="e.g. 50000"
                  className="field"
                />
                {investedHint && (
                  <span className="mt-0.5 border-l-2 border-bone-100/10 pl-3 font-sans text-[11px] leading-relaxed text-bone-500">
                    Your holdings cost basis moved{' '}
                    <span className="tabular-nums whitespace-nowrap text-bone-300">
                      {investedHint.delta >= 0 ? '+' : '−'}
                      {formatMoney(Math.abs(investedHint.delta), base)}
                    </span>{' '}
                    between snapshots ({investedHint.fromDate} → {investedHint.toDate}) — a rough guide, not an entry.
                  </span>
                )}
              </label>
              <div className="sm:shrink-0">
                <button type="submit" disabled={saving} className="btn-primary w-full sm:w-auto">
                  {saving ? 'Saving…' : existing ? 'Save changes' : 'Save month'}
                </button>
              </div>
            </div>
          </div>
        </fetcher.Form>
      </CardSpotlight>
    </section>
  )
}

function LineEditor({
  title,
  kind,
  lines,
  onChange,
  base,
  tags,
  onCreateTag,
  onDeleteTag,
}: {
  title: string
  kind: BudgetTagKind
  lines: Line[]
  onChange: (next: Line[]) => void
  base: Settings['baseCurrency']
  tags: BudgetTag[]
  onCreateTag: (label: string, kind: BudgetTagKind) => void
  onDeleteTag: (id: string) => void
}) {
  const update = (id: number, patch: Partial<Line>) =>
    onChange(lines.map((l) => (l.id === id ? { ...l, ...patch } : l)))
  const remove = (id: number) => onChange(lines.filter((l) => l.id !== id))
  // "+ Add line" and a tag-chip click both create lines through here — the
  // chip just pre-seeds the category with the tag's label.
  const add = (category = '') => onChange([...lines, { id: lineSeq++, category, amount: '' }])

  // Tags are a reusable, kind-scoped vocabulary. The category input is backed by
  // a native <datalist> of this kind's tag labels (reuse via autocomplete);
  // picking a tag just writes its label into `category` (managed label, not a
  // foreign key). A label that isn't yet a tag can be saved as one inline.
  const tagsOn = FEATURE_BUDGET_TAGS
  const listId = `budget-tags-${kind}`
  const knownKeys = new Set(tags.map((t) => tagDedupeKey(t.label, t.kind)))
  const isUntagged = (value: string) => {
    const v = value.trim()
    return v !== '' && !knownKeys.has(tagDedupeKey(v, kind))
  }

  return (
    <fieldset className="grid min-w-0 content-start gap-3 rounded-xl border border-bone-100/10 p-4 sm:p-5">
      {/* Sub-card with the mono label straddling its border — the legend
          notch stays even inside a grid fieldset (rendered-legend rules). */}
      <legend className="px-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">
        {title} · {base}
      </legend>

      {tagsOn && (
        <datalist id={listId}>
          {tags.map((t) => (
            <option key={t.id} value={t.label} />
          ))}
        </datalist>
      )}

      {lines.map((l) => {
        const error = amountError(l)
        return (
          <div key={l.id} className="grid min-w-0 gap-1">
            {/* Two deterministic rows on phone (category+tag-slot, then
                amount+remove); one row from sm: up. The "+ tag" button lives
                in a fixed-width slot so the row geometry never shifts when it
                appears for an untagged category. */}
            <div className="grid min-w-0 gap-2 sm:flex sm:items-center">
              <div className="flex min-w-0 items-center gap-2 sm:flex-1">
                <input
                  type="text"
                  aria-label={`${title} category`}
                  value={l.category}
                  onChange={(e) => update(l.id, { category: e.target.value })}
                  placeholder={tagsOn ? 'Pick or type a tag' : 'Category'}
                  list={tagsOn ? listId : undefined}
                  className="field min-w-0 flex-1 py-2"
                />
                <span className="w-16 shrink-0">
                  {tagsOn && isUntagged(l.category) && (
                    <button
                      type="button"
                      onClick={() => onCreateTag(l.category.trim(), kind)}
                      title={`Save "${l.category.trim()}" as a reusable ${kind} tag`}
                      className="flex w-full justify-center rounded-full border border-act-400/40 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] whitespace-nowrap text-act-400 transition hover:border-act-400 hover:text-act-300"
                    >
                      + tag
                    </button>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`${title} amount`}
                  aria-invalid={Boolean(error)}
                  required={l.category.trim() !== ''}
                  value={l.amount}
                  onChange={(e) => update(l.id, { amount: e.target.value })}
                  placeholder="Amount"
                  className={
                    'field w-28 py-2 text-right font-mono tabular-nums' +
                    (error ? ' border-ember-400/60 focus:border-ember-400' : '')
                  }
                />
                <button
                  type="button"
                  aria-label="Remove line"
                  onClick={() => remove(l.id)}
                  className="rounded-full border border-bone-100/15 px-2.5 py-2 font-mono text-xs text-bone-400 transition hover:border-ember-400 hover:text-ember-400"
                >
                  ×
                </button>
              </div>
            </div>
            {error && (
              <span role="alert" className="font-sans text-[11px] text-ember-400">
                {error}
              </span>
            )}
          </div>
        )
      })}
      <button
        type="button"
        onClick={() => add()}
        className="w-fit font-mono text-[10px] uppercase tracking-[0.16em] text-act-400 transition hover:text-act-300"
      >
        + Add line
      </button>

      {/* Quick-add rail — separated from the line list by a hairline and
          labelled, so the chips read as a shortcut picker, not more form. */}
      {tagsOn && tags.length > 0 && (
        <div className="hairline-t pt-3">
          <span className="mb-2 block font-mono text-[9px] uppercase tracking-[0.16em] text-bone-500">
            Quick add · {kind} tags
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map((t) => (
              <span
                key={t.id}
                className="inline-flex items-center gap-0.5 rounded-full border border-bone-100/15 bg-ink-950 py-0.5 pl-3 pr-1 font-sans text-[11px] text-bone-300 transition hover:border-bone-100/30"
              >
                <button
                  type="button"
                  onClick={() => add(t.label)}
                  title={`Add an ${kind} line for ${t.label}`}
                  className="cursor-pointer transition hover:text-bone-100"
                >
                  {t.label}
                </button>
                <button
                  type="button"
                  aria-label={`Delete tag ${t.label}`}
                  onClick={() => onDeleteTag(t.id)}
                  title="Remove from picker (past months keep this label)"
                  className="rounded-full px-1 font-mono text-bone-500 transition hover:text-ember-400"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </fieldset>
  )
}

function linesToPayload(lines: Line[]): BudgetLine[] {
  return lines
    .map((l) => ({ category: l.category.trim(), amount: Number(l.amount) }))
    .filter((l) => l.category !== '' && Number.isFinite(l.amount))
}

/** The amount a line will contribute when saved — the same "non-empty
 *  category + finite amount" semantics `linesToPayload` filters by, so the
 *  per-line validation and the live balance never disagree with what Save
 *  actually persists. `undefined` means the line is blank or invalid. */
function savedAmount(line: Line): number | undefined {
  if (line.category.trim() === '' || line.amount.trim() === '') return undefined
  const amount = Number(line.amount)
  return Number.isFinite(amount) ? amount : undefined
}

/** Live total of the lines that will actually be saved. */
function sumSavedLines(lines: Line[]): number {
  return lines.reduce((s, l) => s + (savedAmount(l) ?? 0), 0)
}

/** Inline validation for a line's amount: a line only *needs* an amount once
 *  its category is non-empty (matching the payload filter), so an untouched
 *  trailing blank line never blocks saving the filled-in lines. A typed
 *  amount with no category stays silently dropped, as before. */
function amountError(line: Line): string | undefined {
  if (line.category.trim() === '') return undefined
  if (savedAmount(line) !== undefined) return undefined
  return line.amount.trim() === '' ? 'Amount required' : 'Enter a number'
}

function pct(value: number | undefined): string {
  return value === undefined ? '—' : `${(value * 100).toFixed(0)}%`
}

/** Suspense fallback while the lazy `BudgetCharts` (Recharts) chunk loads —
 *  mirrors the Overview/Equity chart fallbacks so the wait reads consistently. */
function ChartsFallback() {
  return (
    <div className="flex min-h-[320px] items-center justify-center rounded-2xl border border-bone-100/10 bg-ink-900">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="h-4 w-4 spin-slow rounded-full border border-bone-100/15 border-t-act-400"
        />
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-400">
          Loading charts
        </span>
      </div>
    </div>
  )
}

function PageHead({ title, caption }: { title: string; caption: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="font-sans text-2xl font-semibold tracking-tight text-bone-50 sm:text-3xl">
        {title}
      </h1>
      <p className="font-sans text-sm text-bone-400">{caption}</p>
    </div>
  )
}

type Tone = 'tick' | 'jade' | 'ember' | 'mute'
const toneRail: Record<Tone, string> = {
  tick: 'bg-bone-200/60',
  jade: 'bg-jade-400/70',
  ember: 'bg-ember-400/70',
  mute: 'bg-bone-300/40',
}
const toneText: Record<Tone, string> = {
  tick: 'text-bone-50',
  jade: 'text-jade-300',
  ember: 'text-ember-300',
  mute: 'text-bone-50',
}

function Stat({
  label,
  value,
  sub,
  tone,
  sparkline,
}: {
  label: string
  value: string
  sub?: string
  tone: Tone
  sparkline?: React.ReactNode
}) {
  return (
    <div className="relative bg-ink-900 px-5 py-5">
      {sparkline && <div className="absolute right-5 top-5 h-6 w-14 opacity-70">{sparkline}</div>}
      <div className="flex items-center gap-2 font-sans text-[10px]  text-bone-400">
        <span className={`h-px w-3 ${toneRail[tone]}`} />
        {label}
      </div>
      <div className={`mt-3 font-display text-2xl leading-none tabular-nums whitespace-nowrap ${toneText[tone]}`}>
        {value}
      </div>
      {sub && <div className="mt-2 font-mono text-[11px] tabular-nums whitespace-nowrap text-bone-400">{sub}</div>}
    </div>
  )
}
