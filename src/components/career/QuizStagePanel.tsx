import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  HelpCircle,
  Lock,
  Pencil,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { Skeleton } from '../ui/Skeleton';
import { StatusChip } from '../ui/StatusChip';
import { APP_CONFIG } from '../../config/app-config';
import {
  requestQuizQuestionsForSession,
  saveQuizAnswerAutosave,
  submitAndGradeQuizSession,
} from '../../db/quiz-actions';
import type { ProgressionSyncResult } from '../../db/progression-actions';
import {
  createInitialQuizMachineState,
  quizSessionReducer,
} from '../../domain/quiz/session-machine';
import type { Goal, GoalDay, QuizSession } from '../../domain/types';
import { playSubtleSound } from '../../hooks/useSound';
import { useMotionLevel } from '../../motion/MotionProvider';
import { MOTION_DURATIONS, MOTION_EASINGS } from '../../motion/tokens';
import { useOnlineStatus } from '../../utils/offline';

const ANGLE_LABELS: Record<string, string> = {
  failure_scenario: 'Failure scenario',
  troubleshooting: 'Troubleshooting',
  misconfiguration: 'Misconfiguration',
  step_by_step: 'Step-by-step',
  security_implication: 'Security',
  compare_alternative: 'Design tradeoff',
  scaling_scenario: 'Scaling',
  cost_vs_performance: 'Efficiency',
};

const GENERATING_PHASES = [
  "Locking strictly to today's studied topics…",
  'Calibrating 5–7/10 cloud engineering scenarios…',
  'Checking for zero unstudied concept leaks…',
];

export interface QuizStagePanelProps {
  session: QuizSession;
  goal: Goal;
  blockPaste: boolean;
  soundEnabled?: boolean;
  onBackToEdit?: () => void;
  onDoLater: () => void;
  onGraded: (result: {
    goalDay: GoalDay;
    justCompletedGoal: boolean;
    progression?: ProgressionSyncResult;
  }) => void;
  onOpenSettings?: () => void;
}

