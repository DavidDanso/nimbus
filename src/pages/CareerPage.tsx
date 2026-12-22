import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight,
  Award,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Lock,
  PenLine,
  Target,
  X,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { EmptyStateIllustration } from '../components/ui/EmptyStateIllustration';
import { StatusChip } from '../components/ui/StatusChip';
import { CoachNoteCard } from '../components/advice/CoachNoteCard';
import { JourneyBar } from '../components/career/JourneyBar';
import { LearningPanel } from '../components/career/LearningPanel';
import { PendingQuizCard } from '../components/career/PendingQuizCard';
import { ScoreRevealMeter } from '../components/career/ScoreRevealMeter';
import { SealedRevisionModal } from '../components/career/SealedRevisionModal';
import { WeeklyJobHuntCard } from '../components/career/WeeklyJobHuntCard';
import { GoalAtRiskCard } from '../components/career/GoalAtRiskCard';
import { GoalCompleteModal } from '../components/career/GoalCompleteModal';
import { isQuizApiConfigured } from '../api/quiz-client';
import { db } from '../db/database';
import {
  QUIZ_TOKEN_SECRET_KEY,
  disputeQuizQuestion,
  quizSessionIdForDate,
} from '../db/quiz-actions';
import { APP_CONFIG } from '../config/app-config';
import {
  CUTOFF_COPY,
  canEditCareerDate,
  canLogCareerDay,
  computeJourneyProgress,
  dayStatus,
  getYesterdayCommittedTask,
  shouldPlayVerdictAnimation,
} from '../domain/career';
import { computeWeeklyPipelineProgress } from '../domain/learning';
import { normalizeTopicKey } from '../domain/scoring-v2';
import {
  addDays,
  formatDateWithYear,
  formatDisplayDate,
} from '../domain/dates';
import { useClock } from '../hooks/useToday';

interface CareerPageProps {
  onOpenLog: (date: string) => void;
  lastSavedDay: {
    date: string;
    timestamp: number;
    isGreen: boolean;
    previousResult: 'green' | 'red' | 'rest' | null;
    xpAwarded: number;
  } | null;
  completionModalOpen: boolean;
  completionConfettiEligible?: boolean;
  onOpenCompletionModal: () => void;
  onCloseCompletionModal: () => void;
  onToast: (message: string) => void;
}

