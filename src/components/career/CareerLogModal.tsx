import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  ChevronDown,
  Edit3,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { Skeleton } from '../ui/Skeleton';
import { StatusChip } from '../ui/StatusChip';
import { QuizStagePanel } from './QuizStagePanel';
import { SkillIconBadge } from './SkillIconBadge';
import { isQuizApiConfigured } from '../../api/quiz-client';
import { APP_CONFIG } from '../../config/app-config';
import { db } from '../../db/database';
import {
  addGoalSkillTag,
  clearCareerDraft,
  logZeroDayRed,
  rememberCareerDefaults,
  saveCareerDraft,
} from '../../db/career-actions';
import {
  QUIZ_TOKEN_SECRET_KEY,
  quizSessionIdForDate,
  startPendingQuizDay,
} from '../../db/quiz-actions';
import type { ProgressionSyncResult } from '../../db/progression-actions';
import { useOnlineStatus } from '../../utils/offline';
import {
  canEditCareerDate,
  getYesterdayCommittedTask,
  isCareerLateEntry,
} from '../../domain/career';
import {
  addDays,
  formatDateWithYear,
} from '../../domain/dates';
import { PIPELINE_ACTION_META } from '../../domain/learning';
import {
  computeSkillMastery,
  countWords,
  evaluateEntryRating,
  normalizeTopicKey,
  parseDurationMinutes,
} from '../../domain/scoring-v2';
import type {
  CareerDraft,
  FocusTopic,
  Goal,
  GoalDay,
  LearningEntry,
  PipelineActionType,
  QuizSession,
  UnderstandingRating,
} from '../../domain/types';
import { useClock } from '../../hooks/useToday';
import { useMotionLevel } from '../../motion/MotionProvider';
import { MOTION_DURATIONS, MOTION_EASINGS, MOTION_SPRINGS } from '../../motion/tokens';

const UnderstandingDial = lazy(() => import('./UnderstandingDial'));

interface CareerLogModalProps {
  open: boolean;
  date: string;
  goal: Goal;
  onClose: () => void;
  onSaved: (result: {
    goalDay: GoalDay;
    justCompletedGoal: boolean;
    progression?: ProgressionSyncResult;
  }) => void;
}

type ModalStep = 'skill' | 'topic' | 'rating' | 'time' | 'wrapup' | 'quiz';

interface ActiveEntryDraft {
  id: string;
  skillTag: string;
  topic: string;
  rating: UnderstandingRating | null;
  minutes: number;
  customTimeText: string;
  explanation: string;
  proofInput: string;
  unclearText: string;
  focusTopicId?: string;
  openQuestionId?: string;
}

const STEP_LIST: Array<{ id: Exclude<ModalStep, 'wrapup' | 'quiz'>; label: string; shortLabel: string }> = [
  { id: 'skill', label: 'Skill', shortLabel: '1. Skill' },
  { id: 'topic', label: 'Topic', shortLabel: '2. Topic' },
  { id: 'rating', label: 'Understanding', shortLabel: '3. Rating' },
  { id: 'time', label: 'Time', shortLabel: '4. Time' },
];

const QUICK_MINUTES = [15, 30, 45, 60, 90, 120] as const;

const EMPTY_JOB_HUNT: Record<PipelineActionType, number> = {
  applications: 0,
  outreach: 0,
  githubPublish: 0,
  cvUpdate: 0,
  interviewPrep: 0,
  contentPost: 0,
};

function createEmptyEntry(skillTag: string): ActiveEntryDraft {
  return {
    id: crypto.randomUUID(),
    skillTag,
    topic: '',
    rating: null,
    minutes: 45,
    customTimeText: '45',
    explanation: '',
    proofInput: '',
    unclearText: '',
  };
}

function entryToDraft(entry: LearningEntry): ActiveEntryDraft {
  return {
    id: entry.id,
    skillTag: entry.skillTag,
    topic: entry.topic,
    rating: entry.rating,
    minutes: entry.minutes,
    customTimeText: String(entry.minutes),
    explanation: entry.explanation ?? '',
    proofInput: entry.proofLink ?? entry.proofNote ?? '',
    unclearText: entry.unclearText ?? '',
    focusTopicId: entry.focusTopicId,
    openQuestionId: entry.openQuestionId,
  };
}

function formatSkillLabel(tag: string) {
  const parts = tag.split('/');
  if (parts.length === 1) return tag;
  return parts.map((part, i) => (
    <span key={`${part}-${i}`}>
      {part}
      {i < parts.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </span>
  ));
}

function splitProofInput(raw: string): { proofLink?: string; proofNote?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return { proofLink: trimmed };
  }
  return { proofNote: trimmed };
}

function MasteryMiniRing({ percent }: { percent: number | null }) {
  const r = 10;
  const c = 2 * Math.PI * r;
  if (percent === null) {
    return (
      <span
        className="inline-flex items-center gap-1 shrink-0"
        title="No ratings yet"
        data-testid="mastery-new-badge"
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 26 26"
          aria-hidden="true"
          className="shrink-0"
        >
          <circle
            cx="13"
            cy="13"
            r={r}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2"
            strokeDasharray="3.2 3.2"
          />
        </svg>
        <span
          className="text-[10px] font-semibold uppercase tracking-wide"
          style={{ color: 'var(--text-muted)' }}
        >
          New
        </span>
      </span>
    );
  }
  const clamped = Math.max(0, Math.min(100, percent));
  const offset = c * (1 - clamped / 100);
  return (
    <span
      className="inline-flex items-center gap-1 shrink-0"
      title={`Recent mastery ${clamped}%`}
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 26 26"
        aria-hidden="true"
        className="shrink-0 -rotate-90"
      >
        <circle
          cx="13"
          cy="13"
          r={r}
          fill="none"
          stroke="var(--track-inactive)"
          strokeWidth="2.5"
        />
        <circle
          cx="13"
          cy="13"
          r={r}
          fill="none"
          stroke="var(--spark)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <span
        className="font-mono-num text-[11px] font-semibold"
        style={{ color: 'var(--text-secondary)' }}
      >
        {clamped}%
      </span>
    </span>
  );
}