export function QuizStagePanel({
  session,
  goal,
  blockPaste,
  soundEnabled = true,
  onBackToEdit,
  onDoLater,
  onGraded,
  onOpenSettings,
}: QuizStagePanelProps) {
  const isOnline = useOnlineStatus();
  const { level: motionLevel } = useMotionLevel();
  const [state, dispatch] = useReducer(
    quizSessionReducer,
    session,
    (initialSession) =>
      quizSessionReducer(createInitialQuizMachineState(), {
        type: 'HYDRATE',
        session: initialSession,
      })
  );
  const [stillWorking, setStillWorking] = useState(false);
  const [genPhaseIndex, setGenPhaseIndex] = useState(0);
  const [slideDir, setSlideDir] = useState<1 | -1>(1);
  const [pasteNotice, setPasteNotice] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const questionHeadingRef = useRef<HTMLHeadingElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const generatingRef = useRef(false);
  const gradingRef = useRef(false);
  const prevOnlineRef = useRef(isOnline);
  const hydratedSessionKeyRef = useRef<string | null>(`${session.id}:${session.updatedAt}`);
  const pendingDraftRef = useRef<Record<string, { answer: string; dontKnow: boolean }>>(
    Object.fromEntries(
      Object.entries(session.answers).map(([qid, entry]) => [
        qid,
        { answer: entry.answer, dontKnow: entry.dontKnow },
      ])
    )
  );

  // Hydrate reducer whenever a new or regenerated session opens
  const sessionKey = `${session.id}:${session.updatedAt}`;
  useEffect(() => {
    if (hydratedSessionKeyRef.current !== sessionKey) {
      hydratedSessionKeyRef.current = sessionKey;
      dispatch({ type: 'HYDRATE', session });
      pendingDraftRef.current = {};
      for (const [qid, entry] of Object.entries(session.answers)) {
        pendingDraftRef.current[qid] = { answer: entry.answer, dontKnow: entry.dontKnow };
      }
    }
  }, [session, sessionKey]);

  // Rotate calm cloud-engineering status captions while generating
  useEffect(() => {
    if (state.status !== 'generating') {
      setGenPhaseIndex(0);
      return;
    }
    const id = window.setInterval(() => {
      setGenPhaseIndex((idx) => (idx + 1) % GENERATING_PHASES.length);
    }, 2600);
    return () => window.clearInterval(id);
  }, [state.status]);

  // "Still working..." calm text after 12s during generation
  useEffect(() => {
    if (state.status !== 'generating') {
      setStillWorking(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStillWorking(true);
    }, APP_CONFIG.aiQuiz.stillWorkingNoticeMs);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  // Clear paste notice automatically when moving between questions
  useEffect(() => {
    setPasteNotice(false);
  }, [state.currentIndex]);

  // Move focus to the question heading and announce progress on question change
  const currentQuestion = state.questions[state.currentIndex] ?? null;
  useEffect(() => {
    if (
      !currentQuestion ||
      (state.status !== 'ready' && state.status !== 'answering')
    ) {
      return;
    }
    setAnnouncement(
      `Question ${state.currentIndex + 1} of ${state.questions.length}: ${currentQuestion.topic}`
    );
    const timer = window.setTimeout(() => {
      questionHeadingRef.current?.focus();
    }, 25);
    return () => window.clearTimeout(timer);
  }, [currentQuestion?.id, state.currentIndex, state.questions.length, state.status]);

  // Trigger question generation automatically if session has no questions yet
  const runGeneration = useCallback(async () => {
    if (generatingRef.current) return;
    if (state.questions.length > 0) return;
    generatingRef.current = true;
    dispatch({ type: 'START_GENERATE', sessionId: session.id });
    setAnnouncement('Preparing your AI check questions');
    try {
      const res = await requestQuizQuestionsForSession(session.id);
      if (res.ok) {
        playSubtleSound(soundEnabled, 'quiz-ready');
        dispatch({
          type: 'GENERATE_SUCCESS',
          questions: res.session.questions,
          model: res.session.model ?? '',
          promptVersion: res.session.promptVersion ?? APP_CONFIG.aiQuiz.promptVersion,
          usage: res.session.usage,
        });
      } else if (res.offline || res.notConnected) {
        dispatch({
          type: 'MARK_UNAVAILABLE',
          error: res.error ?? 'AI quiz is currently unavailable.',
        });
      } else {
        dispatch({
          type: 'GENERATE_FAILURE',
          error: res.error ?? 'Could not prepare questions right now.',
          retryable: Boolean(res.retryable),
        });
      }
    } catch (err) {
      dispatch({
        type: 'GENERATE_FAILURE',
        error: err instanceof Error ? err.message : 'Could not prepare questions right now.',
        retryable: true,
      });
    } finally {
      generatingRef.current = false;
    }
  }, [session.id, state.questions.length]);

  useEffect(() => {
    if (hydratedSessionKeyRef.current !== sessionKey) return;
    if (
      state.status === 'idle' &&
      state.questions.length === 0 &&
      session.questions.length === 0 &&
      !generatingRef.current
    ) {
      void runGeneration();
    }
  }, [sessionKey, session.questions.length, state.status, state.questions.length, runGeneration]);

  // Automatic retry ONLY when browser transitions from offline -> online while waiting on generation
  useEffect(() => {
    const transitionedOnline = !prevOnlineRef.current && isOnline;
    prevOnlineRef.current = isOnline;
    if (!transitionedOnline) return;
    if (
      state.questions.length === 0 &&
      (state.status === 'unavailable' || state.status === 'failed') &&
      state.generationAttempts < APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay &&
      !generatingRef.current
    ) {
      void runGeneration();
    }
  }, [isOnline, state.questions.length, state.status, state.generationAttempts, runGeneration]);

  // Flush pending autosave timer on unmount
  const flushAutosaveNow = useCallback(
    async (questionId: string, answer: string, dontKnow: boolean) => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      await saveQuizAnswerAutosave(session.id, questionId, answer, dontKnow);
    },
    [session.id]
  );

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, []);

  const scheduleAutosave = useCallback(
    (questionId: string, answer: string, dontKnow: boolean) => {
      pendingDraftRef.current[questionId] = { answer, dontKnow };
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
      }
      autosaveTimerRef.current = window.setTimeout(() => {
        autosaveTimerRef.current = null;
        void saveQuizAnswerAutosave(session.id, questionId, answer, dontKnow);
      }, APP_CONFIG.aiQuiz.answerAutosaveDebounceMs);
    },
    [session.id]
  );

  const handleAnswerChange = (val: string) => {
    if (!currentQuestion || state.submittedAt) return;
    const clamped = val.slice(0, APP_CONFIG.aiQuiz.maxAnswerInputChars);
    dispatch({
      type: 'SET_ANSWER',
      questionId: currentQuestion.id,
      answer: clamped,
      nowIso: new Date().toISOString(),
    });
    scheduleAutosave(currentQuestion.id, clamped, false);
  };

  const handleToggleDontKnow = async () => {
    if (!currentQuestion || state.submittedAt) return;
    const prev = state.answers[currentQuestion.id];
    const nextDontKnow = !(prev?.dontKnow ?? false);
    dispatch({
      type: 'TOGGLE_DONT_KNOW',
      questionId: currentQuestion.id,
      nowIso: new Date().toISOString(),
    });
    const nextAnswer = nextDontKnow ? '' : (prev?.answer ?? '');
    pendingDraftRef.current[currentQuestion.id] = { answer: nextAnswer, dontKnow: nextDontKnow };
    await flushAutosaveNow(currentQuestion.id, nextAnswer, nextDontKnow);
  };

  const handleSubmitAll = useCallback(async () => {
    if (gradingRef.current || state.questions.length === 0) return;
    gradingRef.current = true;

    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    const nowIso = new Date().toISOString();
    dispatch({ type: 'START_SUBMIT', nowIso });
    dispatch({ type: 'START_GRADING' });
    setAnnouncement('Grading your answers');

    // Build complete answers map from current reducer state
    const answersSnapshot: Record<string, { answer: string; dontKnow: boolean }> = {};
    for (const q of state.questions) {
      const a = state.answers[q.id] ?? pendingDraftRef.current[q.id];
      answersSnapshot[q.id] = {
        answer: a?.dontKnow ? '' : (a?.answer ?? ''),
        dontKnow: Boolean(a?.dontKnow),
      };
    }

    try {
      const res = await submitAndGradeQuizSession({
        sessionId: session.id,
        goal,
        answersOverride: answersSnapshot,
      });
      if (res.ok) {
        dispatch({
          type: 'GRADE_SUCCESS',
          grades: res.session.grades,
          topicSummaries: res.session.topicSummaries,
          overallNote: res.session.overallNote ?? '',
          model: res.session.model ?? '',
          promptVersion: res.session.promptVersion ?? APP_CONFIG.aiQuiz.promptVersion,
          usage: res.session.usage,
          gradedAt: res.session.gradedAt ?? new Date().toISOString(),
        });
        onGraded({
          goalDay: res.goalDay,
          justCompletedGoal: res.justCompletedGoal,
          progression: res.progression,
        });
      } else {
        dispatch({
          type: 'GRADE_FAILURE',
          error: res.error,
          retryable: res.retryable,
        });
      }
    } catch (err) {
      dispatch({
        type: 'GRADE_FAILURE',
        error: err instanceof Error ? err.message : 'Grading failed. Retry in a moment.',
        retryable: true,
      });
    } finally {
      gradingRef.current = false;
    }
  }, [goal, onGraded, session.id, state.answers, state.questions]);

  const handleAdvanceOrSubmit = useCallback(async () => {
    if (!currentQuestion) return;
    const ans = state.answers[currentQuestion.id];
    await flushAutosaveNow(
      currentQuestion.id,
      ans?.dontKnow ? '' : (ans?.answer ?? ''),
      Boolean(ans?.dontKnow)
    );
    if (state.currentIndex >= state.questions.length - 1) {
      playSubtleSound(soundEnabled, 'quiz-submit');
      void handleSubmitAll();
    } else {
      setSlideDir(1);
      playSubtleSound(soundEnabled, 'quiz-step');
      dispatch({ type: 'GO_NEXT' });
    }
  }, [currentQuestion, flushAutosaveNow, handleSubmitAll, soundEnabled, state.answers, state.currentIndex, state.questions.length]);

  const handleGoPrev = useCallback(async () => {
    if (currentQuestion) {
      const ans = state.answers[currentQuestion.id];
      await flushAutosaveNow(
        currentQuestion.id,
        ans?.dontKnow ? '' : (ans?.answer ?? ''),
        Boolean(ans?.dontKnow)
      );
    }
    if (state.currentIndex <= 0) {
      if (onBackToEdit && !state.submittedAt) {
        onBackToEdit();
      }
      return;
    }
    setSlideDir(-1);
    playSubtleSound(soundEnabled, 'quiz-step');
    dispatch({ type: 'GO_PREV' });
  }, [currentQuestion, flushAutosaveNow, onBackToEdit, soundEnabled, state.answers, state.currentIndex, state.submittedAt]);

  const handleJumpToIndex = useCallback(
    async (targetIdx: number) => {
      if (targetIdx === state.currentIndex || targetIdx < 0 || targetIdx >= state.questions.length) {
        return;
      }
      if (currentQuestion) {
        const ans = state.answers[currentQuestion.id];
        await flushAutosaveNow(
          currentQuestion.id,
          ans?.dontKnow ? '' : (ans?.answer ?? ''),
          Boolean(ans?.dontKnow)
        );
      }
      setSlideDir(targetIdx > state.currentIndex ? 1 : -1);
      playSubtleSound(soundEnabled, 'quiz-step');
      dispatch({ type: 'GO_TO_INDEX', index: targetIdx });
    },
    [currentQuestion, flushAutosaveNow, soundEnabled, state.answers, state.currentIndex, state.questions.length]
  );

  // Topic progress grouping for the left rail ("Bastion host 1 of 4")
  const topicRailItems = useMemo(() => {
    const groups: Array<{
      topicKey: string;
      topic: string;
      skillTag: string;
      total: number;
      answered: number;
      currentPositionInTopic: number | null;
      firstQuestionIndex: number;
    }> = [];
    const byKey = new Map<string, (typeof groups)[number]>();

    state.questions.forEach((q, idx) => {
      let group = byKey.get(q.topicKey);
      if (!group) {
        group = {
          topicKey: q.topicKey,
          topic: q.topic,
          skillTag: q.skillTag,
          total: 0,
          answered: 0,
          currentPositionInTopic: null,
          firstQuestionIndex: idx,
        };
        byKey.set(q.topicKey, group);
        groups.push(group);
      }
      group.total += 1;
      const ans = state.answers[q.id];
      if (ans && (ans.dontKnow || ans.answer.trim().length > 0)) {
        group.answered += 1;
      }
      if (idx === state.currentIndex) {
        group.currentPositionInTopic = group.total;
      }
    });

    return groups;
  }, [state.questions, state.answers, state.currentIndex]);

  const activeAnswer = currentQuestion ? state.answers[currentQuestion.id] : undefined;
  const isDontKnow = Boolean(activeAnswer?.dontKnow);
  const answerText = isDontKnow ? '' : (activeAnswer?.answer ?? '');
  const isLastQuestion =
    state.questions.length > 0 && state.currentIndex === state.questions.length - 1;
  const isAnsweringView =
    (state.status === 'ready' || state.status === 'answering') && currentQuestion !== null;
  const isGradingView = state.status === 'submitting' || state.status === 'grading';
  const isGeneratingView = state.status === 'idle' || state.status === 'generating';
  const isGenerationErrorView =
    state.questions.length === 0 &&
    (state.status === 'failed' || state.status === 'unavailable');
  const isGradingErrorView =
    state.questions.length > 0 && state.status === 'failed';

  const handleBlockedClipboard = (
    e: React.ClipboardEvent<HTMLTextAreaElement> | React.DragEvent<HTMLTextAreaElement>
  ) => {
    if (!blockPaste) return;
    e.preventDefault();
    setPasteNotice(true);
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleAdvanceOrSubmit();
    }
  };

  const handleEditTopicsClick = () => {
    if (!onBackToEdit) return;
    if (currentQuestion) {
      const ans = state.answers[currentQuestion.id];
      void flushAutosaveNow(
        currentQuestion.id,
        ans?.dontKnow ? '' : (ans?.answer ?? ''),
        Boolean(ans?.dontKnow)
      ).finally(() => onBackToEdit());
    } else {
      onBackToEdit();
    }
  };

  return (
    <div
      className="ul-body overflow-hidden px-4 pt-3 pb-0 sm:px-6 sm:pt-4"
      data-testid="quiz-stage-panel"
    >
      <div aria-live="polite" className="visually-hidden" data-testid="quiz-aria-live">
        {announcement}
      </div>

      {/* Tablet Compact Progress Header */}
      <div className="ul-tablet-stepper" data-testid="quiz-tablet-progress">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusChip variant="brand">AI check</StatusChip>
            {state.questions.length > 0 && (
              <span
                className="font-mono-num text-xs font-semibold"
                style={{ color: 'var(--text-secondary)' }}
              >
                Question {state.currentIndex + 1} of {state.questions.length}
              </span>
            )}
          </div>
          {!isGradingView && (
            <div className="flex flex-wrap items-center gap-1.5">
              {onBackToEdit && !state.submittedAt && (
                <button
                  type="button"
                  data-testid="quiz-tablet-edit-topics"
                  onClick={handleEditTopicsClick}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Edit topics &amp; notes</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDoLater}
                className="inline-flex min-h-[36px] items-center rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Do this later
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="ul-phone-progress" data-testid="quiz-phone-progress">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            {state.questions.length > 0
              ? `AI check · Q${state.currentIndex + 1}/${state.questions.length}`
              : 'AI check'}
          </span>
          {!isGradingView && (
            <div className="flex flex-wrap items-center gap-1.5">
              {onBackToEdit && !state.submittedAt && (
                <button
                  type="button"
                  data-testid="quiz-phone-edit-topics"
                  onClick={handleEditTopicsClick}
                  className="compact-target inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Edit topics</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDoLater}
                className="compact-target inline-flex min-h-[36px] items-center rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Do later
              </button>
            </div>
          )}
        </div>
        {state.questions.length > 0 && (
          <div
            className="grid gap-1"
            style={{ gridTemplateColumns: `repeat(${state.questions.length}, minmax(0, 1fr))` }}
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={state.questions.length}
            aria-valuenow={state.currentIndex + 1}
            aria-label="AI check question progress"
          >
            {state.questions.map((q, idx) => {
              const ans = state.answers[q.id];
              const filled = Boolean(ans && (ans.dontKnow || ans.answer.trim().length > 0));
              const active = idx === state.currentIndex;
              return (
                <span
                  key={q.id}
                  className="h-1.5 rounded-full transition-colors"
                  style={{
                    backgroundColor: active
                      ? 'var(--accent-solid)'
                      : filled
                        ? 'var(--emerald-solid)'
                        : 'var(--track-inactive)',
                  }}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Desktop Left Rail: "AI CHECK" + Topics with progress */}
      <aside
        aria-label="AI check progress"
        className="ul-rail gap-4 rounded-[var(--radius-card)] border p-4 mb-3"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
        data-testid="quiz-left-rail"
      >
        <div className="space-y-0.5 shrink-0">
          <div
            className="font-mono-num text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            AI CHECK
          </div>
          <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            {state.questions.length > 0
              ? `Question ${state.currentIndex + 1} of ${state.questions.length}`
              : 'Closed-book verification'}
          </div>
        </div>

        <ol className="space-y-1.5 flex-1 min-h-0 overflow-y-auto" aria-label="Quizzed topics">
          {topicRailItems.length > 0 ? (
            topicRailItems.map((item) => {
              const isCurrentTopic = item.currentPositionInTopic !== null;
              const isComplete = item.answered >= item.total;
              const progressText =
                item.currentPositionInTopic !== null
                  ? `${item.currentPositionInTopic} of ${item.total}`
                  : `${item.answered} of ${item.total}`;
              return (
                <li key={item.topicKey}>
                  <button
                    type="button"
                    disabled={Boolean(state.submittedAt) || isGradingView}
                    onClick={() => dispatch({ type: 'GO_TO_INDEX', index: item.firstQuestionIndex })}
                    className="compact-target flex w-full items-start gap-2.5 rounded-[var(--radius-control)] border px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:cursor-default"
                    style={{
                      backgroundColor: isCurrentTopic ? 'var(--bg-elevated)' : 'transparent',
                      borderColor: isCurrentTopic ? 'var(--border-subtle)' : 'transparent',
                      color: isCurrentTopic
                        ? 'var(--text-primary)'
                        : isComplete
                          ? 'var(--text-secondary)'
                          : 'var(--text-muted)',
                    }}
                  >
                    <span
                      className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-semibold"
                      style={{
                        backgroundColor: isComplete
                          ? 'var(--emerald-soft)'
                          : isCurrentTopic
                            ? 'var(--accent-soft)'
                            : 'var(--bg-subtle)',
                        color: isComplete
                          ? 'var(--emerald-text)'
                          : isCurrentTopic
                            ? 'var(--accent-text)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {isComplete ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        item.total
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold break-words">{item.topic}</span>
                      <span
                        className="font-mono-num block text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {progressText}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })
          ) : (
            <li className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Preparing your topic list…
            </li>
          )}
        </ol>

        {onBackToEdit && !state.submittedAt && !isGradingView ? (
          <button
            type="button"
            data-testid="quiz-rail-edit-topics"
            onClick={handleEditTopicsClick}
            className="shrink-0 flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-2 text-[11px] font-medium transition-colors hover:opacity-90"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Edit topics &amp; notes</span>
          </button>
        ) : (
          <div
            className="shrink-0 rounded-[var(--radius-control)] border px-2.5 py-2 text-[11px] flex items-center gap-2"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Locked after submit</span>
          </div>
        )}
      </aside>

      {/* Main Content Column (uses ul-step-column so container queries & scroll pinning stay bounded above the footer) */}
      <div className="ul-step-column">
        <div className="scroll-shadow-y flex-1 min-h-0 pr-1">
          {/* GENERATING STATE */}
          {isGeneratingView && (
            <section className="space-y-4 py-2" data-testid="quiz-generating-state">
              <div
                className="relative overflow-hidden rounded-[var(--radius-card)] border p-5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-3.5">
                  <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                    {motionLevel !== 'off' && (
                      <motion.span
                        aria-hidden="true"
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 2.2, ease: 'linear' }}
                        className="absolute inset-0 rounded-full border-2 border-transparent"
                        style={{
                          borderTopColor: 'var(--accent-solid)',
                          borderRightColor: 'var(--spark-aqua)',
                        }}
                      />
                    )}
                    <span
                      className="flex h-8 w-8 items-center justify-center rounded-full"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-text)',
                      }}
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <h2 className="nimbus-step-heading font-semibold tracking-tight">
                      {stillWorking ? 'Still working...' : 'Preparing your questions...'}
                    </h2>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {GENERATING_PHASES[genPhaseIndex]}
                    </p>
                  </div>
                </div>
              </div>
              <div className="space-y-3">
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-32 w-full" />
              </div>
            </section>
          )}

          {/* GENERATION ERROR / UNAVAILABLE */}
          {isGenerationErrorView && (
            <section className="space-y-4 py-2" data-testid="quiz-generation-error">
              <div
                className="rounded-[var(--radius-card)] border p-4 space-y-2"
                style={{
                  backgroundColor: 'var(--amber-soft)',
                  borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                }}
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle
                    className="h-4 w-4 shrink-0 mt-0.5"
                    style={{ color: 'var(--amber-text)' }}
                    aria-hidden="true"
                  />
                  <div className="space-y-1 min-w-0 flex-1">
                    <h2
                      className="text-sm font-semibold"
                      style={{ color: 'var(--amber-text)' }}
                    >
                      AI check could not start yet
                    </h2>
                    <p className="text-xs" style={{ color: 'var(--text-primary)' }}>
                      {state.error || 'Could not reach the AI quiz service right now.'}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      Today is saved as pending. Finish the check before local midnight, or it will fall back to your self-grade capped at 74.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  {state.generationAttempts < APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay && (
                    <button
                      type="button"
                      data-testid="quiz-retry-generate"
                      onClick={() => void runGeneration()}
                      className="btn-ink inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Retry ({APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay - state.generationAttempts} left)
                    </button>
                  )}
                  {onBackToEdit && !state.submittedAt && (
                    <button
                      type="button"
                      data-testid="quiz-error-edit-topics"
                      onClick={onBackToEdit}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit topics
                    </button>
                  )}
                  {onOpenSettings && (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Open AI quiz settings
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* GRADING SKELETON */}
          {isGradingView && (
            <section className="space-y-4 py-2" data-testid="quiz-grading-state">
              <div className="space-y-1">
                <h2 className="nimbus-step-heading font-semibold tracking-tight">
                  Grading your answers...
                </h2>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Checking each answer against the rubric and computing your blended grade.
                </p>
              </div>
              <div className="space-y-3">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            </section>
          )}

          {/* GRADING ERROR (answers locked after submit, retry grading allowed) */}
          {isGradingErrorView && (
            <section className="space-y-4 py-2" data-testid="quiz-grading-error">
              <div
                className="rounded-[var(--radius-card)] border p-4 space-y-2"
                style={{
                  backgroundColor: 'var(--amber-soft)',
                  borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                }}
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle
                    className="h-4 w-4 shrink-0 mt-0.5"
                    style={{ color: 'var(--amber-text)' }}
                    aria-hidden="true"
                  />
                  <div className="space-y-1 min-w-0 flex-1">
                    <h2 className="text-sm font-semibold" style={{ color: 'var(--amber-text)' }}>
                      Answers saved, grading paused
                    </h2>
                    <p className="text-xs" style={{ color: 'var(--text-primary)' }}>
                      {state.error || 'Could not grade right now.'}
                    </p>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      Your submitted answers are preserved. Retry grading now or come back before midnight.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    data-testid="quiz-retry-grade"
                    onClick={() => void handleSubmitAll()}
                    className="btn-ink inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry grading
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* QUESTION ANSWERING STAGE */}
          {isAnsweringView && currentQuestion && (
            <section className="space-y-4 pb-4" data-testid="quiz-question-stage">
              {/* Interactive Segmented Progress Bar */}
              <div
                className="flex items-center gap-1.5"
                role="tablist"
                aria-label="Quiz question progress"
              >
                {state.questions.map((q, idx) => {
                  const ans = state.answers[q.id];
                  const isActive = idx === state.currentIndex;
                  const isMarkedDontKnow = Boolean(ans?.dontKnow);
                  const isAnswered = Boolean(ans && ans.answer.trim().length > 0 && !ans.dontKnow);
                  const bg = isActive
                    ? 'var(--accent-solid)'
                    : isAnswered
                      ? 'var(--emerald-solid)'
                      : isMarkedDontKnow
                        ? 'var(--amber-solid)'
                        : 'var(--track-inactive)';
                  return (
                    <button
                      key={q.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-label={`Jump to question ${idx + 1}: ${q.topic}`}
                      onClick={() => void handleJumpToIndex(idx)}
                      className="h-2 flex-1 rounded-full transition-all"
                      style={{
                        backgroundColor: bg,
                        opacity: isActive ? 1 : isAnswered || isMarkedDontKnow ? 0.85 : 0.65,
                        transform: isActive && motionLevel !== 'off' ? 'scaleY(1.25)' : undefined,
                      }}
                    />
                  );
                })}
              </div>

              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={currentQuestion.id}
                  initial={
                    motionLevel !== 'off'
                      ? { opacity: 0, x: slideDir * 16 }
                      : false
                  }
                  animate={{ opacity: 1, x: 0 }}
                  exit={
                    motionLevel !== 'off'
                      ? { opacity: 0, x: slideDir * -14 }
                      : undefined
                  }
                  transition={{
                    duration: MOTION_DURATIONS.fast,
                    ease: MOTION_EASINGS.out,
                  }}
                  className="space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="font-mono-num text-xs font-semibold"
                      style={{ color: 'var(--text-muted)' }}
                      data-testid="quiz-question-counter"
                    >
                      Question {state.currentIndex + 1} of {state.questions.length}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusChip variant="brand" data-testid="quiz-topic-chip">
                        {currentQuestion.topic}
                      </StatusChip>
                      <StatusChip variant="neutral">{currentQuestion.skillTag}</StatusChip>
                      {currentQuestion.angle && (
                        <StatusChip variant="spark">
                          {ANGLE_LABELS[currentQuestion.angle] ?? currentQuestion.angle}
                        </StatusChip>
                      )}
                    </div>
                  </div>

                  <h2
                    ref={questionHeadingRef}
                    tabIndex={-1}
                    data-testid="quiz-question-text"
                    className="text-base sm:text-lg font-semibold leading-snug tracking-tight outline-none break-words"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {currentQuestion.text}
                  </h2>

                  <div className="space-y-1.5 p-0.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <label htmlFor={`quiz-answer-${currentQuestion.id}`} className="font-semibold">
                        Your closed-book answer (2 to 6 sentences)
                      </label>
                      <span
                        className="font-mono-num text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {answerText.length}/{APP_CONFIG.aiQuiz.maxAnswerInputChars}
                      </span>
                    </div>

                    <textarea
                      ref={textareaRef}
                      id={`quiz-answer-${currentQuestion.id}`}
                      data-testid="quiz-answer-textarea"
                      rows={5}
                      disabled={isDontKnow}
                      maxLength={APP_CONFIG.aiQuiz.maxAnswerInputChars}
                      value={answerText}
                      onChange={(e) => handleAnswerChange(e.target.value)}
                      onPaste={handleBlockedClipboard}
                      onDrop={handleBlockedClipboard}
                      onCut={handleBlockedClipboard}
                      onKeyDown={handleTextareaKeyDown}
                      placeholder={
                        isDontKnow
                          ? 'Marked as "I don\'t know" — click again to type an answer.'
                          : 'Explain your reasoning in your own words. Press Ctrl+Enter (or Cmd+Enter) to move on.'
                      }
                      className="w-full min-w-0 rounded-[var(--radius-control)] border px-3 py-2.5 text-sm leading-relaxed disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs min-h-[20px]">
                      {pasteNotice ? (
                        <span
                          role="status"
                          data-testid="paste-blocked-notice"
                          className="font-medium"
                          style={{ color: 'var(--amber-text)' }}
                        >
                          Closed book: paste is off
                        </span>
                      ) : isDontKnow ? (
                        <span style={{ color: 'var(--text-secondary)' }}>
                          Marked &ldquo;I don&apos;t know&rdquo; (scored 0 and added to Open Questions).
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>
                          {blockPaste
                            ? 'Closed book: paste is off · Typing and dictation work normally.'
                            : 'Answers autosave as you type.'}
                        </span>
                      )}
                      <span
                        className="font-mono-num text-[11px] shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        Ctrl/Cmd+Enter
                      </span>
                    </div>
                  </div>
                </motion.div>
              </AnimatePresence>
            </section>
          )}
        </div>

        {/* Sticky Action Bar */}
        <div
          data-testid="quiz-sticky-action-bar"
          className="shrink-0 border-t py-3"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-elevated)',
          }}
        >
          {isGeneratingView || isGenerationErrorView || isGradingErrorView ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Day stays pending until graded or midnight.
              </span>
              <button
                type="button"
                data-testid="quiz-do-later"
                onClick={onDoLater}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-4 py-2 text-xs font-semibold"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                Do this later
              </button>
            </div>
          ) : isGradingView ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Submitting and grading…
              </span>
            </div>
          ) : (
            <div className="ul-step4-actions">
              <button
                type="button"
                data-testid="quiz-back-btn"
                disabled={state.currentIndex <= 0 && (!onBackToEdit || Boolean(state.submittedAt))}
                onClick={() => void handleGoPrev()}
                className="ul-step4-back inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                {state.currentIndex <= 0 && onBackToEdit && !state.submittedAt ? 'Edit topics' : 'Back'}
              </button>

              <button
                type="button"
                data-testid="quiz-dont-know-btn"
                aria-pressed={isDontKnow}
                onClick={() => void handleToggleDontKnow()}
                className="ul-step4-another inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border border-dashed px-3.5 py-2 text-xs font-semibold"
                style={{
                  backgroundColor: isDontKnow ? 'var(--amber-soft)' : 'var(--bg-surface)',
                  borderColor: isDontKnow ? 'var(--amber-solid)' : 'var(--border-strong)',
                  color: isDontKnow ? 'var(--amber-text)' : 'var(--text-primary)',
                }}
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                I don&apos;t know
              </button>

              <button
                type="button"
                data-testid={isLastQuestion ? 'quiz-submit-btn' : 'quiz-next-btn'}
                onClick={() => void handleAdvanceOrSubmit()}
                className="ul-step4-finish btn-ink btn-primary-sheen btn-tactile inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
              >
                {isLastQuestion ? (
                  <>
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    Submit answers
                  </>
                ) : (
                  <>
                    Next
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default QuizStagePanel;
