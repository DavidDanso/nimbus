export type CurrencyCode =
  | 'GHS'
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'NGN'
  | 'KES'
  | 'ZAR'
  | 'CAD';

export type ThemePreference = 'light' | 'dark' | 'system';

export type MotionLevel = 'full' | 'subtle' | 'off';

export type ExpenseType = 'need' | 'want' | 'savings';

export type ActivityMode = 'build' | 'practice' | 'study';

export type ArtifactType =
  | 'repo_commit'
  | 'deployed_resource'
  | 'lab_completed'
  | 'written_document'
  | 'screenshot'
  | 'application_sent';

export type AdviceTone = 'positive' | 'neutral' | 'caution';

export interface AdviceNote {
  ruleId: string;
  variantIndex: number;
  headline: string;
  message: string;
  nextAction: string;
  tone: AdviceTone;
}

export type BadgeId =
  | 'first_day_closed'
  | 'seven_day_streak'
  | 'first_profit_week'
  | 'first_green'
  | 'seven_greens'
  | 'comeback';

export type MilestoneMomentId =
  | 'first_green'
  | 'seven_greens'
  | 'first_profit_week'
  | 'goal_completion';

export interface StarterChecklist {
  firstExpense: boolean;
  firstDayClosed: boolean;
  goalSet: boolean;
  firstCareerDay: boolean;
  usedTomorrowTask: boolean;
  viewedHistory: boolean;
  exportedBackup: boolean;
}

export type GuardMode = 'standard' | 'strict';

export type UnderstandingRating = 1 | 2 | 3 | 4 | 5;

export type PipelineActionType =
  | 'applications'
  | 'outreach'
  | 'githubPublish'
  | 'cvUpdate'
  | 'interviewPrep'
  | 'contentPost';

export interface WeeklyTargets {
  applications: number;
  outreach: number;
  githubPublish: number;
  cvUpdate: number;
  interviewPrep: number;
  contentPost: number;
}

export interface LearningEntry {
  id: string;
  skillTag: string;
  topic: string;
  topicKey: string;
  rating: UnderstandingRating;
  minutes: number;
  /** Required (8+ words) for rating 4 or 5 to keep full rating; otherwise counts as 3. */
  explanation?: string;
  /** Required (URL or non-empty note) for rating 5 to keep 5; otherwise counts as 4. */
  proofLink?: string;
  proofNote?: string;
  /** Required (4+ words) for rating 1 or 2; creates/updates an Open question. */
  unclearText?: string;
  /** Optional link to yesterday's FocusTopic id (triggers gate rule b if effectiveRating <= 2). */
  focusTopicId?: string;
  /** Optional link to an existing OpenQuestion id (resolves it if effectiveRating >= 3). */
  openQuestionId?: string;
}

export interface EvaluatedLearningEntry extends LearningEntry {
  effectiveRating: UnderstandingRating;
  downgradeReason: string | null;
  countedSharePercent: number;
  qualityMinutes: number;
}

export interface UnderstandingGateResult {
  held: boolean;
  reasons: string[];
  triggeringTopics: string[];
}

export interface FocusTopic {
  id: string;
  skillTag: string;
  topic: string;
  topicKey: string;
  sourceOpenQuestionId?: string;
}

export interface OpenQuestion {
  id: string;
  goalId: string;
  skillTag: string;
  topic: string;
  topicKey: string;
  text: string;
  createdDate: string; // YYYY-MM-DD
  status: 'open' | 'resolved';
  resolvedDate: string | null;
  sourceEntryId: string;
  demo?: boolean;
}

export type ReRateAnswer = 'yes' | 'mostly' | 'no';

export interface ReRateRecord {
  id: string;
  goalId: string;
  skillTag: string;
  topic: string;
  topicKey: string;
  entryId: string;
  originalRating: 4 | 5;
  intervalDays: number; // e.g. 3 or 10
  createdDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
  status: 'due' | 'done' | 'skipped';
  answer: ReRateAnswer | null;
  doneDate: string | null;
  demo?: boolean;
}

