import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureDatabaseSeeded } from './db/database';
import { syncEndedPeriodAdvice } from './db/advice-actions';
import { downloadNimbusBackup } from './db/backup';
import { syncProgression, type ProgressionSyncResult } from './db/progression-actions';
import {
  consumeConnectHashOnStartup,
  finalizeAllExpiredPendingDays,
} from './db/quiz-actions';
import { APP_CONFIG } from './config/app-config';
import { formatDateWithYear } from './domain/dates';
import { CUTOFF_COPY, dayStatus, type CareerDayStatus } from './domain/day-status';
import { formatMoney } from './domain/currencies';
import { computeDailyCapStatus, computeDayTotals } from './domain/money';
import { BADGE_DEFINITIONS } from './domain/progression';
import type { MilestoneMomentId, MotionLevel, Settings, ThemePreference } from './domain/types';
import { useTheme } from './hooks/useTheme';
import { useShortcuts } from './hooks/useShortcuts';
import { TodayProvider, useClock } from './hooks/useToday';
import { useStoragePersistence } from './hooks/useStoragePersistence';
import { playSubtleSound } from './hooks/useSound';
import { MotionProvider, useMotionLevel } from './motion/MotionProvider';
import { ambientTone } from './motion/motion-logic';
import {
  navigateWithViewTransition,
  switchThemeWithReveal,
} from './motion/view-transitions';
import { MILESTONE_LABELS, triggerMilestoneConfetti } from './utils/celebration';
import { AppShell, type StatusBannerConfig } from './components/layout/AppShell';
import { ShortcutsModal } from './components/layout/ShortcutsModal';
import { QuickAddModal, type QuickAddMode } from './components/money/QuickAddModal';
import { CloseDayModal } from './components/money/CloseDayModal';
import { ErrorBoundary, StorageUnavailableScreen } from './components/ui/ErrorBoundary';
import { PageSkeleton } from './components/ui/Skeleton';
import { SnowfallOverlay } from './components/ui/SnowfallOverlay';
import {
  loadCareerLogModal,
  loadCareerPage,
  loadCommandPalette,
  loadDashboardPage,
  loadHistoryPage,
  loadMoneyPage,
  loadOnboardingPage,
  loadSettingsPage,
  scheduleIdleAppWarmup,
} from './utils/prefetch';

const OnboardingPage = lazy(loadOnboardingPage);
const DashboardPage = lazy(loadDashboardPage);
const MoneyPage = lazy(loadMoneyPage);
const CareerPage = lazy(loadCareerPage);
const HistoryPage = lazy(loadHistoryPage);
const SettingsPage = lazy(loadSettingsPage);
const CommandPalette = lazy(loadCommandPalette);
const CareerLogModal = lazy(loadCareerLogModal);

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Dashboard | Nimbus',
  '/money': 'Money | Nimbus',
  '/career': 'Career | Nimbus',
  '/history': 'History | Nimbus',
  '/settings': 'Settings | Nimbus',
  '/onboarding': 'Setup | Nimbus',
};

interface NimbusAppContentProps {
  settings: Settings;
}

