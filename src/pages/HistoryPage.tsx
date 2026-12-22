import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { motion } from 'framer-motion';
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  PenLine,
  Plus,
  Target,
  Wallet,
} from 'lucide-react';
import { useMotionLevel } from '../motion/MotionProvider';
import { MOTION_SPRINGS } from '../motion/tokens';
import { Card } from '../components/ui/Card';
import { CoachNoteCard } from '../components/advice/CoachNoteCard';
import {
  MonthCalendarHeatmap,
  WeekHeatmapStrip,
  YearCalendarHeatmap,
} from '../components/history/CalendarHeatmap';
import {
  CareerDailyScoreLineChart,
  CareerDayPillarsChart,
  CareerMonthlyAvgChart,
  MoneyDayCategoryChart,
  MoneyNetBarChart,
} from '../components/history/HistoryCharts';
import {
  CareerHistorySummaryCard,
  MoneyHistorySummaryCard,
} from '../components/history/HistorySummaries';
import { DayDetailContent } from '../components/history/DayDetailContent';
import { DayDetailDrawer } from '../components/history/DayDetailDrawer';
import { HistoryDayLedger } from '../components/history/HistoryDayLedger';
import { db } from '../db/database';
import {
  queryAllBudgets,
  queryGoalDaysInRange,
  queryMoneyDaysInRange,
  queryPeriodAdviceById,
} from '../db/history-queries';
import { getBudgetPeriodKeyForDate, makeBudgetId } from '../domain/budgets';
import { formatMoney } from '../domain/currencies';
import {
  formatDateWithYear,
  formatDisplayDate,
  getMonthKey,
  getYearKey,
} from '../domain/dates';
import { useClock } from '../hooks/useToday';
import {
  buildCareerDailyScoreChartData,
  buildCareerMonthlyAvgChartData,
  buildMoneyDailyNetChartData,
  buildMoneyMonthlyNetChartData,
  computeCareerPeriodSummary,
  getIsoWeekDates,
  getMonthCalendarGrid,
  getPeriodDateRange,
  getYearCalendarGrid,
  resolveCareerFirstUsedDate,
  stepHistoryAnchor,
  type HistoryFeature,
  type HistoryPeriod,
} from '../domain/history';
import { computePeriodAggregates } from '../domain/money';
import type { CurrencyCode } from '../domain/types';

// Remember last toggle and period filter in memory for the current session
let sessionFeature: HistoryFeature = 'money';
let sessionPeriod: HistoryPeriod = 'month';

interface HistoryPageProps {
  onNewExpense: (date?: string) => void;
  onNewIncome: (date?: string) => void;
  onCloseDay: (date: string) => void;
  onLogCareer: (date: string) => void;
}

