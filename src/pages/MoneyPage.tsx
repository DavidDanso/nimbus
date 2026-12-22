import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  PiggyBank,
  Plus,
  Scale,
  Trash2,
  Wallet,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { AnimatedMoney } from '../components/ui/AnimatedNumber';
import { EmptyStateIllustration } from '../components/ui/EmptyStateIllustration';
import { StatusChip } from '../components/ui/StatusChip';
import { CoachNoteCard } from '../components/advice/CoachNoteCard';
import { BudgetCard } from '../components/money/BudgetCard';
import { CategoryIcon } from '../components/money/CategoryIcon';
import { MoneyInsights } from '../components/money/MoneyInsights';
import { APP_CONFIG } from '../config/app-config';
import { db } from '../db/database';
import { deleteExpenseFromDay, deleteIncomeFromDay } from '../db/money-actions';
import {
  getBudgetPeriodKeyForDate,
  getPreviousBudgetPeriodKey,
  makeBudgetId,
} from '../domain/budgets';
import { resolveCategoryColor } from '../domain/contrast';
import { formatMoney } from '../domain/currencies';
import { useResolvedTheme } from '../hooks/useTheme';
import {
  addDays,
  formatDateWithYear,
  formatDisplayDate,
  getIsoWeekKey,
  getMonthKey,
  getWeekDateRange,
  getYearKey,
  isWithinEditWindow,
  parseLocalDate,
} from '../domain/dates';
import { useToday } from '../hooks/useToday';
import {
  computeDayTotals,
  computeNoSpendStreak,
  computePeriodAggregates,
  getMoneyDayVisualStatus,
  getPreviousClosingBalance,
} from '../domain/money';
import type { CurrencyCode, ExpenseEntry, IncomeEntry } from '../domain/types';

type PeriodView = 'day' | 'week' | 'month' | 'year';
type ActivityFilter = 'all' | 'expenses' | 'income';

type LedgerRow =
  | { kind: 'expense'; createdAt: string; item: ExpenseEntry }
  | { kind: 'income'; createdAt: string; item: IncomeEntry };

interface MoneyPageProps {
  onNewExpense: (date?: string) => void;
  onNewIncome: (date?: string) => void;
  onCloseDay: (date: string) => void;
}