export function CareerPage({
  onOpenLog,
  lastSavedDay,
  completionModalOpen,
  completionConfettiEligible = false,
  onOpenCompletionModal,
  onCloseCompletionModal,
  onToast,
}: CareerPageProps) {
  const { today, now, cutoffTime } = useClock();
  const [selectedDate, setSelectedDate] = useState(today);

  // Single atomic live query prevents cascading re-renders on multi-table saves
  const careerData = useLiveQuery(async () => {
    const [
      settings,
      goals,
      allGoalDays,
      allOpenQuestions,
      allReRates,
      allPipelineLogs,
      careerPeriodAdvices,
      allQuizSessions,
      quizTokenSecret,
    ] = await Promise.all([
      db.settings.get('default'),
      db.goals.toArray(),
      db.goalDays.toArray(),
      db.openQuestions.toArray(),
      db.reRates.toArray(),
      db.pipelineLogs.toArray(),
      db.periodAdvice.where('feature').equals('career').toArray(),
      db.quizSessions.toArray(),
      db.secrets.get(QUIZ_TOKEN_SECRET_KEY),
    ]);
    return {
      settings,
      goals,
      allGoalDays,
      allOpenQuestions,
      allReRates,
      allPipelineLogs,
      careerPeriodAdvices,
      allQuizSessions,
      quizTokenSecret,
    };
  }, []);

  const settings = careerData?.settings;
  const goals = careerData?.goals;
  const allGoalDays = careerData?.allGoalDays;
  const allOpenQuestions = careerData?.allOpenQuestions;
  const allReRates = careerData?.allReRates;
  const allPipelineLogs = careerData?.allPipelineLogs;
  const careerPeriodAdvices = careerData?.careerPeriodAdvices;
  const allQuizSessions = careerData?.allQuizSessions;
  const isQuizConnected = Boolean(careerData?.quizTokenSecret?.value?.trim()) && isQuizApiConfigured();
  const [periodTab, setPeriodTab] = useState<'week' | 'month' | 'year'>('week');
  const [sealedRevisionOpen, setSealedRevisionOpen] = useState(false);

  // Prefer active goal; otherwise show latest completed goal so user can inspect or start next
  const currentGoal = useMemo(() => {
    if (!goals || goals.length === 0) return null;
    const active = goals.find((g) => g.status === 'active');
    if (active) return active;
    const completed = goals
      .filter((g) => g.status === 'completed')
      .sort((a, b) => ((a.completedAt ?? '') < (b.completedAt ?? '') ? 1 : -1));
    return completed[0] ?? goals[0];
  }, [goals]);

  useEffect(() => {
    if (lastSavedDay) {
      setSelectedDate(lastSavedDay.date);
    }
  }, [lastSavedDay]);

  const restTokensPerWeek =
    settings?.restTokensPerWeek ?? APP_CONFIG.defaults.restTokensPerWeek;

  const progress = useMemo(() => {
    if (!currentGoal) return null;
    return computeJourneyProgress(
      currentGoal,
      allGoalDays ?? [],
      today,
      restTokensPerWeek,
      { now, cutoffTime }
    );
  }, [currentGoal, allGoalDays, today, restTokensPerWeek, now, cutoffTime]);

  const selectedDay = useMemo(
    () =>
      (allGoalDays ?? []).find(
        (d) => d.date === selectedDate && d.goalId === currentGoal?.id
      ),
    [allGoalDays, selectedDate, currentGoal?.id]
  );

  const todayCareerDay = useMemo(
    () =>
      (allGoalDays ?? []).find(
        (d) => d.date === today && d.goalId === currentGoal?.id
      ),
    [allGoalDays, today, currentGoal?.id]
  );

  const selectedQuizSession = useMemo(
    () =>
      (allQuizSessions ?? []).find(
        (s) => s.id === quizSessionIdForDate(selectedDate) || s.date === selectedDate
      ) ?? null,
    [allQuizSessions, selectedDate]
  );

  const activePendingDay = useMemo(
    () =>
      (allGoalDays ?? []).find(
        (d) => d.goalId === currentGoal?.id && d.result === 'pendingQuiz' && !d.demo
      ) ?? null,
    [allGoalDays, currentGoal?.id]
  );

  const activePendingSession = useMemo(
    () =>
      activePendingDay
        ? (allQuizSessions ?? []).find(
            (s) => s.id === quizSessionIdForDate(activePendingDay.date) || s.date === activePendingDay.date
          ) ?? null
        : null,
    [allQuizSessions, activePendingDay]
  );

  const yesterdayTask = useMemo(
    () => getYesterdayCommittedTask(allGoalDays ?? [], selectedDate),
    [allGoalDays, selectedDate]
  );

  const goalStats = useMemo(() => {
    if (!currentGoal || !allGoalDays) {
      return { avgScore: 0, totalDaysLogged: 0, totalHours: 0 };
    }
    const forGoal = allGoalDays.filter((d) => d.goalId === currentGoal.id);
    const scored = forGoal.filter((d) => d.result !== 'rest' && d.result !== 'pendingQuiz');
    const avgScore =
      scored.length === 0
        ? 0
        : Math.round(scored.reduce((sum, d) => sum + d.score, 0) / scored.length);
    const totalMinutes = forGoal.reduce((sum, d) => {
      if ((d.scoringVersion ?? 1) >= 2 && d.entries) {
        return sum + d.entries.reduce((m, e) => m + e.minutes, 0);
      }
      return sum + d.activities.reduce((m, a) => m + a.minutes, 0);
    }, 0);
    return {
      avgScore,
      totalDaysLogged: forGoal.length,
      totalHours: Number((totalMinutes / 60).toFixed(1)),
    };
  }, [currentGoal, allGoalDays]);

  const previousDayScore = useMemo(() => {
    if (!currentGoal || !allGoalDays) return null;
    const prevScored = allGoalDays
      .filter(
        (d) =>
          d.goalId === currentGoal.id &&
          d.result !== 'rest' &&
          d.result !== 'pendingQuiz' &&
          d.date < selectedDate
      )
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    return prevScored[0]?.score ?? null;
  }, [currentGoal, allGoalDays, selectedDate]);

  const latestCareerPeriodAdvice = useMemo(() => {
    const filtered = (careerPeriodAdvices ?? [])
      .filter((p) => p.type === periodTab)
      .sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
    return filtered[0] ?? null;
  }, [careerPeriodAdvices, periodTab]);

  const goalOpenQuestions = useMemo(
    () =>
      (allOpenQuestions ?? []).filter(
        (q) => q.goalId === currentGoal?.id && q.status === 'open'
      ),
    [allOpenQuestions, currentGoal?.id]
  );

  const weeklyPipelineProgress = useMemo(
    () =>
      computeWeeklyPipelineProgress({
        anchorDate: today,
        pipelineLogs: allPipelineLogs ?? [],
        goalDays: allGoalDays ?? [],
        weeklyTargets: settings?.weeklyTargets,
      }),
    [today, allPipelineLogs, allGoalDays, settings?.weeklyTargets]
  );

  const handlePinFocusTopic = async (topic: string, skillTag?: string) => {
    if (!selectedDay) return;
    const key = normalizeTopicKey(topic);
    if (!key) return;
    const existing = selectedDay.focusTopics ?? [];
    if (existing.some((f) => f.topicKey === key)) return;
    const updatedFocus = [
      ...existing.slice(0, APP_CONFIG.understandingLog.maxFocusTopicsPerDay - 1),
      {
        id: crypto.randomUUID(),
        topic,
        topicKey: key,
        skillTag: skillTag || currentGoal?.skillTags[0] || 'General',
      },
    ];
    await db.goalDays.update(selectedDay.date, { focusTopics: updatedFocus });
    onToast(`Pinned "${topic}" as a focus topic for tomorrow.`);
  };

  const handleDisputeQuestion = async (questionId: string) => {
    if (!selectedDay || !selectedQuizSession || !currentGoal) return;
    try {
      const res = await disputeQuizQuestion({
        date: selectedDay.date,
        sessionId: selectedQuizSession.id,
        questionId,
        goal: currentGoal,
      });
      if (res.justCompletedGoal) {
        onOpenCompletionModal();
      }
      onToast(
        `Question excluded. Updated score: ${res.goalDay.score}/100.`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not dispute question.');
    }
  };

  if (!currentGoal || !progress) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Career</h1>
        <Card className="py-12 text-center">
          <Target className="h-8 w-8 mx-auto mb-3" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            No career goal configured yet.
          </p>
        </Card>
      </div>
    );
  }

  const selectedStatus = dayStatus(
    selectedDate,
    now,
    currentGoal,
    allGoalDays ?? [],
    { cutoffTime }
  );
  const selectedEligibility = canLogCareerDay(
    selectedDate,
    now,
    currentGoal,
    allGoalDays ?? [],
    { cutoffTime }
  );
  const canEditSelected = selectedEligibility.canLog;

  const shouldAnimateReveal = Boolean(
    selectedDay &&
      lastSavedDay &&
      lastSavedDay.date === selectedDate &&
      Date.now() - lastSavedDay.timestamp < 15_000 &&
      shouldPlayVerdictAnimation({
        previousResult: lastSavedDay.previousResult,
        nextResult: selectedDay.result,
      })
  );

  return (
    <div className="space-y-6">
      {/* Goal Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="nimbus-page-title font-semibold tracking-tight">
              {currentGoal.jobTitle}
            </h1>
            {progress.isCompleted && (
              <StatusChip variant="emerald">
                <Award className="h-3.5 w-3.5" aria-hidden="true" />
                Completed
              </StatusChip>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              Deadline:{' '}
              <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {formatDateWithYear(currentGoal.deadline)}
              </strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Target:{' '}
              <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {currentGoal.dailyTargetHours}h / day
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {progress.isCompleted ? (
            <button
              type="button"
              onClick={onOpenCompletionModal}
              className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold"
            >
              <Award className="h-4 w-4" aria-hidden="true" />
              Set next goal
            </button>
          ) : selectedDay ? (
            <div className="flex flex-wrap items-center gap-2">
              {selectedDay.result === 'pendingQuiz' ? (
                <StatusChip variant="amber" data-testid="career-day-pending" className="py-1.5 px-3">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  AI check pending
                </StatusChip>
              ) : (
                <StatusChip variant="neutral" data-testid="career-day-locked" className="py-1.5 px-3">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  {(selectedDay.scoringVersion ?? 1) >= 2 && selectedDay.sealed
                    ? 'Sealed after save'
                    : selectedDate === today
                      ? 'Today closed & locked'
                      : 'Day closed & locked'}
                </StatusChip>
              )}
              {(selectedDay.scoringVersion ?? 1) >= 2 &&
                selectedDay.result !== 'rest' &&
                selectedDay.result !== 'pendingQuiz' &&
                (selectedDay.entries?.length ?? 0) > 0 &&
                canEditCareerDate(selectedDay.date, today) && (
                  <button
                    type="button"
                    data-testid="open-sealed-revision"
                    onClick={() => setSealedRevisionOpen(true)}
                    className="min-h-[38px] rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Lower rating / trim time
                  </button>
                )}
              {selectedDate === today && !todayCareerDay && (
                <button
                  type="button"
                  onClick={() => onOpenLog(today)}
                  className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-3.5 py-2 text-sm font-semibold"
                >
                  <PenLine className="h-4 w-4" aria-hidden="true" />
                  Log today
                  <kbd className="fine-pointer-only font-mono-num ml-1 rounded border border-current/25 px-1.5 py-0.5 text-[11px] opacity-80">
                    L
                  </kbd>
                </button>
              )}
            </div>
          ) : canEditSelected ? (
            <button
              type="button"
              onClick={() => onOpenLog(selectedDate)}
              className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold"
            >
              <PenLine className="h-4 w-4" aria-hidden="true" />
              Log career day
              <kbd className="fine-pointer-only font-mono-num ml-1 rounded border border-current/25 px-1.5 py-0.5 text-[11px] opacity-80">
                L
              </kbd>
            </button>
          ) : (
            <StatusChip variant="neutral" data-testid="career-day-locked" className="py-1.5 px-3">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Past day · Locked
            </StatusChip>
          )}
        </div>
      </div>

      {/* Journey Bar */}
      <JourneyBar
        progress={progress}
        highlightNewestGreen={Boolean(shouldAnimateReveal && lastSavedDay?.isGreen)}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
      />

      {/* Calm Goal At Risk Recovery Card */}
      {progress.isAtRisk && currentGoal.status === 'active' && (
        <GoalAtRiskCard
          goal={currentGoal}
          progress={progress}
          onUpdated={onToast}
        />
      )}

      {/* Day Navigator for inspecting or late-logging up to 7 days back */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setSelectedDate((d) => addDays(d, -1))}
            aria-label="Previous day"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="font-mono-num text-xs sm:text-sm font-medium truncate">
            {formatDisplayDate(selectedDate)}
          </span>
          <button
            type="button"
            onClick={() => setSelectedDate((d) => (d < today ? addDays(d, 1) : d))}
            disabled={selectedDate >= today}
            aria-label="Next day"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          {selectedDate !== today && (
            <button
              type="button"
              onClick={() => setSelectedDate(today)}
              className="rounded-lg border px-2.5 py-1 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              Today
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {currentGoal.skillTags.map((tag) => (
            <span
              key={tag}
              className="rounded-md border px-2 py-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      </div>

      {/* Resume AI Check card when a pending day exists on another date */}
      {activePendingDay && activePendingDay.date !== selectedDate && (
        <PendingQuizCard
          day={activePendingDay}
          session={activePendingSession}
          connected={isQuizConnected}
          onResume={() => {
            setSelectedDate(activePendingDay.date);
            onOpenLog(activePendingDay.date);
          }}
        />
      )}

      {/* Selected Day Result & Breakdown */}
      {selectedDay ? (
        <div className="space-y-5">
          {selectedDay.result === 'pendingQuiz' ? (
            <PendingQuizCard
              day={selectedDay}
              session={selectedQuizSession}
              connected={isQuizConnected}
              onResume={() => onOpenLog(selectedDay.date)}
            />
          ) : (
            <ScoreRevealMeter
              key={`${selectedDay.date}-${lastSavedDay?.timestamp ?? 'static'}`}
              day={selectedDay}
              animate={shouldAnimateReveal}
              previousDayScore={previousDayScore}
              openQuestions={goalOpenQuestions}
              quizSession={selectedQuizSession}
              onPinFocusTopic={handlePinFocusTopic}
              onDisputeQuestion={
                selectedDay.scoringVersion === 3 && selectedQuizSession
                  ? handleDisputeQuestion
                  : undefined
              }
              xpAwarded={
                lastSavedDay && lastSavedDay.date === selectedDay.date
                  ? lastSavedDay.xpAwarded
                  : selectedDay.result === 'green'
                    ? APP_CONFIG.progression.xpAwards.careerDayLogged +
                      APP_CONFIG.progression.xpAwards.careerGreenBonus
                    : APP_CONFIG.progression.xpAwards.careerDayLogged
              }
            />
          )}

          {selectedDay.advice && selectedDay.result !== 'pendingQuiz' && (
            <CoachNoteCard note={selectedDay.advice} label="Day coach note" />
          )}

          {selectedDay.result !== 'rest' && (selectedDay.scoringVersion ?? 1) >= 2 && (
            (selectedDay.tomorrowTask || (selectedDay.focusTopics?.length ?? 0) > 0 || selectedDay.lateEntry) && (
              <Card className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Next day focus</h3>
                  {selectedDay.lateEntry && <StatusChip variant="amber">Late entry</StatusChip>}
                </div>
                {selectedDay.tomorrowTask && (
                  <div className="text-xs">
                    <span style={{ color: 'var(--text-muted)' }}>One big task: </span>
                    <span className="font-medium">{selectedDay.tomorrowTask}</span>
                  </div>
                )}
                {(selectedDay.focusTopics?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedDay.focusTopics ?? []).map((ft) => (
                      <StatusChip key={ft.id} variant="brand">
                        {ft.topic}
                      </StatusChip>
                    ))}
                  </div>
                )}
              </Card>
            )
          )}

          {selectedDay.result !== 'rest' && (selectedDay.scoringVersion ?? 1) < 2 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <Card className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">
                    Activities logged ({selectedDay.activities.length})
                  </h3>
                  {selectedDay.lateEntry && <StatusChip variant="amber">Late entry</StatusChip>}
                </div>
                {selectedDay.activities.length > 0 ? (
                  <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                    {selectedDay.activities.map((act) => (
                      <li
                        key={act.id}
                        className="py-2.5 text-xs space-y-1"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">{act.skillTag}</span>
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] uppercase font-medium"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {act.mode}
                            </span>
                          </div>
                          <span className="font-mono-num font-medium">
                            {act.minutes}m
                          </span>
                        </div>
                        {act.description && (
                          <p style={{ color: 'var(--text-secondary)' }}>
                            {act.description}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    No activities recorded for this day.
                  </p>
                )}
              </Card>

              <Card className="space-y-3">
                <h3 className="text-sm font-semibold">Evidence &amp; next task</h3>

                {selectedDay.committedTaskText && (
                  <div className="text-xs">
                    <span style={{ color: 'var(--text-muted)' }}>Committed task: </span>
                    <span className="font-medium">{selectedDay.committedTaskText}</span>
                    {selectedDay.committedTaskDone && (
                      <span
                        className="ml-2 rounded px-1.5 py-0.5 text-[10px] uppercase font-medium"
                        style={{
                          backgroundColor:
                            selectedDay.committedTaskDone === 'yes'
                              ? 'var(--emerald-soft)'
                              : 'var(--bg-subtle)',
                          color:
                            selectedDay.committedTaskDone === 'yes'
                              ? 'var(--emerald-text)'
                              : 'var(--text-secondary)',
                        }}
                      >
                        {selectedDay.committedTaskDone}
                      </span>
                    )}
                  </div>
                )}

                {selectedDay.proofLinks.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Proof links
                    </div>
                    <ul className="space-y-1">
                      {selectedDay.proofLinks.map((url) => (
                        <li key={url}>
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono-num inline-flex items-center gap-1 text-xs underline underline-offset-2 break-all"
                            style={{ color: 'var(--accent-text)' }}
                          >
                            {url}
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {selectedDay.proofNote && (
                  <div className="text-xs">
                    <div style={{ color: 'var(--text-muted)' }}>Proof note</div>
                    <p className="mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                      {selectedDay.proofNote}
                    </p>
                  </div>
                )}

                {selectedDay.tomorrowTask && (
                  <div
                    className="rounded-lg border p-3 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div style={{ color: 'var(--text-muted)' }}>
                      Committed task for next day
                    </div>
                    <div className="mt-1 font-medium">{selectedDay.tomorrowTask}</div>
                  </div>
                )}
              </Card>
            </div>
          )}
        </div>
      ) : selectedDate < today ? (
        <Card
          data-testid="career-unlogged-state"
          data-status="red"
          className="nimbus-vault-surface space-y-4 py-8 text-center"
        >
          <div className="flex justify-center">
            <div
              className="flex h-16 w-16 items-center justify-center rounded-2xl border"
              style={{
                backgroundColor: 'var(--crimson-soft)',
                borderColor: 'color-mix(in srgb, var(--crimson-solid) 45%, var(--border-subtle))',
              }}
            >
              <EmptyStateIllustration kind="vault" />
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-center gap-2">
              <StatusChip variant="rose" data-testid="career-selected-status-chip">
                <X className="h-3 w-3" aria-hidden="true" />
                Missed · Red
              </StatusChip>
              <StatusChip variant="neutral">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Locked
              </StatusChip>
            </div>
            <div className="text-base font-semibold tracking-tight">Missed day — marked red</div>
            <p className="text-xs max-w-md mx-auto leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {formatDateWithYear(selectedDate)} passed without a log, so it counts as a red in your goal progress. Past days stay locked — focus on earning today&apos;s green.
            </p>
          </div>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setSelectedDate(today)}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-4 py-2 text-xs font-semibold"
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
        </Card>
      ) : (
        <Card
          data-testid="career-unlogged-state"
          data-status={selectedStatus}
          className="space-y-4 py-8 text-center"
        >
          <div className="flex justify-center">
            <div
              className={`flex h-16 w-16 items-center justify-center rounded-2xl ${
                selectedStatus === 'unlogged'
                  ? 'nimbus-open-halo--amber'
                  : 'nimbus-open-halo'
              }`}
            >
              <EmptyStateIllustration kind="target" />
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-center gap-2">
              {selectedStatus === 'open' ? (
                <StatusChip variant="emerald" data-testid="career-selected-status-chip">
                  <span className="nimbus-live-dot" aria-hidden="true" />
                  Live · {CUTOFF_COPY.openLabel}
                </StatusChip>
              ) : (
                <StatusChip variant="rose" data-testid="career-selected-status-chip">
                  <span className="nimbus-live-dot nimbus-live-dot--amber" aria-hidden="true" />
                  Cutoff passed · Recover before midnight
                </StatusChip>
              )}
              {selectedEligibility.canLog && selectedEligibility.isLateEntry && (
                <StatusChip variant="amber">Late entry</StatusChip>
              )}
            </div>
            <div className="text-base font-semibold tracking-tight">
              {selectedStatus === 'open'
                ? "Ready to earn today's green"
                : 'Still time before midnight'}
            </div>
            <p className="text-xs max-w-md mx-auto leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {selectedStatus === 'unlogged' && selectedDate === today && canEditSelected
                ? CUTOFF_COPY.bannerMessage
                : `Score 75+ on what you genuinely understood for ${formatDateWithYear(selectedDate)} to earn today's green — missed days count as red.`}
            </p>
          </div>
          {yesterdayTask && (
            <div
              className="mx-auto max-w-md rounded-lg border border-l-[3px] px-3.5 py-2.5 text-left text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                borderLeftColor: 'var(--accent-solid)',
              }}
            >
              <div style={{ color: 'var(--text-muted)' }}>Committed task for today</div>
              <div className="mt-0.5 font-medium">{yesterdayTask}</div>
            </div>
          )}
          {canEditSelected && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => onOpenLog(selectedDate)}
                className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
              >
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                Log this day
              </button>
            </div>
          )}
        </Card>
      )}

      {/* Learning Memory Panel (Open Questions, Banked, Re-rate Due + Calibration) */}
      <LearningPanel
        goalId={currentGoal.id}
        today={today}
        goalDays={allGoalDays ?? []}
        openQuestions={allOpenQuestions ?? []}
        reRates={allReRates ?? []}
        onToast={onToast}
      />

      {/* Weekly Job-Hunt Target Card (Separate from daily understanding grade) */}
      <WeeklyJobHuntCard
        today={today}
        progress={weeklyPipelineProgress}
        onToast={onToast}
      />

      {/* Period Coach Notes (Week / Month / Year) */}
      {(careerPeriodAdvices?.length ?? 0) > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Period coach notes</h2>
            <div
              className="inline-flex rounded-lg border p-0.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
              }}
              role="tablist"
              aria-label="Career period advice"
            >
              {(['week', 'month', 'year'] as const).map((tab) => {
                const active = periodTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setPeriodTab(tab)}
                    className="rounded-md px-2.5 py-1 text-xs font-medium capitalize"
                    style={{
                      backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {tab}
                  </button>
                );
              })}
            </div>
          </div>
          {latestCareerPeriodAdvice ? (
            <CoachNoteCard
              note={latestCareerPeriodAdvice.advice}
              label={`${periodTab} coach note · ${latestCareerPeriodAdvice.periodKey}`}
            />
          ) : (
            <Card className="py-5 text-center text-xs">
              <p style={{ color: 'var(--text-muted)' }}>
                No completed {periodTab} summary stored yet.
              </p>
            </Card>
          )}
        </div>
      )}

      {/* Goal Extensions Audit Log */}
      {currentGoal.extensions.length > 0 && (
        <Card className="space-y-2.5">
          <h3 className="text-sm font-semibold">Goal adjustments log</h3>
          <ul className="space-y-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {currentGoal.extensions.map((ext, idx) => (
              <li key={`${ext.date}-${idx}`} className="flex items-center justify-between gap-2">
                <span>
                  {ext.type === 'deadline_extended'
                    ? `Deadline extended from ${formatDateWithYear(String(ext.previousValue))} to ${formatDateWithYear(String(ext.newValue))}`
                    : `Daily target raised from ${ext.previousValue}h to ${ext.newValue}h`}
                </span>
                <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  {formatDateWithYear(ext.date)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <GoalCompleteModal
        open={completionModalOpen}
        goal={currentGoal}
        greensCount={progress.greensCount}
        redsCount={progress.redsCount}
        totalDaysLogged={goalStats.totalDaysLogged}
        avgScore={goalStats.avgScore}
        totalHours={goalStats.totalHours}
        shouldFireConfetti={completionConfettiEligible}
        onClose={onCloseCompletionModal}
        onNextGoalCreated={(next) => {
          onToast(`Started new goal: ${next.jobTitle} (${next.greensNeeded} greens).`);
          setSelectedDate(today);
        }}
      />

      {selectedDay &&
        (selectedDay.scoringVersion ?? 1) >= 2 &&
        selectedDay.result !== 'rest' &&
        selectedDay.result !== 'pendingQuiz' && (
        <SealedRevisionModal
          open={sealedRevisionOpen}
          day={selectedDay}
          goal={currentGoal}
          onClose={() => setSealedRevisionOpen(false)}
          onRevised={(updated) => {
            onToast(
              `Updated sealed day ${updated.date}: ${updated.score}/100 (${updated.result === 'green' ? 'Emerald' : 'Crimson'}).`
            );
          }}
        />
      )}
    </div>
  );
}

export default CareerPage;
