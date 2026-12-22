import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { motion } from 'framer-motion';
import {
  Check,
  CheckCircle2,
  Download,
  Flame,
  Lock,
  Minus,
  PenLine,
  Plus,
  Target,
  Wallet,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Card } from '../components/ui/Card';
import { AnimatedMoney, AnimatedNumber } from '../components/ui/AnimatedNumber';
import { StatusChip } from '../components/ui/StatusChip';
import { StreakFlame } from '../components/ui/StreakFlame';
import { PageSkeleton } from '../components/ui/Skeleton';
import { useMotionLevel } from '../motion/MotionProvider';
import { MOTION_DURATIONS, MOTION_EASINGS, MOTION_LIMITS } from '../motion/tokens';
import { JourneyProgressRing } from '../components/career/JourneyProgressRing';
import { PendingQuizCard } from '../components/career/PendingQuizCard';
import { ReRateDueCard } from '../components/dashboard/ReRateDueCard';
import { StarterWeekChecklist } from '../components/dashboard/StarterWeekChecklist';
import { isQuizApiConfigured } from '../api/quiz-client';
import { APP_CONFIG } from '../config/app-config';
import { downloadNimbusBackup } from '../db/backup';
import { setOrUpdateBudget } from '../db/budget-actions';
import { db } from '../db/database';
import { QUIZ_TOKEN_SECRET_KEY, quizSessionIdForDate } from '../db/quiz-actions';
import { CURRENCY_MAP, formatMoney } from '../domain/currencies';
import {
  formatDateWithYear,
  formatDisplayDate,
  formatShortDate,
  getGreeting,
  getLastNDays,
  getWeekDateRange,
} from '../domain/dates';
import {
  computeDailyCapStatus,
  computeDayTotals,
  computeMoneyStreak,
  computePeriodAggregates,
  getMoneyDayVisualStatus,
} from '../domain/money';
import {
  CUTOFF_COPY,
  computeCareerStreak,
  computeJourneyProgress,
  dayStatus,
  getYesterdayCommittedTask,
} from '../domain/career';
import { computeWeeklyPipelineProgress } from '../domain/learning';
import {
  computeBackupReminder,
  computeStarterWeekStatus,
  dismissV4UpgradeBackupBannerPatch,
  shouldShowV4UpgradeBackupBanner,
} from '../domain/progression';
import { useClock } from '../hooks/useToday';

interface DashboardPageProps {
  onNewExpense: () => void;
  onNewIncome: () => void;
  onCloseDay: (date: string) => void;
  onLogCareer: (date: string) => void;
  onToast: (message: string) => void;
}

const STREAK_MILESTONES = [3, 7, 14, 30, 60, 100] as const;

const PASTEL_TILE_IDS = [
  'sky',
  'aqua',
  'periwinkle',
  'mist',
  'sand',
  'blush',
] as const;

function getNextStreakMilestone(current: number): number | null {
  for (const m of STREAK_MILESTONES) {
    if (current < m) return m;
  }
  return null;
}

// Play Dashboard staggered entrance once per browser session, not on every re-render
let hasPlayedDashboardEntrance = false;

