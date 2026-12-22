import { APP_CONFIG } from '../config/app-config';
import {
  fetchQuizHealth,
  generateQuizQuestions,
  gradeQuizAnswers,
  isQuizApiConfigured,
  type QuizClientDeps,
  type QuizQuestionsRequestTopic,
} from '../api/quiz-client';
import { db } from './database';
import { generateCareerDayAdvice } from './advice-actions';
import { syncProgression, type ProgressionSyncResult } from './progression-actions';
import { getLocalToday } from '../domain/dates';
import { isCareerLateEntry } from '../domain/day-status';
import {
  reconcileOpenQuestionsForDay,
  reconcileOpenQuestionsForQuizDay,
  scheduleReRatesForDay,
} from '../domain/learning';
import { allocateQuestions, computeTopicsFingerprint } from '../domain/quiz/allocate';
import {
  computeNextLocalMidnightIso,
  finalizeExpiredPendingDay,
} from '../domain/quiz/finalize-pending';
import { evaluateQuizDayV3 } from '../domain/quiz/scoring-v3';
import { filterDuplicateQuestionsClientSide } from '../domain/quiz/similarity';
import { isValidQuizTokenFormat } from '../domain/quiz/validators';
import { evaluateUnderstandingDay, normalizeTopicKey } from '../domain/scoring-v2';
import type {
  FocusTopic,
  Goal,
  GoalDay,
  LearningEntry,
  PipelineActionType,
  PipelineActions,
  PipelineLog,
  QuizQuestion,
  QuizQuestionGrade,
  QuizSession,
  QuizUsageSummary,
} from '../domain/types';

export const QUIZ_TOKEN_SECRET_KEY = 'quiz_api_token';

const EMPTY_V1_PIPELINE: PipelineActions = {
  applications: 0,
  cvUpdate: false,
  githubPublish: false,
  outreach: 0,
  interviewPrep: false,
  contentPost: false,
};

const EMPTY_V3_BREAKDOWN = {
  execution: 0,
  skillDepth: 0,
  pipeline: 0,
  specificity: 0,
  reasons: {
    execution: 'Understanding Log + AI Check (v3)',
    skillDepth: 'Understanding Log + AI Check (v3)',
    pipeline: 'Tracked via Weekly Job-Hunt Target',
    specificity: 'Understanding Log + AI Check (v3)',
  },
  missedPoints: [] as string[],
};

export function quizSessionIdForDate(date: string): string {
  return `quiz-${date}`;
}

// ============================================================================
// SECRETS & CONNECTION MANAGEMENT (EXCLUDED FROM BACKUPS)
// ============================================================================

export async function getQuizToken(): Promise<string | null> {
  const rec = await db.secrets.get(QUIZ_TOKEN_SECRET_KEY);
  const val = rec?.value?.trim();
  return val ? val : null;
}

export async function saveQuizToken(rawToken: string): Promise<string> {
  const token = rawToken.trim();
  if (!isValidQuizTokenFormat(token)) {
    throw new Error('Token format is invalid. Paste the full token from your terminal.');
  }
  await db.secrets.put({
    key: QUIZ_TOKEN_SECRET_KEY,
    value: token,
    updatedAt: new Date().toISOString(),
  });
  return token;
}

export async function clearQuizToken(): Promise<void> {
  await db.secrets.delete(QUIZ_TOKEN_SECRET_KEY);
  await db.settings.update('default', {
    aiQuizLastModel: null,
    aiQuizLastUsage: null,
  });
}

export async function testQuizConnection(
  tokenOverride?: string,
  deps?: QuizClientDeps
): Promise<{
  ok: boolean;
  model?: string;
  usage?: QuizUsageSummary;
  error?: string;
  offline?: boolean;
}> {
  const token = tokenOverride !== undefined ? tokenOverride.trim() : await getQuizToken();
  if (!token) {
    return { ok: false, error: 'AI quiz is not connected.' };
  }
  const res = await fetchQuizHealth(token, deps);
  if (!res.ok) {
    return { ok: false, error: res.message, offline: res.offline };
  }
  const existingSettings = await db.settings.get('default');
  if (existingSettings) {
    await db.settings.update('default', {
      aiQuizLastModel: res.data.model,
      aiQuizLastUsage: res.data.usage,
    });
  }
  return {
    ok: true,
    model: res.data.model,
    usage: res.data.usage,
  };
}

/**
 * Reads `#connect=<token>` once on startup, validates format, stores in `db.secrets`,
 * removes the URL fragment immediately with `history.replaceState`, and verifies via `/v1/health`.
 */