export interface PipelineLog {
  id: string;
  date: string; // YYYY-MM-DD
  type: PipelineActionType;
  count: number;
  demo?: boolean;
}

export interface Settings {
  id: 'default';
  onboardingCompleted: boolean;
  createdAt: string; // YYYY-MM-DD local date
  currency: CurrencyCode;
  currencyFirstSetAt: string; // YYYY-MM-DD
  currencyLastChangedAt: string | null; // YYYY-MM-DD
  dailyCap: number | null;
  restTokensPerWeek: number; // default 1, 0 = strict mode
  careerCutoffTime?: string; // optional "HH:mm" local cutoff time (default "21:00")
  guardMode?: GuardMode; // optional "standard" | "strict" (default "standard")
  weeklyTargets?: WeeklyTargets; // optional weekly job-hunt targets
  theme: ThemePreference;
  motionLevel?: MotionLevel;
  sound: boolean; // off by default
  /** Studio soundscape during the Money Close-Day vault ritual (default true when omitted). */
  closeDaySound?: boolean;
  /** Real-life falling & stacking winter snowfall overlay across pages (default true when omitted). */
  snowfall?: boolean;
  xp: number;
  level: 1 | 2 | 3 | 4 | 5;
  lastBackupAt: string | null; // YYYY-MM-DD
  /** Optional user-configured backup reminder interval in days (defaults to APP_CONFIG.backupReminderDays = 7). */
  backupReminderDays?: number;
  starterChecklist: StarterChecklist;
  lastAdviceVariantByRule: Record<string, number>;
  xpAwardedMoneyDates: string[];
  xpAwardedCareerDates: string[];
  lastCareerSkillTag?: string;
  lastCareerMode?: ActivityMode;
  demoPreStartDate?: string | null;
  celebratedMilestones?: MilestoneMomentId[];
  /** One-time safety banner shown once after upgrading an existing DB to schema v4. */
  v4UpgradeBackupBannerPending?: boolean;
  /** AI Quiz closed-book paste blocking (default true). */
  aiQuizBlockPaste?: boolean;
  /** Whether the one-time Dashboard "connect AI quiz" banner was dismissed. */
  aiQuizBannerDismissed?: boolean;
  /** Cached model name returned by /v1/health. */
  aiQuizLastModel?: string | null;
  /** Cached daily usage summary returned by /v1/health or quiz endpoints. */
  aiQuizLastUsage?: QuizUsageSummary | null;
}

export type AiQuizStatus = 'graded' | 'unavailable' | 'incomplete';

export type QuizSessionStatus =
  | 'idle'
  | 'generating'
  | 'ready'
  | 'answering'
  | 'submitting'
  | 'grading'
  | 'done'
  | 'failed'
  | 'unavailable';

export interface QuizUsageSummary {
  date?: string;
  generateUsed: number;
  generateLimit: number;
  gradeUsed: number;
  gradeLimit: number;
}

export interface QuizRubricPoint {
  point: string;
  weight: number;
}

export interface QuizQuestion {
  id: string;
  topicKey: string;
  topic: string;
  skillTag: string;
  angle: string;
  type: string;
  text: string;
  modelAnswer: string;
  rubric: QuizRubricPoint[];
  commonMistake: string;
}

export interface QuizAnswerEntry {
  questionId: string;
  answer: string;
  dontKnow: boolean;
  updatedAt: string;
}

export interface QuizQuestionGrade {
  questionId: string;
  topicKey: string;
  score: 0 | 1 | 2 | 3;
  keyPointsHit: string[];
  keyPointsMissed: string[];
  misconception: string | null;
  feedback: string;
  improveHint: string;
  disputeLikely?: boolean;
  scoredLocally?: boolean;
}

export interface QuizDisputeRecord {
  questionId: string;
  reason?: string;
  disputedAt: string;
}

