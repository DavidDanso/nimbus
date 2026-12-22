import { APP_CONFIG } from '../config/app-config';
import { SUPPORTED_CURRENCIES } from './currencies';
import { isValidCareerCutoffTime } from './day-status';
import type {
  Badge,
  BudgetRecord,
  Category,
  CurrencyCode,
  Goal,
  GoalDay,
  MoneyDay,
  OpenQuestion,
  PeriodAdvice,
  PipelineLog,
  QuizSession,
  ReRateRecord,
  Settings,
} from './types';

export interface NimbusBackupPayload {
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  tables: {
    settings: Settings[];
    categories: Category[];
    moneyDays: MoneyDay[];
    goals: Goal[];
    goalDays: GoalDay[];
    periodAdvice: PeriodAdvice[];
    badges: Badge[];
    budgets?: BudgetRecord[];
    openQuestions?: OpenQuestion[];
    reRates?: ReRateRecord[];
    pipelineLogs?: PipelineLog[];
    quizSessions?: QuizSession[];
  };
}

export interface BackupPreview {
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  moneyDaysCount: number;
  careerDaysCount: number;
  goalsCount: number;
  categoriesCount: number;
  badgesCount: number;
  periodAdviceCount: number;
  budgetsCount: number;
  openQuestionsCount: number;
  reRatesCount: number;
  pipelineLogsCount: number;
  quizSessionsCount: number;
}

export type BackupValidationResult =
  | { ok: true; payload: NimbusBackupPayload; preview: BackupPreview }
  | { ok: false; error: string };