export function MoneyPage({
  onNewExpense,
  onNewIncome,
  onCloseDay,
}: MoneyPageProps) {
  const today = useToday();
  const resolvedTheme = useResolvedTheme();
  const [period, setPeriod] = useState<PeriodView>('day');
  const [anchorDate, setAnchorDate] = useState(today);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');

  const activePeriodKey =
    period === 'week'
      ? getIsoWeekKey(anchorDate)
      : period === 'month'
        ? getMonthKey(anchorDate)
        : period === 'year'
          ? getYearKey(anchorDate)
          : null;

  // Single atomic live query prevents cascading re-renders on multi-table writes
  const moneyData = useLiveQuery(async () => {
    const [settings, categories, allDays, allBudgets, activePeriodAdvice] =
      await Promise.all([
        db.settings.get('default'),
        db.categories.toArray(),
        db.moneyDays.toArray(),
        db.budgets.toArray(),
        activePeriodKey
          ? db.periodAdvice.get(`money:${period}:${activePeriodKey}`)
          : Promise.resolve(undefined),
      ]);
    return { settings, categories, allDays, allBudgets, activePeriodAdvice };
  }, [period, activePeriodKey]);

  const settings = moneyData?.settings;
  const categories = moneyData?.categories;
  const allDays = moneyData?.allDays;
  const allBudgets = moneyData?.allBudgets;
  const activePeriodAdvice = moneyData?.activePeriodAdvice;

  const budgetMap = useMemo(
    () => new Map((allBudgets ?? []).map((b) => [b.id, b])),
    [allBudgets]
  );

  const categoryMap = useMemo(
    () => new Map((categories ?? []).map((c) => [c.id, c])),
    [categories]
  );

  const activeDay = useMemo(
    () => allDays?.find((d) => d.date === anchorDate),
    [allDays, anchorDate]
  );

  const todayMoney = useMemo(
    () => allDays?.find((d) => d.date === today),
    [allDays, today]
  );

  const currency: CurrencyCode = activeDay?.currency ?? settings?.currency ?? 'GHS';
  const isSelectedDayClosed = Boolean(activeDay?.closed);
  const isViewingPastDay = anchorDate < today;
  const withinEditWindow = isWithinEditWindow(
    anchorDate,
    today,
    APP_CONFIG.lateEntryWindows.moneyDays
  );
  const canEditSelectedDay = withinEditWindow && !isSelectedDayClosed;
  const canLogOnToday = !todayMoney?.closed;
  const isAnchorInCurrentWeek =
    getBudgetPeriodKeyForDate('week', anchorDate) === getBudgetPeriodKeyForDate('week', today);
  const isAnchorInCurrentMonth =
    getBudgetPeriodKeyForDate('month', anchorDate) === getBudgetPeriodKeyForDate('month', today);
  const isViewingCurrentPeriod =
    period === 'day'
      ? anchorDate === today
      : period === 'week'
        ? isAnchorInCurrentWeek
        : period === 'month'
          ? isAnchorInCurrentMonth
          : getYearKey(anchorDate) === getYearKey(today);

  const dayTotals = useMemo(() => {
    if (!activeDay) {
      return {
        currency,
        income: 0,
        needSpent: 0,
        wantSpent: 0,
        spent: 0,
        savings: 0,
        allOutflows: 0,
        net: 0,
        entryCount: 0,
      };
    }
    return computeDayTotals(activeDay);
  }, [activeDay, currency]);

  const dayBudgetKey = anchorDate;
  const weekBudgetKey = getBudgetPeriodKeyForDate('week', anchorDate);
  const monthBudgetKey = getBudgetPeriodKeyForDate('month', anchorDate);

  const dayBudget = budgetMap.get(makeBudgetId('day', dayBudgetKey));
  const prevDayBudget = budgetMap.get(
    makeBudgetId('day', getPreviousBudgetPeriodKey('day', dayBudgetKey))
  );
  const weekBudget = budgetMap.get(makeBudgetId('week', weekBudgetKey));
  const prevWeekBudget = budgetMap.get(
    makeBudgetId('week', getPreviousBudgetPeriodKey('week', weekBudgetKey))
  );
  const monthBudget = budgetMap.get(makeBudgetId('month', monthBudgetKey));
  const prevMonthBudget = budgetMap.get(
    makeBudgetId('month', getPreviousBudgetPeriodKey('month', monthBudgetKey))
  );

  const weekSpent = useMemo(() => {
    const { start, end } = getWeekDateRange(anchorDate);
    return (allDays ?? [])
      .filter((d) => d.date >= start && d.date <= end && d.currency === currency)
      .reduce((sum, d) => sum + computeDayTotals(d).spent, 0);
  }, [allDays, anchorDate, currency]);

  const monthSpent = useMemo(() => {
    return (allDays ?? [])
      .filter((d) => getMonthKey(d.date) === monthBudgetKey && d.currency === currency)
      .reduce((sum, d) => sum + computeDayTotals(d).spent, 0);
  }, [allDays, monthBudgetKey, currency]);

  const previousBalance = useMemo(() => {
    if (!allDays) return null;
    return getPreviousClosingBalance(allDays, anchorDate, currency);
  }, [allDays, anchorDate, currency]);

  const navigatePeriod = (dir: -1 | 1) => {
    if (period === 'day') {
      const next = addDays(anchorDate, dir);
      if (next <= today) setAnchorDate(next);
      return;
    }
    if (period === 'week') {
      const next = addDays(anchorDate, dir * 7);
      if (dir < 0 || next <= today) setAnchorDate(next > today ? today : next);
      return;
    }
    if (period === 'month') {
      const d = parseLocalDate(anchorDate);
      d.setMonth(d.getMonth() + dir);
      const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
      if (dir < 0 || next <= today) setAnchorDate(next > today ? today : next);
      return;
    }
    const d = parseLocalDate(anchorDate);
    d.setFullYear(d.getFullYear() + dir);
    const next = `${d.getFullYear()}-01-01`;
    if (dir < 0 || next <= today) setAnchorDate(next > today ? today : next);
  };

  const periodFilter = useMemo(() => {
    if (period === 'week') {
      const { start, end } = getWeekDateRange(anchorDate);
      return {
        label: `${formatDateWithYear(start)} – ${formatDateWithYear(end)}`,
        days: (allDays ?? []).filter((d) => d.date >= start && d.date <= end),
      };
    }
    if (period === 'month') {
      const key = getMonthKey(anchorDate);
      const label = new Intl.DateTimeFormat('en-US', {
        month: 'long',
        year: 'numeric',
      }).format(parseLocalDate(anchorDate));
      return {
        label,
        days: (allDays ?? []).filter((d) => getMonthKey(d.date) === key),
      };
    }
    if (period === 'year') {
      const key = getYearKey(anchorDate);
      return {
        label: key,
        days: (allDays ?? []).filter((d) => getYearKey(d.date) === key),
      };
    }
    return {
      label: formatDisplayDate(anchorDate),
      days: activeDay ? [activeDay] : [],
    };
  }, [period, anchorDate, allDays, activeDay]);

  const periodSummary = useMemo(
    () => computePeriodAggregates(periodFilter.days, categories ?? []),
    [periodFilter.days, categories]
  );

  const noSpendStreak = useMemo(
    () => computeNoSpendStreak(allDays ?? [], today),
    [allDays, today]
  );

  const ledgerRows = useMemo<LedgerRow[]>(() => {
    if (!activeDay) return [];
    const rows: LedgerRow[] = [
      ...activeDay.expenses.map((item) => ({
        kind: 'expense' as const,
        createdAt: item.createdAt,
        item,
      })),
      ...activeDay.incomes.map((item) => ({
        kind: 'income' as const,
        createdAt: item.createdAt,
        item,
      })),
    ];
    return rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }, [activeDay]);

  const filteredLedger = useMemo(() => {
    if (activityFilter === 'expenses') {
      return ledgerRows.filter((r) => r.kind === 'expense');
    }
    if (activityFilter === 'income') {
      return ledgerRows.filter((r) => r.kind === 'income');
    }
    return ledgerRows;
  }, [ledgerRows, activityFilter]);

  const visualStatus = getMoneyDayVisualStatus(activeDay);
  const needPct =
    dayTotals.spent > 0 ? Math.round((dayTotals.needSpent / dayTotals.spent) * 100) : 0;
  const wantPct = dayTotals.spent > 0 ? 100 - needPct : 0;
  const isOpenEmpty = !activeDay || (!activeDay.closed && dayTotals.entryCount === 0);

  const targetActionDate = period === 'day' ? anchorDate : today;
  const showLogButtons =
    period === 'day' ? canEditSelectedDay : isViewingCurrentPeriod && canLogOnToday;

  const lockedPeriodLabel =
    period === 'day'
      ? isSelectedDayClosed
        ? 'Day closed & locked'
        : 'Past day · Locked'
      : !isViewingCurrentPeriod
        ? period === 'week'
          ? 'Past week · Read-only'
          : period === 'month'
            ? 'Past month · Read-only'
            : 'Past year · Read-only'
        : "Today's money closed & locked";

  return (
    <div className="space-y-6">
      {/* Compact Header + Focused Action Area */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="nimbus-page-title font-semibold tracking-tight">Money</h1>
          <p className="mt-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
            {period === 'day'
              ? isSelectedDayClosed
                ? 'Sealed daily record — read-only after closing.'
                : isViewingPastDay
                  ? 'Past day sealed in the vault — only today can be logged.'
                  : 'Log entries as you spend, then close the day to lock and reconcile.'
              : !isViewingCurrentPeriod
                ? `Archived cashflow · ${periodFilter.label} (read-only)`
                : `Cashflow overview · ${periodFilter.label}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showLogButtons ? (
            <>
              <button
                type="button"
                onClick={() => onNewExpense(targetActionDate)}
                className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Expense
              </button>
              <button
                type="button"
                onClick={() => onNewIncome(targetActionDate)}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-sm font-semibold"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Income
              </button>
              {period === 'day' && (
                <button
                  type="button"
                  onClick={() => onCloseDay(anchorDate)}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-sm font-semibold"
                  style={{
                    backgroundColor: 'var(--emerald-soft)',
                    borderColor: 'var(--emerald-solid)',
                    color: 'var(--emerald-text)',
                  }}
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Close day
                </button>
              )}
            </>
          ) : (
            <StatusChip variant="neutral" data-testid="money-day-locked" className="py-1.5 px-3">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              {lockedPeriodLabel}
            </StatusChip>
          )}
        </div>
      </div>

      {/* Single Calm Navigation Bar: Period Tabs + Date Stepper */}
      <div
        className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-[var(--radius-card)] border px-3 py-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className="inline-flex rounded-lg p-0.5 self-start"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
          role="tablist"
          aria-label="Money period view"
        >
          {(['day', 'week', 'month', 'year'] as PeriodView[]).map((p) => {
            const active = period === p;
            return (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPeriod(p)}
                className="rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  boxShadow: active ? 'var(--shadow-xs)' : 'none',
                }}
              >
                {p}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
          {anchorDate !== today && (
            <button
              type="button"
              onClick={() => setAnchorDate(today)}
              className="rounded-lg border px-2.5 py-1 text-xs font-medium shrink-0"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Today
            </button>
          )}
          <div className="flex items-center gap-1.5 min-w-0 flex-1 sm:flex-initial">
            <button
              type="button"
              onClick={() => navigatePeriod(-1)}
              aria-label={`Previous ${period}`}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="font-mono-num text-xs sm:text-sm font-medium min-w-0 flex-1 sm:flex-initial sm:min-w-[172px] text-center truncate">
              {periodFilter.label}
            </span>
            <button
              type="button"
              onClick={() => navigatePeriod(1)}
              disabled={anchorDate >= today}
              aria-label={`Next ${period}`}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors disabled:opacity-35"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* DAY VIEW — Asymmetric 12-Col Command Layout */}
      {period === 'day' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT PRIMARY COLUMN (8 cols): Hero Cashflow + Unified Activity Ledger */}
          <div className="lg:col-span-8 space-y-5 min-w-0">
            {/* Hero Cashflow Summary */}
            <Card className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {visualStatus === 'open' && isViewingPastDay ? (
                    <StatusChip variant="neutral" data-testid="money-status-chip">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      Missed · Sealed
                    </StatusChip>
                  ) : visualStatus === 'open' ? (
                    <StatusChip
                      variant={isOpenEmpty ? 'emerald' : 'brand'}
                      data-testid="money-status-chip"
                    >
                      <span
                        className={`nimbus-live-dot ${isOpenEmpty ? '' : 'nimbus-live-dot--brand'}`}
                        aria-hidden="true"
                      />
                      Live · Today
                    </StatusChip>
                  ) : (
                    <StatusChip
                      variant={
                        visualStatus === 'profit' || visualStatus === 'no-spend'
                          ? 'emerald'
                          : 'rose'
                      }
                      data-testid="money-status-chip"
                    >
                      {visualStatus === 'no-spend'
                        ? 'Closed · No-spend'
                        : visualStatus === 'profit'
                          ? 'Closed · Profit'
                          : 'Closed · Loss'}
                    </StatusChip>
                  )}
                  {activeDay?.lateEntry && <StatusChip variant="amber">Late entry</StatusChip>}
                </div>

                <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
                  {ledgerRows.length} {ledgerRows.length === 1 ? 'entry' : 'entries'}
                </span>
              </div>

              {isOpenEmpty ? (
                isViewingPastDay ? (
                  <div
                    data-testid="money-past-locked-state"
                    className="nimbus-vault-surface flex flex-col sm:flex-row sm:items-center justify-between gap-5 rounded-[var(--radius-card)] border px-5 py-5"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div
                        className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <EmptyStateIllustration kind="vault" />
                      </div>
                      <div className="space-y-1 min-w-0">
                        <div className="text-base font-semibold tracking-tight">
                          Sealed in the vault
                        </div>
                        <p
                          className="text-xs leading-relaxed max-w-md"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {formatDateWithYear(anchorDate)} passed with no entries. Past days stay locked so your ledger remains honest and untouched.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAnchorDate(today)}
                      className="btn-tactile inline-flex items-center justify-center gap-1.5 shrink-0 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Jump to today
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <div
                    data-testid="money-today-open-state"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-5 py-3"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="nimbus-open-halo flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl">
                        <EmptyStateIllustration kind="wallet" />
                      </div>
                      <div className="space-y-1.5 min-w-0">
                        <div className="text-base font-semibold tracking-tight">
                          Clean slate for today
                        </div>
                        <p
                          className="text-xs leading-relaxed max-w-md"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          Every entry shapes today&apos;s net in real time. Log expenses or income as they happen, or close tonight as a no-spend win.
                        </p>
                      </div>
                    </div>
                    {canEditSelectedDay && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onNewExpense(anchorDate)}
                          className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Log expense
                        </button>
                        <button
                          type="button"
                          onClick={() => onNewIncome(anchorDate)}
                          className="btn-tactile inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Income
                        </button>
                      </div>
                    )}
                  </div>
                )
              ) : (
                <>
                  {/* Single Clear Hero Metric */}
                  <div className="space-y-1.5">
                    <div
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {activeDay?.closed ? 'Day Result' : 'Running Net'}
                    </div>
                    <div
                      data-flip-money-total="true"
                      data-confetti-origin="money"
                      className="font-mono-num nimbus-hero-net font-bold tracking-tight break-words"
                      style={{
                        color:
                          dayTotals.net >= 0
                            ? 'var(--emerald-text)'
                            : 'var(--crimson-text)',
                      }}
                    >
                      <AnimatedMoney
                        amount={dayTotals.net}
                        currency={currency}
                        showPlusSign
                      />
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {activeDay?.isNoSpend
                        ? 'Zero spending logged for this closed day.'
                        : `Income (${formatMoney(dayTotals.income, currency)}) minus Need & Want (${formatMoney(dayTotals.spent, currency)}).`}
                    </p>
                  </div>

                  {/* Clean 3-Column Cashflow Breakdown */}
                  <div
                    className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t pt-4"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="space-y-0.5">
                      <div
                        className="inline-flex items-center gap-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <ArrowDownLeft
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--emerald-text)' }}
                          aria-hidden="true"
                        />
                        Income
                      </div>
                      <div className="font-mono-num text-lg font-semibold">
                        <AnimatedMoney amount={dayTotals.income} currency={currency} />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div
                        className="inline-flex items-center gap-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <ArrowUpRight
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--text-secondary)' }}
                          aria-hidden="true"
                        />
                        Spending
                      </div>
                      <div className="font-mono-num text-lg font-semibold">
                        <AnimatedMoney amount={dayTotals.spent} currency={currency} />
                      </div>
                      {dayTotals.spent > 0 && (
                        <div className="space-y-1">
                          <div
                            className="flex h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: 'var(--track-inactive)' }}
                          >
                            <div
                              style={{
                                width: `${needPct}%`,
                                backgroundColor: 'var(--accent-solid)',
                              }}
                            />
                            <div
                              style={{
                                width: `${wantPct}%`,
                                backgroundColor: 'var(--amber-solid)',
                              }}
                            />
                          </div>
                          <div
                            className="flex justify-between font-mono-num text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span>Need {needPct}%</span>
                            <span>Want {wantPct}%</span>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <div
                        className="inline-flex items-center gap-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <PiggyBank
                          className="h-3.5 w-3.5"
                          style={{ color: 'var(--emerald-text)' }}
                          aria-hidden="true"
                        />
                        Saved
                      </div>
                      <div
                        className="font-mono-num text-lg font-semibold"
                        style={{ color: 'var(--emerald-text)' }}
                      >
                        <AnimatedMoney amount={dayTotals.savings} currency={currency} />
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Excluded from loss
                      </div>
                    </div>
                  </div>
                </>
              )}
            </Card>

            {/* Unified Activity Ledger (shown when day has entries or is closed) */}
            {!isOpenEmpty && (
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-sm font-semibold">Activity</h2>
                  {ledgerRows.length > 0 && (
                    <div
                      className="inline-flex rounded-lg p-0.5 text-[11px]"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                      role="group"
                      aria-label="Filter day activity"
                    >
                      {(
                        [
                          { id: 'all', label: `All (${ledgerRows.length})` },
                          {
                            id: 'expenses',
                            label: `Expenses (${activeDay?.expenses.length ?? 0})`,
                          },
                          {
                            id: 'income',
                            label: `Income (${activeDay?.incomes.length ?? 0})`,
                          },
                        ] as const
                      ).map((tab) => {
                        const selected = activityFilter === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setActivityFilter(tab.id)}
                            className="rounded-md px-2 py-1 font-medium transition-colors"
                            style={{
                              backgroundColor: selected
                                ? 'var(--bg-surface)'
                                : 'transparent',
                              color: selected
                                ? 'var(--text-primary)'
                                : 'var(--text-muted)',
                            }}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {canEditSelectedDay && (
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => onNewExpense(anchorDate)}
                      className="font-medium transition-opacity hover:opacity-80"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      + Expense
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewIncome(anchorDate)}
                      className="font-medium transition-opacity hover:opacity-80"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      + Income
                    </button>
                  </div>
                )}
              </div>

              {filteredLedger.length > 0 ? (
                <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {filteredLedger.map((row) => {
                    if (row.kind === 'income') {
                      const inc = row.item;
                      return (
                        <li
                          key={`inc-${inc.id}`}
                          className="flex items-center justify-between gap-3 py-3 text-sm"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                              style={{
                                backgroundColor: 'var(--emerald-soft)',
                                color: 'var(--emerald-text)',
                              }}
                            >
                              <ArrowDownLeft className="h-4 w-4" aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-medium truncate">
                                  {inc.source || 'Income'}
                                </span>
                                <span
                                  className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                                  style={{
                                    backgroundColor: 'var(--emerald-soft)',
                                    color: 'var(--emerald-text)',
                                  }}
                                >
                                  Income
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className="font-mono-num font-semibold"
                              style={{ color: 'var(--emerald-text)' }}
                            >
                              +{formatMoney(inc.amount, inc.currency)}
                            </span>
                            {canEditSelectedDay && (
                              <button
                                type="button"
                                aria-label={`Delete ${inc.source || 'income'}`}
                                onClick={() => void deleteIncomeFromDay(anchorDate, inc.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:opacity-80"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    }

                    const exp = row.item;
                    const cat = categoryMap.get(exp.categoryId);
                    return (
                      <li
                        key={`exp-${exp.id}`}
                        className="flex items-center justify-between gap-3 py-3 text-sm"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-tile)]"
                            style={{ backgroundColor: 'var(--bg-subtle)' }}
                          >
                            <CategoryIcon
                              icon={cat?.icon ?? 'Tag'}
                              color={resolveCategoryColor(exp.categoryId, resolvedTheme, cat?.color)}
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium truncate">
                                {cat?.name ?? exp.categoryId}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                                style={{
                                  backgroundColor:
                                    exp.type === 'savings'
                                      ? 'var(--emerald-soft)'
                                      : exp.isUnknown
                                        ? 'var(--amber-soft)'
                                        : exp.type === 'want'
                                          ? 'var(--amber-soft)'
                                          : 'var(--bg-subtle)',
                                  color:
                                    exp.type === 'savings'
                                      ? 'var(--emerald-text)'
                                      : exp.isUnknown || exp.type === 'want'
                                        ? 'var(--amber-text)'
                                        : 'var(--text-muted)',
                                }}
                              >
                                {exp.isUnknown ? 'Wallet check' : exp.type}
                              </span>
                            </div>
                            {exp.note && (
                              <p
                                className="text-xs mt-0.5 break-words"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {exp.note}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className="font-mono-num font-semibold"
                            style={{
                              color:
                                exp.type === 'savings'
                                  ? 'var(--emerald-text)'
                                  : 'var(--text-primary)',
                            }}
                          >
                            {exp.type === 'savings' ? '' : '-'}
                            {formatMoney(exp.amount, exp.currency)}
                          </span>
                          {canEditSelectedDay && (
                            <button
                              type="button"
                              aria-label={`Delete ${cat?.name ?? 'expense'}`}
                              onClick={() => void deleteExpenseFromDay(anchorDate, exp.id)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:opacity-80"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="flex flex-col items-center justify-center py-9 text-center space-y-2">
                  <Wallet
                    className="h-5 w-5"
                    style={{ color: 'var(--text-muted)' }}
                    aria-hidden="true"
                  />
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {ledgerRows.length === 0
                      ? isSelectedDayClosed
                        ? 'No entries were recorded on this closed day.'
                        : 'Nothing logged for this date yet.'
                      : `No ${activityFilter} entries for this date.`}
                  </p>
                </div>
              )}
            </Card>
            )}
          </div>

          {/* RIGHT RAIL (4 cols): Daily/Weekly/Monthly Budgets + Wallet & Lock Status + Calm Coach */}
          <div className="lg:col-span-4 space-y-5 min-w-0">
            <BudgetCard
              period="day"
              periodKey={dayBudgetKey}
              spent={dayTotals.spent}
              currency={currency}
              today={today}
              record={dayBudget}
              previousRecord={prevDayBudget}
              isDayClosed={isSelectedDayClosed}
              extraFooter={
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--text-muted)' }}>
                      {isAnchorInCurrentWeek ? 'This week' : 'That week'}
                    </span>
                    {weekBudget ? (
                      <button
                        type="button"
                        onClick={() => setPeriod('week')}
                        className="font-mono-num font-medium transition-opacity hover:opacity-80"
                        style={{
                          color:
                            weekSpent > weekBudget.amount
                              ? 'var(--crimson-text)'
                              : 'var(--text-primary)',
                        }}
                      >
                        {formatMoney(weekSpent, weekBudget.currency)} /{' '}
                        {formatMoney(weekBudget.amount, weekBudget.currency)}
                      </button>
                    ) : isAnchorInCurrentWeek ? (
                      <button
                        type="button"
                        onClick={() => setPeriod('week')}
                        className="font-medium transition-opacity hover:opacity-80"
                        style={{ color: 'var(--accent-text)' }}
                      >
                        Set weekly →
                      </button>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>Not set</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--text-muted)' }}>
                      {isAnchorInCurrentMonth ? 'This month' : 'That month'}
                    </span>
                    {monthBudget ? (
                      <button
                        type="button"
                        onClick={() => setPeriod('month')}
                        className="font-mono-num font-medium transition-opacity hover:opacity-80"
                        style={{
                          color:
                            monthSpent > monthBudget.amount
                              ? 'var(--crimson-text)'
                              : 'var(--text-primary)',
                        }}
                      >
                        {formatMoney(monthSpent, monthBudget.currency)} /{' '}
                        {formatMoney(monthBudget.amount, monthBudget.currency)}
                      </button>
                    ) : isAnchorInCurrentMonth ? (
                      <button
                        type="button"
                        onClick={() => setPeriod('month')}
                        className="font-medium transition-opacity hover:opacity-80"
                        style={{ color: 'var(--accent-text)' }}
                      >
                        Set monthly →
                      </button>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>Not set</span>
                    )}
                  </div>
                </div>
              }
            />

            {/* Wallet & Day Closure Card */}
            <Card className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Scale
                    className="h-4 w-4"
                    style={{ color: 'var(--accent-text)' }}
                    aria-hidden="true"
                  />
                  <h2 className="text-sm font-semibold">Wallet &amp; closure</h2>
                </div>
                {!canEditSelectedDay && (
                  <Lock
                    className="h-3.5 w-3.5"
                    style={{ color: 'var(--text-muted)' }}
                    aria-hidden="true"
                  />
                )}
              </div>

              {activeDay?.closingBalance !== null && activeDay?.closingBalance !== undefined ? (
                <div className="space-y-1">
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    Closing wallet balance
                  </div>
                  <div className="font-mono-num text-xl font-semibold">
                    {formatMoney(activeDay.closingBalance, currency)}
                  </div>
                  {(activeDay.unknownAmount ?? 0) > 0 && (
                    <p className="text-xs" style={{ color: 'var(--amber-text)' }}>
                      Includes {formatMoney(activeDay.unknownAmount ?? 0, currency)} auto-reconciled shortfall.
                    </p>
                  )}
                </div>
              ) : previousBalance ? (
                <div className="space-y-1">
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    Last recorded wallet balance
                  </div>
                  <div className="font-mono-num text-lg font-semibold">
                    {formatMoney(previousBalance.closingBalance, currency)}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    From {formatDateWithYear(previousBalance.date)}
                  </div>
                </div>
              ) : (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  Enter your cash + mobile money total when closing the day to track your running wallet balance.
                </p>
              )}

              <div
                className="border-t pt-3.5"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {isSelectedDayClosed ? (
                  <div
                    className="flex items-start gap-2 text-xs"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      This day is closed and locked. Entries can no longer be edited or deleted.
                    </span>
                  </div>
                ) : canEditSelectedDay ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => onCloseDay(anchorDate)}
                      className="btn-tactile flex w-full items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors"
                      style={{
                        backgroundColor: 'var(--emerald-soft)',
                        borderColor: 'var(--emerald-solid)',
                        color: 'var(--emerald-text)',
                      }}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Close &amp; lock {anchorDate === today ? 'today' : 'this day'}
                    </button>
                    <p className="text-[11px] text-center" style={{ color: 'var(--text-muted)' }}>
                      You can keep editing until you close the day.
                    </p>
                  </div>
                ) : (
                  <div
                    className="flex items-start gap-2 text-xs"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Past day locked — only today can be logged or closed.
                    </span>
                  </div>
                )}
              </div>
            </Card>

            {/* Calm Coach Insight in the right rail */}
            {activeDay?.advice && (
              <CoachNoteCard note={activeDay.advice} label="Day coach note" />
            )}
          </div>
        </div>
      ) : (
        <MoneyInsights
          summary={periodSummary}
          noSpendStreak={noSpendStreak}
          periodLabel={periodFilter.label}
          periodBudgetSlot={
            period === 'week' ? (
              <BudgetCard
                period="week"
                periodKey={weekBudgetKey}
                spent={weekSpent}
                currency={currency}
                today={today}
                record={weekBudget}
                previousRecord={prevWeekBudget}
              />
            ) : period === 'month' ? (
              <BudgetCard
                period="month"
                periodKey={monthBudgetKey}
                spent={monthSpent}
                currency={currency}
                today={today}
                record={monthBudget}
                previousRecord={prevMonthBudget}
              />
            ) : undefined
          }
          periodAdviceSlot={
            activePeriodAdvice ? (
              <CoachNoteCard
                note={activePeriodAdvice.advice}
                label={`${period} coach note · ${activePeriodAdvice.periodKey}`}
              />
            ) : undefined
          }
        />
      )}
    </div>
  );
}

export default MoneyPage;