export function HistoryPage({
  onNewExpense,
  onNewIncome,
  onCloseDay,
  onLogCareer,
}: HistoryPageProps) {
  const { today, now, cutoffTime } = useClock();
  const { level } = useMotionLevel();
  const animateTabs = level !== 'off';
  const [searchParams, setSearchParams] = useSearchParams();
  const [feature, setFeature] = useState<HistoryFeature>(sessionFeature);
  const [period, setPeriod] = useState<HistoryPeriod>(sessionPeriod);
  const [anchorDate, setAnchorDate] = useState(today);
  const [drawerDate, setDrawerDate] = useState<string | null>(null);
  const [slideDirection, setSlideDirection] = useState<-1 | 0 | 1>(0);

  // Support Command Palette "Jump to date in History" via /history?date=YYYY-MM-DD
  useEffect(() => {
    const paramDate = searchParams.get('date');
    if (paramDate && /^\d{4}-\d{2}-\d{2}$/.test(paramDate)) {
      setAnchorDate(paramDate);
      setPeriod('month');
      setDrawerDate(paramDate);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    sessionFeature = feature;
  }, [feature]);

  useEffect(() => {
    sessionPeriod = period;
  }, [period]);

  // Mark starter checklist viewedHistory once
  useEffect(() => {
    void db.settings.get('default').then((s) => {
      if (s && !s.starterChecklist.viewedHistory) {
        void db.settings.update('default', {
          starterChecklist: { ...s.starterChecklist, viewedHistory: true },
        });
      }
    });
  }, []);

  const periodRange = useMemo(
    () => getPeriodDateRange(period, anchorDate),
    [period, anchorDate]
  );

  // On Day view, fetch the surrounding month range so the jump heatmap works via indexed query
  const fetchRange = useMemo(() => {
    if (period === 'day') {
      const mGrid = getMonthCalendarGrid(getMonthKey(anchorDate));
      return { start: mGrid.startDate, end: mGrid.endDate };
    }
    return { start: periodRange.start, end: periodRange.end };
  }, [period, anchorDate, periodRange.start, periodRange.end]);

  // Single atomic live query prevents cascading re-renders across period/tab switches
  const historyData = useLiveQuery(async () => {
    const [
      settings,
      categories,
      goals,
      openQuestions,
      moneyDays,
      goalDays,
      allBudgets,
      savedPeriodAdvice,
      quizSessions,
    ] = await Promise.all([
      db.settings.get('default'),
      db.categories.toArray(),
      db.goals.toArray(),
      db.openQuestions.toArray(),
      queryMoneyDaysInRange(fetchRange.start, fetchRange.end),
      queryGoalDaysInRange(fetchRange.start, fetchRange.end),
      queryAllBudgets(),
      period === 'day'
        ? Promise.resolve(undefined)
        : queryPeriodAdviceById(feature, period, periodRange.periodKey),
      db.quizSessions.toArray(),
    ]);
    return {
      settings,
      categories,
      goals,
      openQuestions,
      moneyDays,
      goalDays,
      allBudgets,
      savedPeriodAdvice,
      quizSessions,
    };
  }, [fetchRange.start, fetchRange.end, feature, period, periodRange.periodKey]);

  const settings = historyData?.settings;
  const categories = useMemo(() => historyData?.categories ?? [], [historyData?.categories]);
  const goals = useMemo(() => historyData?.goals ?? [], [historyData?.goals]);
  const openQuestions = useMemo(
    () => historyData?.openQuestions ?? [],
    [historyData?.openQuestions]
  );
  const moneyDays = useMemo(() => historyData?.moneyDays ?? [], [historyData?.moneyDays]);
  const goalDays = useMemo(() => historyData?.goalDays ?? [], [historyData?.goalDays]);
  const allBudgets = useMemo(() => historyData?.allBudgets ?? [], [historyData?.allBudgets]);
  const savedPeriodAdvice = historyData?.savedPeriodAdvice;

  const budgetMap = useMemo(
    () => new Map(allBudgets.map((b) => [b.id, b])),
    [allBudgets]
  );

  const moneyDayMap = useMemo(
    () => new Map(moneyDays.map((d) => [d.date, d])),
    [moneyDays]
  );
  const goalDayMap = useMemo(
    () => new Map(goalDays.map((d) => [d.date, d])),
    [goalDays]
  );
  const quizSessionByDate = useMemo(
    () => new Map((historyData?.quizSessions ?? []).map((s) => [s.date, s])),
    [historyData?.quizSessions]
  );

  const weekDates = useMemo(() => getIsoWeekDates(anchorDate), [anchorDate]);
  const monthGrid = useMemo(
    () => getMonthCalendarGrid(getMonthKey(anchorDate)),
    [anchorDate]
  );
  const yearGrid = useMemo(
    () => getYearCalendarGrid(getYearKey(anchorDate)),
    [anchorDate]
  );

  const datesInActivePeriod = useMemo(() => {
    if (period === 'day') return [anchorDate];
    if (period === 'week') return weekDates;
    if (period === 'month') return monthGrid.dates;
    return yearGrid.months.flatMap((m) => m.dates);
  }, [period, anchorDate, weekDates, monthGrid.dates, yearGrid.months]);

  const moneyPeriodDays = useMemo(
    () =>
      moneyDays.filter(
        (d) => d.date >= periodRange.start && d.date <= periodRange.end
      ),
    [moneyDays, periodRange.start, periodRange.end]
  );

  const moneySummary = useMemo(
    () => computePeriodAggregates(moneyPeriodDays, categories),
    [moneyPeriodDays, categories]
  );

  const careerFirstUsedDate = useMemo(
    () =>
      resolveCareerFirstUsedDate({
        createdAt: settings?.createdAt,
        goals,
        goalDays,
      }),
    [settings?.createdAt, goals, goalDays]
  );

  const careerSummary = useMemo(
    () =>
      computeCareerPeriodSummary({
        datesInPeriod: datesInActivePeriod,
        goalDays,
        goals,
        today,
        firstUsedDate: careerFirstUsedDate,
      }),
    [datesInActivePeriod, goalDays, goals, today, careerFirstUsedDate]
  );

  const primaryCurrency: CurrencyCode =
    moneySummary.byCurrency[0]?.currency ?? settings?.currency ?? 'GHS';

  const moneyDailyChartData = useMemo(
    () =>
      buildMoneyDailyNetChartData(
        period === 'week' ? weekDates : monthGrid.dates,
        moneyPeriodDays,
        primaryCurrency
      ),
    [period, weekDates, monthGrid.dates, moneyPeriodDays, primaryCurrency]
  );

  const moneyMonthlyChartData = useMemo(
    () => buildMoneyMonthlyNetChartData(yearGrid.yearKey, moneyPeriodDays, primaryCurrency),
    [yearGrid.yearKey, moneyPeriodDays, primaryCurrency]
  );

  const careerDailyChartData = useMemo(
    () =>
      buildCareerDailyScoreChartData(
        period === 'week' ? weekDates : monthGrid.dates,
        goalDays
      ),
    [period, weekDates, monthGrid.dates, goalDays]
  );

  const careerMonthlyChartData = useMemo(
    () => buildCareerMonthlyAvgChartData(yearGrid.yearKey, goalDays),
    [yearGrid.yearKey, goalDays]
  );

  const isAtCurrentPeriod = useMemo(() => {
    const currentRange = getPeriodDateRange(period, today);
    return periodRange.periodKey === currentRange.periodKey;
  }, [period, today, periodRange.periodKey]);

  const handleSelectHeatmapDate = (date: string) => {
    if (period === 'day') {
      setAnchorDate(date);
    } else {
      setDrawerDate(date);
    }
  };

  const hasMoneyDataInPeriod = moneyPeriodDays.length > 0;
  const hasCareerDataInPeriod =
    careerSummary.greens + careerSummary.reds + careerSummary.restDays > 0;

  const selectedDayMoney = moneyDayMap.get(anchorDate);
  const selectedDayCareer = goalDayMap.get(anchorDate);
  const selectedDayMoneyAgg = useMemo(
    () =>
      selectedDayMoney
        ? computePeriodAggregates([selectedDayMoney], categories).byCurrency[0]
        : undefined,
    [selectedDayMoney, categories]
  );

  return (
    <div className="space-y-6">
      {/* Header + Top Money | Career Toggle */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="nimbus-page-title font-semibold tracking-tight">History</h1>
          <p className="mt-0.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
            Inspect daily logs, calendar patterns, saved Coach notes, and period trends.
          </p>
        </div>

        <div
          className="inline-flex rounded-[var(--radius-control)] border p-1 self-start"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
          role="tablist"
          aria-label="History feature toggle"
        >
          {(
            [
              { id: 'money', label: 'Money', icon: Wallet },
              { id: 'career', label: 'Career', icon: Target },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = feature === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setFeature(tab.id);
                  setDrawerDate(null);
                }}
                className="relative inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors"
                style={{
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {active &&
                  (animateTabs ? (
                    <motion.span
                      layoutId="history-feature-pill"
                      transition={MOTION_SPRINGS.indicator}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-md"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        boxShadow: 'var(--shadow-card)',
                      }}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-md"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        boxShadow: 'var(--shadow-card)',
                      }}
                    />
                  ))}
                <span className="relative z-10 inline-flex items-center gap-1.5">
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Period Filter + Date Navigation */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          className="inline-flex rounded-[var(--radius-control)] border p-1 self-start"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
          role="tablist"
          aria-label="History period filter"
        >
          {(['day', 'week', 'month', 'year'] as HistoryPeriod[]).map((p) => {
            const active = period === p;
            return (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setPeriod(p);
                  setDrawerDate(null);
                }}
                className="relative rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors"
                style={{
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {active &&
                  (animateTabs ? (
                    <motion.span
                      layoutId="history-period-pill"
                      transition={MOTION_SPRINGS.indicator}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-md"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        boxShadow: 'var(--shadow-card)',
                      }}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-md"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        boxShadow: 'var(--shadow-card)',
                      }}
                    />
                  ))}
                <span className="relative z-10">{p}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => {
              setSlideDirection(-1);
              setAnchorDate((d) => stepHistoryAnchor(period, d, -1, today));
            }}
            aria-label={`Previous ${period}`}
            className="btn-tactile inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="font-mono-num text-xs sm:text-sm font-medium min-w-0 flex-1 sm:flex-initial sm:min-w-[180px] text-center truncate">
            {periodRange.label}
          </span>
          <button
            type="button"
            disabled={isAtCurrentPeriod}
            onClick={() => {
              setSlideDirection(1);
              setAnchorDate((d) => stepHistoryAnchor(period, d, 1, today));
            }}
            aria-label={`Next ${period}`}
            className="btn-tactile inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          {(!isAtCurrentPeriod || anchorDate !== today) && (
            <button
              type="button"
              onClick={() => {
                setSlideDirection(1);
                setAnchorDate(today);
              }}
              className="btn-tactile rounded-lg border px-2.5 py-1 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              Today
            </button>
          )}
        </div>
      </div>

      {/* ==================== DAY VIEW (Month Jump Heatmap + Inline Detail + Day Chart) ==================== */}
      {period === 'day' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <Card
            className="lg:col-span-5 space-y-3 border-t-2"
            style={{
              borderTopColor: feature === 'money' ? 'var(--accent-solid)' : 'var(--emerald-solid)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{monthGrid.label}</h2>
              <span className="hidden sm:inline text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Hover to preview · Click to inspect
              </span>
              <span className="sm:hidden text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Tap to inspect · Hold to peek
              </span>
            </div>
            <MonthCalendarHeatmap
              grid={monthGrid}
              feature={feature}
              moneyDayMap={moneyDayMap}
              goalDayMap={goalDayMap}
              selectedDate={anchorDate}
              today={today}
              now={now}
              cutoffTime={cutoffTime}
              firstUsedDate={careerFirstUsedDate}
              onSelectDate={handleSelectHeatmapDate}
              slideDirection={slideDirection}
            />
          </Card>

          <div className="lg:col-span-7 space-y-5">
            <Card className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">
                  {formatDisplayDate(anchorDate)}
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {feature === 'money' ? 'Money day detail' : 'Career day detail'}
                </p>
              </div>
              <DayDetailContent
                feature={feature}
                date={anchorDate}
                today={today}
                now={now}
                cutoffTime={cutoffTime}
                firstUsedDate={careerFirstUsedDate}
                moneyDay={selectedDayMoney}
                goalDay={selectedDayCareer}
                quizSession={quizSessionByDate.get(anchorDate) ?? null}
                openQuestions={openQuestions}
                dayBudget={budgetMap.get(makeBudgetId('day', anchorDate))}
                weekBudget={budgetMap.get(
                  makeBudgetId('week', getBudgetPeriodKeyForDate('week', anchorDate))
                )}
                monthBudget={budgetMap.get(
                  makeBudgetId('month', getBudgetPeriodKeyForDate('month', anchorDate))
                )}
                categories={categories}
                goals={goals}
                onEditMoneyExpense={(d) => onNewExpense(d)}
                onEditMoneyIncome={(d) => onNewIncome(d)}
                onEditMoneyClose={(d) => onCloseDay(d)}
                onEditCareerLog={(d) => onLogCareer(d)}
              />
            </Card>

            {feature === 'money' &&
              selectedDayMoney &&
              selectedDayMoneyAgg &&
              selectedDayMoneyAgg.categoryBreakdown.length > 0 && (
                <MoneyDayCategoryChart
                  categories={selectedDayMoneyAgg.categoryBreakdown}
                  currency={selectedDayMoneyAgg.currency}
                />
              )}

            {feature === 'career' &&
              selectedDayCareer &&
              (selectedDayCareer.scoringVersion ?? 1) < 2 && (
                <CareerDayPillarsChart day={selectedDayCareer} />
              )}
          </div>
        </div>
      )}

      {/* ==================== WEEK / MONTH / YEAR VIEWS ==================== */}
      {period !== 'day' && (
        <div className="space-y-5">
          {/* Calendar / Strip Heatmap */}
          <Card
            className="space-y-3 border-t-2"
            style={{
              borderTopColor: feature === 'money' ? 'var(--accent-solid)' : 'var(--emerald-solid)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {period === 'week'
                  ? `Week strip (${periodRange.periodKey})`
                  : period === 'month'
                    ? `${monthGrid.label} calendar`
                    : `${yearGrid.yearKey} overview`}
              </h2>
              <span className="hidden sm:inline text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Hover any day to preview · Click or arrow keys + Enter to inspect
              </span>
              <span className="sm:hidden text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Tap any day · Hold &amp; drag to peek
              </span>
            </div>

            {period === 'week' && (
              <WeekHeatmapStrip
                dates={weekDates}
                feature={feature}
                moneyDayMap={moneyDayMap}
                goalDayMap={goalDayMap}
                selectedDate={drawerDate}
                today={today}
                now={now}
                cutoffTime={cutoffTime}
                firstUsedDate={careerFirstUsedDate}
                onSelectDate={handleSelectHeatmapDate}
              />
            )}

            {period === 'month' && (
              <MonthCalendarHeatmap
                grid={monthGrid}
                feature={feature}
                moneyDayMap={moneyDayMap}
                goalDayMap={goalDayMap}
                selectedDate={drawerDate}
                today={today}
                now={now}
                cutoffTime={cutoffTime}
                firstUsedDate={careerFirstUsedDate}
                onSelectDate={handleSelectHeatmapDate}
                slideDirection={slideDirection}
              />
            )}

            {period === 'year' && (
              <YearCalendarHeatmap
                grid={yearGrid}
                feature={feature}
                moneyDayMap={moneyDayMap}
                goalDayMap={goalDayMap}
                selectedDate={drawerDate}
                today={today}
                now={now}
                cutoffTime={cutoffTime}
                firstUsedDate={careerFirstUsedDate}
                onSelectDate={handleSelectHeatmapDate}
              />
            )}
          </Card>

          {/* Saved Period Coach Note */}
          {savedPeriodAdvice && (
            <CoachNoteCard
              note={savedPeriodAdvice.advice}
              label={`${period} coach note · ${savedPeriodAdvice.periodKey}`}
            />
          )}

          {/* Period Summary + Chart OR Tidy Empty State */}
          {feature === 'money' ? (
            hasMoneyDataInPeriod ? (
              <>
                <MoneyHistorySummaryCard summary={moneySummary} />
                {period === 'year' ? (
                  <MoneyNetBarChart
                    data={moneyMonthlyChartData}
                    currency={primaryCurrency}
                    title={`Monthly net (${yearGrid.yearKey} · ${primaryCurrency})`}
                    summaryText={`Net across ${yearGrid.yearKey}: ${
                      (moneySummary.byCurrency[0]?.net ?? 0) >= 0 ? '+' : ''
                    }${formatMoney(moneySummary.byCurrency[0]?.net ?? 0, primaryCurrency)} across ${moneySummary.daysClosed} closed days.`}
                  />
                ) : (
                  <MoneyNetBarChart
                    data={moneyDailyChartData}
                    currency={primaryCurrency}
                    title={`Daily net (${primaryCurrency})`}
                    summaryText={`Period net: ${
                      (moneySummary.byCurrency[0]?.net ?? 0) >= 0 ? '+' : ''
                    }${formatMoney(moneySummary.byCurrency[0]?.net ?? 0, primaryCurrency)} across ${moneySummary.daysClosed} closed days.`}
                  />
                )}
              </>
            ) : (
              <Card className="flex flex-col items-center justify-center py-12 text-center space-y-3">
                <CalendarClock
                  className="h-7 w-7"
                  style={{ color: 'var(--text-muted)' }}
                  aria-hidden="true"
                />
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                  No money records exist for {periodRange.label} yet.
                </p>
                {isAtCurrentPeriod && (
                  <button
                    type="button"
                    onClick={() => onNewExpense(today)}
                    className="btn-ink btn-tactile inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Log your first expense
                  </button>
                )}
              </Card>
            )
          ) : hasCareerDataInPeriod ? (
            <>
              <CareerHistorySummaryCard summary={careerSummary} />
              {period === 'year' ? (
                <CareerMonthlyAvgChart
                  data={careerMonthlyChartData}
                  summaryText={`${yearGrid.yearKey}: ${careerSummary.greens} greens, ${careerSummary.reds} reds, average score ${careerSummary.averageScore ?? '—'}/100.`}
                />
              ) : (
                <CareerDailyScoreLineChart
                  data={careerDailyChartData}
                  summaryText={`${periodRange.label}: ${careerSummary.greens} emerald and ${careerSummary.reds} crimson days (average ${careerSummary.averageScore ?? '—'}/100; green threshold at 75).`}
                />
              )}
            </>
          ) : (
            <Card className="flex flex-col items-center justify-center py-12 text-center space-y-3">
              <CalendarClock
                className="h-7 w-7"
                style={{ color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                No career logs exist for {periodRange.label} yet.
              </p>
              {isAtCurrentPeriod && (
                <button
                  type="button"
                  onClick={() => onLogCareer(today)}
                  className="btn-ink btn-tactile inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                >
                  <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                  Log your first day
                </button>
              )}
            </Card>
          )}
          {/* Complete Entered Days Ledger & Period Budgets (never loses a single day) */}
          <HistoryDayLedger
            feature={feature}
            period={period}
            periodKey={periodRange.periodKey}
            periodLabel={periodRange.label}
            startDate={periodRange.start}
            endDate={periodRange.end}
            moneyDays={moneyDays}
            goalDays={goalDays}
            budgets={allBudgets}
            categories={categories}
            goals={goals}
            onInspectDate={(d) => setDrawerDate(d)}
            onJumpToMonth={(monthStart) => {
              setPeriod('month');
              setAnchorDate(monthStart);
            }}
          />
        </div>
      )}

      {/* Slide-over Day Detail Drawer (Week / Month / Year views) */}
      <DayDetailDrawer
        open={drawerDate !== null}
        date={drawerDate}
        subtitle={
          drawerDate
            ? `${feature === 'money' ? 'Money' : 'Career'} record · ${formatDateWithYear(drawerDate)}`
            : ''
        }
        onClose={() => setDrawerDate(null)}
      >
        {drawerDate && (
          <DayDetailContent
            feature={feature}
            date={drawerDate}
            today={today}
            now={now}
            cutoffTime={cutoffTime}
            firstUsedDate={careerFirstUsedDate}
            moneyDay={moneyDayMap.get(drawerDate)}
            goalDay={goalDayMap.get(drawerDate)}
            quizSession={quizSessionByDate.get(drawerDate) ?? null}
            openQuestions={openQuestions}
            dayBudget={budgetMap.get(makeBudgetId('day', drawerDate))}
            weekBudget={budgetMap.get(
              makeBudgetId('week', getBudgetPeriodKeyForDate('week', drawerDate))
            )}
            monthBudget={budgetMap.get(
              makeBudgetId('month', getBudgetPeriodKeyForDate('month', drawerDate))
            )}
            categories={categories}
            goals={goals}
            onEditMoneyExpense={(d) => {
              setDrawerDate(null);
              onNewExpense(d);
            }}
            onEditMoneyIncome={(d) => {
              setDrawerDate(null);
              onNewIncome(d);
            }}
            onEditMoneyClose={(d) => {
              setDrawerDate(null);
              onCloseDay(d);
            }}
            onEditCareerLog={(d) => {
              setDrawerDate(null);
              onLogCareer(d);
            }}
          />
        )}
      </DayDetailDrawer>
    </div>
  );
}

export default HistoryPage;