export interface QuizTopicResult {
  topicKey: string;
  topic: string;
  skillTag: string;
  minutes: number;
  selfRating: UnderstandingRating;
  countedQuestions: number;
  disputedQuestions: number;
  scoreSum: number;
  maxScore: number;
  topicPercent: number | null;
  banked: boolean;
  heldByGate: boolean;
  summary?: string;
}

export interface QuizSession {
  id: string;
  date: string; // YYYY-MM-DD
  goalId: string;
  status: QuizSessionStatus;
  startedAt: string; // ISO timestamp
  deadlineAt: string; // ISO timestamp of next local midnight after startedAt
  updatedAt: string; // ISO timestamp
  submittedAt?: string | null;
  gradedAt?: string | null;
  generationAttempts: number;
  lastError?: string | null;
  model?: string | null;
  promptVersion?: string | null;
  questions: QuizQuestion[];
  answers: Record<string, QuizAnswerEntry>;
  grades: QuizQuestionGrade[];
  topicSummaries: Record<string, string>;
  overallNote?: string | null;
  disputes: QuizDisputeRecord[];
  usage?: QuizUsageSummary | null;
  demo?: boolean;
}

export interface SecretRecord {
  key: string;
  value: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  color: string;
  defaultType: ExpenseType;
  isCustom: boolean;
  isSystem?: boolean;
}

export interface IncomeEntry {
  id: string;
  amount: number;
  source?: string;
  currency: CurrencyCode;
  createdAt: string;
}

export interface ExpenseEntry {
  id: string;
  amount: number;
  categoryId: string;
  type: ExpenseType;
  note?: string;
  currency: CurrencyCode;
  isUnknown?: boolean;
  createdAt: string;
}

export interface MoneyDay {
  date: string; // YYYY-MM-DD
  currency: CurrencyCode;
  incomes: IncomeEntry[];
  expenses: ExpenseEntry[];
  closed: boolean;
  isNoSpend: boolean;
  closingBalance: number | null;
  unknownAmount: number | null;
  lateEntry: boolean;
  advice: AdviceNote | null;
  demo?: boolean;
}

export interface GoalExtension {
  date: string; // YYYY-MM-DD
  type: 'deadline_extended' | 'target_raised';
  previousValue: string | number;
  newValue: string | number;
}

export interface Goal {
  id: string;
  jobTitle: string;
  startDate: string; // YYYY-MM-DD
  createdAt?: string; // ISO timestamp when goal was created (optional for legacy records)
  deadline: string; // YYYY-MM-DD
  dailyTargetHours: number;
  greensNeeded: number;
  skillTags: string[];
  status: 'active' | 'completed' | 'archived';
  completedAt: string | null;
  extensions: GoalExtension[];
}

export interface CareerActivity {
  id: string;
  skillTag: string;
  mode: ActivityMode;
  minutes: number;
  description: string;
}

export interface PipelineActions {
  applications: number;
  cvUpdate: boolean;
  githubPublish: boolean;
  outreach: number;
  interviewPrep: boolean;
  contentPost: boolean;
}

export interface ScoreBreakdown {
  execution: number;
  skillDepth: number;
  pipeline: number;
  specificity: number;
  reasons: {
    execution: string;
    skillDepth: string;
    pipeline: string;
    specificity: string;
  };
  missedPoints: string[];
}