export function DashboardPage({
  onNewExpense,
  onNewIncome,
  onCloseDay,
  onLogCareer,
  onToast,
}: DashboardPageProps) {
  const { today, now, cutoffTime } = useClock();
  const { level: motionLevel } = useMotionLevel();
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const [quickBudgetInput, setQuickBudgetInput] = useState('');
  const [quickBudgetError, setQuickBudgetError] = useState<string | null>(null);
  const [savingQuickBudget, setSavingQuickBudget] = useState(false);
  const [shouldStagger] = useState(() => !hasPlayedDashboardEntrance);

  useEffect(() => {
    hasPlayedDashboardEntrance = true;
  }, []);

  // Single combined live query prevents cascading re-renders on multi-table writes
  const dashboardData = useLiveQuery(async () => {
    const [
      settings,
      goals,
      allMoneyDays,
      allGoalDays,
      todayBudget,
      categories,
      openQuestions,
      reRates,
      pipelineLogs,
      quizSessions,
      quizTokenSecret,
    ] = await Promise.all([
      db.settings.get('default'),
      db.goals.toArray(),
      db.moneyDays.toArray(),
      db.goalDays.toArray(),
      db.budgets.get(`day:${today}`),
      db.categories.toArray(),
      db.openQuestions.toArray(),
      db.reRates.toArray(),
      db.pipelineLogs.toArray(),
      db.quizSessions.toArray(),
      db.secrets.get(QUIZ_TOKEN_SECRET_KEY),
    ]);
    return {
      settings,
      goals,
      allMoneyDays,
      allGoalDays,
      todayBudget,
      categories,
      openQuestions,
      reRates,
      pipelineLogs,
      quizSessions,
      quizTokenSecret,
    };
  }, [today]);

  const last7 = useMemo(() => getLastNDays(today, 7), [today]);
  const weekRange = useMemo(() => getWeekDateRange(today), [today]);

  const derived = useMemo(() => {
    if (!dashboardData?.settings) return null;
    const {
      settings,
      goals,
      allMoneyDays,
      allGoalDays,
      todayBudget,
      categories,
      openQuestions,
      reRates,
      pipelineLogs,
      quizSessions,
      quizTokenSecret,
    } = dashboardData;

    const activeGoal =
      goals.find((g) => g.status === 'active') ?? goals[0] ?? null;

    const moneyDayMap = new Map(allMoneyDays.map((d) => [d.date, d]));
    const goalDayMap = new Map(
      allGoalDays
        .filter((d) => !activeGoal || d.goalId === activeGoal.id)
        .map((d) => [d.date, d])
    );

    const todayMoney = moneyDayMap.get(today);
    const todayCareer = goalDayMap.get(today);

    const moneyStreak = computeMoneyStreak(allMoneyDays, today);
    const careerStreak = computeCareerStreak(allGoalDays, today, { now, cutoffTime });
    const todayCareerStatus = dayStatus(today, now, activeGoal, allGoalDays, {
      cutoffTime,
    });

    const careerProgress = activeGoal
      ? computeJourneyProgress(
          activeGoal,
          allGoalDays,
          today,
          settings.restTokensPerWeek ?? APP_CONFIG.defaults.restTokensPerWeek,
          { now, cutoffTime }
        )
      : null;

    const committedTaskToday = getYesterdayCommittedTask(allGoalDays, today);
    const starterStatus = computeStarterWeekStatus({
      settings,
      moneyDays: allMoneyDays.filter((d) => d.demo !== true),
      goalDays: allGoalDays.filter((d) => d.demo !== true),
      goals,
      today,
    });
    const backupReminder = computeBackupReminder(settings, today);

    // Current ISO week category breakdown (reusing existing pure period aggregation)
    const weekMoneyDays = allMoneyDays.filter(
      (d) => d.date >= weekRange.start && d.date <= weekRange.end
    );
    const weekSummary = computePeriodAggregates(weekMoneyDays, categories);
    const activeWeekCurrencyBucket =
      weekSummary.byCurrency.find((b) => b.currency === settings.currency) ??
      weekSummary.byCurrency[0] ??
      null;
    const topWeekCategories = activeWeekCurrencyBucket
      ? activeWeekCurrencyBucket.categoryBreakdown.slice(0, 6)
      : [];

    // 7-bar mini chart heights for Money Today hero
    const last7Bars = last7.map((date) => {
      const day = moneyDayMap.get(date);
      const totals = day ? computeDayTotals(day) : null;
      const status = getMoneyDayVisualStatus(day);
      const magnitude = totals
        ? Math.max(totals.spent, totals.income, Math.abs(totals.net))
        : 0;
      return { date, day, totals, status, magnitude };
    });
    const maxBarMag = Math.max(1, ...last7Bars.map((b) => b.magnitude));

    const activeOpenQuestionsCount = activeGoal
      ? openQuestions.filter((q) => q.goalId === activeGoal.id && q.status === 'open').length
      : 0;
    const dueReRates = activeGoal
      ? reRates
          .filter((r) => r.goalId === activeGoal.id && r.status === 'due' && r.dueDate <= today)
          .sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))
      : [];
    const weeklyJobHunt = computeWeeklyPipelineProgress({
      anchorDate: today,
      pipelineLogs,
      goalDays: allGoalDays,
      weeklyTargets: settings.weeklyTargets,
    });

    const activePendingDay = activeGoal
      ? allGoalDays.find(
          (d) => d.goalId === activeGoal.id && d.result === 'pendingQuiz' && !d.demo
        ) ?? null
      : null;
    const activePendingSession = activePendingDay
      ? quizSessions.find(
          (s) => s.id === quizSessionIdForDate(activePendingDay.date) || s.date === activePendingDay.date
        ) ?? null
      : null;
    const isQuizConnected =
      Boolean(quizTokenSecret?.value?.trim()) && isQuizApiConfigured();

    return {
      settings,
      activeGoal,
      allGoalDays,
      goalDayMap,
      todayMoney,
      todayBudget,
      todayCareer,
      todayCareerStatus,
      moneyStreak,
      careerStreak,
      careerProgress,
      committedTaskToday,
      starterStatus,
      backupReminder,
      activeWeekCurrencyBucket,
      topWeekCategories,
      last7Bars,
      maxBarMag,
      activeOpenQuestionsCount,
      dueReRates,
      weeklyJobHunt,
      activePendingDay,
      activePendingSession,
      isQuizConnected,
    };
  }, [dashboardData, last7, today, now, cutoffTime, weekRange]);

  if (!derived) {
    return <PageSkeleton />;
  }

  const {
    settings,
    activeGoal,
    allGoalDays,
    goalDayMap,
    todayMoney,
    todayBudget,
    todayCareer,
    todayCareerStatus,
    moneyStreak,
    careerStreak,
    careerProgress,
    committedTaskToday,
    starterStatus,
    backupReminder,
    activeWeekCurrencyBucket,
    topWeekCategories,
    last7Bars,
    maxBarMag,
    activeOpenQuestionsCount,
    dueReRates,
    weeklyJobHunt,
    activePendingDay,
    activePendingSession,
    isQuizConnected,
  } = derived;

  const todayTotals = todayMoney ? computeDayTotals(todayMoney) : null;
  const todayVisualStatus = getMoneyDayVisualStatus(todayMoney);
  const effectiveCurrency = todayMoney?.currency ?? settings.currency;
  const capStatus =
    todayBudget && todayBudget.currency === effectiveCurrency
      ? computeDailyCapStatus(todayTotals?.spent ?? 0, todayBudget.amount)
      : null;

  const nextCareerMilestone = getNextStreakMilestone(careerStreak.current);

  const handleSetQuickTodayBudget = async (e: FormEvent) => {
    e.preventDefault();
    setQuickBudgetError(null);
    const parsed = Number(quickBudgetInput);
    if (!quickBudgetInput.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setQuickBudgetError('Enter an amount > 0.');
      return;
    }
    setSavingQuickBudget(true);
    try {
      const saved = await setOrUpdateBudget({
        period: 'day',
        periodKey: today,
        amount: parsed,
        currency: effectiveCurrency,
        today,
      });
      setQuickBudgetInput('');
      onToast(
        `Today's budget locked at ${formatMoney(saved.amount, saved.currency)}.`
      );
    } catch (err) {
      setQuickBudgetError(
        err instanceof Error && err.message ? err.message : 'Could not set budget.'
      );
    } finally {
      setSavingQuickBudget(false);
    }
  };

  const showWelcomeBack =
    !welcomeDismissed &&
    moneyStreak.daysSinceLastClosed !== null &&
    moneyStreak.daysSinceLastClosed >= 2 &&
    !todayMoney?.closed;

  const showTodayReminder = (!todayMoney?.closed || !todayCareer) && !showWelcomeBack;

  const showUpgradeBackupBanner = shouldShowV4UpgradeBackupBanner(settings);
  const showAiQuizConnectBanner =
    !isQuizConnected && !settings.aiQuizBannerDismissed && !showUpgradeBackupBanner;

  const handleDismissAiQuizBanner = async () => {
    await db.settings.update('default', { aiQuizBannerDismissed: true });
  };

  const handleQuickBackup = async () => {
    await downloadNimbusBackup(today);
    if (showUpgradeBackupBanner) {
      await db.settings.update('default', dismissV4UpgradeBackupBannerPatch());
    }
    onToast(`Exported nimbus-backup-${today}.json.`);
  };

  const handleDismissUpgradeBanner = async () => {
    await db.settings.update('default', dismissV4UpgradeBackupBannerPatch());
  };

  const entrance = (index: number) =>
    shouldStagger && motionLevel !== 'off'
      ? {
          initial: { opacity: 0, y: 10 },
          animate: { opacity: 1, y: 0 },
          transition: {
            duration: MOTION_DURATIONS.normal,
            delay: index * MOTION_LIMITS.staggerStep,
            ease: MOTION_EASINGS.out,
          },
        }
      : {};

  return (
    <div className="space-y-6">
      {/* Header row */}
      <motion.div
        {...entrance(0)}
        className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div>
          <h1 className="nimbus-page-title font-bold tracking-tight">
            {getGreeting(now)}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm" style={{ color: 'var(--text-muted)' }}>
            <span className="font-mono-num">{formatDisplayDate(today)}</span>
            <span aria-hidden="true">·</span>
            <Link
              to="/settings"
              data-testid="dashboard-last-backup"
              className="text-xs font-medium hover:underline underline-offset-2"
              style={{ color: 'var(--text-muted)' }}
            >
              {backupReminder.daysSinceBackup === null
                ? 'Last backup: never'
                : backupReminder.daysSinceBackup === 0
                  ? 'Last backup today'
                  : backupReminder.daysSinceBackup === 1
                    ? 'Last backup 1 day ago'
                    : `Last backup ${backupReminder.daysSinceBackup} days ago`}
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {todayMoney?.closed ? (
            <StatusChip variant="neutral" data-testid="dashboard-money-locked" className="py-1.5 px-3">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Today&apos;s money closed
            </StatusChip>
          ) : (
            <>
              <button
                type="button"
                onClick={onNewExpense}
                className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Expense
                <kbd className="fine-pointer-only font-mono-num ml-1 rounded border border-current/25 px-1.5 py-0.5 text-[11px] opacity-80">
                  E
                </kbd>
              </button>
              <button
                type="button"
                onClick={onNewIncome}
                className="btn-tactile inline-flex items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 text-sm font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Income
                <kbd
                  className="fine-pointer-only font-mono-num ml-1 rounded border px-1.5 py-0.5 text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  I
                </kbd>
              </button>
            </>
          )}
        </div>
      </motion.div>

      {/* One-time schema v4 upgrade safety-net banner */}
      {showUpgradeBackupBanner && (
        <div
          role="status"
          aria-live="polite"
          data-testid="v4-upgrade-backup-banner"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--brand-soft)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="min-w-0">
            <span className="font-semibold" style={{ color: 'var(--brand-text)' }}>
              Nimbus was upgraded. Export a backup now.
            </span>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>
              Save a fresh JSON copy of your upgraded local database so you can always restore it cleanly.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleQuickBackup()}
              className="btn-ink btn-tactile inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export backup
            </button>
            <button
              type="button"
              onClick={() => void handleDismissUpgradeBanner()}
              aria-label="Dismiss upgrade backup banner"
              className="btn-tactile inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Gentle 30-day / Post-7-day Backup Reminder Banner */}
      {backupReminder.shouldRemind && !showUpgradeBackupBanner && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--amber-soft)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div>
            <span className="font-semibold" style={{ color: 'var(--amber-text)' }}>
              {backupReminder.reason === 'overdue'
                ? `Last backup was ${backupReminder.daysSinceBackup} days ago.`
                : 'No backup exported yet.'}
            </span>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>
              All Nimbus data lives locally in this browser — export a quick JSON copy to keep it safe.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleQuickBackup()}
            className="btn-ink btn-tactile shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export backup
          </button>
        </div>
      )}

      {/* One-time dismissible AI Quiz setup banner when not connected */}
      {showAiQuizConnectBanner && (
        <div
          role="status"
          aria-live="polite"
          data-testid="ai-quiz-connect-banner"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="min-w-0">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              AI quiz is not connected yet.
            </span>{' '}
            <span style={{ color: 'var(--text-secondary)' }}>
              Study days stay pending and cannot turn green until you connect your token in Settings.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              to="/settings"
              className="btn-ink btn-tactile inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
            >
              Connect AI quiz
            </Link>
            <button
              type="button"
              data-testid="dismiss-ai-quiz-banner"
              onClick={() => void handleDismissAiQuizBanner()}
              aria-label="Dismiss AI quiz connect banner"
              className="btn-tactile inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Resume AI Check card until midnight when a pendingQuiz day exists */}
      {activePendingDay && (
        <PendingQuizCard
          compact
          day={activePendingDay}
          session={activePendingSession}
          connected={isQuizConnected}
          onResume={() => onLogCareer(activePendingDay.date)}
        />
      )}

      {/* Starter Week Checklist (first 7 days; auto-hides when complete) */}
      <StarterWeekChecklist status={starterStatus} />

      {/* Due 3-day / 10-day Recall Check Card */}
      <ReRateDueCard
        today={today}
        dueReRates={dueReRates}
        onToast={onToast}
      />

      {/* Committed Task Banner if one exists for today */}
      {committedTaskToday && (
        <div
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3 text-sm"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--accent-text)' }}>
              Today&apos;s committed task
            </div>
            <div className="mt-0.5 font-medium truncate">{committedTaskToday}</div>
          </div>
          {!todayCareer && (
            <button
              type="button"
              onClick={() => onLogCareer(today)}
              className="btn-tactile shrink-0 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
              Log career (L)
            </button>
          )}
        </div>
      )}

      {/* Gentle Welcome-Back Banner after absence */}
      {showWelcomeBack && (
        <div
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-3.5 text-sm"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div>
            <div className="font-semibold">Welcome back</div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              You can catch up on recent days or start fresh today — no backfill required.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/money"
              className="rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              Catch up
            </Link>
            <button
              type="button"
              onClick={() => setWelcomeDismissed(true)}
              className="btn-ink btn-tactile px-3 py-1.5 text-xs font-semibold"
            >
              Start fresh today
            </button>
          </div>
        </div>
      )}

      {/* Subtle Today Unclosed/Unlogged Reminder */}
      {showTodayReminder && (
        <div
          data-testid={
            !todayCareer && todayCareerStatus === 'unlogged'
              ? 'career-cutoff-banner'
              : 'today-reminder-banner'
          }
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-2.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <span style={{ color: 'var(--text-secondary)' }}>
            {!todayCareer && todayCareerStatus === 'unlogged'
              ? CUTOFF_COPY.bannerMessage
              : !todayMoney?.closed && !todayCareer
                ? "Today's money and career logs are still open."
                : !todayMoney?.closed
                  ? "Today's money log is still open."
                  : "Today's career log is still open."}
          </span>
          <div className="flex items-center gap-3">
            {!todayMoney?.closed && (
              <button
                type="button"
                onClick={() => onCloseDay(today)}
                className="inline-flex items-center gap-1 font-semibold"
                style={{ color: 'var(--accent-text)' }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Close money (C)
              </button>
            )}
            {!todayCareer && (
              <button
                type="button"
                onClick={() => onLogCareer(today)}
                className="inline-flex items-center gap-1 font-semibold"
                style={{ color: 'var(--emerald-text)' }}
              >
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                Log day (L)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Hero Row: Harbor Money Today (7 cols) + Ember Career Streak (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* HARBOR HERO — MONEY TODAY */}
        <motion.div {...entrance(1)} className="lg:col-span-7 flex flex-col">
          <section
            data-testid="hero-money-today"
            data-snow-surface="hero"
            className="flex-1 flex flex-col justify-between gap-5 rounded-[var(--radius-hero)] p-5 sm:p-6 text-white"
            style={{
              background: 'var(--hero-harbor)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            {/* Top row: Title + Status & compact Money streak chips */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <Wallet className="h-4 w-4 text-white" aria-hidden="true" />
                <h2 className="text-base font-semibold text-white">Money Today</h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <StatusChip
                  variant={
                    todayVisualStatus === 'profit' || todayVisualStatus === 'no-spend'
                      ? 'hero-emerald'
                      : 'hero-brand'
                  }
                >
                  {todayVisualStatus === 'open'
                    ? 'Open'
                    : todayVisualStatus === 'no-spend'
                      ? 'Closed · No-spend'
                      : todayVisualStatus === 'profit'
                        ? 'Closed · Profit'
                        : 'Closed · Loss'}
                </StatusChip>

                {moneyStreak.isBroken ? (
                  <button
                    type="button"
                    onClick={() => onCloseDay(today)}
                    className="btn-tactile inline-flex items-center gap-1 rounded-[var(--radius-chip)] bg-white px-2.5 py-0.5 text-xs font-semibold"
                    style={{ color: 'var(--hero-harbor-chip-brand)' }}
                  >
                    <Flame className="h-3 w-3" aria-hidden="true" />
                    Get back on track
                  </button>
                ) : (
                  <StatusChip variant="hero-brand" data-testid="money-streak-chip">
                    <Flame className="h-3 w-3" aria-hidden="true" />
                    <span className="font-mono-num">{moneyStreak.current}d</span> streak
                  </StatusChip>
                )}
              </div>
            </div>

            {/* Middle row: Large net numeral with dimmed cents + cap summary */}
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              {!todayMoney || (!todayMoney.closed && (todayTotals?.entryCount ?? 0) === 0) ? (
                <div className="space-y-1.5">
                  <div className="text-sm font-medium text-white">
                    No entries logged yet today. Open days stay clean instead of zero.
                  </div>
                  <div className="text-xs text-white/90">
                    Currency:{' '}
                    <strong className="font-mono-num text-white">{settings.currency}</strong>
                    {todayMoney?.closed ? ' · Closed' : ' · Close today to grow streak'}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-white/90">
                    {todayMoney.closed ? 'Day Result' : 'Running net'}
                  </div>
                  <div
                    data-flip-money-total="true"
                    data-confetti-origin="money"
                    className="text-3xl sm:text-[32px] font-bold leading-none tracking-tight text-white"
                  >
                    <AnimatedMoney
                      amount={todayTotals?.net ?? 0}
                      currency={todayMoney.currency}
                      showPlusSign
                      dimCents="hero"
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-white/95">
                    <span>
                      In:{' '}
                      <strong className="font-mono-num text-white">
                        <AnimatedMoney amount={todayTotals?.income ?? 0} currency={todayMoney.currency} />
                      </strong>
                    </span>
                    <span>
                      Out:{' '}
                      <strong className="font-mono-num text-white">
                        <AnimatedMoney amount={todayTotals?.spent ?? 0} currency={todayMoney.currency} />
                      </strong>
                    </span>
                    {(todayTotals?.savings ?? 0) > 0 && (
                      <span>
                        Saved:{' '}
                        <strong className="font-mono-num text-white">
                          <AnimatedMoney amount={todayTotals?.savings ?? 0} currency={todayMoney.currency} />
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              )}

              {capStatus && (
                <div className="shrink-0">
                  <StatusChip
                    variant={capStatus.state === 'neutral' ? 'hero-emerald' : 'hero-brand'}
                    className="py-1 px-3"
                  >
                    <span className="font-mono-num">{capStatus.percent}%</span>
                    <span>
                      {capStatus.remaining >= 0
                        ? `of budget · ${formatMoney(capStatus.remaining, effectiveCurrency)} left`
                        : `over budget by ${formatMoney(Math.abs(capStatus.remaining), effectiveCurrency)}`}
                    </span>
                  </StatusChip>
                </div>
              )}
            </div>

            {/* Inline Daily Budget Prompt on solid inner card for guaranteed WCAG AA */}
            {!todayBudget && !todayMoney?.closed && (
              <form
                onSubmit={handleSetQuickTodayBudget}
                className="rounded-[var(--radius-control)] border px-3.5 py-2.5 space-y-1.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    How much is today&apos;s budget?
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Locks once set
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 min-w-0">
                    <span
                      className="font-mono-num pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {CURRENCY_MAP[effectiveCurrency].symbol}
                    </span>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      inputMode="decimal"
                      required
                      aria-label="Today's budget amount"
                      placeholder="0.00"
                      value={quickBudgetInput}
                      onChange={(e) => setQuickBudgetInput(e.target.value)}
                      className="font-mono-num w-full rounded-[var(--radius-control)] border py-1.5 pr-2.5 pl-8 text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingQuickBudget}
                    className="btn-ink btn-tactile shrink-0 px-3 py-1.5 text-xs font-semibold"
                  >
                    {savingQuickBudget ? 'Setting…' : 'Set budget'}
                  </button>
                </div>
                {quickBudgetError && (
                  <p role="alert" className="text-[11px] font-medium" style={{ color: 'var(--crimson-text)' }}>
                    {quickBudgetError}
                  </p>
                )}
              </form>
            )}

            {/* 7-bar mini chart (active bar solid white, inactive bars 35% white) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/90">
                <span className="font-medium">Last 7 days</span>
                <div className="flex items-center gap-2">
                  {todayMoney?.closed ? (
                    <StatusChip variant="hero-neutral">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      Locked
                    </StatusChip>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onCloseDay(today)}
                      className="inline-flex items-center justify-center rounded-[var(--radius-chip)] bg-white/15 px-3 py-1 text-xs font-semibold text-white hover:bg-white/25 transition-colors"
                    >
                      Close day
                    </button>
                  )}
                  <Link
                    to="/money"
                    className="inline-flex items-center justify-center rounded-[var(--radius-chip)] bg-white px-3 py-1 text-xs font-semibold transition-opacity hover:opacity-90"
                    style={{ color: 'var(--hero-harbor-chip-brand)' }}
                  >
                    Open Money →
                  </Link>
                </div>
              </div>

              <div
                className="grid grid-cols-7 gap-2 items-end pt-1"
                aria-label="Last 7 days money activity"
              >
                {last7Bars.map((bar) => {
                  const isToday = bar.date === today;
                  const heightPct =
                    bar.magnitude > 0
                      ? Math.max(20, Math.round((bar.magnitude / maxBarMag) * 100))
                      : bar.status !== 'open'
                        ? 18
                        : 10;
                  return (
                    <div
                      key={bar.date}
                      title={`${formatDateWithYear(bar.date)}: ${bar.status}${
                        bar.totals
                          ? ` (${bar.totals.net > 0 ? '+' : ''}${formatMoney(bar.totals.net, bar.totals.currency)})`
                          : ''
                      }`}
                      className="flex flex-col items-center gap-1.5"
                    >
                      <div className="flex h-11 w-full items-end">
                        <div
                          className="w-full rounded-[4px] transition-all"
                          style={{
                            height: `${heightPct}%`,
                            backgroundColor: isToday ? '#FFFFFF' : 'rgba(255, 255, 255, 0.35)',
                          }}
                        />
                      </div>
                      <span
                        className="font-mono-num text-[10px] font-semibold"
                        style={{ color: isToday ? '#FFFFFF' : 'rgba(255, 255, 255, 0.85)' }}
                      >
                        {bar.date.slice(8)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </motion.div>

        {/* EMBER HERO — CAREER STREAK */}
        <motion.div {...entrance(2)} className="lg:col-span-5 flex flex-col">
          <section
            data-testid="hero-career-streak"
            data-snow-surface="hero"
            className="flex-1 flex flex-col justify-between gap-5 rounded-[var(--radius-hero)] p-5 sm:p-6 text-white"
            style={{
              background: 'var(--hero-ember)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold uppercase tracking-wide text-white/90">
                  Career streak
                </div>
                <div className="text-xs text-white/90">
                  {todayCareer
                    ? todayCareer.result === 'rest'
                      ? 'Rest day — streak intact'
                      : 'Today logged'
                    : careerStreak.isAtRiskToday
                      ? 'Log before midnight to keep your streak'
                      : 'Log today to keep momentum'}
                </div>
                {careerStreak.isAtRiskToday && (
                  <span
                    data-testid="streak-at-risk-badge"
                    className="inline-flex items-center rounded-[var(--radius-chip)] bg-white/20 px-2 py-0.5 text-[11px] font-semibold text-white"
                  >
                    {CUTOFF_COPY.streakAtRiskLabel}
                  </span>
                )}
              </div>
              <StreakFlame
                streak={careerStreak.current}
                variant="ember"
                isBroken={careerStreak.isBroken}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-baseline gap-2">
                <span className="font-mono-num text-4xl sm:text-[42px] font-bold leading-none tracking-tight text-white">
                  <AnimatedNumber value={careerStreak.current} />
                </span>
                <span className="text-sm font-semibold text-white/95">
                  logged {careerStreak.current === 1 ? 'day' : 'days'}
                </span>
              </div>

              <div className="text-xs font-medium text-white/95">
                {nextCareerMilestone !== null
                  ? `Next: ${nextCareerMilestone}-day milestone`
                  : '100-day milestone reached'}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {careerStreak.isBroken ? (
                <motion.button
                  type="button"
                  initial={motionLevel !== 'off' ? { scale: 1 } : false}
                  animate={motionLevel !== 'off' ? { scale: [1, 1.03, 1] } : undefined}
                  transition={{ duration: 0.45, ease: MOTION_EASINGS.out }}
                  onClick={() => onLogCareer(today)}
                  className="btn-tactile rounded-[var(--radius-control)] bg-white px-3.5 py-2 text-xs font-semibold"
                  style={{ color: 'var(--hero-ember-chip-text)' }}
                >
                  Get back on track
                </motion.button>
              ) : !todayCareer ? (
                <button
                  type="button"
                  onClick={() => onLogCareer(today)}
                  className="btn-tactile rounded-[var(--radius-control)] bg-white px-3.5 py-2 text-xs font-semibold"
                  style={{ color: 'var(--hero-ember-chip-text)' }}
                >
                  Log career day (L)
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] bg-white px-2.5 py-1 text-xs font-semibold" style={{ color: 'var(--hero-ember-chip-text)' }}>
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Streak protected today
                </span>
              )}

              <Link
                to="/career"
                className="inline-flex items-center text-xs font-semibold text-white underline underline-offset-4 hover:opacity-90"
              >
                Open Career →
              </Link>
            </div>
          </section>
        </motion.div>
      </div>

      {/* Second Row: Career Today (Surface Card, 5 cols) + Spending by Category (Pastel Tiles, 7 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <motion.div {...entrance(3)} className="lg:col-span-5 flex flex-col">
          <Card interactive className="flex-1 flex flex-col justify-between gap-5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4" style={{ color: 'var(--accent-text)' }} aria-hidden="true" />
                <h2 className="text-base font-semibold">Career Today</h2>
              </div>
              <StatusChip
                data-testid="today-career-status"
                data-status={todayCareerStatus}
                variant={
                  todayCareer?.result === 'green'
                    ? 'emerald'
                    : todayCareer?.result === 'pendingQuiz'
                      ? 'amber'
                      : todayCareer?.result === 'red' || todayCareerStatus === 'unlogged'
                        ? 'rose'
                        : 'neutral'
                }
              >
                {todayCareer
                  ? todayCareer.result === 'rest'
                    ? 'Red · 0'
                    : todayCareer.result === 'pendingQuiz'
                      ? 'AI check pending'
                      : `${todayCareer.result === 'green' ? 'Emerald' : 'Crimson'} · ${todayCareer.score}`
                  : todayCareerStatus === 'open'
                    ? CUTOFF_COPY.openLabel
                    : CUTOFF_COPY.notLoggedLabel}
              </StatusChip>
            </div>

            {activeGoal && careerProgress ? (
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <div className="text-sm font-semibold truncate">{activeGoal.jobTitle}</div>
                  {todayCareer && todayCareer.result !== 'rest' && todayCareer.result !== 'pendingQuiz' ? (
                    <div className="flex items-baseline gap-1.5">
                      <span
                        className="text-2xl font-bold"
                        style={{
                          color:
                            todayCareer.result === 'green'
                              ? 'var(--emerald-text)'
                              : 'var(--crimson-text)',
                        }}
                      >
                        <AnimatedNumber value={Math.round(todayCareer.score)} />
                      </span>
                      <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
                        / 100 today
                      </span>
                    </div>
                  ) : (
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {careerProgress.projectionText}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                    <span>
                      Greens:{' '}
                      <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                        <AnimatedNumber value={careerProgress.greensCount} /> / {careerProgress.greensNeeded}
                      </strong>
                    </span>
                    <span>
                      Deadline:{' '}
                      <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                        {formatDateWithYear(activeGoal.deadline)} ({careerProgress.daysLeft}d)
                      </strong>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <Link to="/career" data-testid="dashboard-open-questions-count">
                      <StatusChip variant={activeOpenQuestionsCount > 0 ? 'amber' : 'neutral'}>
                        <span className="font-mono-num">{activeOpenQuestionsCount}</span> open{' '}
                        {activeOpenQuestionsCount === 1 ? 'question' : 'questions'}
                      </StatusChip>
                    </Link>
                    <Link to="/career" data-testid="dashboard-weekly-jobhunt-chip">
                      <StatusChip variant={weeklyJobHunt.isWeekDone ? 'emerald' : 'brand'}>
                        Job hunt:{' '}
                        <span className="font-mono-num">
                          {weeklyJobHunt.totalCount}/{weeklyJobHunt.totalTarget}
                        </span>
                      </StatusChip>
                    </Link>
                  </div>
                </div>

                <JourneyProgressRing
                  greensCount={careerProgress.greensCount}
                  greensNeeded={careerProgress.greensNeeded}
                />
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                No active career goal set.
              </p>
            )}

            {/* 7-day Career strip */}
            <div>
              <div className="mb-2 flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
                <span>Last 7 days</span>
                <div className="flex items-center gap-3">
                  {todayCareer ? (
                    <span
                      className="inline-flex items-center gap-1 font-medium"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      Locked
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onLogCareer(today)}
                      className="font-medium"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      Log day (L)
                    </button>
                  )}
                  <Link to="/career" className="inline-flex items-center font-semibold" style={{ color: 'var(--accent-text)' }}>
                    Open Career →
                  </Link>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-1.5" data-testid="dashboard-career-7day">
                {last7.map((d) => {
                  const entry = goalDayMap.get(d);
                  const status = dayStatus(d, now, activeGoal, allGoalDays, {
                    cutoffTime,
                  });
                  // Match the Career page's binary pass/fail model:
                  // green -> emerald, open (today before cutoff) -> open,
                  // before goal start / outside -> neutral grey,
                  // red or missed/unlogged inside goal range -> crimson red.
                  const displayStatus =
                    status === 'green'
                      ? 'green'
                      : status === 'open'
                        ? 'open'
                        : status === 'outside' || status === 'upcoming'
                          ? 'outside'
                          : 'red';
                  const shortDate = formatShortDate(d);
                  const ariaLabel =
                    displayStatus === 'green'
                      ? `${shortDate}, green day${entry ? `, score ${entry.score}` : ''}`
                      : displayStatus === 'red'
                        ? entry
                          ? `${shortDate}, red day, score ${entry.score}`
                          : `${shortDate}, missed red day`
                        : displayStatus === 'open'
                          ? `${shortDate}, open`
                          : `${shortDate}, outside goal range`;

                  const badgeStyle =
                    displayStatus === 'green'
                      ? {
                          backgroundColor: 'var(--emerald-soft)',
                          borderColor: 'var(--emerald-solid)',
                          color: 'var(--emerald-text)',
                        }
                      : displayStatus === 'red'
                        ? {
                            backgroundColor: 'var(--crimson-soft)',
                            borderColor: 'var(--crimson-solid)',
                            color: 'var(--crimson-text)',
                          }
                        : displayStatus === 'open'
                          ? {
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--accent-solid)',
                              borderStyle: 'dashed' as const,
                              color: 'var(--accent-text)',
                            }
                          : {
                              backgroundColor: 'var(--track-inactive)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-muted)',
                              opacity: 0.72,
                            };

                  return (
                    <div
                      key={d}
                      role="img"
                      aria-label={ariaLabel}
                      title={ariaLabel}
                      data-testid={`dashboard-career-day-${d}`}
                      data-status={displayStatus}
                      className="flex flex-col items-center rounded-[var(--radius-tile)] border py-1.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: d === today ? 'var(--accent-solid)' : 'var(--border-subtle)',
                      }}
                    >
                      <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {d.slice(8)}
                      </span>
                      <span
                        className="mt-1 inline-flex h-4 w-4 items-center justify-center rounded-[4px] border"
                        style={badgeStyle}
                        aria-hidden="true"
                      >
                        {displayStatus === 'green' && <Check className="h-2.5 w-2.5" />}
                        {displayStatus === 'red' && <X className="h-2.5 w-2.5" />}
                        {displayStatus === 'outside' && <Minus className="h-2.5 w-2.5" />}
                        {displayStatus === 'open' && (
                          <span className="h-1.5 w-1.5 rounded-full bg-current" />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </Card>
        </motion.div>

        {/* SPENDING BY CATEGORY — TOP 6 THIS ISO WEEK AS PASTEL TILES */}
        <motion.div {...entrance(4)} className="lg:col-span-7 flex flex-col">
          <Card interactive data-testid="spending-by-category-card" className="flex-1 flex flex-col justify-between gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">Spending by category</h2>
                <p className="font-mono-num mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                  This week · {formatShortDate(weekRange.start)} – {formatShortDate(weekRange.end)}
                </p>
              </div>
              <Link
                to="/money"
                className="inline-flex items-center text-xs font-semibold"
                style={{ color: 'var(--accent-text)' }}
              >
                Full breakdown →
              </Link>
            </div>

            {topWeekCategories.length === 0 || !activeWeekCurrencyBucket ? (
              <div
                className="flex flex-1 flex-col items-start justify-center gap-2 rounded-[var(--radius-control)] border border-dashed p-5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <div className="text-sm font-semibold">No spending recorded this week yet</div>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Your top six categories for the current ISO week will appear here as you log Need and Want expenses.
                </p>
                {!todayMoney?.closed && (
                  <button
                    type="button"
                    onClick={onNewExpense}
                    className="btn-ink btn-tactile mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Log first expense
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {topWeekCategories.map((cat, idx) => {
                  const tileId = PASTEL_TILE_IDS[idx % PASTEL_TILE_IDS.length];
                  return (
                    <div
                      key={cat.categoryId}
                      data-testid="category-pastel-tile"
                      className="flex flex-col justify-between gap-2 rounded-[var(--radius-tile)] p-3.5"
                      style={{
                        backgroundColor: `var(--tile-${tileId}-bg)`,
                      }}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span
                          className="text-xs font-semibold leading-tight truncate"
                          style={{ color: `var(--tile-${tileId}-label)` }}
                          title={cat.name}
                        >
                          {cat.name}
                        </span>
                        <span
                          className="font-mono-num shrink-0 text-[10px] font-semibold"
                          style={{ color: `var(--tile-${tileId}-label)` }}
                        >
                          {cat.sharePercent}%
                        </span>
                      </div>
                      <div
                        className="font-mono-num text-sm font-bold tracking-tight"
                        style={{ color: 'var(--tile-amount)' }}
                      >
                        {formatMoney(cat.amount, activeWeekCurrencyBucket.currency)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {activeWeekCurrencyBucket && topWeekCategories.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                <span>Top {topWeekCategories.length} of {activeWeekCurrencyBucket.categoryBreakdown.length} categories</span>
                <span className="font-mono-num font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Week spent: {formatMoney(activeWeekCurrencyBucket.spent, activeWeekCurrencyBucket.currency)}
                </span>
              </div>
            )}
          </Card>
        </motion.div>
      </div>
    </div>
  );
}

export default DashboardPage;