export function CareerLogModal({
  open,
  date: initialDate,
  goal,
  onClose,
  onSaved,
}: CareerLogModalProps) {
  const { level: motionLevel } = useMotionLevel();
  const { today, now, cutoffTime } = useClock();

  const allGoalDays = useLiveQuery(() => db.goalDays.toArray());
  const allOpenQuestions = useLiveQuery(
    () => db.openQuestions.where('goalId').equals(goal.id).toArray(),
    [goal.id]
  );
  const quizTokenSecret = useLiveQuery(() => db.secrets.get(QUIZ_TOKEN_SECRET_KEY));
  const settingsRecord = useLiveQuery(() => db.settings.get('default'));
  const isOnline = useOnlineStatus();
  const isQuizConnected = Boolean(quizTokenSecret?.value?.trim()) && isQuizApiConfigured();
  const blockPaste = settingsRecord?.aiQuizBlockPaste ?? APP_CONFIG.aiQuiz.defaultBlockPaste;

  const minDate = addDays(today, -APP_CONFIG.lateEntryWindows.careerDays);
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [localSkillTags, setLocalSkillTags] = useState<string[]>(goal.skillTags);
  const goalSkillTagsRef = useRef<string[]>(goal.skillTags);
  goalSkillTagsRef.current = goal.skillTags;

  const skillTagsKey = goal.skillTags.join('\u0000');
  useEffect(() => {
    setLocalSkillTags(goalSkillTagsRef.current);
  }, [skillTagsKey]);

  const existingSelectedGoalDay = useMemo(
    () => (allGoalDays ?? []).find((d) => d.date === selectedDate),
    [allGoalDays, selectedDate]
  );
  const isPendingQuizDay = existingSelectedGoalDay?.result === 'pendingQuiz';
  const isSelectedDatePast = selectedDate < today;
  const isSelectedDateLocked =
    (Boolean(existingSelectedGoalDay) && !isPendingQuizDay) || isSelectedDatePast;

  const [hydrated, setHydrated] = useState(false);
  const [draftStatus, setDraftStatus] = useState<'none' | 'restored' | 'saved'>('none');
  const [activeQuizSession, setActiveQuizSession] = useState<QuizSession | null>(null);

  const [step, setStep] = useState<ModalStep>('skill');
  const [slideDir, setSlideDir] = useState<1 | -1>(1);
  const [entries, setEntries] = useState<LearningEntry[]>([]);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [activeEntry, setActiveEntry] = useState<ActiveEntryDraft>(() =>
    createEmptyEntry(goal.skillTags[0] ?? '')
  );
  const [lastUsedSkill, setLastUsedSkill] = useState<string>(goal.skillTags[0] ?? '');

  // Wrap-up fields
  const [tomorrowTask, setTomorrowTask] = useState('');
  const [focusTopics, setFocusTopics] = useState<FocusTopic[]>([]);
  const [newFocusText, setNewFocusText] = useState('');
  const [jobHuntCounts, setJobHuntCounts] = useState<Record<PipelineActionType, number>>({
    ...EMPTY_JOB_HUNT,
  });
  const [jobHuntOpen, setJobHuntOpen] = useState(false);

  // Add new skill inline state
  const [addingSkill, setAddingSkill] = useState(false);
  const [newSkillText, setNewSkillText] = useState('');
  const [newSkillError, setNewSkillError] = useState<string | null>(null);

  // Step validation & status
  const [stepError, setStepError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmZeroRed, setConfirmZeroRed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [savedSummaryOpen, setSavedSummaryOpen] = useState(false);

  // Focus & draft refs
  const stepScrollRef = useRef<HTMLDivElement>(null);
  const newSkillFormRef = useRef<HTMLDivElement>(null);
  const skillTileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const newSkillInputRef = useRef<HTMLInputElement>(null);
  const topicInputRef = useRef<HTMLInputElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);
  const wrapupHeadingRef = useRef<HTMLHeadingElement>(null);
  const draftTimerRef = useRef<number | null>(null);

  const topicErrId = useId();
  const unclearErrId = useId();
  const timeErrId = useId();
  const newSkillErrId = useId();

  useEffect(() => {
    if (open) {
      setSelectedDate(initialDate);
      setStepError(null);
      setAddingSkill(false);
      setNewSkillText('');
      setNewSkillError(null);
    }
  }, [open, initialDate]);

  // Hydrate draft for selectedDate
  useEffect(() => {
    if (!open) {
      setHydrated(false);
      return;
    }

    let cancelled = false;
    setHydrated(false);

    const load = async () => {
      const [draft, currentSettings, existingDay, existingSession] = await Promise.all([
        db.careerDrafts.get(selectedDate),
        db.settings.get('default'),
        db.goalDays.get(selectedDate),
        db.quizSessions.get(quizSessionIdForDate(selectedDate)),
      ]);
      if (cancelled) return;

      const currentTags = goalSkillTagsRef.current;
      const defaultSkill =
        currentSettings?.lastCareerSkillTag &&
        currentTags.includes(currentSettings.lastCareerSkillTag)
          ? currentSettings.lastCareerSkillTag
          : currentTags[0] ?? '';

      setLastUsedSkill(defaultSkill);

      if (existingDay && existingDay.result === 'pendingQuiz') {
        const restoredSession: QuizSession = existingSession ?? {
          id: quizSessionIdForDate(selectedDate),
          date: selectedDate,
          goalId: existingDay.goalId,
          status: 'idle',
          questions: [],
          answers: {},
          grades: [],
          topicSummaries: {},
          overallNote: null,
          disputes: [],
          generationAttempts: 0,
          lastError: null,
          model: existingDay.model ?? null,
          promptVersion: existingDay.promptVersion ?? APP_CONFIG.aiQuiz.promptVersion,
          usage: null,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          submittedAt: null,
          gradedAt: null,
          deadlineAt: existingDay.pendingDeadlineAt ?? new Date().toISOString(),
        };
        setEntries(existingDay.entries ?? []);
        setTomorrowTask(existingDay.tomorrowTask ?? '');
        setFocusTopics(existingDay.focusTopics ?? []);
        setActiveQuizSession(restoredSession);
        setStep('quiz');
        setDraftStatus('none');
        setHydrated(true);
        return;
      }

      setActiveQuizSession(null);

      if (draft && draft.goalId === goal.id && (draft.entries || draft.currentStep)) {
        const restoredEntries = draft.entries ?? [];
        setEntries(restoredEntries);
        setEditingEntryId(null);
        setStep(draft.currentStep ?? (restoredEntries.length > 0 ? 'wrapup' : 'skill'));
        setActiveEntry(
          draft.activeEntryDraft
            ? {
                id: draft.activeEntryDraft.id ?? crypto.randomUUID(),
                skillTag: draft.activeEntryDraft.skillTag ?? defaultSkill,
                topic: draft.activeEntryDraft.topic ?? '',
                rating: draft.activeEntryDraft.rating ?? null,
                minutes: draft.activeEntryDraft.minutes ?? 45,
                customTimeText: String(draft.activeEntryDraft.minutes ?? 45),
                explanation: draft.activeEntryDraft.explanation ?? '',
                proofInput:
                  draft.activeEntryDraft.proofLink ?? draft.activeEntryDraft.proofNote ?? '',
                unclearText: draft.activeEntryDraft.unclearText ?? '',
                focusTopicId: draft.activeEntryDraft.focusTopicId,
                openQuestionId: draft.activeEntryDraft.openQuestionId,
              }
            : createEmptyEntry(defaultSkill)
        );
        setTomorrowTask(draft.tomorrowTask ?? '');
        setFocusTopics(draft.focusTopics ?? []);
        setJobHuntCounts({
          ...EMPTY_JOB_HUNT,
          ...(draft.jobHuntCounts ?? {}),
        });
        setDraftStatus('restored');
      } else {
        setEntries([]);
        setEditingEntryId(null);
        setStep('skill');
        setActiveEntry(createEmptyEntry(defaultSkill));
        setTomorrowTask('');
        setFocusTopics([]);
        setJobHuntCounts({ ...EMPTY_JOB_HUNT });
        setDraftStatus('none');
      }

      setHydrated(true);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [open, selectedDate, goal.id]);

  // Autosave draft to IndexedDB (blind: no score stored)
  useEffect(() => {
    if (!open || !hydrated || isSelectedDateLocked || step === 'quiz') return;

    const hasAnyContent =
      entries.length > 0 ||
      activeEntry.topic.trim().length > 0 ||
      activeEntry.rating !== null ||
      activeEntry.explanation.trim().length > 0 ||
      activeEntry.proofInput.trim().length > 0 ||
      activeEntry.unclearText.trim().length > 0 ||
      tomorrowTask.trim().length > 0 ||
      focusTopics.length > 0 ||
      Object.values(jobHuntCounts).some((n) => n > 0);

    if (!hasAnyContent) {
      if (draftTimerRef.current) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      return;
    }

    const proof = splitProofInput(activeEntry.proofInput);
    const draft: CareerDraft = {
      date: selectedDate,
      goalId: goal.id,
      activities: [],
      pipelineActions: {
        applications: 0,
        cvUpdate: false,
        githubPublish: false,
        outreach: 0,
        interviewPrep: false,
        contentPost: false,
      },
      committedTaskDone: null,
      proofLinksText: '',
      proofNote: '',
      artifactTypes: [],
      tomorrowTask,
      draftVersion: 2,
      entries,
      currentStep: step,
      activeEntryDraft: {
        id: activeEntry.id,
        skillTag: activeEntry.skillTag,
        topic: activeEntry.topic,
        rating: activeEntry.rating ?? undefined,
        minutes: activeEntry.minutes,
        explanation: activeEntry.explanation,
        proofLink: proof.proofLink,
        proofNote: proof.proofNote,
        unclearText: activeEntry.unclearText,
        focusTopicId: activeEntry.focusTopicId,
        openQuestionId: activeEntry.openQuestionId,
      },
      focusTopics,
      jobHuntCounts,
      updatedAt: new Date().toISOString(),
    };

    if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      void saveCareerDraft(draft).then(() => setDraftStatus('saved'));
    }, 250);

    return () => {
      if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    };
  }, [
    open,
    hydrated,
    isSelectedDateLocked,
    selectedDate,
    goal.id,
    entries,
    step,
    activeEntry,
    tomorrowTask,
    focusTopics,
    jobHuntCounts,
  ]);

  // Derived contextual data for Step 1, Step 2, and Wrap-up
  const openQuestions = useMemo(
    () => (allOpenQuestions ?? []).filter((q) => q.status === 'open'),
    [allOpenQuestions]
  );

  const yesterdayDate = addDays(selectedDate, -1);
  const yesterdayFocusTopics = useMemo(() => {
    const yesterdayDay = (allGoalDays ?? []).find(
      (d) => d.goalId === goal.id && d.date === yesterdayDate
    );
    return yesterdayDay?.focusTopics ?? [];
  }, [allGoalDays, goal.id, yesterdayDate]);

  const yesterdayTask = useMemo(
    () => getYesterdayCommittedTask(allGoalDays ?? [], selectedDate),
    [allGoalDays, selectedDate]
  );

  // Reset inline zero-day confirmation whenever modal opens or closes
  useEffect(() => {
    if (!open) setConfirmZeroRed(false);
  }, [open]);

  // Per-skill mastery & attention badge (open questions or untouched >= 5 days)
  const skillTileMeta = useMemo(() => {
    const goalDays = (allGoalDays ?? []).filter((d) => d.goalId === goal.id);
    const openBySkill = new Map<string, number>();
    for (const q of openQuestions) {
      openBySkill.set(q.skillTag, (openBySkill.get(q.skillTag) ?? 0) + 1);
    }

    const result = new Map<
      string,
      { mastery: number | null; openCount: number; daysUntouched: number | null; needsAttention: boolean; attentionText: string | null }
    >();
    for (const tag of localSkillTags) {
      const openCount = openBySkill.get(tag) ?? 0;
      const stats = computeSkillMastery(goalDays, tag, selectedDate, openCount);
      const stale =
        stats.daysSinceStudied !== null &&
        stats.daysSinceStudied >= APP_CONFIG.understandingLog.skillUntouchedAttentionDays;
      const attentionText =
        openCount > 0
          ? `${openCount} open`
          : stale
            ? `${stats.daysSinceStudied}d idle`
            : null;
      result.set(tag, {
        mastery: stats.masteryPercent,
        openCount,
        daysUntouched: stats.daysSinceStudied,
        needsAttention: stats.needsAttention,
        attentionText,
      });
    }
    return result;
  }, [allGoalDays, goal.id, localSkillTags, openQuestions, selectedDate]);

  // Step 2 suggestions: focus topics from yesterday, open questions for chosen skill, recent topics for chosen skill
  const skillOpenQuestions = useMemo(
    () => openQuestions.filter((q) => q.skillTag === activeEntry.skillTag),
    [openQuestions, activeEntry.skillTag]
  );

  const recentSkillTopics = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const sortedDays = (allGoalDays ?? [])
      .filter((d) => d.goalId === goal.id && (d.scoringVersion ?? 1) === 2 && d.entries)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    for (const d of sortedDays) {
      for (const e of d.entries ?? []) {
        if (e.skillTag !== activeEntry.skillTag) continue;
        const key = normalizeTopicKey(e.topic);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        list.push(e.topic);
        if (list.length >= 6) return list;
      }
    }
    return list;
  }, [allGoalDays, goal.id, activeEntry.skillTag]);

  // Single-entry effective rating preview (blind: ONLY shows this entry's effective rating & reason, NEVER day score)
  const entryRatingNote = useMemo(() => {
    if (!activeEntry.rating) return null;
    const proof = splitProofInput(activeEntry.proofInput);
    const evaluated = evaluateEntryRating({
      id: activeEntry.id,
      skillTag: activeEntry.skillTag,
      topic: activeEntry.topic || 'Topic',
      topicKey: normalizeTopicKey(activeEntry.topic || 'Topic'),
      rating: activeEntry.rating,
      minutes: activeEntry.minutes,
      explanation: activeEntry.explanation,
      proofLink: proof.proofLink,
      proofNote: proof.proofNote,
      unclearText: activeEntry.unclearText,
    });
    if (evaluated.effectiveRating !== activeEntry.rating && evaluated.downgradeReason) {
      return evaluated.downgradeReason;
    }
    return null;
  }, [activeEntry]);

  // Totals for footer (BLIND RULE: ONLY minutes and topic count — never score/grade/quality minutes!)
  const committedMinutes = useMemo(
    () =>
      entries
        .filter((e) => e.id !== editingEntryId)
        .reduce((sum, e) => sum + e.minutes, 0),
    [entries, editingEntryId]
  );
  const totalMinutesPreview =
    step === 'wrapup'
      ? entries.reduce((sum, e) => sum + e.minutes, 0)
      : committedMinutes + (step === 'time' ? activeEntry.minutes : 0);

  const topicCountPreview =
    step === 'wrapup'
      ? entries.length
      : entries.filter((e) => e.id !== editingEntryId).length +
        (activeEntry.topic.trim().length >= APP_CONFIG.understandingLog.topicMinChars ? 1 : 0);

  const exceedsTenHours =
    totalMinutesPreview > APP_CONFIG.understandingLog.dailyMinutesSanityWarning;

  // Yesterday's focus topics not yet studied in today's entries
  const unstudiedFocusTopics = useMemo(() => {
    if (yesterdayFocusTopics.length === 0) return [];
    const studiedFocusIds = new Set(entries.map((e) => e.focusTopicId).filter(Boolean));
    const studiedKeys = new Set(entries.map((e) => normalizeTopicKey(e.topic)));
    return yesterdayFocusTopics.filter(
      (ft) => !studiedFocusIds.has(ft.id) && !studiedKeys.has(ft.topicKey)
    );
  }, [yesterdayFocusTopics, entries]);

  // Focus suggestions for tomorrow on wrap-up
  const tomorrowFocusSuggestions = useMemo(() => {
    const items: Array<{ topic: string; skillTag?: string; topicKey: string }> = [];
    const seen = new Set<string>();
    for (const e of entries) {
      if (e.rating <= 2) {
        const key = normalizeTopicKey(e.topic);
        if (key && !seen.has(key)) {
          seen.add(key);
          items.push({ topic: e.topic, skillTag: e.skillTag, topicKey: key });
        }
      }
    }
    for (const q of openQuestions) {
      if (!seen.has(q.topicKey)) {
        seen.add(q.topicKey);
        items.push({ topic: q.topic, skillTag: q.skillTag, topicKey: q.topicKey });
      }
    }
    return items.slice(0, 6);
  }, [entries, openQuestions]);

  // Step transitions with focus management and screen-reader announcements
  const goToStep = useCallback((next: ModalStep, dir: 1 | -1 = 1) => {
    setStepError(null);
    setSlideDir(dir);
    setStep(next);
    const labelMap: Record<ModalStep, string> = {
      skill: 'Step 1 of 4: Which skill did you study?',
      topic: 'Step 2 of 4: What did you learn?',
      rating: 'Step 3 of 4: Rate your understanding',
      time: 'Step 4 of 4: How long did you spend?',
      wrapup: 'Wrap-up: review entries and continue to AI check',
      quiz: 'AI check: closed-book verification',
    };
    setAnnouncement(labelMap[next]);
  }, []);

  useEffect(() => {
    if (!open || !hydrated) return;
    if (stepScrollRef.current) {
      stepScrollRef.current.scrollTop = 0;
    }
    const timer = window.setTimeout(() => {
      if (step === 'skill') {
        const idx = Math.max(0, localSkillTags.indexOf(activeEntry.skillTag));
        skillTileRefs.current[idx]?.focus();
      } else if (step === 'topic') {
        topicInputRef.current?.focus();
      } else if (step === 'time') {
        timeInputRef.current?.focus();
      } else if (step === 'wrapup') {
        wrapupHeadingRef.current?.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
    // Focus only when modal opens/hydrates or step transitions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hydrated, step]);

  // Keyboard shortcuts inside Step 1 (1-9 pick skill) and Step 3 (1-5 pick rating)
  useEffect(() => {
    if (!open || !hydrated || isSelectedDateLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (inEditable) return;

      if (step === 'skill' && !addingSkill && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < localSkillTags.length) {
          e.preventDefault();
          const chosen = localSkillTags[idx];
          setActiveEntry((prev) => ({ ...prev, skillTag: chosen }));
          setLastUsedSkill(chosen);
          void rememberCareerDefaults(chosen, 'build');
          goToStep('topic', 1);
        }
      } else if (step === 'rating' && /^[1-5]$/.test(e.key)) {
        e.preventDefault();
        const r = Number(e.key) as UnderstandingRating;
        setActiveEntry((prev) => ({ ...prev, rating: r }));
        setStepError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, hydrated, isSelectedDateLocked, step, addingSkill, localSkillTags, goToStep]);

  const handleSelectSkillTile = (skillTag: string, advance = true) => {
    setActiveEntry((prev) => ({
      ...prev,
      skillTag,
      // Clear openQuestion link if skill changed
      openQuestionId: prev.skillTag === skillTag ? prev.openQuestionId : undefined,
    }));
    setLastUsedSkill(skillTag);
    void rememberCareerDefaults(skillTag, 'build');
    if (advance) {
      goToStep('topic', 1);
    }
  };

  const handleSkillGridKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const total = localSkillTags.length;
    if (total === 0) return;
    const cols = 3;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % total;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + total) % total;
    else if (e.key === 'ArrowDown') nextIdx = (idx + cols) % total;
    else if (e.key === 'ArrowUp') nextIdx = (idx - cols + total) % total;
    if (nextIdx !== null) {
      e.preventDefault();
      const tag = localSkillTags[nextIdx];
      setActiveEntry((prev) => ({ ...prev, skillTag: tag }));
      skillTileRefs.current[nextIdx]?.focus();
    }
  };

  const handleAddInlineSkill = async () => {
    setNewSkillError(null);
    const trimmed = newSkillText.trim();
    if (!trimmed) {
      setNewSkillError('Enter a skill name first.');
      return;
    }
    try {
      const res = await addGoalSkillTag(goal.id, trimmed);
      if (!res.added) {
        setNewSkillError(res.error ?? 'Could not add skill.');
        return;
      }
      setLocalSkillTags(res.skillTags);
      setAddingSkill(false);
      setNewSkillText('');
      handleSelectSkillTile(trimmed, true);
    } catch (err) {
      setNewSkillError(err instanceof Error ? err.message : 'Could not add skill.');
    }
  };

  const handleAdvanceFromTopic = () => {
    const trimmed = activeEntry.topic.trim();
    if (trimmed.length < APP_CONFIG.understandingLog.topicMinChars) {
      setStepError(
        `Enter at least ${APP_CONFIG.understandingLog.topicMinChars} characters for the topic.`
      );
      return;
    }
    if (trimmed.length > APP_CONFIG.understandingLog.topicMaxChars) {
      setStepError(
        `Keep the topic within ${APP_CONFIG.understandingLog.topicMaxChars} characters.`
      );
      return;
    }
    setActiveEntry((prev) => ({ ...prev, topic: trimmed }));
    goToStep('rating', 1);
  };

  const handleAdvanceFromUnderstanding = () => {
    if (!activeEntry.rating) {
      setStepError('Pick an understanding rating from 1 to 5 before continuing.');
      return;
    }
    if (activeEntry.rating <= 2) {
      const words = countWords(activeEntry.unclearText);
      if (words < APP_CONFIG.understandingLog.unclearMinWords) {
        setStepError(
          `Add at least ${APP_CONFIG.understandingLog.unclearMinWords} words about what is unclear, or tap "I can't tell yet".`
        );
        return;
      }
    }
    goToStep('time', 1);
  };

  const buildCommittedEntry = (): LearningEntry | null => {
    const parsed = parseDurationMinutes(activeEntry.customTimeText);
    if (parsed === null) {
      setStepError(
        `Enter a valid duration between 1 and ${APP_CONFIG.understandingLog.maxEntryMinutes} minutes (e.g. 45 or 1h 30).`
      );
      return null;
    }
    if (!activeEntry.rating) {
      setStepError('Choose an understanding rating first.');
      return null;
    }
    const topic = activeEntry.topic.trim();
    const proof = splitProofInput(activeEntry.proofInput);
    return {
      id: activeEntry.id,
      skillTag: activeEntry.skillTag || localSkillTags[0] || 'General',
      topic,
      topicKey: normalizeTopicKey(topic),
      rating: activeEntry.rating,
      minutes: parsed,
      explanation: activeEntry.explanation.trim() || undefined,
      proofLink: proof.proofLink,
      proofNote: proof.proofNote,
      unclearText: activeEntry.unclearText.trim() || undefined,
      focusTopicId: activeEntry.focusTopicId,
      openQuestionId: activeEntry.openQuestionId,
    };
  };

  const commitCurrentEntry = (destination: 'another' | 'wrapup') => {
    setStepError(null);
    const built = buildCommittedEntry();
    if (!built) return;

    const nextEntries = editingEntryId
      ? entries.map((e) => (e.id === editingEntryId ? built : e))
      : [...entries, built];

    setEntries(nextEntries);
    setEditingEntryId(null);
    setLastUsedSkill(built.skillTag);

    if (destination === 'another') {
      if (nextEntries.length >= APP_CONFIG.understandingLog.maxEntriesPerDay) {
        setStepError(
          `You reached the ${APP_CONFIG.understandingLog.maxEntriesPerDay}-entry daily maximum.`
        );
        goToStep('wrapup', 1);
        return;
      }
      setActiveEntry(createEmptyEntry(built.skillTag));
      goToStep('skill', 1);
    } else {
      setActiveEntry(createEmptyEntry(built.skillTag));
      goToStep('wrapup', 1);
    }
  };

  const handleEditSavedEntry = (entry: LearningEntry) => {
    setEditingEntryId(entry.id);
    setActiveEntry(entryToDraft(entry));
    goToStep('skill', -1);
  };

  const handleDeleteSavedEntry = (id: string) => {
    const next = entries.filter((e) => e.id !== id);
    setEntries(next);
    if (editingEntryId === id) {
      setEditingEntryId(null);
      setActiveEntry(createEmptyEntry(lastUsedSkill));
    }
    if (next.length === 0 && step === 'wrapup') {
      goToStep('skill', -1);
    }
  };

  const handleAddFocusTopic = (topic: string, skillTag?: string) => {
    const trimmed = topic.trim();
    if (!trimmed) return;
    if (focusTopics.length >= APP_CONFIG.understandingLog.maxFocusTopicsPerDay) return;
    const key = normalizeTopicKey(trimmed);
    if (!key || focusTopics.some((f) => f.topicKey === key)) return;
    setFocusTopics((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        topic: trimmed,
        topicKey: key,
        skillTag: skillTag || lastUsedSkill || localSkillTags[0] || 'General',
      },
    ]);
    setNewFocusText('');
  };

  const handleDiscardDraft = async () => {
    if (draftTimerRef.current) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    await clearCareerDraft(selectedDate);
    setEntries([]);
    setEditingEntryId(null);
    setActiveEntry(createEmptyEntry(lastUsedSkill));
    setTomorrowTask('');
    setFocusTopics([]);
    setJobHuntCounts({ ...EMPTY_JOB_HUNT });
    setDraftStatus('none');
    goToStep('skill', -1);
  };

  const handleMarkZeroDayRed = async () => {
    if (entries.length > 0) return;
    setStepError(null);
    if (isSelectedDateLocked) {
      setStepError('This career day is closed and locked. Choose an open date to log.');
      return;
    }
    if (!canEditCareerDate(selectedDate, today)) {
      setStepError('Past days are locked. You can only log a career day for today.');
      return;
    }
    setSaving(true);
    try {
      const res = await logZeroDayRed({
        date: selectedDate,
        goal,
        committedTaskText: yesterdayTask,
        tomorrowTask,
      });
      setConfirmZeroRed(false);
      onSaved({
        goalDay: res.goalDay,
        justCompletedGoal: false,
        progression: res.progression,
      });
      onClose();
    } catch (err) {
      setStepError(err instanceof Error ? err.message : 'Could not mark day red.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDay = async () => {
    setStepError(null);
    if (isSelectedDateLocked) {
      setStepError('This career day is closed and locked. Choose an open date to log.');
      return;
    }
    if (!canEditCareerDate(selectedDate, today)) {
      setStepError('Past days are locked. You can only log a career day for today.');
      return;
    }
    if (entries.length === 0) {
      setStepError('Log at least one topic, or mark today as red if you did nothing.');
      return;
    }

    if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);

    setSaving(true);
    try {
      const res = await startPendingQuizDay({
        date: selectedDate,
        goal,
        entries,
        tomorrowTask,
        focusTopics,
        jobHuntCounts,
      });

      if (isQuizConnected && isOnline) {
        setActiveQuizSession(res.session);
        setDraftStatus('none');
        goToStep('quiz', 1);
      } else {
        onSaved({
          goalDay: res.goalDay,
          justCompletedGoal: false,
        });
        onClose();
      }
    } catch (err) {
      setStepError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not save understanding log. Your draft is still preserved.'
      );
    } finally {
      setSaving(false);
    }
  };

  const isLate = isCareerLateEntry(selectedDate, now, cutoffTime);
  const currentStepIdx =
    step === 'wrapup' ? STEP_LIST.length : STEP_LIST.findIndex((s) => s.id === step);
  const activeEntryNumber = editingEntryId
    ? Math.max(1, entries.findIndex((e) => e.id === editingEntryId) + 1)
    : entries.length + 1;
  const totalEntryCountDisplay = editingEntryId
    ? entries.length
    : Math.max(entries.length + 1, 1);

  const stepMotionProps =
    motionLevel === 'off'
      ? { initial: false as const, animate: { opacity: 1, x: 0 }, transition: { duration: 0 } }
      : motionLevel === 'subtle'
        ? {
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            transition: { duration: MOTION_DURATIONS.fast, ease: MOTION_EASINGS.out },
          }
        : {
            initial: { opacity: 0, x: slideDir * 16 },
            animate: { opacity: 1, x: 0 },
            transition: {
              duration: MOTION_DURATIONS.understandingLog.stepSlide,
              ease: MOTION_EASINGS.out,
            },
          };

  const totalJobHuntToday = Object.values(jobHuntCounts).reduce((s, n) => s + n, 0);
  const activeStepMeta = STEP_LIST[Math.min(currentStepIdx, STEP_LIST.length - 1)];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Understanding log"
      subtitle={`${goal.jobTitle} · Target ${goal.dailyTargetHours}h/day`}
      variant="wide"
      managedBody
    >
      {/* Screen-reader step announcements */}
      <div aria-live="polite" className="visually-hidden" data-testid="modal-step-announcement">
        {announcement}
      </div>

      <div
        className="flex flex-1 min-h-0 flex-col"
        data-testid="understanding-log-modal"
      >
        {/* Pinned Meta Row: Date selector + draft badge + Reset (wraps cleanly on narrow screens) */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 sm:px-6"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
          data-testid="modal-meta-row"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <label
              htmlFor="career-log-date"
              className="text-xs font-medium shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              Date
            </label>
            <input
              id="career-log-date"
              aria-label="Career log date"
              type="date"
              min={minDate}
              max={today}
              value={selectedDate}
              disabled={step === 'quiz'}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="font-mono-num rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            />
            {isLate && <StatusChip variant="amber">Late entry</StatusChip>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {draftStatus !== 'none' && step !== 'quiz' && (
              <span
                className="inline-flex items-center gap-1 text-xs"
                style={{ color: 'var(--text-muted)' }}
              >
                <Check
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--emerald-text)' }}
                  aria-hidden="true"
                />
                {draftStatus === 'restored' ? 'Draft restored' : 'Draft saved'}
              </span>
            )}
            {step !== 'quiz' && (entries.length > 0 || activeEntry.topic.trim()) && (
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Locked state guard */}
        {isSelectedDateLocked ? (
          <div className="flex flex-1 items-center justify-center p-4 sm:p-6">
            <div
              className="w-full max-w-md rounded-[var(--radius-card)] border p-6 text-center space-y-2"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <Lock
                className="h-6 w-6 mx-auto"
                style={{ color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <p className="text-sm font-semibold">
                {isSelectedDatePast
                  ? `${formatDateWithYear(selectedDate)} is a past day and is permanently locked`
                  : `${formatDateWithYear(selectedDate)} is already saved and sealed`}
              </p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {isSelectedDatePast
                  ? 'Past days can no longer be logged or edited. Only today can be recorded.'
                  : 'Use "Lower rating / trim time" on the Career page to adjust today downward.'}
              </p>
            </div>
          </div>
        ) : step === 'quiz' && activeQuizSession ? (
          <QuizStagePanel
            session={activeQuizSession}
            goal={goal}
            blockPaste={blockPaste}
            soundEnabled={settingsRecord?.closeDaySound !== false}
            onBackToEdit={() => {
              setStepError(null);
              goToStep('wrapup', -1);
            }}
            onDoLater={() => {
              onClose();
            }}
            onGraded={(result) => {
              onSaved(result);
              onClose();
            }}
          />
        ) : (
          /* Responsive Container-Queried Body: 232px Rail (desktop) / Horizontal Stepper (tablet) / Slim Bar (phone) */
          <div className="ul-body px-4 pt-3 pb-0 sm:px-6 sm:pt-4">
            {/* Tablet Horizontal Stepper (640–859px / container 560–779px) */}
            <div className="ul-tablet-stepper" data-testid="tablet-step-progress">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ol
                  className="flex flex-wrap items-center gap-1.5"
                  aria-label="Entry steps"
                >
                  {STEP_LIST.map((s, idx) => {
                    const isCurrent = step === s.id;
                    const isDone = step === 'wrapup' || idx < currentStepIdx;
                    const canJump = isDone && step !== 'wrapup';
                    return (
                      <li key={s.id} className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canJump}
                          onClick={() => canJump && goToStep(s.id, -1)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[var(--radius-chip)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default"
                          style={{
                            backgroundColor: isCurrent
                              ? 'var(--accent-soft)'
                              : isDone
                                ? 'var(--emerald-soft)'
                                : 'var(--bg-canvas)',
                            borderColor: isCurrent
                              ? 'var(--accent-solid)'
                              : 'var(--border-subtle)',
                            color: isCurrent
                              ? 'var(--accent-text)'
                              : isDone
                                ? 'var(--emerald-text)'
                                : 'var(--text-muted)',
                          }}
                        >
                          <span className="font-mono-num font-bold">
                            {isDone ? (
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              idx + 1
                            )}
                          </span>
                          {isCurrent && <span>{s.label}</span>}
                        </button>
                      </li>
                    );
                  })}
                  {step === 'wrapup' && (
                    <li>
                      <StatusChip variant="brand">Wrap-up</StatusChip>
                    </li>
                  )}
                </ol>

                {entries.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={savedSummaryOpen}
                    onClick={() => setSavedSummaryOpen((o) => !o)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[var(--radius-chip)] border px-3 py-1 text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <span>Saved today ({entries.length})</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${savedSummaryOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                )}
              </div>

              {savedSummaryOpen && entries.length > 0 && (
                <div
                  className="flex flex-wrap gap-2 rounded-[var(--radius-control)] border p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  {entries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        setSavedSummaryOpen(false);
                        handleEditSavedEntry(entry);
                      }}
                      className="inline-flex items-center gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <span className="font-semibold break-words">{entry.topic}</span>
                      <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                        {entry.rating}/5 · {entry.minutes}m
                      </span>
                    </button>
                  ))}
                  {step !== 'wrapup' && (
                    <button
                      type="button"
                      onClick={() => {
                        setSavedSummaryOpen(false);
                        goToStep('wrapup', 1);
                      }}
                      className="inline-flex items-center rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-semibold"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      Go to wrap-up →
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Phone Slim 4-Segment Progress Bar (< 640px / container < 560px) */}
            <div className="ul-phone-progress" data-testid="mobile-step-progress">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span
                  className="font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {step === 'wrapup'
                    ? `Wrap-up · ${entries.length} ${entries.length === 1 ? 'topic' : 'topics'}`
                    : `Step ${currentStepIdx + 1} of ${STEP_LIST.length}: ${activeStepMeta?.label ?? ''}`}
                </span>
                {entries.length > 0 && (
                  <button
                    type="button"
                    aria-expanded={savedSummaryOpen}
                    data-testid="phone-saved-summary-chip"
                    onClick={() => setSavedSummaryOpen((o) => !o)}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-chip)] border px-2.5 py-1 text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--accent-text)',
                    }}
                  >
                    <span>Saved today ({entries.length})</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${savedSummaryOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                )}
              </div>

              <div
                className="grid grid-cols-4 gap-1.5"
                role="progressbar"
                aria-valuemin={1}
                aria-valuemax={STEP_LIST.length}
                aria-valuenow={Math.min(STEP_LIST.length, currentStepIdx + 1)}
                aria-label="Understanding log step progress"
              >
                {STEP_LIST.map((s, idx) => {
                  const active = step === 'wrapup' || idx <= currentStepIdx;
                  return (
                    <span
                      key={s.id}
                      className="h-1.5 rounded-full transition-colors"
                      style={{
                        backgroundColor: active
                          ? 'var(--accent-solid)'
                          : 'var(--track-inactive)',
                      }}
                    />
                  );
                })}
              </div>

              {savedSummaryOpen && entries.length > 0 && (
                <div
                  className="space-y-1.5 rounded-[var(--radius-control)] border p-2.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  {entries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        setSavedSummaryOpen(false);
                        handleEditSavedEntry(entry);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <span className="min-w-0 flex-1 font-semibold break-words">
                        {entry.topic}
                      </span>
                      <span
                        className="font-mono-num shrink-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {entry.rating}/5 · {entry.minutes}m
                      </span>
                    </button>
                  ))}
                  {step !== 'wrapup' && (
                    <button
                      type="button"
                      onClick={() => {
                        setSavedSummaryOpen(false);
                        goToStep('wrapup', 1);
                      }}
                      className="w-full rounded-[var(--radius-control)] border px-3 py-2 text-xs font-semibold"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-solid)',
                        color: 'var(--accent-text)',
                      }}
                    >
                      Review &amp; wrap up ({entries.length})
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Desktop 232px Left Rail (fixed height column, never clips header) */}
            <aside
              aria-label="Log entry progress"
              className="ul-rail gap-4 rounded-[var(--radius-card)] border p-4 mb-3"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="space-y-0.5 shrink-0">
                <div
                  className="font-mono-num text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                  data-testid="rail-entry-counter"
                >
                  {step === 'wrapup'
                    ? `${entries.length} ${entries.length === 1 ? 'ENTRY' : 'ENTRIES'} READY`
                    : `ENTRY ${activeEntryNumber} OF ${totalEntryCountDisplay}`}
                </div>
                {activeEntry.skillTag && step !== 'wrapup' && (
                  <div
                    className="text-xs font-medium break-words"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {activeEntry.skillTag}
                  </div>
                )}
              </div>

              {/* Vertical Stepper */}
              <ol className="space-y-1.5 shrink-0" aria-label="Entry steps">
                {STEP_LIST.map((s, idx) => {
                  const isCurrent = step === s.id;
                  const isDone = step === 'wrapup' || idx < currentStepIdx;
                  const canJump = isDone && step !== 'wrapup';
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        disabled={!canJump}
                        onClick={() => canJump && goToStep(s.id, -1)}
                        className="compact-target flex w-full items-center gap-2.5 rounded-[var(--radius-control)] border px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:cursor-default"
                        style={{
                          backgroundColor: isCurrent ? 'var(--bg-elevated)' : 'transparent',
                          borderColor: isCurrent ? 'var(--border-subtle)' : 'transparent',
                          color: isCurrent
                            ? 'var(--text-primary)'
                            : isDone
                              ? 'var(--text-secondary)'
                              : 'var(--text-muted)',
                        }}
                      >
                        <span
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-semibold"
                          style={{
                            backgroundColor: isDone
                              ? 'var(--emerald-soft)'
                              : isCurrent
                                ? 'var(--accent-soft)'
                                : 'var(--bg-subtle)',
                            color: isDone
                              ? 'var(--emerald-text)'
                              : isCurrent
                                ? 'var(--accent-text)'
                                : 'var(--text-muted)',
                          }}
                        >
                          {isDone ? <Check className="h-3 w-3" aria-hidden="true" /> : idx + 1}
                        </span>
                        <span>{s.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>

              {/* Saved Today Mini Cards */}
              {entries.length > 0 && (
                <div
                  className="space-y-2 border-t pt-3 min-h-0 flex-1"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-[11px] font-semibold uppercase tracking-wide"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      Saved today ({entries.length})
                    </span>
                    {step !== 'wrapup' && (
                      <button
                        type="button"
                        onClick={() => goToStep('wrapup', 1)}
                        className="compact-target text-[11px] font-semibold"
                        style={{ color: 'var(--accent-text)' }}
                      >
                        Wrap up
                      </button>
                    )}
                  </div>
                  <ul className="space-y-1.5">
                    {entries.map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          onClick={() => handleEditSavedEntry(entry)}
                          className="compact-target w-full rounded-[var(--radius-tile)] border p-2 text-left transition-colors hover:opacity-90"
                          style={{
                            backgroundColor:
                              editingEntryId === entry.id
                                ? 'var(--accent-soft)'
                                : 'var(--bg-surface)',
                            borderColor:
                              editingEntryId === entry.id
                                ? 'var(--accent-solid)'
                                : 'var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-1.5 text-[11px]">
                            <span className="font-semibold break-words min-w-0">
                              {entry.topic}
                            </span>
                            <span
                              className="font-mono-num shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {entry.minutes}m
                            </span>
                          </div>
                          <div
                            className="mt-0.5 flex items-center justify-between gap-1 text-[10px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span className="truncate min-w-0">{entry.skillTag}</span>
                            <span className="font-mono-num font-semibold shrink-0">
                              {entry.rating}/5 · {APP_CONFIG.understandingLog.ratings[entry.rating].word}
                            </span>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </aside>

            {/* Right Step Column: Scrollable Content Pane + Sticky Step Action Bar */}
            <div className="ul-step-column">
              <div
                ref={stepScrollRef}
                className="scroll-shadow-y flex-1 min-h-0 px-1.5 py-2"
                data-testid="modal-step-scroll-pane"
              >
                {step === 'skill' && (
                  <motion.section
                    key="step-skill"
                    {...stepMotionProps}
                    className="space-y-4 pb-4"
                    data-testid="step-1-skill"
                  >
                    <div>
                      <h2 className="nimbus-step-heading font-semibold tracking-tight">
                        Which skill did you study?
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        Pick a skill tile to continue. Ring shows recent mastery.
                      </p>
                    </div>

                    <div
                      className="ul-skill-grid"
                      role="listbox"
                      aria-label="Study skills"
                    >
                      {localSkillTags.map((tag, idx) => {
                        const selected = activeEntry.skillTag === tag;
                        const meta = skillTileMeta.get(tag);
                        return (
                          <motion.button
                            key={tag}
                            ref={(el) => {
                              skillTileRefs.current[idx] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            title={tag}
                            data-testid={`skill-tile-${idx + 1}`}
                            onClick={() => handleSelectSkillTile(tag, true)}
                            onKeyDown={(e) => handleSkillGridKeyDown(e, idx)}
                            initial={
                              motionLevel === 'full'
                                ? { opacity: 0, scale: 0.96, y: 6 }
                                : false
                            }
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            transition={
                              motionLevel === 'full'
                                ? {
                                    ...MOTION_SPRINGS.gentle,
                                    delay: idx * MOTION_DURATIONS.understandingLog.tileStagger,
                                  }
                                : { duration: 0 }
                            }
                            className="btn-tactile relative flex min-h-[112px] flex-col justify-between gap-2 rounded-[var(--radius-card)] border p-3 text-left transition-colors"
                            style={{
                              backgroundColor: selected
                                ? 'var(--bg-elevated)'
                                : 'var(--bg-surface)',
                              borderColor: selected
                                ? 'var(--accent-solid)'
                                : 'var(--border-subtle)',
                              boxShadow: selected
                                ? '0 0 0 2px color-mix(in srgb, var(--accent-solid) 28%, transparent)'
                                : 'none',
                            }}
                          >
                            {/* Selected check badge: 8px inset inside tile, never clipped */}
                            {selected && (
                              <span
                                aria-hidden="true"
                                data-testid="skill-tile-selected-badge"
                                className="absolute top-2 right-2 inline-flex h-5 w-5 items-center justify-center rounded-full"
                                style={{
                                  backgroundColor: 'var(--brand-fill-white)',
                                  color: '#FFFFFF',
                                }}
                              >
                                <Check className="h-3 w-3" />
                              </span>
                            )}

                            {/* Top Row: 44px Pastel Icon + Mastery Ring (dashed "New" when unrated) */}
                            <div className="flex items-start justify-between gap-2 w-full pr-6">
                              <SkillIconBadge skillTag={tag} size="lg" />
                              <MasteryMiniRing percent={meta?.mastery ?? null} />
                            </div>

                            {/* Bottom Row: Full wrapping skill name (never ellipsis) + fine-pointer key hint */}
                            <div className="space-y-1.5 w-full min-w-0">
                              <div className="flex items-end justify-between gap-1.5 min-w-0">
                                <span
                                  data-testid={`skill-tile-name-${idx + 1}`}
                                  className="text-[13px] font-semibold leading-snug break-words min-w-0"
                                  style={{ overflowWrap: 'break-word' }}
                                >
                                  {formatSkillLabel(tag)}
                                </span>
                                {idx < 9 && (
                                  <kbd
                                    className="fine-pointer-only font-mono-num h-5 min-w-[20px] items-center justify-center rounded border px-1 text-[10px] shrink-0"
                                    style={{
                                      backgroundColor: 'var(--bg-canvas)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                    }}
                                    aria-hidden="true"
                                  >
                                    {idx + 1}
                                  </kbd>
                                )}
                              </div>
                              {meta?.attentionText && (
                                <span
                                  className="inline-block rounded-[var(--radius-chip)] px-2 py-0.5 text-[10px] font-semibold"
                                  style={{
                                    backgroundColor: 'var(--amber-soft)',
                                    color: 'var(--amber-text)',
                                  }}
                                >
                                  {meta.attentionText}
                                </span>
                              )}
                            </div>
                          </motion.button>
                        );
                      })}

                      {/* Dashed "+ New skill" Tile / Full-Width Inline Form */}
                      {localSkillTags.length < APP_CONFIG.defaults.maxSkillTags &&
                        (addingSkill ? (
                          <div
                            ref={newSkillFormRef}
                            data-testid="new-skill-inline-form"
                            className="col-span-full rounded-[var(--radius-card)] border border-dashed p-4 space-y-3"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--accent-solid)',
                            }}
                          >
                            <label
                              htmlFor="new-skill-inline-input"
                              className="block text-xs font-semibold"
                            >
                              Add a new skill tag ({localSkillTags.length} / {APP_CONFIG.defaults.maxSkillTags})
                            </label>
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                              <input
                                ref={newSkillInputRef}
                                id="new-skill-inline-input"
                                type="text"
                                maxLength={40}
                                value={newSkillText}
                                aria-describedby={newSkillError ? newSkillErrId : undefined}
                                onChange={(e) => {
                                  setNewSkillText(e.target.value);
                                  setNewSkillError(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleAddInlineSkill();
                                  } else if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setAddingSkill(false);
                                  }
                                }}
                                placeholder="e.g. Kubernetes"
                                className="w-full min-w-0 flex-1 min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-strong)',
                                }}
                              />
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleAddInlineSkill()}
                                  className="btn-ink btn-tactile inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center px-4 py-2 text-xs font-semibold"
                                >
                                  Add skill
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAddingSkill(false);
                                    setNewSkillError(null);
                                  }}
                                  className="inline-flex min-h-[44px] flex-1 sm:flex-initial items-center justify-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                            {newSkillError && (
                              <span
                                id={newSkillErrId}
                                role="alert"
                                className="block text-xs font-medium"
                                style={{ color: 'var(--crimson-text)' }}
                              >
                                {newSkillError}
                              </span>
                            )}
                          </div>
                        ) : (
                          <button
                            type="button"
                            data-testid="add-new-skill-tile"
                            onClick={() => {
                              setAddingSkill(true);
                              window.setTimeout(() => {
                                newSkillInputRef.current?.focus();
                                newSkillFormRef.current?.scrollIntoView({ block: 'end' });
                              }, 20);
                            }}
                            className="flex min-h-[112px] flex-col items-center justify-center gap-1.5 rounded-[var(--radius-card)] border border-dashed p-3 text-center transition-colors hover:opacity-90"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <Plus className="h-5 w-5" aria-hidden="true" />
                            <span className="text-xs font-semibold">+ New skill</span>
                            <span
                              className="font-mono-num text-[11px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {localSkillTags.length} / {APP_CONFIG.defaults.maxSkillTags}
                            </span>
                          </button>
                        ))}
                    </div>

                    {/* "Did nothing today" Red Slot (normal block below grid with bottom padding, never clipped) */}
                    {entries.length === 0 && (
                      <div
                        data-testid="step1-zero-day-card"
                        className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border px-4 py-3"
                        style={{
                          backgroundColor:
                            'color-mix(in srgb, var(--crimson-soft) 45%, var(--bg-canvas))',
                          borderColor:
                            'color-mix(in srgb, var(--crimson-solid) 32%, var(--border-subtle))',
                        }}
                      >
                        <div
                          className="flex items-center gap-2.5 text-xs min-w-0 flex-1"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <XCircle
                            className="h-4 w-4 shrink-0"
                            style={{ color: 'var(--crimson-text)' }}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                              Did nothing today?
                            </span>{' '}
                            <span>Mark today as a red (0 / 100) to keep your timeline honest.</span>
                          </div>
                        </div>

                        {confirmZeroRed ? (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => setConfirmZeroRed(false)}
                              className="min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={handleMarkZeroDayRed}
                              data-testid="confirm-zero-day-red"
                              className="btn-tactile min-h-[44px] rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                              style={{
                                backgroundColor: 'var(--crimson-solid)',
                                borderColor: 'var(--crimson-solid)',
                                color: '#FFFFFF',
                              }}
                            >
                              {saving ? 'Marking…' : 'Confirm red (0/100)'}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => setConfirmZeroRed(true)}
                            data-testid="mark-zero-day-red-step1"
                            className="btn-tactile min-h-[44px] shrink-0 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                            style={{
                              backgroundColor: 'var(--crimson-soft)',
                              borderColor: 'var(--crimson-solid)',
                              color: 'var(--crimson-text)',
                            }}
                          >
                            Mark day red
                          </button>
                        )}
                      </div>
                    )}
                  </motion.section>
                )}

                {step === 'topic' && (
                  <motion.section
                    key="step-topic"
                    {...stepMotionProps}
                    className="space-y-4 pb-4"
                    data-testid="step-2-topic"
                  >
                    <div>
                      <div
                        className="flex items-center gap-2 text-xs font-semibold mb-1"
                        style={{ color: 'var(--accent-text)' }}
                      >
                        <span>{activeEntry.skillTag}</span>
                      </div>
                      <h2 className="nimbus-step-heading font-semibold tracking-tight">
                        What did you learn?
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        Name one concrete concept or task ({APP_CONFIG.understandingLog.topicMinChars}–{APP_CONFIG.understandingLog.topicMaxChars} characters).
                      </p>
                    </div>

                    <div className="space-y-2 p-0.5">
                      <label htmlFor="understanding-topic-input" className="sr-only">
                        Topic studied
                      </label>
                      <input
                        ref={topicInputRef}
                        id="understanding-topic-input"
                        data-testid="topic-input"
                        type="text"
                        maxLength={APP_CONFIG.understandingLog.topicMaxChars}
                        value={activeEntry.topic}
                        aria-invalid={Boolean(stepError)}
                        aria-describedby={stepError ? topicErrId : undefined}
                        onChange={(e) => {
                          const val = e.target.value;
                          setStepError(null);
                          setActiveEntry((prev) => ({
                            ...prev,
                            topic: val,
                            focusTopicId: undefined,
                            openQuestionId: undefined,
                          }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAdvanceFromTopic();
                          }
                        }}
                        placeholder="e.g. NAT gateways"
                        className="w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] border px-3.5 py-2.5 text-sm"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: stepError ? 'var(--crimson-solid)' : 'var(--border-strong)',
                        }}
                      />
                      <div
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span className="min-w-0 flex-1">
                          {activeEntry.focusTopicId
                            ? 'Linked to yesterday’s focus topic'
                            : activeEntry.openQuestionId
                              ? 'Linked to an open question'
                              : 'Matches topics across days automatically'}
                        </span>
                        <span className="font-mono-num shrink-0 whitespace-nowrap">
                          {activeEntry.topic.trim().length}/{APP_CONFIG.understandingLog.topicMaxChars}
                        </span>
                      </div>
                      {entries.length > 0 && (!isQuizConnected || !isOnline) && (
                      <div
                        data-testid="wrapup-quiz-warning"
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          {!isOnline
                            ? 'You are offline — today cannot turn green without the AI check. Saving now keeps today pending until you reconnect before midnight.'
                            : 'AI quiz is not connected — today cannot turn green without the AI check. Saving now keeps today pending until you connect in Settings before midnight.'}
                        </span>
                      </div>
                    )}

                    {stepError && (
                        <p
                          id={topicErrId}
                          role="alert"
                          className="text-xs font-medium"
                          style={{ color: 'var(--crimson-text)' }}
                        >
                          {stepError}
                        </p>
                      )}
                    </div>

                    {/* Suggestion Chips: Focus from yesterday, Open questions, Recent topics */}
                    <div className="space-y-3">
                      {yesterdayFocusTopics.length > 0 && (
                        <div className="space-y-1.5">
                          <div
                            className="text-[11px] font-semibold uppercase tracking-wide"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Focus topics from yesterday
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {yesterdayFocusTopics.map((ft) => (
                              <button
                                key={ft.id}
                                type="button"
                                data-testid="chip-focus-topic"
                                onClick={() => {
                                  setStepError(null);
                                  setActiveEntry((prev) => ({
                                    ...prev,
                                    topic: ft.topic,
                                    focusTopicId: ft.id,
                                    openQuestionId: undefined,
                                  }));
                                }}
                                className="min-h-[40px] rounded-[var(--radius-chip)] border px-3 py-1.5 text-xs font-medium text-left break-words transition-colors"
                                style={{
                                  backgroundColor:
                                    activeEntry.focusTopicId === ft.id
                                      ? 'var(--accent-soft)'
                                      : 'var(--bg-surface)',
                                  borderColor:
                                    activeEntry.focusTopicId === ft.id
                                      ? 'var(--accent-solid)'
                                      : 'var(--border-subtle)',
                                  color:
                                    activeEntry.focusTopicId === ft.id
                                      ? 'var(--accent-text)'
                                      : 'var(--text-primary)',
                                }}
                              >
                                {ft.topic}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {skillOpenQuestions.length > 0 && (
                        <div className="space-y-1.5">
                          <div
                            className="text-[11px] font-semibold uppercase tracking-wide"
                            style={{ color: 'var(--amber-text)' }}
                          >
                            Open questions in {activeEntry.skillTag}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {skillOpenQuestions.map((oq) => (
                              <button
                                key={oq.id}
                                type="button"
                                data-testid="chip-open-question"
                                onClick={() => {
                                  setStepError(null);
                                  setActiveEntry((prev) => ({
                                    ...prev,
                                    topic: oq.topic,
                                    openQuestionId: oq.id,
                                    focusTopicId: undefined,
                                  }));
                                }}
                                className="min-h-[40px] rounded-[var(--radius-chip)] border px-3 py-1.5 text-xs font-medium text-left break-words transition-colors"
                                style={{
                                  backgroundColor:
                                    activeEntry.openQuestionId === oq.id
                                      ? 'var(--amber-soft)'
                                      : 'var(--bg-surface)',
                                  borderColor:
                                    activeEntry.openQuestionId === oq.id
                                      ? 'var(--amber-solid)'
                                      : 'var(--border-subtle)',
                                  color:
                                    activeEntry.openQuestionId === oq.id
                                      ? 'var(--amber-text)'
                                      : 'var(--text-primary)',
                                }}
                              >
                                {oq.topic}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {recentSkillTopics.length > 0 && (
                        <div className="space-y-1.5">
                          <div
                            className="text-[11px] font-semibold uppercase tracking-wide"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            Recent in {activeEntry.skillTag}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {recentSkillTopics.map((topic) => (
                              <button
                                key={topic}
                                type="button"
                                onClick={() => {
                                  setStepError(null);
                                  setActiveEntry((prev) => ({
                                    ...prev,
                                    topic,
                                    focusTopicId: undefined,
                                    openQuestionId: undefined,
                                  }));
                                }}
                                className="min-h-[40px] rounded-[var(--radius-chip)] border px-3 py-1.5 text-xs font-medium text-left break-words transition-colors"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {topic}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </motion.section>
                )}

                {step === 'rating' && (
                  <motion.section
                    key="step-understanding"
                    {...stepMotionProps}
                    className="space-y-4 pb-4"
                    data-testid="step-3-understanding"
                  >
                    <div>
                      <h2 className="nimbus-step-heading font-semibold tracking-tight break-words">
                        How well do you understand {activeEntry.topic}?
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        Rate honestly — understanding drives your daily result, not hours logged.
                      </p>
                    </div>

                    <Suspense
                      fallback={
                        <div className="space-y-3 py-4">
                          <Skeleton className="h-[190px] w-full max-w-[360px] mx-auto" />
                          <Skeleton className="h-16 w-full" />
                        </div>
                      }
                    >
                      <UnderstandingDial
                        value={activeEntry.rating}
                        onChange={(r) => {
                          setStepError(null);
                          setActiveEntry((prev) => ({ ...prev, rating: r }));
                        }}
                        topicLabel={activeEntry.topic}
                      />
                    </Suspense>

                    {/* Follow-up fields by chosen rating */}
                    {activeEntry.rating && activeEntry.rating <= 2 && (
                      <div
                        className="rounded-[var(--radius-control)] border p-3.5 space-y-2.5"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor="entry-unclear-input"
                            className="text-xs font-semibold min-w-0"
                          >
                            What is unclear? (at least {APP_CONFIG.understandingLog.unclearMinWords} words)
                          </label>
                          <button
                            type="button"
                            data-testid="chip-cant-tell-yet"
                            onClick={() => {
                              setStepError(null);
                              setActiveEntry((prev) => ({
                                ...prev,
                                unclearText: APP_CONFIG.understandingLog.defaultUnclearChipText,
                              }));
                            }}
                            className="min-h-[36px] shrink-0 rounded-[var(--radius-chip)] border px-3 py-1 text-xs font-medium"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--accent-text)',
                            }}
                          >
                            I can&apos;t tell yet
                          </button>
                        </div>
                        <input
                          id="entry-unclear-input"
                          data-testid="unclear-input"
                          type="text"
                          value={activeEntry.unclearText}
                          aria-invalid={Boolean(stepError)}
                          aria-describedby={stepError ? unclearErrId : undefined}
                          onChange={(e) => {
                            setStepError(null);
                            setActiveEntry((prev) => ({ ...prev, unclearText: e.target.value }));
                          }}
                          placeholder="e.g. Why the private subnet needs a NAT gateway"
                          className="w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: stepError ? 'var(--crimson-solid)' : 'var(--border-strong)',
                          }}
                        />
                        <div
                          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span data-testid="followup-helper" className="min-w-0 flex-1">
                            Creates an Open question you can revisit tomorrow.
                          </span>
                          <span
                            data-testid="followup-counter"
                            className="font-mono-num shrink-0 whitespace-nowrap"
                          >
                            {countWords(activeEntry.unclearText)} / {APP_CONFIG.understandingLog.unclearMinWords}+ words
                          </span>
                        </div>
                      </div>
                    )}

                    {activeEntry.rating && activeEntry.rating >= 4 && (
                      <div
                        className="rounded-[var(--radius-control)] border p-3.5 space-y-3"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                            <label
                              htmlFor="entry-explanation-input"
                              data-testid="followup-helper"
                              className="text-xs font-semibold min-w-0 flex-1"
                            >
                              Explain it in one sentence in your own words
                            </label>
                            <span
                              data-testid="followup-counter"
                              className="font-mono-num shrink-0 whitespace-nowrap text-xs"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {countWords(activeEntry.explanation)} / {APP_CONFIG.understandingLog.explanationMinWords}+ words
                            </span>
                          </div>
                          <textarea
                            id="entry-explanation-input"
                            data-testid="explanation-input"
                            rows={2}
                            value={activeEntry.explanation}
                            onChange={(e) =>
                              setActiveEntry((prev) => ({ ...prev, explanation: e.target.value }))
                            }
                            placeholder="e.g. A NAT gateway sits in a public subnet so private instances reach the internet safely."
                            className="w-full min-w-0 rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-strong)',
                            }}
                          />
                        </div>

                        {activeEntry.rating === 5 && (
                          <div className="space-y-1.5">
                            <label
                              htmlFor="entry-proof-input"
                              className="block text-xs font-semibold"
                            >
                              Proof link or short proof note (required to count as 5)
                            </label>
                            <input
                              id="entry-proof-input"
                              data-testid="proof-input"
                              type="text"
                              value={activeEntry.proofInput}
                              onChange={(e) =>
                                setActiveEntry((prev) => ({ ...prev, proofInput: e.target.value }))
                              }
                              placeholder="https://github.com/... or short note of what you built"
                              className="w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Effective-rating difference notice (entry-only, never day score) */}
                    {entryRatingNote && (
                      <div
                        data-testid="effective-rating-note"
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span className="min-w-0 break-words">{entryRatingNote}</span>
                      </div>
                    )}

                    {entries.length > 0 && (!isQuizConnected || !isOnline) && (
                      <div
                        data-testid="wrapup-quiz-warning"
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          {!isOnline
                            ? 'You are offline — today cannot turn green without the AI check. Saving now keeps today pending until you reconnect before midnight.'
                            : 'AI quiz is not connected — today cannot turn green without the AI check. Saving now keeps today pending until you connect in Settings before midnight.'}
                        </span>
                      </div>
                    )}

                    {stepError && (
                      <p
                        id={unclearErrId}
                        role="alert"
                        className="text-xs font-medium"
                        style={{ color: 'var(--crimson-text)' }}
                      >
                        {stepError}
                      </p>
                    )}
                  </motion.section>
                )}

                {step === 'time' && (
                  <motion.section
                    key="step-time"
                    {...stepMotionProps}
                    className="space-y-4 pb-4"
                    data-testid="step-4-time"
                  >
                    <div>
                      <h2 className="nimbus-step-heading font-semibold tracking-tight">
                        How long did you spend?
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                        Pick a quick chip or enter minutes / duration like &ldquo;1h 30&rdquo;.
                      </p>
                    </div>

                    <div
                      className="flex flex-wrap gap-2 p-0.5"
                      role="group"
                      aria-label="Quick duration presets"
                    >
                      {QUICK_MINUTES.map((mins) => {
                        const selected =
                          activeEntry.minutes === mins &&
                          activeEntry.customTimeText === String(mins);
                        return (
                          <button
                            key={mins}
                            type="button"
                            data-testid={`time-chip-${mins}`}
                            aria-pressed={selected}
                            onClick={() => {
                              setStepError(null);
                              setActiveEntry((prev) => ({
                                ...prev,
                                minutes: mins,
                                customTimeText: String(mins),
                              }));
                            }}
                            className="btn-tactile min-h-[44px] min-w-[88px] flex-1 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-2 font-mono-num text-xs font-semibold transition-colors"
                            style={{
                              backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)',
                              borderColor: selected ? 'var(--accent-solid)' : 'var(--border-subtle)',
                              color: selected ? 'var(--accent-text)' : 'var(--text-primary)',
                            }}
                          >
                            {mins}m
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-1.5 p-0.5">
                      <label
                        htmlFor="custom-duration-input"
                        className="block text-xs font-medium"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        Custom time (minutes or &ldquo;1h 30&rdquo;)
                      </label>
                      <input
                        ref={timeInputRef}
                        id="custom-duration-input"
                        data-testid="custom-time-input"
                        type="text"
                        inputMode="numeric"
                        enterKeyHint="done"
                        value={activeEntry.customTimeText}
                        aria-invalid={Boolean(stepError)}
                        aria-describedby={stepError ? timeErrId : undefined}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setStepError(null);
                          const parsed = parseDurationMinutes(raw);
                          setActiveEntry((prev) => ({
                            ...prev,
                            customTimeText: raw,
                            minutes: parsed ?? prev.minutes,
                          }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitCurrentEntry('wrapup');
                          }
                        }}
                        placeholder="e.g. 45 or 1h 30"
                        className="font-mono-num w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] border px-3.5 py-2.5 text-sm"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: stepError ? 'var(--crimson-solid)' : 'var(--border-strong)',
                        }}
                      />
                      {entries.length > 0 && (!isQuizConnected || !isOnline) && (
                      <div
                        data-testid="wrapup-quiz-warning"
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          {!isOnline
                            ? 'You are offline — today cannot turn green without the AI check. Saving now keeps today pending until you reconnect before midnight.'
                            : 'AI quiz is not connected — today cannot turn green without the AI check. Saving now keeps today pending until you connect in Settings before midnight.'}
                        </span>
                      </div>
                    )}

                    {stepError && (
                        <p
                          id={timeErrId}
                          role="alert"
                          className="text-xs font-medium"
                          style={{ color: 'var(--crimson-text)' }}
                        >
                          {stepError}
                        </p>
                      )}
                    </div>

                    {exceedsTenHours && (
                      <div
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          Total logged time is over 10 hours ({totalMinutesPreview}m). Double-check for a typo — this never blocks saving.
                        </span>
                      </div>
                    )}
                  </motion.section>
                )}

                {step === 'wrapup' && (
                  <motion.section
                    key="step-wrapup"
                    {...stepMotionProps}
                    className="space-y-4 pb-4"
                    data-testid="step-5-wrapup"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2
                        ref={wrapupHeadingRef}
                        tabIndex={-1}
                        className="nimbus-step-heading font-semibold tracking-tight outline-none"
                      >
                        Wrap up today&apos;s log
                      </h2>
                      {entries.length < APP_CONFIG.understandingLog.maxEntriesPerDay && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntryId(null);
                            setActiveEntry(createEmptyEntry(lastUsedSkill));
                            goToStep('skill', -1);
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-control)] border border-dashed px-3 py-1.5 text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-strong)',
                          }}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Add topic
                        </button>
                      )}
                    </div>

                    {/* Entries summary list (BLIND: only topic, skill, rating, minutes) */}
                    <ul className="space-y-2" data-testid="wrapup-entries-list">
                      {entries.map((entry) => (
                        <li
                          key={entry.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3.5 py-2.5"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-xs sm:text-sm font-semibold break-words"
                              style={{ overflowWrap: 'anywhere' }}
                            >
                              {entry.topic}
                            </div>
                            <div
                              className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <span>{entry.skillTag}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-num">
                                {entry.rating}/5 {APP_CONFIG.understandingLog.ratings[entry.rating].word}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-num">{entry.minutes}m</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleEditSavedEntry(entry)}
                              aria-label={`Edit ${entry.topic}`}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-control)] border"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <Edit3 className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSavedEntry(entry.id)}
                              aria-label={`Remove ${entry.topic}`}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-control)] border"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>

                    {/* Gentle note for focus topics from yesterday not studied */}
                    {unstudiedFocusTopics.length > 0 && (
                      <div
                        className="rounded-[var(--radius-control)] border px-3.5 py-2.5 text-xs space-y-1"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                          Focus topics from yesterday not studied
                        </div>
                        <p className="text-xs break-words" style={{ color: 'var(--text-muted)' }}>
                          {unstudiedFocusTopics.map((f) => f.topic).join(' · ')}
                        </p>
                      </div>
                    )}

                    {/* Tomorrow's one big task */}
                    <div className="space-y-1.5 p-0.5">
                      <label
                        htmlFor="tomorrow-task-input"
                        className="block text-xs font-semibold"
                      >
                        Tomorrow&apos;s one big task (optional)
                      </label>
                      <input
                        id="tomorrow-task-input"
                        type="text"
                        value={tomorrowTask}
                        onChange={(e) => setTomorrowTask(e.target.value)}
                        placeholder="e.g. Deploy Terraform VPC module and verify NAT routing"
                        className="w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                        }}
                      />
                    </div>

                    {/* Focus topics for tomorrow (1 to 3 optional) */}
                    <div className="space-y-2 p-0.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <label htmlFor="focus-topic-add" className="font-semibold min-w-0">
                          Focus topics for tomorrow (optional, up to {APP_CONFIG.understandingLog.maxFocusTopicsPerDay})
                        </label>
                        <span
                          className="font-mono-num shrink-0 whitespace-nowrap"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {focusTopics.length}/{APP_CONFIG.understandingLog.maxFocusTopicsPerDay}
                        </span>
                      </div>

                      {focusTopics.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {focusTopics.map((ft) => (
                            <span
                              key={ft.id}
                              className="inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border px-2.5 py-1 text-xs font-medium"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                borderColor: 'var(--accent-solid)',
                                color: 'var(--accent-text)',
                              }}
                            >
                              <span className="break-words">{ft.topic}</span>
                              <button
                                type="button"
                                aria-label={`Remove focus topic ${ft.topic}`}
                                onClick={() =>
                                  setFocusTopics((prev) => prev.filter((f) => f.id !== ft.id))
                                }
                                className="compact-target opacity-80 hover:opacity-100 px-1"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      {focusTopics.length < APP_CONFIG.understandingLog.maxFocusTopicsPerDay && (
                        <>
                          {tomorrowFocusSuggestions.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {tomorrowFocusSuggestions
                                .filter((s) => !focusTopics.some((f) => f.topicKey === s.topicKey))
                                .map((s) => (
                                  <button
                                    key={s.topicKey}
                                    type="button"
                                    onClick={() => handleAddFocusTopic(s.topic, s.skillTag)}
                                    className="min-h-[36px] rounded-[var(--radius-chip)] border px-3 py-1 text-xs font-medium text-left break-words"
                                    style={{
                                      backgroundColor: 'var(--bg-canvas)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-secondary)',
                                    }}
                                  >
                                    + {s.topic}
                                  </button>
                                ))}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              id="focus-topic-add"
                              type="text"
                              maxLength={60}
                              value={newFocusText}
                              onChange={(e) => setNewFocusText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddFocusTopic(newFocusText);
                                }
                              }}
                              placeholder="Type a focus topic and press Enter"
                              className="flex-1 min-w-[180px] min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-strong)',
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => handleAddFocusTopic(newFocusText)}
                              className="min-h-[44px] shrink-0 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            >
                              Add
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Collapsed Job Hunt Today Section (separate from grade) */}
                    <div
                      className="rounded-[var(--radius-control)] border"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        aria-expanded={jobHuntOpen}
                        data-testid="toggle-job-hunt-section"
                        onClick={() => setJobHuntOpen((o) => !o)}
                        className="flex w-full min-h-[44px] items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 flex-1">
                          <Briefcase
                            className="h-4 w-4 shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                            aria-hidden="true"
                          />
                          <span className="text-xs font-semibold">Job hunt today</span>
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                            Does not change today&apos;s grade
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {totalJobHuntToday > 0 && (
                            <span
                              className="font-mono-num text-xs font-semibold"
                              style={{ color: 'var(--accent-text)' }}
                            >
                              {totalJobHuntToday}
                            </span>
                          )}
                          <ChevronDown
                            className={`h-4 w-4 transition-transform ${jobHuntOpen ? 'rotate-180' : ''}`}
                            style={{ color: 'var(--text-muted)' }}
                            aria-hidden="true"
                          />
                        </div>
                      </button>

                      {jobHuntOpen && (
                        <div
                          className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t p-3"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {PIPELINE_ACTION_META.map((item) => {
                            const val = jobHuntCounts[item.type];
                            return (
                              <div
                                key={item.type}
                                className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <span className="min-w-0 flex-1 font-medium break-words">
                                  {item.shortLabel}
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    aria-label={`Decrease ${item.label}`}
                                    disabled={val <= 0}
                                    onClick={() =>
                                      setJobHuntCounts((prev) => ({
                                        ...prev,
                                        [item.type]: Math.max(0, prev[item.type] - 1),
                                      }))
                                    }
                                    className="inline-flex h-9 w-9 items-center justify-center rounded-md border disabled:opacity-40"
                                    style={{ borderColor: 'var(--border-subtle)' }}
                                  >
                                    <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                  <span
                                    className="font-mono-num w-6 text-center text-xs font-semibold"
                                    data-testid={`job-hunt-count-${item.type}`}
                                  >
                                    {val}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`Increase ${item.label}`}
                                    data-testid={`job-hunt-inc-${item.type}`}
                                    onClick={() =>
                                      setJobHuntCounts((prev) => ({
                                        ...prev,
                                        [item.type]: Math.min(50, prev[item.type] + 1),
                                      }))
                                    }
                                    className="inline-flex h-9 w-9 items-center justify-center rounded-md border"
                                    style={{ borderColor: 'var(--border-subtle)' }}
                                  >
                                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {exceedsTenHours && (
                      <div
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          Total logged time is {totalMinutesPreview}m (over 10 hours). Double-check before saving.
                        </span>
                      </div>
                    )}

                    {entries.length > 0 && (!isQuizConnected || !isOnline) && (
                      <div
                        data-testid="wrapup-quiz-warning"
                        className="flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--amber-soft)',
                          borderColor: 'color-mix(in srgb, var(--amber-solid) 35%, transparent)',
                          color: 'var(--amber-text)',
                        }}
                      >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          {!isOnline
                            ? 'You are offline — today cannot turn green without the AI check. Saving now keeps today pending until you reconnect before midnight.'
                            : 'AI quiz is not connected — today cannot turn green without the AI check. Saving now keeps today pending until you connect in Settings before midnight.'}
                        </span>
                      </div>
                    )}

                    {stepError && (
                      <p
                        role="alert"
                        className="text-xs font-medium"
                        style={{ color: 'var(--crimson-text)' }}
                      >
                        {stepError}
                      </p>
                    )}
                  </motion.section>
                )}
              </div>

              {/* Sticky Step Action Bar — ALWAYS visible above blind footer & mobile keyboard */}
              {step !== 'skill' && (
                <div
                  data-testid="modal-sticky-action-bar"
                  className="shrink-0 border-t py-3"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    backgroundColor: 'var(--bg-elevated)',
                  }}
                >
                  {step === 'topic' && (
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => goToStep('skill', -1)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Back
                      </button>
                      <button
                        type="button"
                        data-testid="next-to-understanding"
                        onClick={handleAdvanceFromTopic}
                        className="btn-ink btn-tactile inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                      >
                        Rate understanding
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {step === 'rating' && (
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => goToStep('topic', -1)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Back
                      </button>
                      <button
                        type="button"
                        data-testid="next-to-time"
                        onClick={handleAdvanceFromUnderstanding}
                        className="btn-ink btn-tactile inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                      >
                        Set time
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {step === 'time' && (
                    <div className="ul-step4-actions">
                      <button
                        type="button"
                        onClick={() => goToStep('rating', -1)}
                        className="ul-step4-back inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Back
                      </button>
                      <button
                        type="button"
                        data-testid="add-another-topic"
                        disabled={
                          !editingEntryId &&
                          entries.length + 1 >= APP_CONFIG.understandingLog.maxEntriesPerDay
                        }
                        onClick={() => commitCurrentEntry('another')}
                        className="ul-step4-another inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border border-dashed px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add another topic
                      </button>
                      <button
                        type="button"
                        data-testid="finish-entry"
                        onClick={() => commitCurrentEntry('wrapup')}
                        className="ul-step4-finish btn-ink btn-tactile inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                      >
                        Finish
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {step === 'wrapup' && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {entries.length === 0 ? (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleMarkZeroDayRed}
                          data-testid="mark-zero-day-red-wrapup"
                          className="btn-tactile inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                          style={{
                            backgroundColor: 'var(--crimson-soft)',
                            borderColor: 'var(--crimson-solid)',
                            color: 'var(--crimson-text)',
                          }}
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Did nothing · Mark red
                        </button>
                      ) : (
                        <span
                          className="text-xs min-w-0"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Sealed after saving — ratings cannot be raised later.
                        </span>
                      )}

                      <button
                        type="button"
                        disabled={saving || entries.length === 0}
                        onClick={handleSaveDay}
                        data-testid="save-understanding-day"
                        className="btn-ink btn-primary-sheen btn-tactile inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2 text-sm font-semibold disabled:opacity-50"
                      >
                        {saving
                          ? 'Saving…'
                          : isQuizConnected && isOnline
                            ? 'Continue to AI check'
                            : 'Save as pending'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Persistent Blind Footer: ONLY total minutes, topic count, and floating padlock pill */}
        {!isSelectedDateLocked && (
          <div
            data-testid="blind-modal-footer"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 sm:px-6 text-xs"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
            }}
          >
            <div
              className="flex items-center gap-2.5 font-mono-num"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>{totalMinutesPreview}m logged</span>
              <span aria-hidden="true">·</span>
              <span>
                {topicCountPreview} {topicCountPreview === 1 ? 'topic' : 'topics'}
              </span>
            </div>

            <div
              data-testid="blind-grade-pill"
              className="blind-lock-float inline-flex items-center gap-1.5 rounded-[var(--radius-chip)] border px-3 py-1 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-secondary)',
              }}
            >
              <Lock
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: 'var(--accent-text)' }}
                aria-hidden="true"
              />
              <span>Grade hidden until you save</span>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export default CareerLogModal;