export interface GoalDay {
  date: string; // YYYY-MM-DD
  goalId: string;
  activities: CareerActivity[];
  pipelineActions: PipelineActions;
  committedTaskText: string | null;
  committedTaskDone: 'yes' | 'partly' | 'no' | null;
  proofLinks: string[];
  proofNote: string;
  artifactTypes: ArtifactType[];
  tomorrowTask: string;
  score: number;
  breakdown: ScoreBreakdown;
  result: 'green' | 'red' | 'rest' | 'pendingQuiz';
  lateEntry: boolean;
  advice: AdviceNote | null;
  demo?: boolean;
  /** 1 (or omitted) = legacy 4-pillar scoring; 2 = Understanding Log; 3 = AI Quiz blended scoring. */
  scoringVersion?: 1 | 2 | 3;
  /** Understanding Log (v2/v3) evaluated entries. */
  entries?: EvaluatedLearningEntry[];
  /** Understanding Log (v2/v3) uncapped floor learning grade (0-100). */
  learningGrade?: number;
  /** Understanding Log (v2/v3) final score after gates (0-100). */
  finalScore?: number;
  /** Understanding Log (v2/v3) total quality-weighted minutes. */
  qualityMinutes?: number;
  /** Understanding Log (v2/v3) gate status & reasons. */
  gate?: UnderstandingGateResult;
  /** Optional 1-3 focus topics carried forward to tomorrow's Step 2 suggestions. */
  focusTopics?: FocusTopic[];
  /** Whether the day has been sealed after first save (downgrade-only revisions). */
  sealed?: boolean;
  /** AI Quiz (v3) self-assessment grade L (0-100). */
  selfGrade?: number;
  /** AI Quiz (v3) overall quiz percentage Q (0-100) or null if unavailable/incomplete. */
  quizPercent?: number | null;
  /** AI Quiz (v3) per-topic quiz results. */
  perTopic?: QuizTopicResult[];
  /** AI Quiz (v3) completion/fallback status. */
  aiStatus?: AiQuizStatus;
  /** AI Quiz (v3) overall coach note or unavailable/incomplete fallback note. */
  aiNote?: string | null;
  /** AI Quiz (v3) scoring weights used for this day (e.g. { self: 35, quiz: 65 }). */
  weights?: { self: number; quiz: number };
  /** AI Quiz (v3) Gemini model id used. */
  model?: string | null;
  /** AI Quiz (v3) prompt version used. */
  promptVersion?: string | null;
  /** AI Quiz (v3) linked QuizSession id. */
  quizSessionId?: string | null;
  /** ISO timestamp of local midnight deadline for pendingQuiz finalization. */
  pendingDeadlineAt?: string | null;
  /** Topic keys that were not quizzed (capped at effective rating 3 in self grade). */
  unquizzedTopicKeys?: string[];
}

export interface PeriodAdvice {
  id: string; // `${feature}:${type}:${periodKey}`
  feature: 'money' | 'career';
  type: 'week' | 'month' | 'year';
  periodKey: string;
  advice: AdviceNote;
  createdAt: string;
  demo?: boolean;
}

export interface Badge {
  id: BadgeId;
  earnedAt: string;
}

export type BudgetPeriod = 'day' | 'week' | 'month';

export interface BudgetRecord {
  /** Primary key: `${period}:${periodKey}` (e.g. `day:2026-12-06`, `week:2026-W49`, `month:2026-12`) */
  id: string;
  period: BudgetPeriod;
  /** Local date `YYYY-MM-DD`, ISO week `YYYY-Www`, or month `YYYY-MM` */
  periodKey: string;
  amount: number;
  currency: CurrencyCode;
  /** Local YYYY-MM-DD when first set (anchors the 2-day edit window for week/month) */
  setOnDate: string;
  setAt: string;
  updatedAt?: string;
  demo?: boolean;
}

export interface CareerDraft {
  date: string; // YYYY-MM-DD (primary key)
  goalId: string;
  activities: CareerActivity[];
  pipelineActions: PipelineActions;
  committedTaskDone: 'yes' | 'partly' | 'no' | null;
  proofLinksText: string;
  proofNote: string;
  artifactTypes: ArtifactType[];
  tomorrowTask: string;
  updatedAt: string;
  /** Understanding Log (v2) draft state */
  draftVersion?: 2;
  entries?: LearningEntry[];
  currentStep?: 'skill' | 'topic' | 'rating' | 'time' | 'wrapup';
  activeEntryIndex?: number | null;
  activeEntryDraft?: Partial<LearningEntry>;
  focusTopics?: FocusTopic[];
  jobHuntCounts?: Partial<Record<PipelineActionType, number>>;
}