export async function consumeConnectHashOnStartup(
  deps?: QuizClientDeps
): Promise<{
  handled: boolean;
  connected: boolean;
  toastMessage?: string;
  error?: string;
}> {
  if (typeof window === 'undefined') {
    return { handled: false, connected: false };
  }
  const hash = window.location.hash;
  if (!hash || !hash.includes('connect=')) {
    return { handled: false, connected: false };
  }

  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(fragment);
  const rawToken = params.get('connect') ?? '';

  // Remove the fragment immediately before any async call so it never stays in browser history
  try {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`
    );
  } catch {
    // Ignore history restrictions in exotic frames
  }

  const trimmed = rawToken.trim();
  if (!isValidQuizTokenFormat(trimmed)) {
    return {
      handled: true,
      connected: false,
      error: 'Connect link token was invalid. Try rotating or pasting the token in Settings.',
    };
  }

  await saveQuizToken(trimmed);
  const health = await testQuizConnection(trimmed, deps);
  if (health.ok) {
    return {
      handled: true,
      connected: true,
      toastMessage: 'AI quiz connected',
    };
  }

  // Keep token saved if temporarily offline; reject only on explicit 401
  if (health.error && /rejected|401/i.test(health.error)) {
    await clearQuizToken();
    return {
      handled: true,
      connected: false,
      error: health.error,
    };
  }

  return {
    handled: true,
    connected: true,
    toastMessage: 'AI quiz connected',
  };
}

// ============================================================================
// PENDING DAY CREATION, QUESTION GENERATION & AUTOSAVE
// ============================================================================

export async function startPendingQuizDay(params: {
  date: string;
  goal: Goal;
  entries: LearningEntry[];
  tomorrowTask: string;
  focusTopics?: FocusTopic[];
  jobHuntCounts?: Partial<Record<PipelineActionType, number>>;
  now?: Date;
}): Promise<{
  goalDay: GoalDay;
  session: QuizSession;
}> {
  const now = params.now ?? new Date();
  const today = getLocalToday(now);
  if (params.date !== today) {
    throw new Error('Past days are locked. You can only log or edit career entries for today.');
  }

  const cleanedEntries: LearningEntry[] = params.entries
    .filter((e) => e.minutes > 0 && e.topic.trim().length > 0)
    .slice(0, APP_CONFIG.understandingLog.maxEntriesPerDay)
    .map((e) => ({
      ...e,
      topic: e.topic.trim(),
      topicKey: normalizeTopicKey(e.topic),
      minutes: Math.min(
        APP_CONFIG.understandingLog.maxEntryMinutes,
        Math.max(APP_CONFIG.understandingLog.minEntryMinutes, Math.round(e.minutes))
      ),
      explanation: e.explanation?.trim() || undefined,
      proofLink: e.proofLink?.trim() || undefined,
      proofNote: e.proofNote?.trim() || undefined,
      unclearText: e.unclearText?.trim() || undefined,
    }));

  if (cleanedEntries.length === 0) {
    throw new Error('Add at least one learning topic before continuing to the AI check.');
  }

  const deadlineAt = computeNextLocalMidnightIso(now);
  const nowIso = now.toISOString();

  let savedDay!: GoalDay;
  let savedSession!: QuizSession;

  await db.transaction(
    'rw',
    [
      db.goalDays,
      db.quizSessions,
      db.careerDrafts,
      db.settings,
      db.openQuestions,
      db.pipelineLogs,
    ],
    async () => {
      const existingDay = await db.goalDays.get(params.date);
      const existingSession = await db.quizSessions.get(quizSessionIdForDate(params.date));
      if (existingDay && (existingDay.result !== 'pendingQuiz' || existingSession?.submittedAt)) {
        throw new Error('This career day is closed and locked. Closed days cannot be modified.');
      }

      const [settings, openQuestions] = await Promise.all([
        db.settings.get('default'),
        db.openQuestions.where('goalId').equals(params.goal.id).toArray(),
      ]);

      const openKeys = new Set(
        openQuestions.filter((q) => q.status === 'open').map((q) => q.topicKey)
      );
      const cleanedFocusTopics: FocusTopic[] = (params.focusTopics ?? [])
        .filter((f) => f.topic.trim().length > 0)
        .slice(0, APP_CONFIG.understandingLog.maxFocusTopicsPerDay)
        .map((f) => ({
          ...f,
          topic: f.topic.trim(),
          topicKey: normalizeTopicKey(f.topic),
        }));
      const focusKeys = new Set(cleanedFocusTopics.map((f) => f.topicKey));

      const allocation = allocateQuestions(cleanedEntries, {
        openQuestionTopicKeys: openKeys,
        focusTopicKeys: focusKeys,
      });

      const unquizzedSet = new Set(allocation.unquizzedTopicKeys);
      const entriesForSelfEval = cleanedEntries.map((entry) =>
        unquizzedSet.has(entry.topicKey) && entry.rating > APP_CONFIG.aiQuiz.unquizzedTopicRatingCap
          ? { ...entry, rating: APP_CONFIG.aiQuiz.unquizzedTopicRatingCap }
          : entry
      );

      const guardMode = settings?.guardMode ?? APP_CONFIG.understandingLog.defaultGuardMode;
      const v2Eval = evaluateUnderstandingDay({
        entries: entriesForSelfEval,
        dailyTargetHours: params.goal.dailyTargetHours,
        guardMode,
      });

      // Preserve user-picked rating while carrying capped effectiveRating
      const origById = new Map(cleanedEntries.map((e) => [e.id, e]));
      const evaluatedEntries = v2Eval.entries.map((ev) => {
        const orig = origById.get(ev.id);
        if (orig && unquizzedSet.has(ev.topicKey) && orig.rating > APP_CONFIG.aiQuiz.unquizzedTopicRatingCap) {
          return {
            ...ev,
            rating: orig.rating,
            downgradeReason:
              ev.downgradeReason ??
              `Not quizzed today: capped at rating ${APP_CONFIG.aiQuiz.unquizzedTopicRatingCap} in self grade.`,
          };
        }
        return ev;
      });

      const prevFingerprint =
        existingDay && existingDay.result === 'pendingQuiz' && existingDay.entries
          ? computeTopicsFingerprint(existingDay.entries)
          : null;
      const nextFingerprint = computeTopicsFingerprint(cleanedEntries);
      const topicsUnchanged =
        prevFingerprint !== null &&
        prevFingerprint === nextFingerprint &&
        Boolean(existingSession) &&
        !existingSession?.submittedAt &&
        (existingSession?.questions.length ?? 0) > 0;

      const effectiveDeadlineAt =
        existingDay?.result === 'pendingQuiz' && existingDay.pendingDeadlineAt
          ? existingDay.pendingDeadlineAt
          : deadlineAt;

      savedDay = {
        date: params.date,
        goalId: params.goal.id,
        activities: [],
        pipelineActions: { ...EMPTY_V1_PIPELINE },
        committedTaskText: null,
        committedTaskDone: null,
        proofLinks: [],
        proofNote: '',
        artifactTypes: [],
        tomorrowTask: params.tomorrowTask.trim(),
        score: 0,
        breakdown: { ...EMPTY_V3_BREAKDOWN, missedPoints: [] },
        result: 'pendingQuiz',
        lateEntry: isCareerLateEntry(params.date, now, settings?.careerCutoffTime),
        advice: null,
        scoringVersion: 3,
        entries: evaluatedEntries,
        learningGrade: v2Eval.learningGrade,
        selfGrade: v2Eval.learningGrade,
        quizPercent: null,
        finalScore: undefined,
        qualityMinutes: v2Eval.qualityMinutes,
        gate: v2Eval.gate,
        focusTopics: cleanedFocusTopics,
        sealed: true,
        aiNote: null,
        weights: {
          self: APP_CONFIG.aiQuiz.weights.self,
          quiz: APP_CONFIG.aiQuiz.weights.quiz,
        },
        model: topicsUnchanged ? existingSession!.model : null,
        promptVersion: topicsUnchanged
          ? existingSession!.promptVersion
          : APP_CONFIG.aiQuiz.promptVersion,
        pendingDeadlineAt: effectiveDeadlineAt,
        unquizzedTopicKeys: allocation.unquizzedTopicKeys,
      };

      if (topicsUnchanged && existingSession) {
        // User returned to wrap-up without editing topics/notes -> resume existing questions & autosaved answers
        savedSession = {
          ...existingSession,
          updatedAt: nowIso,
        };
      } else {
        // Fresh quiz OR user edited/added/removed topics -> clear old questions so fresh tailored ones generate
        savedSession = {
          id: quizSessionIdForDate(params.date),
          date: params.date,
          goalId: params.goal.id,
          status: 'idle',
          questions: [],
          answers: {},
          grades: [],
          topicSummaries: {},
          overallNote: null,
          disputes: [],
          generationAttempts: existingSession?.generationAttempts ?? 0,
          lastError: null,
          model: null,
          promptVersion: APP_CONFIG.aiQuiz.promptVersion,
          usage: existingSession?.usage ?? null,
          startedAt: existingSession?.startedAt ?? nowIso,
          updatedAt: nowIso,
          submittedAt: null,
          gradedAt: null,
          deadlineAt: existingSession?.deadlineAt ?? effectiveDeadlineAt,
        };
      }

      await db.goalDays.put(savedDay);
      await db.quizSessions.put(savedSession);
      await db.careerDrafts.delete(params.date);

      if (params.jobHuntCounts) {
        const logsToAdd: PipelineLog[] = [];
        for (const [type, count] of Object.entries(params.jobHuntCounts)) {
          if (typeof count === 'number' && count > 0) {
            logsToAdd.push({
              id: crypto.randomUUID(),
              date: params.date,
              type: type as PipelineActionType,
              count: Math.floor(count),
            });
          }
        }
        if (logsToAdd.length > 0) {
          await db.pipelineLogs.bulkPut(logsToAdd);
        }
      }

      const lastEntry = cleanedEntries[cleanedEntries.length - 1];
      if (settings) {
        await db.settings.update('default', {
          lastCareerSkillTag: lastEntry?.skillTag ?? settings.lastCareerSkillTag,
          starterChecklist: {
            ...settings.starterChecklist,
            firstCareerDay: true,
            usedTomorrowTask:
              settings.starterChecklist.usedTomorrowTask ||
              params.tomorrowTask.trim().length > 0,
          },
        });
      }
    }
  );

  return { goalDay: savedDay, session: savedSession };
}

export async function buildTopicHistoryForQuiz(
  goalId: string,
  topicKeys: readonly string[],
  excludeDate?: string
): Promise<
  Map<
    string,
    {
      history: Array<{ stem: string; angle: string; score: number }>;
      recentAngles: string[];
      previousTopicPercent: number | null;
      priorStems: string[];
    }
  >
> {
  const [sessions, goalDays] = await Promise.all([
    db.quizSessions.where('goalId').equals(goalId).toArray(),
    db.goalDays.where('goalId').equals(goalId).toArray(),
  ]);

  const sortedSessions = sessions
    .filter((s) => s.date !== excludeDate && !s.demo && s.questions.length > 0)
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  const sortedDays = goalDays
    .filter((d) => d.date !== excludeDate && !d.demo && d.scoringVersion === 3 && d.aiStatus === 'graded')
    .sort((a, b) => (a.date < b.date ? 1 : -1));

  const result = new Map<
    string,
    {
      history: Array<{ stem: string; angle: string; score: number }>;
      recentAngles: string[];
      previousTopicPercent: number | null;
      priorStems: string[];
    }
  >();

  const maxHistory = APP_CONFIG.aiQuiz.maxHistoryStemsPerTopic;
  const maxStemChars = APP_CONFIG.aiQuiz.historyStemMaxChars;

  for (const key of topicKeys) {
    const history: Array<{ stem: string; angle: string; score: number }> = [];
    const recentAngles: string[] = [];
    const priorStems: string[] = [];

    for (const s of sortedSessions) {
      const gradeMap = new Map(s.grades.map((g) => [g.questionId, g.score]));
      for (const q of s.questions) {
        if (normalizeTopicKey(q.topicKey || q.topic) !== key) continue;
        if (history.length >= maxHistory) break;
        const stem = q.text.slice(0, maxStemChars);
        priorStems.push(q.text);
        history.push({
          stem,
          angle: q.angle,
          score: gradeMap.get(q.id) ?? 0,
        });
        if (q.angle && !recentAngles.includes(q.angle) && recentAngles.length < 4) {
          recentAngles.push(q.angle);
        }
      }
      if (history.length >= maxHistory) break;
    }

    let previousTopicPercent: number | null = null;
    for (const day of sortedDays) {
      const match = day.perTopic?.find((t) => normalizeTopicKey(t.topicKey || t.topic) === key);
      if (match && match.topicPercent !== null) {
        previousTopicPercent = match.topicPercent;
        break;
      }
    }

    result.set(key, { history, recentAngles, previousTopicPercent, priorStems });
  }

  return result;
}

export async function requestQuizQuestionsForSession(
  sessionId: string,
  deps?: QuizClientDeps
): Promise<{
  ok: boolean;
  session: QuizSession;
  error?: string;
  retryable?: boolean;
  offline?: boolean;
  notConnected?: boolean;
}> {
  const session = await db.quizSessions.get(sessionId);
  if (!session) {
    throw new Error('Quiz session not found.');
  }
  const day = await db.goalDays.get(session.date);
  if (!day || !day.entries || day.entries.length === 0) {
    throw new Error('Career day entries not found for this quiz session.');
  }

  // Never regenerate once questions exist
  if (session.questions.length > 0) {
    return { ok: true, session };
  }

  if (session.generationAttempts >= APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay) {
    const exhausted: QuizSession = {
      ...session,
      status: 'unavailable',
      lastError: 'Daily question generation retry limit reached.',
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(exhausted);
    return {
      ok: false,
      session: exhausted,
      error: exhausted.lastError ?? undefined,
      retryable: false,
    };
  }

  const token = await getQuizToken();
  if (!token || !isQuizApiConfigured(deps?.baseUrl)) {
    const disconnected: QuizSession = {
      ...session,
      status: 'unavailable',
      lastError: 'AI quiz is not connected. Connect in Settings before midnight to complete today.',
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(disconnected);
    return {
      ok: false,
      session: disconnected,
      error: disconnected.lastError ?? undefined,
      retryable: true,
      notConnected: true,
    };
  }

  const isOnline = deps?.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  if (!isOnline()) {
    const offlineSession: QuizSession = {
      ...session,
      status: 'unavailable',
      lastError: 'You are offline. The AI check will retry when your connection returns.',
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(offlineSession);
    return {
      ok: false,
      session: offlineSession,
      error: offlineSession.lastError ?? undefined,
      retryable: true,
      offline: true,
    };
  }

  const openQuestions = await db.openQuestions.where('goalId').equals(session.goalId).toArray();
  const openKeys = new Set(openQuestions.filter((q) => q.status === 'open').map((q) => q.topicKey));
  const focusKeys = new Set((day.focusTopics ?? []).map((f) => f.topicKey));

  const allocation = allocateQuestions(day.entries, {
    openQuestionTopicKeys: openKeys,
    focusTopicKeys: focusKeys,
  });

  const historyMap = await buildTopicHistoryForQuiz(
    session.goalId,
    allocation.quizzed.map((t) => t.topicKey),
    session.date
  );

  const generatingSession: QuizSession = {
    ...session,
    status: 'generating',
    generationAttempts: session.generationAttempts + 1,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  await db.quizSessions.put(generatingSession);

  const requestTopics: QuizQuestionsRequestTopic[] = allocation.quizzed.map((t) => {
    const hist = historyMap.get(t.topicKey);
    return {
      topicKey: t.topicKey,
      topic: t.topic,
      skillTag: t.skillTag,
      minutes: t.minutes,
      selfRating: t.selfRating,
      explanation: t.explanation || undefined,
      unclear: t.unclear,
      count: t.count,
      previousTopicPercent: hist?.previousTopicPercent ?? null,
      history: hist?.history ?? [],
      recentAngles: hist?.recentAngles ?? [],
    };
  });

  const dayTopics = day.entries.map((e) => ({
    topic: e.topic,
    skillTag: e.skillTag,
  }));

  const apiRes = await generateQuizQuestions(
    token,
    {
      date: session.date,
      topics: requestTopics,
      dayTopics,
    },
    deps
  );

  if (!apiRes.ok) {
    const canRetry =
      apiRes.retryable &&
      generatingSession.generationAttempts < APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay;
    const failedSession: QuizSession = {
      ...generatingSession,
      status: canRetry ? 'failed' : 'unavailable',
      lastError: apiRes.message,
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(failedSession);
    return {
      ok: false,
      session: failedSession,
      error: apiRes.message,
      retryable: canRetry,
      offline: apiRes.offline,
    };
  }

  // Client-side duplicate check against prior stems (never dropping below minimum count)
  const allReturnedQuestions: QuizQuestion[] = apiRes.data.topics.flatMap((tb) => tb.questions);
  const priorStemsByTopic = new Map<string, readonly string[]>();
  const minCountByTopic = new Map<string, number>();
  for (const topicBucket of apiRes.data.topics) {
    const hist = historyMap.get(topicBucket.topicKey);
    priorStemsByTopic.set(topicBucket.topicKey, hist?.priorStems ?? []);
    minCountByTopic.set(
      topicBucket.topicKey,
      Math.min(topicBucket.questions.length, APP_CONFIG.aiQuiz.minQuestionsPerQuizzedTopic)
    );
  }
  const deduped = filterDuplicateQuestionsClientSide({
    questions: allReturnedQuestions,
    priorStemsByTopic,
    minCountByTopic,
  });
  const dedupedQuestions = deduped.kept;

  const readySession: QuizSession = {
    ...generatingSession,
    status: 'ready',
    questions: dedupedQuestions,
    model: apiRes.data.model,
    promptVersion: apiRes.data.promptVersion,
    usage: apiRes.data.usage,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };

  await db.transaction('rw', [db.quizSessions, db.settings], async () => {
    await db.quizSessions.put(readySession);
    const settings = await db.settings.get('default');
    if (settings) {
      await db.settings.update('default', {
        aiQuizLastModel: apiRes.data.model,
        aiQuizLastUsage: apiRes.data.usage,
      });
    }
  });

  return { ok: true, session: readySession };
}

export async function saveQuizAnswerAutosave(
  sessionId: string,
  questionId: string,
  answer: string,
  dontKnow: boolean
): Promise<void> {
  await db.transaction('rw', db.quizSessions, async () => {
    const session = await db.quizSessions.get(sessionId);
    if (!session || session.submittedAt) return;
    const nowIso = new Date().toISOString();
    const clamped = dontKnow ? '' : answer.slice(0, APP_CONFIG.aiQuiz.maxAnswerInputChars);
    await db.quizSessions.put({
      ...session,
      status: 'answering',
      answers: {
        ...session.answers,
        [questionId]: {
          questionId,
          answer: clamped,
          dontKnow,
          updatedAt: nowIso,
        },
      },
      updatedAt: nowIso,
    });
  });
}

// ============================================================================
// SUBMISSION, GRADING, DISPUTES & MIDNIGHT FINALIZATION
// ============================================================================

async function persistGradedDayAndSideEffects(params: {
  day: GoalDay;
  session: QuizSession;
  goal: Goal;
  now: Date;
}): Promise<{
  goalDay: GoalDay;
  session: QuizSession;
  justCompletedGoal: boolean;
  progression: ProgressionSyncResult;
}> {
  const today = getLocalToday(params.now);
  let finalizedDay!: GoalDay;
  let justCompletedGoal = false;

  await db.transaction(
    'rw',
    [db.goalDays, db.quizSessions, db.goals, db.settings, db.openQuestions, db.reRates],
    async () => {
      const settings = await db.settings.get('default');
      const guardMode = settings?.guardMode ?? APP_CONFIG.understandingLog.defaultGuardMode;

      const evaluated = evaluateQuizDayV3({
        entries: params.day.entries ?? [],
        dailyTargetHours: params.goal.dailyTargetHours,
        guardMode,
        unquizzedTopicKeys: params.day.unquizzedTopicKeys,
        questions: params.session.questions,
        grades: params.session.grades,
        disputes: params.session.disputes,
        aiStatus: 'graded',
        topicSummaries: params.session.topicSummaries,
        overallNote: params.session.overallNote,
        model: params.session.model,
        promptVersion: params.session.promptVersion,
      });

      finalizedDay = {
        ...params.day,
        scoringVersion: 3,
        score: evaluated.finalScore,
        finalScore: evaluated.finalScore,
        learningGrade: evaluated.selfGrade,
        selfGrade: evaluated.selfGrade,
        quizPercent: evaluated.quizPercent,
        perTopic: evaluated.perTopic,
        qualityMinutes: evaluated.qualityMinutes,
        entries: evaluated.entries,
        gate: evaluated.gate,
        result: evaluated.result,
        aiStatus: evaluated.aiStatus,
        aiNote: evaluated.aiNote,
        weights: evaluated.weights,
        model: evaluated.model,
        promptVersion: evaluated.promptVersion,
        unquizzedTopicKeys: evaluated.unquizzedTopicKeys,
        sealed: true,
      };

      await db.goalDays.put(finalizedDay);
      await db.quizSessions.put(params.session);

      if (settings && (params.session.model || params.session.usage)) {
        await db.settings.update('default', {
          aiQuizLastModel: params.session.model ?? settings.aiQuizLastModel ?? null,
          aiQuizLastUsage: params.session.usage ?? settings.aiQuizLastUsage ?? null,
        });
      }

      // Reconcile Open Questions from quiz results (0/1 or "I don't know" creates/updates; banked resolves)
      const existingQuestions = await db.openQuestions
        .where('goalId')
        .equals(params.goal.id)
        .toArray();
      const qRes = reconcileOpenQuestionsForQuizDay({
        goalId: params.goal.id,
        date: params.day.date,
        entries: evaluated.entries,
        questions: params.session.questions,
        grades: params.session.grades,
        disputes: params.session.disputes,
        perTopic: evaluated.perTopic,
        existingQuestions,
      });
      if (qRes.toUpsert.length > 0) {
        await db.openQuestions.bulkPut(qRes.toUpsert);
      }

      // Schedule 3-day & 10-day Re-rates ONLY for topics Banked through the quiz (>= 70%)
      const bankedTopicKeys = new Set(
        evaluated.perTopic.filter((t) => t.banked).map((t) => t.topicKey)
      );
      const existingReRates = await db.reRates
        .where('goalId')
        .equals(params.goal.id)
        .toArray();
      const rrRes = scheduleReRatesForDay({
        goalId: params.goal.id,
        date: params.day.date,
        entries: evaluated.entries,
        existingReRates,
        bankedTopicKeys,
      });
      if (rrRes.toUpsert.length > 0) {
        await db.reRates.bulkPut(rrRes.toUpsert);
      }

      // Check goal completion
      const freshGoal = await db.goals.get(params.goal.id);
      if (freshGoal && freshGoal.status === 'active') {
        const allGoalDays = await db.goalDays
          .where('goalId')
          .equals(params.goal.id)
          .toArray();
        const greens = allGoalDays.filter((d) => d.result === 'green').length;
        if (greens >= freshGoal.greensNeeded) {
          justCompletedGoal = true;
          await db.goals.update(params.goal.id, {
            status: 'completed',
            completedAt: today,
          });
        }
      }
    }
  );

  const advice = await generateCareerDayAdvice(finalizedDay, params.goal);
  finalizedDay = { ...finalizedDay, advice };
  const progression = await syncProgression({ today, justCompletedGoal });

  return {
    goalDay: finalizedDay,
    session: params.session,
    justCompletedGoal,
    progression,
  };
}

export async function submitAndGradeQuizSession(params: {
  sessionId: string;
  goal: Goal;
  answersOverride?: Record<string, { answer: string; dontKnow: boolean }>;
  deps?: QuizClientDeps;
  now?: Date;
}): Promise<
  | {
      ok: true;
      goalDay: GoalDay;
      session: QuizSession;
      justCompletedGoal: boolean;
      progression: ProgressionSyncResult;
    }
  | {
      ok: false;
      session: QuizSession;
      error: string;
      retryable: boolean;
      offline: boolean;
    }
> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const session = await db.quizSessions.get(params.sessionId);
  if (!session) {
    throw new Error('Quiz session not found.');
  }
  const day = await db.goalDays.get(session.date);
  if (!day) {
    throw new Error('Career day not found for this quiz session.');
  }

  // Merge any unsaved in-memory answers right before sealing submission
  const mergedAnswers = { ...session.answers };
  if (params.answersOverride) {
    for (const [qid, entry] of Object.entries(params.answersOverride)) {
      mergedAnswers[qid] = {
        questionId: qid,
        answer: entry.dontKnow ? '' : entry.answer.slice(0, APP_CONFIG.aiQuiz.maxAnswerInputChars),
        dontKnow: entry.dontKnow,
        updatedAt: nowIso,
      };
    }
  }

  const submittedSession: QuizSession = {
    ...session,
    status: 'grading',
    answers: mergedAnswers,
    submittedAt: session.submittedAt ?? nowIso,
    lastError: null,
    updatedAt: nowIso,
  };
  await db.quizSessions.put(submittedSession);

  // If every answer is empty or marked "I don't know", score 0 locally and skip the grading API call!
  const allUnansweredOrDontKnow = submittedSession.questions.every((q) => {
    const ans = mergedAnswers[q.id];
    return !ans || ans.dontKnow || ans.answer.trim().length === 0;
  });

  if (allUnansweredOrDontKnow) {
    const localGrades: QuizQuestionGrade[] = submittedSession.questions.map((q) => {
      const ans = mergedAnswers[q.id];
      return {
        questionId: q.id,
        topicKey: q.topicKey,
        score: 0,
        keyPointsHit: [],
        keyPointsMissed: q.rubric.map((r) => r.point),
        misconception: null,
        feedback: ans?.dontKnow
          ? 'Marked as "I don\'t know". Review the model answer and key points.'
          : 'No answer entered. Review the model answer and retry tomorrow.',
        improveHint: q.rubric[0]?.point
          ? `Start by reviewing: ${q.rubric[0].point}.`
          : `Revisit ${q.topic} from first principles.`,
        disputeLikely: false,
        scoredLocally: true,
      };
    });

    const topicSummaries: Record<string, string> = {};
    for (const q of submittedSession.questions) {
      if (!topicSummaries[q.topicKey]) {
        topicSummaries[q.topicKey] = `All questions on ${q.topic} were skipped or blank (0%).`;
      }
    }

    const doneSession: QuizSession = {
      ...submittedSession,
      status: 'done',
      grades: localGrades,
      topicSummaries,
      overallNote: `0 of ${submittedSession.questions.length} questions answered (0% AI check). Review the model answers and start tomorrow by testing one topic from memory.`,
      gradedAt: nowIso,
      updatedAt: nowIso,
    };

    const persisted = await persistGradedDayAndSideEffects({
      day,
      session: doneSession,
      goal: params.goal,
      now,
    });
    return { ok: true, ...persisted };
  }

  const token = await getQuizToken();
  if (!token) {
    const errSession: QuizSession = {
      ...submittedSession,
      status: 'failed',
      lastError: 'AI quiz is not connected. Reconnect in Settings to grade your answers.',
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(errSession);
    return {
      ok: false,
      session: errSession,
      error: errSession.lastError!,
      retryable: true,
      offline: false,
    };
  }

  const gradeRes = await gradeQuizAnswers(
    token,
    {
      date: session.date,
      items: submittedSession.questions.map((q) => {
        const ans = mergedAnswers[q.id];
        return {
          topicKey: q.topicKey,
          topic: q.topic,
          skillTag: q.skillTag,
          questionId: q.id,
          text: q.text,
          modelAnswer: q.modelAnswer,
          rubric: q.rubric,
          answer: ans?.dontKnow ? '' : (ans?.answer ?? ''),
          dontKnow: Boolean(ans?.dontKnow),
        };
      }),
    },
    params.deps
  );

  if (!gradeRes.ok) {
    const errSession: QuizSession = {
      ...submittedSession,
      status: 'failed',
      lastError: gradeRes.message,
      updatedAt: new Date().toISOString(),
    };
    await db.quizSessions.put(errSession);
    return {
      ok: false,
      session: errSession,
      error: gradeRes.message,
      retryable: gradeRes.retryable,
      offline: gradeRes.offline,
    };
  }

  const doneSession: QuizSession = {
    ...submittedSession,
    status: 'done',
    grades: gradeRes.data.grades,
    topicSummaries: gradeRes.data.topicSummaries,
    overallNote: gradeRes.data.overallNote,
    model: gradeRes.data.model,
    promptVersion: gradeRes.data.promptVersion,
    usage: gradeRes.data.usage,
    gradedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastError: null,
  };

  const persisted = await persistGradedDayAndSideEffects({
    day,
    session: doneSession,
    goal: params.goal,
    now,
  });

  return { ok: true, ...persisted };
}

export async function disputeQuizQuestion(params: {
  date: string;
  sessionId: string;
  questionId: string;
  goal: Goal;
  reason?: string;
  now?: Date;
}): Promise<{
  goalDay: GoalDay;
  session: QuizSession;
  justCompletedGoal: boolean;
  progression: ProgressionSyncResult;
}> {
  const now = params.now ?? new Date();
  const [day, session] = await Promise.all([
    db.goalDays.get(params.date),
    db.quizSessions.get(params.sessionId),
  ]);
  if (!day || !session) {
    throw new Error('Quiz record not found.');
  }
  if (session.disputes.length >= APP_CONFIG.aiQuiz.maxDisputesPerDay) {
    throw new Error(`You can dispute at most ${APP_CONFIG.aiQuiz.maxDisputesPerDay} questions per day.`);
  }
  if (session.disputes.some((d) => d.questionId === params.questionId)) {
    throw new Error('This question has already been disputed.');
  }

  const updatedSession: QuizSession = {
    ...session,
    disputes: [
      ...session.disputes,
      {
        questionId: params.questionId,
        reason: params.reason?.trim() || undefined,
        disputedAt: now.toISOString(),
      },
    ],
    updatedAt: now.toISOString(),
  };

  return persistGradedDayAndSideEffects({
    day,
    session: updatedSession,
    goal: params.goal,
    now,
  });
}

/**
 * Idempotent sweep called on app open and local midnight rollover.
 * Converts any expired non-demo `pendingQuiz` day into a finalized v3 day capped at 74
 * with `aiStatus: 'unavailable' | 'incomplete'` and visible fallback note.
 */
export async function finalizeAllExpiredPendingDays(
  now: Date = new Date(),
  timeZone?: string
): Promise<GoalDay[]> {
  const allDays = await db.goalDays.toArray();
  const pendingDays = allDays.filter((d) => d.result === 'pendingQuiz' && !d.demo);
  if (pendingDays.length === 0) return [];

  const [goals, settings] = await Promise.all([
    db.goals.toArray(),
    db.settings.get('default'),
  ]);
  const goalById = new Map(goals.map((g) => [g.id, g]));
  const guardMode = settings?.guardMode ?? APP_CONFIG.understandingLog.defaultGuardMode;
  const finalized: GoalDay[] = [];

  for (const day of pendingDays) {
    const session = await db.quizSessions.get(quizSessionIdForDate(day.date));
    const goal = goalById.get(day.goalId);
    const dailyTargetHours = goal?.dailyTargetHours ?? APP_CONFIG.defaults.dailyTargetHours;

    const res = finalizeExpiredPendingDay({
      day,
      session,
      dailyTargetHours,
      guardMode,
      now,
      timeZone,
    });
    if (!res) continue;

    await db.transaction(
      'rw',
      [db.goalDays, db.quizSessions, db.openQuestions],
      async () => {
        await db.goalDays.put(res.goalDay);
        if (res.session) {
          await db.quizSessions.put(res.session);
        }
        // Reconcile weak v2 entries into Open Questions so they aren't lost on fallback
        if (res.goalDay.entries && res.goalDay.entries.length > 0) {
          const existingQuestions = await db.openQuestions
            .where('goalId')
            .equals(day.goalId)
            .toArray();
          const qRes = reconcileOpenQuestionsForDay({
            goalId: day.goalId,
            date: day.date,
            entries: res.goalDay.entries,
            existingQuestions,
          });
          if (qRes.toUpsert.length > 0) {
            await db.openQuestions.bulkPut(qRes.toUpsert);
          }
        }
      }
    );

    if (goal) {
      const advice = await generateCareerDayAdvice(res.goalDay, goal);
      finalized.push({ ...res.goalDay, advice });
    } else {
      finalized.push(res.goalDay);
    }
  }

  if (finalized.length > 0) {
    await syncProgression({ today: getLocalToday(now) });
  }

  return finalized;
}