function NimbusAppContent({ settings }: NimbusAppContentProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { today, now, cutoffTime } = useClock();
  const { level: motionLevel } = useMotionLevel();
  const { resolvedTheme, setTheme } = useTheme(settings.theme ?? 'system');

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  const [flurryNonce, setFlurryNonce] = useState(0);
  const [statusBanner, setStatusBanner] = useState<(StatusBannerConfig & { id: number }) | null>(null);
  const toastSeqRef = useRef(0);
  const prevTodayCareerStatusRef = useRef<{ date: string; status: CareerDayStatus } | null>(null);
  const cutoffToastShownDatesRef = useRef<Set<string>>(new Set());
  const lastSyncedTodayRef = useRef<string | null>(null);
  const celebrateProgressionRef = useRef<typeof celebrateProgression | null>(null);
  const [milestoneBanner, setMilestoneBanner] = useState<{
    title: string;
    subtitle: string;
    isBadge?: boolean;
  } | null>(null);

  const [quickAddState, setQuickAddState] = useState<{
    open: boolean;
    mode: QuickAddMode;
    date?: string;
  }>({ open: false, mode: 'expense' });

  const [closeDayState, setCloseDayState] = useState<{
    open: boolean;
    date: string;
  }>({ open: false, date: today });

  const [careerLogState, setCareerLogState] = useState<{
    open: boolean;
    date: string;
  }>({ open: false, date: today });
  const [careerLogMounted, setCareerLogMounted] = useState(false);

  const [lastSavedCareerDay, setLastSavedCareerDay] = useState<{
    date: string;
    timestamp: number;
    isGreen: boolean;
    previousResult: 'green' | 'red' | 'rest' | null;
    xpAwarded: number;
  } | null>(null);

  const [completionModalOpen, setCompletionModalOpen] = useState(false);
  const [completionConfettiEligible, setCompletionConfettiEligible] = useState(false);

  const activeGoal = useLiveQuery(
    () => db.goals.where('status').equals('active').first(),
    []
  );

  // Live query for today's state + today's explicit daily budget to drive AmbientAurora tone cleanly
  const todaySnapshot = useLiveQuery(async () => {
    const [mDay, gDay, dayBudget] = await Promise.all([
      db.moneyDays.get(today),
      db.goalDays.get(today),
      db.budgets.get(`day:${today}`),
    ]);
    return { mDay, gDay, dayBudget };
  }, [today]);

  const auroraTone = useMemo(() => {
    const mDay = todaySnapshot?.mDay;
    const gDay = todaySnapshot?.gDay;
    const dayBudget = todaySnapshot?.dayBudget;
    const totals = mDay ? computeDayTotals(mDay) : null;
    const capStatus =
      dayBudget && dayBudget.currency === (mDay?.currency ?? settings.currency)
        ? computeDailyCapStatus(totals?.spent ?? 0, dayBudget.amount)
        : null;

    return ambientTone({
      todayCareerResult: gDay?.result ?? null,
      todayMoneyNet: totals?.net ?? null,
      todayMoneyHasEntries: Boolean(totals && (totals.entryCount > 0 || mDay?.closed)),
      capRatio: capStatus?.ratio ?? null,
    });
  }, [todaySnapshot, settings.currency]);

  const isOnboarded = Boolean(settings.onboardingCompleted);
  const soundEnabled = Boolean(settings.sound);
  const snowfallEnabled = settings.snowfall !== false;

  // Request persistent storage automatically once onboarding is completed
  useStoragePersistence(isOnboarded);

  useEffect(() => {
    document.title = ROUTE_TITLES[location.pathname] ?? 'Nimbus';
  }, [location.pathname]);

  const goToRoute = useCallback(
    (path: string) => {
      setStatusBanner(null);
      navigateWithViewTransition(navigate, path, motionLevel);
    },
    [navigate, motionLevel]
  );

  const celebrateMilestones = useCallback(
    (
      milestones: readonly MilestoneMomentId[],
      originSelector?: string,
      options?: { deferGoalConfettiToModal?: boolean }
    ) => {
      if (milestones.length === 0) return;
      const primary = milestones[0];
      const shouldDeferToModal =
        Boolean(options?.deferGoalConfettiToModal) &&
        milestones.includes('goal_completion');

      if (!shouldDeferToModal) {
        const originElement = originSelector
          ? document.querySelector<HTMLElement>(originSelector)
          : document.querySelector<HTMLElement>(
              '[data-confetti-origin="journey"], [data-confetti-origin="money"], [data-confetti-origin="badge"]'
            );
        void triggerMilestoneConfetti({
          motionLevel,
          originElement,
          dualEnds: primary === 'goal_completion',
        });
      }
      playSubtleSound(soundEnabled, 'milestone');
      setMilestoneBanner(MILESTONE_LABELS[primary]);
    },
    [soundEnabled, motionLevel]
  );

  const celebrateProgression = useCallback(
    (
      progression: ProgressionSyncResult,
      originSelector?: string,
      options?: { deferGoalConfettiToModal?: boolean }
    ) => {
      if (progression.newMilestones.length > 0) {
        celebrateMilestones(progression.newMilestones, originSelector, options);
        return true;
      }
      if (progression.leveledUp) {
        playSubtleSound(soundEnabled, 'levelUp');
        setMilestoneBanner({
          title: `Level ${progression.level} reached: ${progression.levelName}`,
          subtitle: `You now have ${progression.xp} XP across your logged days.`,
          isBadge: true,
        });
        return true;
      }
      if (progression.newlyEarnedBadges.length > 0) {
        const badgeDef = BADGE_DEFINITIONS.find(
          (b) => b.id === progression.newlyEarnedBadges[0]
        );
        if (badgeDef) {
          setMilestoneBanner({
            title: `Badge unlocked: ${badgeDef.name}`,
            subtitle: badgeDef.howTo,
            isBadge: true,
          });
          return true;
        }
      }
      return false;
    },
    [celebrateMilestones]
  );

  celebrateProgressionRef.current = celebrateProgression;

  // Warm core route & modal chunks during browser idle time for 0ms navigation + offline readiness
  useEffect(() => {
    if (!isOnboarded) return;
    scheduleIdleAppWarmup();
  }, [isOnboarded]);

  const showToast = useCallback((msg: string | StatusBannerConfig) => {
    toastSeqRef.current += 1;
    const normalized: StatusBannerConfig = typeof msg === 'string' ? { message: msg } : msg;
    setStatusBanner({ ...normalized, id: toastSeqRef.current });
  }, []);

  // Automatically clear non-actionable status toasts (log confirmations, etc.) after a few seconds
  useEffect(() => {
    if (!statusBanner) return;
    const delay =
      statusBanner.autoDismissMs !== undefined
        ? statusBanner.autoDismissMs
        : statusBanner.actionLabel
          ? null
          : APP_CONFIG.toastAutoDismissMs;
    if (delay === null || delay <= 0) return;
    const timerId = globalThis.setTimeout(() => {
      setStatusBanner((current) => (current?.id === statusBanner.id ? null : current));
    }, delay);
    return () => globalThis.clearTimeout(timerId);
  }, [statusBanner]);

  // Consume #connect=<token> URL hash on startup and hashchange, store token in db.secrets, strip hash, verify /v1/health
  useEffect(() => {
    const handleConnectHash = () => {
      void consumeConnectHashOnStartup().then((res) => {
        if (!res.handled) return;
        if (res.connected && res.toastMessage) {
          showToast(res.toastMessage);
        } else if (res.error) {
          showToast(res.error);
        }
      });
    };
    handleConnectHash();
    window.addEventListener('hashchange', handleConnectHash);
    return () => window.removeEventListener('hashchange', handleConnectHash);
  }, [showToast]);

  // Finalize any expired pendingQuiz days on app open and on local midnight rollover (idempotent)
  useEffect(() => {
    if (!isOnboarded) return;
    void finalizeAllExpiredPendingDays(now);
  }, [isOnboarded, today]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync ended-period advice and progression once per local calendar day during idle time
  useEffect(() => {
    if (!isOnboarded || lastSyncedTodayRef.current === today) return;
    lastSyncedTodayRef.current = today;

    let cancelled = false;
    const runSync = () => {
      void (async () => {
        await syncEndedPeriodAdvice(today);
        if (cancelled) return;
        const prog = await syncProgression({ today });
        if (cancelled) return;
        celebrateProgressionRef.current?.(prog);
      })();
    };

    const ric =
      typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback.bind(window)
        : null;
    if (ric) {
      const idleId = ric(runSync, { timeout: 1200 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(idleId);
      };
    }
    const timerId = globalThis.setTimeout(runSync, 250);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timerId);
    };
  }, [isOnboarded, today]);

  const openCommandPalette = useCallback(() => {
    setPaletteMounted(true);
    setPaletteOpen((prev) => !prev);
  }, []);

  const handleQuickToggleTheme = useCallback(
    (originEl: HTMLElement | null) => {
      const next: ThemePreference = resolvedTheme === 'dark' ? 'light' : 'dark';
      switchThemeWithReveal(
        () => {
          void setTheme(next);
        },
        motionLevel,
        originEl
      );
    },
    [resolvedTheme, setTheme, motionLevel]
  );

  const handleSetThemeFromPalette = useCallback(
    (next: ThemePreference) => {
      switchThemeWithReveal(
        () => {
          void setTheme(next);
        },
        motionLevel,
        null
      );
    },
    [setTheme, motionLevel]
  );

  const handleChangeMotionLevel = useCallback(
    (next: MotionLevel) => {
      void db.settings.update('default', { motionLevel: next });
      showToast(`Motion set to ${next[0].toUpperCase()}${next.slice(1)}.`);
    },
    [showToast]
  );

  const handleToggleSnowfall = useCallback(() => {
    const next = !snowfallEnabled;
    void db.settings.update('default', { snowfall: next });
    if (next) {
      setFlurryNonce((n) => n + 1);
    }
  }, [snowfallEnabled]);

  const handleExportBackupFromPalette = useCallback(() => {
    void downloadNimbusBackup(today).then(() => {
      showToast(`Exported nimbus-backup-${today}.json.`);
    });
  }, [today, showToast]);

  const openQuickExpense = useCallback(
    (date?: string) => {
      const target = date ?? today;
      if (target === today && todaySnapshot !== undefined) {
        if (todaySnapshot.mDay?.closed) {
          showToast("Today's money day is closed and locked.");
          return;
        }
        setQuickAddState({ open: true, mode: 'expense', date: target });
        return;
      }
      void db.moneyDays.get(target).then((day) => {
        if (day?.closed) {
          showToast(
            `${target === today ? "Today's" : formatDateWithYear(target)} money day is closed and locked.`
          );
          return;
        }
        setQuickAddState({ open: true, mode: 'expense', date: target });
      });
    },
    [showToast, today, todaySnapshot]
  );

  const openQuickIncome = useCallback(
    (date?: string) => {
      const target = date ?? today;
      if (target === today && todaySnapshot !== undefined) {
        if (todaySnapshot.mDay?.closed) {
          showToast("Today's money day is closed and locked.");
          return;
        }
        setQuickAddState({ open: true, mode: 'income', date: target });
        return;
      }
      void db.moneyDays.get(target).then((day) => {
        if (day?.closed) {
          showToast(
            `${target === today ? "Today's" : formatDateWithYear(target)} money day is closed and locked.`
          );
          return;
        }
        setQuickAddState({ open: true, mode: 'income', date: target });
      });
    },
    [showToast, today, todaySnapshot]
  );

  const openCloseDay = useCallback(
    (date?: string) => {
      const target = date ?? today;
      if (target === today && todaySnapshot !== undefined) {
        if (todaySnapshot.mDay?.closed) {
          showToast("Today's money day is already closed and locked.");
          return;
        }
        setCloseDayState({ open: true, date: target });
        return;
      }
      void db.moneyDays.get(target).then((day) => {
        if (day?.closed) {
          showToast(
            `${target === today ? "Today's" : formatDateWithYear(target)} money day is already closed and locked.`
          );
          return;
        }
        setCloseDayState({ open: true, date: target });
      });
    },
    [showToast, today, todaySnapshot]
  );

  const openCareerLog = useCallback(
    (date?: string) => {
      if (!activeGoal) {
        goToRoute('/career');
        showToast('Your current goal is complete. Set your next goal on the Career page.');
        return;
      }
      const target = date ?? today;
      if (target === today && todaySnapshot !== undefined) {
        if (todaySnapshot.gDay && todaySnapshot.gDay.result !== 'pendingQuiz') {
          showToast("Today's career day is closed and locked.");
          return;
        }
        setCareerLogMounted(true);
        setCareerLogState({ open: true, date: target });
        return;
      }
      void db.goalDays.get(target).then((day) => {
        if (day && day.result !== 'pendingQuiz') {
          showToast(
            `${target === today ? "Today's" : formatDateWithYear(target)} career day is closed and locked.`
          );
          return;
        }
        setCareerLogMounted(true);
        setCareerLogState({ open: true, date: target });
      });
    },
    [activeGoal, goToRoute, showToast, today, todaySnapshot]
  );

  const shortcutHandlers = useMemo(
    () => ({
      onNewExpense: () => openQuickExpense(),
      onNewIncome: () => openQuickIncome(),
      onCloseDay: () => openCloseDay(),
      onLogCareer: () => openCareerLog(),
      onGoCareer: () => goToRoute('/career'),
      onGoHistory: () => goToRoute('/history'),
      onToggleHelp: () => setShortcutsOpen((open) => !open),
      onToggleCommandPalette: openCommandPalette,
    }),
    [goToRoute, openCareerLog, openCloseDay, openCommandPalette, openQuickExpense, openQuickIncome]
  );

  useShortcuts(shortcutHandlers, isOnboarded);

  // When the daily cutoff passes while the app is open, show one calm toast at most once per date per session
  const todayCareerStatus = useMemo(
    () =>
      dayStatus(
        today,
        now,
        activeGoal ?? null,
        todaySnapshot?.gDay ? [todaySnapshot.gDay] : [],
        { cutoffTime }
      ),
    [today, now, activeGoal, todaySnapshot?.gDay, cutoffTime]
  );

  useEffect(() => {
    if (!isOnboarded || !activeGoal || todaySnapshot === undefined) return;
    const prev = prevTodayCareerStatusRef.current;
    if (
      prev &&
      prev.date === today &&
      prev.status === 'open' &&
      todayCareerStatus === 'unlogged' &&
      !cutoffToastShownDatesRef.current.has(today)
    ) {
      cutoffToastShownDatesRef.current.add(today);
      showToast({
        message: CUTOFF_COPY.toastMessage,
        actionLabel: 'Log day (L)',
        onAction: () => openCareerLog(today),
        testId: 'cutoff-toast',
      });
    }
    prevTodayCareerStatusRef.current = { date: today, status: todayCareerStatus };
  }, [isOnboarded, activeGoal, todaySnapshot, today, todayCareerStatus, showToast, openCareerLog]);

  if (!settings.onboardingCompleted) {
    return (
      <>
        <SnowfallOverlay
          enabled={snowfallEnabled}
          resolvedTheme={resolvedTheme}
          flurryNonce={flurryNonce}
        />
        <Suspense
          fallback={
            <div className="mx-auto max-w-[640px] px-4 py-12">
              <PageSkeleton />
            </div>
          }
        >
          <Routes>
            <Route
              path="/onboarding"
              element={
                <OnboardingPage
                  snowfallEnabled={snowfallEnabled}
                  onToggleSnowfall={handleToggleSnowfall}
                />
              }
            />
            <Route path="*" element={<Navigate to="/onboarding" replace />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  return (
    <>
      <SnowfallOverlay
        enabled={snowfallEnabled}
        resolvedTheme={resolvedTheme}
        flurryNonce={flurryNonce}
      />
      <AppShell
        auroraTone={auroraTone}
        resolvedTheme={resolvedTheme}
        snowfallEnabled={snowfallEnabled}
        onToggleSnowfall={handleToggleSnowfall}
        onQuickToggleTheme={handleQuickToggleTheme}
        onOpenCommandPalette={openCommandPalette}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        statusBanner={statusBanner}
        onDismissBanner={() => setStatusBanner(null)}
        milestoneBanner={milestoneBanner}
        onDismissMilestone={() => setMilestoneBanner(null)}
      >
        <Suspense fallback={<PageSkeleton />}>
          <Routes>
            <Route
              path="/"
              element={
                <DashboardPage
                  onNewExpense={() => openQuickExpense()}
                  onNewIncome={() => openQuickIncome()}
                  onCloseDay={(date) => openCloseDay(date)}
                  onLogCareer={(date) => openCareerLog(date)}
                  onToast={showToast}
                />
              }
            />
            <Route
              path="/money"
              element={
                <MoneyPage
                  onNewExpense={(date) => openQuickExpense(date)}
                  onNewIncome={(date) => openQuickIncome(date)}
                  onCloseDay={(date) => openCloseDay(date)}
                />
              }
            />
            <Route
              path="/career"
              element={
                <CareerPage
                  onOpenLog={(date) => openCareerLog(date)}
                  lastSavedDay={lastSavedCareerDay}
                  completionModalOpen={completionModalOpen}
                  completionConfettiEligible={completionConfettiEligible}
                  onOpenCompletionModal={() => {
                    setCompletionConfettiEligible(false);
                    setCompletionModalOpen(true);
                  }}
                  onCloseCompletionModal={() => {
                    setCompletionConfettiEligible(false);
                    setCompletionModalOpen(false);
                  }}
                  onToast={showToast}
                />
              }
            />
            <Route
              path="/history"
              element={
                <HistoryPage
                  onNewExpense={(date) => openQuickExpense(date)}
                  onNewIncome={(date) => openQuickIncome(date)}
                  onCloseDay={(date) => openCloseDay(date)}
                  onLogCareer={(date) => openCareerLog(date)}
                />
              }
            />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/onboarding" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppShell>

      <QuickAddModal
        open={quickAddState.open}
        mode={quickAddState.mode}
        targetDate={quickAddState.date}
        onClose={() => setQuickAddState((s) => ({ ...s, open: false }))}
        onSaved={(msg, savedMode) => {
          playSubtleSound(soundEnabled, savedMode === 'income' ? 'coin' : 'save');
          showToast(msg);
        }}
      />

      <CloseDayModal
        open={closeDayState.open}
        date={closeDayState.date}
        onClose={() => setCloseDayState((s) => ({ ...s, open: false }))}
        onClosed={(closedDay, walletCheck, progression) => {
          // CloseDayRitual owns the signature vault-seal soundscape directly; only fire milestone celebration if earned.
          celebrateProgression(progression, '[data-confetti-origin="money"]');

          const totals = computeDayTotals(closedDay);
          if (closedDay.isNoSpend) {
            showToast(`Closed ${closedDay.date} as a no-spend day.`);
            return;
          }
          const resultStr = `${totals.net >= 0 ? '+' : ''}${formatMoney(totals.net, closedDay.currency)}`;
          if (walletCheck?.status === 'shortfall') {
            showToast(
              `Closed ${closedDay.date} (${resultStr}). Logged ${formatMoney(walletCheck.unknownExpenseAmount, closedDay.currency)} as Unknown so your balance reconciles.`
            );
          } else if (walletCheck?.status === 'surplus') {
            showToast(
              `Closed ${closedDay.date} (${resultStr}). Reconciled ${formatMoney(walletCheck.unrecordedIncomeAmount, closedDay.currency)} surplus.`
            );
          } else {
            showToast(`Closed ${closedDay.date} · Day Result ${resultStr}.`);
          }
        }}
      />

      {activeGoal && careerLogMounted && (
        <Suspense fallback={null}>
          <CareerLogModal
            open={careerLogState.open}
            date={careerLogState.date}
            goal={activeGoal}
            onClose={() => setCareerLogState((s) => ({ ...s, open: false }))}
            onSaved={({ goalDay, justCompletedGoal, progression }) => {
              if (goalDay.result === 'pendingQuiz') {
                if (location.pathname !== '/history') {
                  goToRoute('/career');
                }
                playSubtleSound(soundEnabled, 'save');
                showToast(`Saved ${goalDay.date} · AI check pending until midnight.`);
                return;
              }
              const xpAwarded =
                goalDay.result === 'rest'
                  ? 0
                  : goalDay.result === 'green'
                    ? APP_CONFIG.progression.xpAwards.careerDayLogged +
                      APP_CONFIG.progression.xpAwards.careerGreenBonus
                    : APP_CONFIG.progression.xpAwards.careerDayLogged;
              setLastSavedCareerDay({
                date: goalDay.date,
                timestamp: Date.now(),
                isGreen: goalDay.result === 'green',
                previousResult: null,
                xpAwarded,
              });
              if (location.pathname !== '/history') {
                goToRoute('/career');
              }

              const celebrated = progression
                ? celebrateProgression(progression, '[data-confetti-origin="journey"]', {
                    deferGoalConfettiToModal: justCompletedGoal,
                  })
                : false;
              if (!celebrated) {
                if (goalDay.result === 'green') {
                  playSubtleSound(soundEnabled, 'verdict-green');
                } else if (goalDay.result === 'red') {
                  playSubtleSound(soundEnabled, 'verdict-red');
                } else {
                  playSubtleSound(soundEnabled, 'save');
                }
              }

              if (justCompletedGoal) {
                setCompletionConfettiEligible(
                  Boolean(progression?.newMilestones.includes('goal_completion'))
                );
                setCompletionModalOpen(true);
                showToast(`Goal complete! You reached ${activeGoal.greensNeeded} emerald days.`);
              } else if (goalDay.result === 'rest') {
                showToast(`Logged rest day for ${goalDay.date}. Your career streak remains intact.`);
              } else {
                showToast(
                  `Saved ${goalDay.date}: ${goalDay.score}/100 (${goalDay.result === 'green' ? 'Emerald day' : goalDay.gate?.held ? 'Held by the gate' : 'Crimson day'}).`
                );
              }
            }}
          />
        </Suspense>
      )}

      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      {paletteMounted && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            today={today}
            currentTheme={settings.theme}
            resolvedTheme={resolvedTheme}
            currentMotionLevel={motionLevel}
            snowfallEnabled={snowfallEnabled}
            onToggleSnowfall={handleToggleSnowfall}
            onNavigate={goToRoute}
            onNewExpense={() => openQuickExpense()}
            onNewIncome={() => openQuickIncome()}
            onCloseDay={() => openCloseDay()}
            onLogCareer={() => openCareerLog()}
            onJumpToHistoryDate={(date) => goToRoute(`/history?date=${date}`)}
            onToggleTheme={handleSetThemeFromPalette}
            onChangeMotionLevel={handleChangeMotionLevel}
            onExportBackup={handleExportBackupFromPalette}
          />
        </Suspense>
      )}
    </>
  );
}

function NimbusRoot() {
  const [seeded, setSeeded] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);

  useEffect(() => {
    void ensureDatabaseSeeded()
      .then(() => setSeeded(true))
      .catch(() => setStorageBlocked(true));
  }, []);

  const settings = useLiveQuery(
    () => (seeded ? db.settings.get('default') : undefined),
    [seeded],
    undefined
  );

  if (storageBlocked) {
    return <StorageUnavailableScreen />;
  }

  if (!seeded || !settings) {
    return (
      <MotionProvider userMotionLevel="full">
        <div className="mx-auto max-w-[1160px] px-4 py-10">
          <PageSkeleton />
        </div>
      </MotionProvider>
    );
  }

  return (
    <TodayProvider cutoffTime={settings.careerCutoffTime}>
      <MotionProvider userMotionLevel={settings.motionLevel}>
        <NimbusAppContent settings={settings} />
      </MotionProvider>
    </TodayProvider>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <NimbusRoot />
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
