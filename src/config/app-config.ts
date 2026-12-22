import type { CurrencyCode, UnderstandingRating, WeeklyTargets } from '../domain/types';
import { SCORING_CONFIG } from '../domain/scoring';

/**
 * Central editable configuration for all tunable Nimbus constants.
 * No magic numbers should be embedded inside domain or UI logic.
 */
export const APP_CONFIG = {
  /** App & backup metadata. */
  appVersion: '1.7.0',
  backupSchemaVersion: 4,

  /** Scale factor for integer minor-unit money arithmetic (cents / pesewas / kobo). */
  moneyMinorUnitFactor: 100,

  /** Currency lock policy (days from first set, and days after any subsequent change). */
  currencyLockDays: {
    initial: 60,
    subsequent: 30,
  },

  /** Allowed late-entry lookback windows in local calendar days (0 = strictly today only; past days are locked). */
  lateEntryWindows: {
    moneyDays: 0,
    careerDays: 0,
  },

  /** Daily Career cutoff time (device local time, HH:mm) and allowed Settings range. */
  careerCutoff: {
    defaultTime: '21:00',
    minTime: '18:00',
    maxTime: '23:00',
    stepMinutes: 30,
  },

  /** Default share of days until deadline required as green career days (1.0 = automatic days until deadline). */
  defaultGreensRatio: 1,

  /** Default career daily target hours and weekly rest tokens. */
  defaults: {
    dailyTargetHours: 4,
    restTokensPerWeek: 1,
    onboardingDeadlineOffsetDays: 90,
    minDeadlineOffsetDays: 7,
    minSkillTags: 4,
    maxSkillTags: 12,
  },

  /** Understanding Log (scoring v2) constants — zero magic numbers in domain or UI. */
  understandingLog: {
    greenThreshold: 75,
    gateCapScore: 74,
    sealAfterSave: true,
    defaultGuardMode: 'standard' as const,
    /** Standard gate holds if weak entries (effective <= 2) are >= 25% of total minutes. */
    standardGateWeakSharePercent: 25,
    /** Strict gate holds if any single entry with effective <= 2 took >= 30 minutes. */
    strictGateWeakEntryMinMinutes: 30,
    /** Minimum words required for explanation on rating 4 or 5. */
    explanationMinWords: 8,
    /** Minimum words required for "What is unclear?" on rating 1 or 2. */
    unclearMinWords: 4,
    defaultUnclearChipText: 'I cannot tell yet which part is unclear',
    topicMinChars: 3,
    topicMaxChars: 60,
    minEntryMinutes: 1,
    maxEntryMinutes: 600,
    maxEntriesPerDay: 12,
    maxFocusTopicsPerDay: 3,
    /** Gentle non-blocking sanity warning threshold for total daily minutes (10 hours). */
    dailyMinutesSanityWarning: 600,
    timeQuickChips: [15, 30, 45, 60, 90, 120] as readonly number[],
    /** Skill mastery recency window and untouched attention threshold. */
    masteryRecentRatingsCount: 10,
    skillUntouchedAttentionDays: 5,
    /** Open question stuck threshold in local calendar days. */
    openQuestionStuckDays: 3,
    /** Re-rate intervals in days for entries with effective rating 4 or 5. */
    reRateIntervalsDays: [3, 10] as readonly number[],
    /** Calibration window and overconfidence advice threshold. */
    calibrationWindowSize: 10,
    calibrationOverconfidentThreshold: 0.5,
    /** Rating scale definitions and counted minute shares (integer percent 0..100). */
    ratings: {
      1: {
        rating: 1 as UnderstandingRating,
        word: 'Lost',
        meaning: 'I could not follow it.',
        sharePercent: 0,
      },
      2: {
        rating: 2 as UnderstandingRating,
        word: 'Foggy',
        meaning: 'I recognise it but cannot explain it.',
        sharePercent: 25,
      },
      3: {
        rating: 3 as UnderstandingRating,
        word: 'With notes',
        meaning: 'I can explain it using my notes.',
        sharePercent: 60,
      },
      4: {
        rating: 4 as UnderstandingRating,
        word: 'No notes',
        meaning: 'I can explain it from memory.',
        sharePercent: 90,
      },
      5: {
        rating: 5 as UnderstandingRating,
        word: 'Hands-on',
        meaning: 'I did it without a guide and can show proof.',
        sharePercent: 100,
      },
    } as Record<
      UnderstandingRating,
      {
        rating: UnderstandingRating;
        word: string;
        meaning: string;
        sharePercent: number;
      }
    >,
    /** Clipboard prompt template for stuck Open Questions (3+ days open). Zero API calls. */
    unstuckPromptTemplate:
      'I am studying "{{topic}}" and I am stuck on this part: "{{unclear}}". Please explain it simply, give me one clear everyday analogy, and then ask me 5 short questions one at a time without revealing the answers until I respond.',
  },

  /** AI Quiz (scoring v3) constants — zero magic numbers in domain, Lambda, or UI. */
  aiQuiz: {
    promptVersion: 'v2.0.0',
    weights: {
      self: 35,
      quiz: 65,
      denominator: 100,
    },
    greenThreshold: 75,
    gateCapScore: 74,
    unavailableCapScore: 74,
    topicGateMinQuestions: 2,
    topicGateMinPercent: 50,
    topicBankedMinPercent: 70,
    minCountedQuestionsOverall: 3,
    maxQuestionsPerDay: 8,
    maxTopicsQuizzed: 8,
    minQuestionsPerQuizzedTopic: 2,
    minQuestionsPerQuizzedTopicWhenMany: 1,
    questionCountByMinutes: {
      under45: 3,
      under90: 4,
      atLeast90: 5,
    },
    unquizzedTopicRatingCap: 3 as UnderstandingRating,
    maxDisputesPerDay: 2,
    maxGenerationAttemptsPerDay: 5,
    maxHistoryStemsPerTopic: 40,
    historyStemMaxChars: 160,
    similarityThreshold: 0.6,
    maxQuestionChars: 400,
    maxModelAnswerChars: 900,
    maxAnswerInputChars: 1500,
    answerAutosaveDebounceMs: 400,
    requestTimeoutMs: 40_000,
    stillWorkingNoticeMs: 12_000,
    retryJitterMinMs: 400,
    retryJitterMaxMs: 1200,
    dailyGenerateLimit: 8,
    dailyGradeLimit: 10,
    defaultBlockPaste: true,
    overconfidentMinSelfRating: 4 as UnderstandingRating,
    overconfidentMaxTopicPercent: 50,
    strongCheckMinPercent: 85,
  },

  /** Weekly Job-Hunt Target defaults (tracked independently from daily understanding grade). */
  weeklyTargets: {
    applications: 5,
    outreach: 3,
    githubPublish: 2,
    cvUpdate: 1,
    interviewPrep: 2,
    contentPost: 1,
  } as WeeklyTargets,

  /** Auto-dismiss duration (ms) for informational status toasts (log confirmations, etc.). */
  toastAutoDismissMs: 3500,

  /** Number of days between gentle local JSON backup reminders (configurable in Settings). */
  backupReminderDays: 7,
  backupReminderOptions: [7, 14, 30] as readonly number[],

  /** Daily spending cap ring visual threshold ratios (spent / cap). */
  dailyCapThresholds: {
    amberRatio: 0.75,
    redRatio: 1.0,
  },

  /**
   * Money leak detection: minimum number of small expenses in the same category
   * within a single week, and the per-currency ceiling defining a "small" expense.
   */
  moneyLeaks: {
    minCountPerWeek: 3,
    smallExpenseThresholdByCurrency: {
      GHS: 100,
      USD: 15,
      EUR: 15,
      GBP: 12,
      NGN: 10000,
      KES: 1000,
      ZAR: 200,
      CAD: 20,
    } as Record<CurrencyCode, number>,
  },

  /** Thresholds used by the rule-based advice engine. */
  adviceThresholds: {
    wantSharePercent: 35,
    savingsMinPercentOfIncome: 10,
    noPipelineActionDays: 3,
    careerHighHoursRatio: 0.75,
    careerLowOutputMax: 6,
    greenStreakMilestones: [14, 7, 3] as readonly number[],
    consecutiveRedsAlert: 2,
    minStreakBeforeFirstRed: 2,
  },

  /** Priority ranks (lower number = higher priority) when multiple advice rules fire. */
  advicePriority: {
    moneyDay: [
      'money_wallet_unknown',
      'money_over_cap',
      'money_loss_day',
      'money_want_high',
      'money_no_income_day',
      'money_savings_low',
      'money_no_spend_day',
      'money_profit_day',
    ] as const,
    moneyWeek: [
      'money_leaks_week',
      'money_week_vs_last_week',
    ] as const,
    moneyMonth: ['money_month_biggest_category'] as const,
    moneyYear: ['money_year_summary'] as const,
    careerDay: [
      'career_at_risk',
      'career_gate_held',
      'career_ai_overconfident',
      'career_ai_topic_weak',
      'career_ai_check_unavailable',
      'career_two_reds',
      'career_first_red_after_streak',
      'career_hours_without_understanding',
      'career_high_hours_low_output',
      'career_ai_strong_check',
      'career_green_streak_milestone',
      'career_pace_behind',
      'career_open_question_stuck',
      'career_overconfident_calibration',
      'career_no_pipeline_3_days',
      'career_pipeline_behind_week',
      'career_pipeline_week_done',
      'career_weakest_pillar',
      'career_pace_on_track',
    ] as const,
    careerWeek: ['career_week_summary'] as const,
    careerMonth: ['career_month_summary'] as const,
    careerYear: ['career_year_summary'] as const,
  },

  /** Maximum number of ended periods to backfill advice for after a long absence. */
  adviceCatchUpCaps: {
    maxWeeks: 8,
    maxMonths: 3,
    maxYears: 1,
  },

  /** XP awards (idempotent per day), 5-level thresholds, and badge thresholds. */
  progression: {
    xpAwards: {
      moneyDayClosed: 10,
      moneyNoSpendBonus: 5,
      careerDayLogged: 15,
      careerGreenBonus: 15,
    },
    levels: [
      { level: 1 as const, name: 'Foundation', minXp: 0 },
      { level: 2 as const, name: 'Builder', minXp: 150 },
      { level: 3 as const, name: 'Operator', minXp: 450 },
      { level: 4 as const, name: 'Engineer', minXp: 1000 },
      { level: 5 as const, name: 'Architect', minXp: 2000 },
    ],
    badges: {
      streakTargetDays: 7,
      profitWeekMinClosedDays: 4,
      greensMilestoneCount: 7,
    },
    starterWeekDays: 7,
  },

  /** Re-export of the single authoritative Career scoring config. */
  scoring: SCORING_CONFIG,
} as const;