const VALID_CURRENCIES = new Set<string>(SUPPORTED_CURRENCIES.map((c) => c.code));
const VALID_MOTION_LEVELS = new Set<string>(['full', 'subtle', 'off']);
const VALID_GUARD_MODES = new Set<string>(['standard', 'strict']);
const VALID_PIPELINE_TYPES = new Set<string>([
  'applications',
  'outreach',
  'githubPublish',
  'cvUpdate',
  'interviewPrep',
  'contentPost',
]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds a clean backup payload excluding any dev-only `demo: true` records.
 */
export function buildBackupPayload(params: {
  settings: Settings[];
  categories: Category[];
  moneyDays: MoneyDay[];
  goals: Goal[];
  goalDays: GoalDay[];
  periodAdvice: PeriodAdvice[];
  badges: Badge[];
  budgets?: BudgetRecord[];
  openQuestions?: OpenQuestion[];
  reRates?: ReRateRecord[];
  pipelineLogs?: PipelineLog[];
  quizSessions?: QuizSession[];
  exportedAt?: string;
}): NimbusBackupPayload {
  return {
    schemaVersion: APP_CONFIG.backupSchemaVersion,
    appVersion: APP_CONFIG.appVersion,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    tables: {
      settings: params.settings,
      categories: params.categories,
      moneyDays: params.moneyDays.filter((d) => d.demo !== true),
      goals: params.goals,
      goalDays: params.goalDays.filter((d) => d.demo !== true),
      periodAdvice: params.periodAdvice.filter((p) => p.demo !== true),
      badges: params.badges,
      budgets: (params.budgets ?? []).filter((b) => b.demo !== true),
      openQuestions: (params.openQuestions ?? []).filter((q) => q.demo !== true),
      reRates: (params.reRates ?? []).filter((r) => r.demo !== true),
      pipelineLogs: (params.pipelineLogs ?? []).filter((p) => p.demo !== true),
      quizSessions: (params.quizSessions ?? []).filter((s) => s.demo !== true),
    },
  };
}

/**
 * Hand-written zero-dependency validator for Nimbus JSON backup files.
 * Rejects malformed JSON, unsupported schema versions, missing tables, and corrupted rows
 * before any database mutation begins.
 */
export function validateBackupJson(rawText: string): BackupValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: 'This file is not valid JSON. Choose an unmodified Nimbus backup file.',
    };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: 'Backup file root must be a JSON object.' };
  }

  const schemaVersion = parsed.schemaVersion;
  if (
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1 ||
    schemaVersion > APP_CONFIG.backupSchemaVersion
  ) {
    return {
      ok: false,
      error: `Unsupported backup schema version (${String(schemaVersion)}). Expected version 1 to ${APP_CONFIG.backupSchemaVersion}.`,
    };
  }

  if (typeof parsed.exportedAt !== 'string' || !parsed.exportedAt.trim()) {
    return { ok: false, error: 'Backup file is missing exportedAt timestamp.' };
  }

  if (!isRecord(parsed.tables)) {
    return { ok: false, error: 'Backup file is missing its tables section.' };
  }

  const tables = parsed.tables;
  const requiredTables = [
    'settings',
    'categories',
    'moneyDays',
    'goals',
    'goalDays',
    'periodAdvice',
    'badges',
  ] as const;

  for (const name of requiredTables) {
    if (!Array.isArray(tables[name])) {
      return {
        ok: false,
        error: `Backup file is missing a valid "${name}" table array.`,
      };
    }
  }

  // Validate settings singleton
  const settingsArr = tables.settings as unknown[];
  if (settingsArr.length === 0 || !isRecord(settingsArr[0])) {
    return { ok: false, error: 'Backup file must contain a valid settings record.' };
  }
  const firstSettings = settingsArr[0];
  if (
    firstSettings.id !== 'default' ||
    typeof firstSettings.currency !== 'string' ||
    !VALID_CURRENCIES.has(firstSettings.currency)
  ) {
    return {
      ok: false,
      error: 'Backup settings record is invalid or uses an unsupported currency.',
    };
  }
  if (
    firstSettings.motionLevel !== undefined &&
    (typeof firstSettings.motionLevel !== 'string' ||
      !VALID_MOTION_LEVELS.has(firstSettings.motionLevel))
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid motionLevel value.',
    };
  }
  if (
    firstSettings.backupReminderDays !== undefined &&
    (typeof firstSettings.backupReminderDays !== 'number' ||
      !Number.isInteger(firstSettings.backupReminderDays) ||
      firstSettings.backupReminderDays < 1 ||
      firstSettings.backupReminderDays > 365)
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid backupReminderDays value.',
    };
  }
  if (
    firstSettings.careerCutoffTime !== undefined &&
    firstSettings.careerCutoffTime !== null &&
    (typeof firstSettings.careerCutoffTime !== 'string' ||
      !isValidCareerCutoffTime(firstSettings.careerCutoffTime))
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid careerCutoffTime value.',
    };
  }
  if (
    firstSettings.guardMode !== undefined &&
    firstSettings.guardMode !== null &&
    (typeof firstSettings.guardMode !== 'string' ||
      !VALID_GUARD_MODES.has(firstSettings.guardMode))
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid guardMode value.',
    };
  }
  if (
    firstSettings.weeklyTargets !== undefined &&
    firstSettings.weeklyTargets !== null &&
    !isRecord(firstSettings.weeklyTargets)
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid weeklyTargets value.',
    };
  }
  if (
    firstSettings.v4UpgradeBackupBannerPending !== undefined &&
    typeof firstSettings.v4UpgradeBackupBannerPending !== 'boolean'
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid v4UpgradeBackupBannerPending value.',
    };
  }
  if (
    firstSettings.aiQuizBlockPaste !== undefined &&
    typeof firstSettings.aiQuizBlockPaste !== 'boolean'
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid aiQuizBlockPaste value.',
    };
  }
  if (
    firstSettings.aiQuizBannerDismissed !== undefined &&
    typeof firstSettings.aiQuizBannerDismissed !== 'boolean'
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid aiQuizBannerDismissed value.',
    };
  }
  if (
    firstSettings.closeDaySound !== undefined &&
    typeof firstSettings.closeDaySound !== 'boolean'
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid closeDaySound value.',
    };
  }
  if (
    firstSettings.snowfall !== undefined &&
    typeof firstSettings.snowfall !== 'boolean'
  ) {
    return {
      ok: false,
      error: 'Backup settings record has an invalid snowfall value.',
    };
  }

  // Validate categories
  for (const cat of tables.categories as unknown[]) {
    if (
      !isRecord(cat) ||
      typeof cat.id !== 'string' ||
      typeof cat.name !== 'string'
    ) {
      return { ok: false, error: 'Backup contains an invalid category entry.' };
    }
  }

  // Validate moneyDays
  for (const mDay of tables.moneyDays as unknown[]) {
    if (
      !isRecord(mDay) ||
      typeof mDay.date !== 'string' ||
      !DATE_PATTERN.test(mDay.date) ||
      !Array.isArray(mDay.incomes) ||
      !Array.isArray(mDay.expenses) ||
      typeof mDay.currency !== 'string' ||
      !VALID_CURRENCIES.has(mDay.currency as CurrencyCode)
    ) {
      return {
        ok: false,
        error: 'Backup contains a corrupted MoneyDay record.',
      };
    }
  }

  // Validate goals
  for (const goal of tables.goals as unknown[]) {
    if (
      !isRecord(goal) ||
      typeof goal.id !== 'string' ||
      typeof goal.jobTitle !== 'string' ||
      typeof goal.deadline !== 'string' ||
      !DATE_PATTERN.test(goal.deadline) ||
      !Array.isArray(goal.skillTags)
    ) {
      return { ok: false, error: 'Backup contains a corrupted Goal record.' };
    }
  }

  // Validate goalDays
  for (const gDay of tables.goalDays as unknown[]) {
    if (
      !isRecord(gDay) ||
      typeof gDay.date !== 'string' ||
      !DATE_PATTERN.test(gDay.date) ||
      typeof gDay.goalId !== 'string' ||
      !Array.isArray(gDay.activities)
    ) {
      return {
        ok: false,
        error: 'Backup contains a corrupted GoalDay record.',
      };
    }
  }

  // Validate periodAdvice & badges
  for (const pa of tables.periodAdvice as unknown[]) {
    if (!isRecord(pa) || typeof pa.id !== 'string' || !isRecord(pa.advice)) {
      return { ok: false, error: 'Backup contains a corrupted PeriodAdvice record.' };
    }
  }
  for (const badge of tables.badges as unknown[]) {
    if (!isRecord(badge) || typeof badge.id !== 'string') {
      return { ok: false, error: 'Backup contains a corrupted Badge record.' };
    }
  }

  // Optional budgets table (backward-compatible with older backups)
  let validatedBudgets: BudgetRecord[] = [];
  if (tables.budgets !== undefined) {
    if (!Array.isArray(tables.budgets)) {
      return { ok: false, error: 'Backup contains an invalid "budgets" table.' };
    }
    const validPeriods = new Set(['day', 'week', 'month']);
    for (const b of tables.budgets as unknown[]) {
      if (
        !isRecord(b) ||
        typeof b.id !== 'string' ||
        typeof b.period !== 'string' ||
        !validPeriods.has(b.period) ||
        typeof b.periodKey !== 'string' ||
        typeof b.amount !== 'number' ||
        !Number.isFinite(b.amount) ||
        b.amount <= 0 ||
        typeof b.currency !== 'string' ||
        !VALID_CURRENCIES.has(b.currency) ||
        typeof b.setOnDate !== 'string' ||
        !DATE_PATTERN.test(b.setOnDate)
      ) {
        return { ok: false, error: 'Backup contains a corrupted Budget record.' };
      }
    }
    validatedBudgets = tables.budgets as BudgetRecord[];
  }

  // Optional v2 Understanding Log tables (backward-compatible with v1/v2 backups)
  let validatedOpenQuestions: OpenQuestion[] = [];
  if (tables.openQuestions !== undefined) {
    if (!Array.isArray(tables.openQuestions)) {
      return { ok: false, error: 'Backup contains an invalid "openQuestions" table.' };
    }
    for (const q of tables.openQuestions as unknown[]) {
      if (
        !isRecord(q) ||
        typeof q.id !== 'string' ||
        typeof q.goalId !== 'string' ||
        typeof q.topic !== 'string' ||
        typeof q.topicKey !== 'string' ||
        typeof q.text !== 'string' ||
        typeof q.createdDate !== 'string' ||
        !DATE_PATTERN.test(q.createdDate) ||
        (q.status !== 'open' && q.status !== 'resolved')
      ) {
        return { ok: false, error: 'Backup contains a corrupted OpenQuestion record.' };
      }
    }
    validatedOpenQuestions = tables.openQuestions as OpenQuestion[];
  }

  let validatedReRates: ReRateRecord[] = [];
  if (tables.reRates !== undefined) {
    if (!Array.isArray(tables.reRates)) {
      return { ok: false, error: 'Backup contains an invalid "reRates" table.' };
    }
    for (const r of tables.reRates as unknown[]) {
      if (
        !isRecord(r) ||
        typeof r.id !== 'string' ||
        typeof r.topicKey !== 'string' ||
        typeof r.entryId !== 'string' ||
        typeof r.dueDate !== 'string' ||
        !DATE_PATTERN.test(r.dueDate) ||
        (r.status !== 'due' && r.status !== 'done' && r.status !== 'skipped')
      ) {
        return { ok: false, error: 'Backup contains a corrupted ReRate record.' };
      }
    }
    validatedReRates = tables.reRates as ReRateRecord[];
  }

  let validatedPipelineLogs: PipelineLog[] = [];
  if (tables.pipelineLogs !== undefined) {
    if (!Array.isArray(tables.pipelineLogs)) {
      return { ok: false, error: 'Backup contains an invalid "pipelineLogs" table.' };
    }
    for (const p of tables.pipelineLogs as unknown[]) {
      if (
        !isRecord(p) ||
        typeof p.id !== 'string' ||
        typeof p.date !== 'string' ||
        !DATE_PATTERN.test(p.date) ||
        typeof p.type !== 'string' ||
        !VALID_PIPELINE_TYPES.has(p.type) ||
        typeof p.count !== 'number' ||
        !Number.isFinite(p.count) ||
        p.count < 0
      ) {
        return { ok: false, error: 'Backup contains a corrupted PipelineLog record.' };
      }
    }
    validatedPipelineLogs = tables.pipelineLogs as PipelineLog[];
  }

  // Optional v3 AI Quiz sessions table (backward-compatible with schema v1..v3 backups; secrets are never backed up)
  let validatedQuizSessions: QuizSession[] = [];
  if (tables.quizSessions !== undefined) {
    if (!Array.isArray(tables.quizSessions)) {
      return { ok: false, error: 'Backup contains an invalid "quizSessions" table.' };
    }
    const validStatuses = new Set([
      'idle',
      'generating',
      'ready',
      'answering',
      'submitting',
      'grading',
      'done',
      'failed',
      'unavailable',
    ]);
    for (const s of tables.quizSessions as unknown[]) {
      if (
        !isRecord(s) ||
        typeof s.id !== 'string' ||
        typeof s.date !== 'string' ||
        !DATE_PATTERN.test(s.date) ||
        typeof s.goalId !== 'string' ||
        typeof s.status !== 'string' ||
        !validStatuses.has(s.status) ||
        !Array.isArray(s.questions) ||
        !isRecord(s.answers) ||
        !Array.isArray(s.grades) ||
        !Array.isArray(s.disputes)
      ) {
        return { ok: false, error: 'Backup contains a corrupted QuizSession record.' };
      }
    }
    validatedQuizSessions = tables.quizSessions as QuizSession[];
  }

  const payload: NimbusBackupPayload = {
    schemaVersion,
    appVersion:
      typeof parsed.appVersion === 'string' ? parsed.appVersion : '1.0.0',
    exportedAt: parsed.exportedAt,
    tables: {
      settings: tables.settings as Settings[],
      categories: tables.categories as Category[],
      moneyDays: tables.moneyDays as MoneyDay[],
      goals: tables.goals as Goal[],
      goalDays: tables.goalDays as GoalDay[],
      periodAdvice: tables.periodAdvice as PeriodAdvice[],
      badges: tables.badges as Badge[],
      budgets: validatedBudgets,
      openQuestions: validatedOpenQuestions,
      reRates: validatedReRates,
      pipelineLogs: validatedPipelineLogs,
      quizSessions: validatedQuizSessions,
    },
  };

  return {
    ok: true,
    payload,
    preview: {
      schemaVersion: payload.schemaVersion,
      appVersion: payload.appVersion,
      exportedAt: payload.exportedAt,
      moneyDaysCount: payload.tables.moneyDays.length,
      careerDaysCount: payload.tables.goalDays.length,
      goalsCount: payload.tables.goals.length,
      categoriesCount: payload.tables.categories.length,
      badgesCount: payload.tables.badges.length,
      periodAdviceCount: payload.tables.periodAdvice.length,
      budgetsCount: validatedBudgets.length,
      openQuestionsCount: validatedOpenQuestions.length,
      reRatesCount: validatedReRates.length,
      pipelineLogsCount: validatedPipelineLogs.length,
      quizSessionsCount: validatedQuizSessions.length,
    },
  };
}
