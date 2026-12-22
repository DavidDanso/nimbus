import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Download,
  FlaskConical,
  HardDrive,
  Lock,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Share2,
  Smartphone,
  Snowflake,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Dialog } from '../components/ui/Dialog';
import { PageSkeleton } from '../components/ui/Skeleton';
import { StatusChip } from '../components/ui/StatusChip';
import { CategoryIcon } from '../components/money/CategoryIcon';
import { isQuizApiConfigured } from '../api/quiz-client';
import { APP_CONFIG } from '../config/app-config';
import {
  canShareBackupFile,
  downloadNimbusBackup,
  safeImportBackup,
  shareNimbusBackup,
} from '../db/backup';
import { CLOUD_ENGINEER_SKILLS, db } from '../db/database';
import { updateGoalSkillTags } from '../db/career-actions';
import { loadDemoData, removeDemoData } from '../db/demo-actions';
import {
  QUIZ_TOKEN_SECRET_KEY,
  clearQuizToken,
  saveQuizToken,
  testQuizConnection,
} from '../db/quiz-actions';
import {
  validateBackupJson,
  type BackupPreview,
  type NimbusBackupPayload,
} from '../domain/backup-schema';
import { getBudgetPeriodKeyForDate, makeBudgetId } from '../domain/budgets';
import {
  SUPPORTED_CURRENCIES,
  formatMoney,
  getCurrencyLockStatus,
} from '../domain/currencies';
import {
  CUTOFF_COPY,
  getCareerCutoffOptions,
  resolveCareerCutoffTime,
} from '../domain/day-status';
import { PIPELINE_ACTION_META, resolveWeeklyTargets } from '../domain/learning';
import { formatDateWithYear } from '../domain/dates';
import { useStoragePersistence } from '../hooks/useStoragePersistence';
import { CATEGORY_COLORS, CATEGORY_COLOR_ORDER, resolveCategoryColor } from '../domain/contrast';
import { useResolvedTheme, useTheme } from '../hooks/useTheme';
import { useToday } from '../hooks/useToday';
import { useMotionLevel } from '../motion/MotionProvider';
import { switchThemeWithReveal } from '../motion/view-transitions';
import type {
  CurrencyCode,
  ExpenseType,
  GuardMode,
  MotionLevel,
  PipelineActionType,
  ThemePreference,
} from '../domain/types';

const CUSTOM_COLORS = CATEGORY_COLOR_ORDER.slice(0, 6).map(
  (key) => CATEGORY_COLORS.light[key]
);

export function SettingsPage() {
  const today = useToday();
  const settings = useLiveQuery(() => db.settings.get('default'));
  const activeGoal = useLiveQuery(() =>
    db.goals.where('status').equals('active').first()
  );
  const categories = useLiveQuery(() =>
    db.categories.filter((c) => !c.isSystem).toArray()
  );
  const currentBudgets = useLiveQuery(async () => {
    const [day, week, month] = await Promise.all([
      db.budgets.get(makeBudgetId('day', today)),
      db.budgets.get(makeBudgetId('week', getBudgetPeriodKeyForDate('week', today))),
      db.budgets.get(makeBudgetId('month', getBudgetPeriodKeyForDate('month', today))),
    ]);
    return { day, week, month };
  }, [today]);
  const demoCounts = useLiveQuery(async () => {
    if (!import.meta.env.DEV) return null;
    const [money, career, advice] = await Promise.all([
      db.moneyDays.filter((d) => d.demo === true).count(),
      db.goalDays.filter((d) => d.demo === true).count(),
      db.periodAdvice.filter((p) => p.demo === true).count(),
    ]);
    return { money, career, advice };
  });
  const quizTokenSecret = useLiveQuery(() => db.secrets.get(QUIZ_TOKEN_SECRET_KEY));

  const { theme, systemScheme, setTheme } = useTheme(settings?.theme ?? 'system');
  const resolvedTheme = useResolvedTheme();
  const { level: effectiveMotionLevel, osPrefersReduced } = useMotionLevel();
  const storage = useStoragePersistence(false);

  const [newCatName, setNewCatName] = useState('');
  const [newCatType, setNewCatType] = useState<ExpenseType>('want');
  const [newCatColor, setNewCatColor] = useState(CUSTOM_COLORS[0]);
  const [catError, setCatError] = useState<string | null>(null);

  const [newSkill, setNewSkill] = useState('');
  const [skillError, setSkillError] = useState<string | null>(null);

  // Backup & Import state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    payload: NimbusBackupPayload;
    preview: BackupPreview;
    fileName: string;
  } | null>(null);
  const [importing, setImporting] = useState(false);

  // Dev demo state
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoMessage, setDemoMessage] = useState<string | null>(null);

  // AI Quiz Settings state
  const [quizTokenInput, setQuizTokenInput] = useState('');
  const [quizBusy, setQuizBusy] = useState(false);
  const [quizStatusMessage, setQuizStatusMessage] = useState<string | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);

  if (!settings) return <PageSkeleton />;

  const isQuizApiReady = isQuizApiConfigured();
  const isQuizConnected = Boolean(quizTokenSecret?.value?.trim()) && isQuizApiReady;
  const blockPasteEnabled = settings.aiQuizBlockPaste ?? APP_CONFIG.aiQuiz.defaultBlockPaste;

  const handleConnectQuizToken = async (e: FormEvent) => {
    e.preventDefault();
    setQuizError(null);
    setQuizStatusMessage(null);
    const trimmed = quizTokenInput.trim();
    if (!trimmed) {
      setQuizError('Paste the token generated by scripts/quiz-token.mjs rotate.');
      return;
    }
    setQuizBusy(true);
    try {
      await saveQuizToken(trimmed);
      setQuizTokenInput('');
      const res = await testQuizConnection(trimmed);
      if (res.ok) {
        setQuizStatusMessage(`Connected (${res.model ?? 'Gemini'}).`);
      } else if (res.offline) {
        setQuizStatusMessage('Token saved locally. Connection will verify when online.');
      } else {
        setQuizError(res.error ?? 'Token saved, but health check failed.');
      }
    } catch (err) {
      setQuizError(err instanceof Error ? err.message : 'Invalid token format.');
    } finally {
      setQuizBusy(false);
    }
  };

  const handleTestQuizConnection = async () => {
    setQuizError(null);
    setQuizStatusMessage(null);
    setQuizBusy(true);
    try {
      const res = await testQuizConnection();
      if (res.ok) {
        setQuizStatusMessage(`Healthy · Model ${res.model ?? 'configured'}.`);
      } else {
        setQuizError(res.error ?? 'Health check failed.');
      }
    } finally {
      setQuizBusy(false);
    }
  };

  const handleDisconnectQuiz = async () => {
    setQuizError(null);
    setQuizStatusMessage(null);
    await clearQuizToken();
    setQuizStatusMessage('Disconnected. Token removed from this device.');
  };

  const handleToggleBlockPaste = async () => {
    await db.settings.update('default', {
      aiQuizBlockPaste: !blockPasteEnabled,
    });
  };

  const lockStatus = getCurrencyLockStatus(
    settings.currencyFirstSetAt,
    settings.currencyLastChangedAt,
    today
  );

  const themeOptions: Array<{
    value: ThemePreference;
    label: string;
    detail?: string;
    icon: typeof Sun;
  }> = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    {
      value: 'system',
      label: 'System',
      detail: `Currently ${systemScheme}`,
      icon: Monitor,
    },
  ];

  const handleCurrencyChange = async (nextCurrency: CurrencyCode) => {
    if (lockStatus.isLocked || nextCurrency === settings.currency) return;
    await db.settings.update('default', {
      currency: nextCurrency,
      currencyLastChangedAt: today,
    });
  };

  const handleAddCategory = async (e: FormEvent) => {
    e.preventDefault();
    setCatError(null);
    const trimmed = newCatName.trim();
    if (!trimmed) {
      setCatError('Enter a category name.');
      return;
    }
    if (categories?.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setCatError('A category with that name already exists.');
      return;
    }
    await db.categories.add({
      id: `custom-${crypto.randomUUID().slice(0, 8)}`,
      name: trimmed,
      icon: 'Tag',
      color: newCatColor,
      defaultType: newCatType,
      isCustom: true,
    });
    setNewCatName('');
  };

  const handleDeleteCustomCategory = async (id: string) => {
    await db.categories.delete(id);
  };

  const handleRestTokensChange = async (count: number) => {
    await db.settings.update('default', { restTokensPerWeek: count });
  };

  const handleCareerCutoffChange = async (nextCutoff: string) => {
    await db.settings.update('default', {
      careerCutoffTime: resolveCareerCutoffTime(nextCutoff),
    });
  };

  const handleGuardModeChange = async (mode: GuardMode) => {
    await db.settings.update('default', { guardMode: mode });
  };

  const resolvedWeeklyTargets = resolveWeeklyTargets(settings.weeklyTargets);

  const handleWeeklyTargetChange = async (type: PipelineActionType, value: number) => {
    const clean = Math.max(0, Math.min(100, Math.floor(Number.isFinite(value) ? value : 0)));
    await db.settings.update('default', {
      weeklyTargets: {
        ...resolvedWeeklyTargets,
        [type]: clean,
      },
    });
  };

  const handleAddSkill = async (skillValue?: string) => {
    if (!activeGoal) return;
    setSkillError(null);
    const trimmed = (skillValue ?? newSkill).trim();
    if (!trimmed) return;
    if (activeGoal.skillTags.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setSkillError('That skill tag is already in your goal.');
      return;
    }
    if (activeGoal.skillTags.length >= APP_CONFIG.defaults.maxSkillTags) {
      setSkillError(`You can have at most ${APP_CONFIG.defaults.maxSkillTags} core skill tags.`);
      return;
    }
    await updateGoalSkillTags(activeGoal.id, [...activeGoal.skillTags, trimmed]);
    if (!skillValue) setNewSkill('');
  };

  const handleRemoveSkill = async (skill: string) => {
    if (!activeGoal) return;
    setSkillError(null);
    if (activeGoal.skillTags.length <= APP_CONFIG.defaults.minSkillTags) {
      setSkillError(`Keep at least ${APP_CONFIG.defaults.minSkillTags} core skill tags.`);
      return;
    }
    await updateGoalSkillTags(
      activeGoal.id,
      activeGoal.skillTags.filter((s) => s !== skill)
    );
  };

  const toggleSound = async () => {
    await db.settings.update('default', { sound: !settings.sound });
  };

  const snowfallEnabled = settings.snowfall !== false;

  const toggleSnowfall = async () => {
    await db.settings.update('default', { snowfall: !snowfallEnabled });
  };

  const handleMotionLevelChange = async (next: MotionLevel) => {
    if (osPrefersReduced && next === 'full') return;
    await db.settings.update('default', { motionLevel: next });
  };

  const canShareBackup = canShareBackupFile();
  const activeBackupReminderDays =
    settings.backupReminderDays ?? APP_CONFIG.backupReminderDays;

  const handleExport = async () => {
    setBackupMessage(null);
    setImportError(null);
    const payload = await downloadNimbusBackup(today);
    setBackupMessage(
      `Exported nimbus-backup-${today}.json (${payload.tables.moneyDays.length} money days, ${payload.tables.goalDays.length} career days; demo records excluded).`
    );
  };

  const handleShareBackup = async () => {
    setBackupMessage(null);
    setImportError(null);
    try {
      const result = await shareNimbusBackup(today);
      if (result.shared) {
        setBackupMessage(
          `Shared nimbus-backup-${today}.json (${result.payload.tables.moneyDays.length} money days, ${result.payload.tables.goalDays.length} career days).`
        );
      }
    } catch {
      setImportError('Could not open the share sheet. Use Export JSON backup to save the file directly.');
    }
  };

  const handleBackupReminderDaysChange = async (days: number) => {
    await db.settings.update('default', { backupReminderDays: days });
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    setBackupMessage(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const validation = validateBackupJson(text);
      if (!validation.ok) {
        setImportError(validation.error);
        return;
      }
      setPendingImport({
        payload: validation.payload,
        preview: validation.preview,
        fileName: file.name,
      });
    } catch {
      setImportError('Could not read the selected file.');
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    setImporting(true);
    setImportError(null);
    try {
      await safeImportBackup(pendingImport.payload, today);
      setBackupMessage(
        `Safety backup downloaded and "${pendingImport.fileName}" restored cleanly (${pendingImport.preview.moneyDaysCount} money days, ${pendingImport.preview.careerDaysCount} career days).`
      );
      setPendingImport(null);
    } catch {
      setImportError(
        'Import failed inside the transaction — your existing data was left completely unchanged.'
      );
      setPendingImport(null);
    } finally {
      setImporting(false);
    }
  };

  const handleLoadDemo = async () => {
    setDemoBusy(true);
    setDemoMessage(null);
    try {
      const res = await loadDemoData(today);
      setDemoMessage(
        `Loaded ${res.moneyAdded} money days, ${res.careerAdded} career days, and ${res.periodAdviceAdded} period coach notes (all tagged demo: true).`
      );
    } catch (err) {
      setDemoMessage(err instanceof Error ? err.message : 'Could not load demo data.');
    } finally {
      setDemoBusy(false);
    }
  };

  const handleRemoveDemo = async () => {
    setDemoBusy(true);
    setDemoMessage(null);
    try {
      const res = await removeDemoData(today);
      setDemoMessage(
        `Removed ${res.moneyRemoved} demo money days, ${res.careerRemoved} demo career days, and ${res.periodAdviceRemoved} demo period notes. Regenerated ${res.realNotesRegenerated} real day coach notes so zero demo numbers remain.`
      );
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="nimbus-page-title font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          Appearance, currency lock, spending cap, categories, career preferences, and local backups.
        </p>
      </div>

      {/* Appearance */}
      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold">Appearance</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Choose light mode, dark mode, or follow your operating system automatically.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5" role="group" aria-label="Theme">
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const active = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  switchThemeWithReveal(
                    () => {
                      void setTheme(opt.value);
                    },
                    effectiveMotionLevel,
                    btn
                  );
                }}
                className="btn-tactile flex items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                  borderColor: active ? 'var(--accent-solid)' : 'var(--border-subtle)',
                }}
              >
                <Icon
                  className="h-4 w-4 shrink-0"
                  style={{ color: active ? 'var(--accent-text)' : 'var(--text-muted)' }}
                  aria-hidden="true"
                />
                <div>
                  <div className="text-sm font-medium">{opt.label}</div>
                  {opt.detail && (
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {opt.detail}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Motion level control */}
        <div
          className="space-y-3 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-sm font-medium">Motion</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Control ambient depth, sequences, and transitions. Reduced motion in your OS overrides Full automatically.
              </div>
            </div>
            <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
              Active:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {effectiveMotionLevel[0].toUpperCase() + effectiveMotionLevel.slice(1)}
              </strong>
            </span>
          </div>

          <div
            className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
            role="group"
            aria-label="Motion level"
          >
            {(
              [
                {
                  value: 'full' as const,
                  label: 'Full',
                  detail: 'Ambient aurora, card depth, timelines, and placed milestones',
                },
                {
                  value: 'subtle' as const,
                  label: 'Subtle',
                  detail: 'Transitions, feedback, and rolling numbers only — no ambient loops',
                },
                {
                  value: 'off' as const,
                  label: 'Off',
                  detail: 'Instant state changes, static cards, and plain numerals',
                },
              ] as const
            ).map((opt) => {
              const disabled = osPrefersReduced && opt.value === 'full';
              const active = effectiveMotionLevel === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  data-testid={`motion-level-${opt.value}`}
                  onClick={() => void handleMotionLevelChange(opt.value)}
                  className="btn-tactile flex flex-col items-start rounded-lg border px-3.5 py-2.5 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent-solid)' : 'var(--border-subtle)',
                  }}
                >
                  <span
                    className="text-sm font-medium"
                    style={{ color: active ? 'var(--accent-text)' : 'var(--text-primary)' }}
                  >
                    {opt.label}
                  </span>
                  <span className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {opt.detail}
                  </span>
                </button>
              );
            })}
          </div>

          {osPrefersReduced && (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Your operating system requests reduced motion, so Nimbus defaults to Off. You may raise it to at most Subtle here.
            </p>
          )}
        </div>

        <div
          className="flex items-center justify-between gap-3 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Snowflake
              className="h-4 w-4 shrink-0"
              style={{
                color:
                  snowfallEnabled && effectiveMotionLevel !== 'off'
                    ? 'var(--accent-text)'
                    : 'var(--text-muted)',
              }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="text-sm font-medium">Winter snowfall</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {effectiveMotionLevel === 'off'
                  ? 'Paused while Motion is set to Off. Raise Motion to Subtle or Full to enjoy snowfall.'
                  : 'Drifting snow that gently stacks on cards as you work. Sweep across snowdrifts to brush powder.'}
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="settings-snowfall-toggle"
            aria-checked={snowfallEnabled}
            onClick={() => void toggleSnowfall()}
            className="compact-target inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-colors"
            style={{
              backgroundColor: snowfallEnabled ? 'var(--accent-solid)' : 'var(--track-inactive)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <span className="visually-hidden">Toggle winter snowfall</span>
            <span
              className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${
                snowfallEnabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div
          className="flex items-center justify-between gap-3 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {settings.sound ? (
              <Volume2 className="h-4 w-4 shrink-0" style={{ color: 'var(--accent-text)' }} aria-hidden="true" />
            ) : (
              <VolumeX className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
            )}
            <div className="min-w-0">
              <div className="text-sm font-medium">Subtle sound feedback</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Off by default. Plays quiet synthesized tones on saves, emerald days, and milestones.
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.sound}
            onClick={() => void toggleSound()}
            className="compact-target inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-colors"
            style={{
              backgroundColor: settings.sound ? 'var(--accent-solid)' : 'var(--track-inactive)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <span className="visually-hidden">Toggle subtle sound feedback</span>
            <span
              className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${
                settings.sound ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </Card>

      {/* Backup, Restore & Browser Storage */}
      <Card className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Backup &amp; local storage</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              All data lives locally in this browser&apos;s IndexedDB for this exact URL. Export a JSON copy every {activeBackupReminderDays} days or before switching devices.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="backup-reminder-days-select"
              className="text-xs whitespace-nowrap"
              style={{ color: 'var(--text-muted)' }}
            >
              Remind every
            </label>
            <select
              id="backup-reminder-days-select"
              data-testid="backup-reminder-days-select"
              value={activeBackupReminderDays}
              onChange={(e) => void handleBackupReminderDaysChange(Number(e.target.value))}
              className="font-mono-num rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              {APP_CONFIG.backupReminderOptions.map((days) => (
                <option key={days} value={days}>
                  {days} days{days === APP_CONFIG.backupReminderDays ? ' (default)' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export JSON backup
          </button>

          {canShareBackup && (
            <button
              type="button"
              data-testid="share-backup-button"
              onClick={() => void handleShareBackup()}
              className="btn-tactile inline-flex items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              Share backup
            </button>
          )}

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-tactile inline-flex items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 text-xs font-semibold"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import JSON backup
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label="Import Nimbus JSON backup file"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />

          <span className="text-xs w-full sm:w-auto sm:ml-auto" style={{ color: 'var(--text-muted)' }}>
            Last backup:{' '}
            <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {settings.lastBackupAt ? formatDateWithYear(settings.lastBackupAt) : 'Never'}
            </strong>
          </span>
        </div>

        {backupMessage && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs font-medium"
            style={{ color: 'var(--emerald-text)' }}
          >
            {backupMessage}
          </p>
        )}

        {importError && (
          <p
            role="alert"
            className="text-xs font-medium"
            style={{ color: 'var(--crimson-text)' }}
          >
            {importError}
          </p>
        )}

        <div
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t pt-3.5 text-xs"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-start gap-2">
            <HardDrive
              className="h-4 w-4 shrink-0 mt-0.5"
              style={{ color: 'var(--text-muted)' }}
              aria-hidden="true"
            />
            <div>
              <div>
                <span className="font-semibold">Storage — </span>
                <span className="font-mono-num">
                  {!storage.supported
                    ? 'Persistent: Unsupported'
                    : storage.checking
                      ? 'Persistent: Checking…'
                      : storage.persisted
                        ? 'Persistent: Yes'
                        : 'Persistent: No'}
                </span>
              </div>
              <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Even when persistent storage is enabled, clearing browser site data or losing your device erases IndexedDB, so periodic JSON backups still matter.
              </p>
            </div>
          </div>

          {storage.supported && storage.persisted === false && (
            <button
              type="button"
              onClick={() => void storage.requestPersistence()}
              className="shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
              }}
            >
              Request persistence
            </button>
          )}
        </div>
      </Card>

      {/* Install on your phone */}
      <Card className="space-y-3" data-testid="install-phone-card">
        <div className="flex items-start gap-2.5">
          <Smartphone
            className="h-4 w-4 shrink-0 mt-0.5"
            style={{ color: 'var(--accent-text)' }}
            aria-hidden="true"
          />
          <div>
            <h2 className="text-base font-semibold">Install on your phone</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Add Nimbus to your home screen to open full-screen and log days offline.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div
            className="rounded-[var(--radius-tile)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              iPhone
            </div>
            <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>
              Open in <strong>Safari</strong>, tap <strong>Share</strong>, then choose{' '}
              <strong>Add to Home Screen</strong>.
            </p>
          </div>

          <div
            className="rounded-[var(--radius-tile)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
              Android
            </div>
            <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>
              Open the <strong>browser menu</strong>, then tap <strong>Install app</strong>.
            </p>
          </div>
        </div>

        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          This device holds your data locally in browser storage, so export a backup before changing devices.
        </p>
      </Card>

      {/* Money Settings: Currency Lock + Daily Cap */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card className="space-y-4">
          <div>
            <h2 className="text-base font-semibold">Currency</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Initial currency is locked for {APP_CONFIG.currencyLockDays.initial} days, then{' '}
              {APP_CONFIG.currencyLockDays.subsequent} days after each change.
            </p>
          </div>

          <div>
            <label htmlFor="currency-select" className="block text-xs font-medium mb-1.5">
              Primary currency
            </label>
            <select
              id="currency-select"
              value={settings.currency}
              disabled={lockStatus.isLocked}
              onChange={(e) => void handleCurrencyChange(e.target.value as CurrencyCode)}
              className="font-mono-num w-full rounded-lg border px-3 py-2 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} ({c.symbol}) — {c.name}
                </option>
              ))}
            </select>
          </div>

          {lockStatus.isLocked ? (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--amber-soft)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--amber-text)',
              }}
            >
              <Lock className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="font-semibold">
                  Unlocks in {lockStatus.daysRemaining}{' '}
                  {lockStatus.daysRemaining === 1 ? 'day' : 'days'}
                </div>
                <div className="mt-0.5 opacity-90">
                  Available on {formatDateWithYear(lockStatus.unlockDate)}.
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs" style={{ color: 'var(--emerald-text)' }}>
              Currency change is currently unlocked. Changing it will start a{' '}
              {APP_CONFIG.currencyLockDays.subsequent}-day lock.
            </p>
          )}
        </Card>

        <Card className="space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Spending budgets</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Set fresh per day, week, and month on the Money page — never carried over automatically.
              </p>
            </div>
            <Link
              to="/money"
              className="shrink-0 text-xs font-medium"
              style={{ color: 'var(--accent-text)' }}
            >
              Manage →
            </Link>
          </div>

          <div
            className="divide-y rounded-lg border px-3 text-xs"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between py-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>Today&apos;s budget</span>
              <span className="font-mono-num font-semibold">
                {currentBudgets?.day
                  ? formatMoney(currentBudgets.day.amount, currentBudgets.day.currency)
                  : 'Not set'}
              </span>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>This week&apos;s budget</span>
              <span className="font-mono-num font-semibold">
                {currentBudgets?.week
                  ? formatMoney(currentBudgets.week.amount, currentBudgets.week.currency)
                  : 'Not set'}
              </span>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>This month&apos;s budget</span>
              <span className="font-mono-num font-semibold">
                {currentBudgets?.month
                  ? formatMoney(currentBudgets.month.amount, currentBudgets.month.currency)
                  : 'Not set'}
              </span>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Daily budgets lock immediately once set. Weekly and monthly budgets can be edited for 2 days after setting and lock permanently from day 3 onward.
          </p>
        </Card>
      </div>

      {/* AI Quiz Settings */}
      <Card className="space-y-4" data-testid="ai-quiz-settings-card">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <Sparkles
              className="h-4 w-4 shrink-0 mt-0.5"
              style={{ color: 'var(--accent-text)' }}
              aria-hidden="true"
            />
            <div>
              <h2 className="text-base font-semibold">AI quiz</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Closed-book end-of-day verification powered by Gemini via your private Lambda proxy. Tokens stay in device-only storage and are never included in backups.
              </p>
            </div>
          </div>
          <StatusChip
            data-testid="ai-quiz-connection-status"
            variant={isQuizConnected ? 'emerald' : 'amber'}
          >
            {isQuizConnected ? 'Connected' : 'Not connected'}
          </StatusChip>
        </div>

        {!isQuizApiReady && (
          <p className="text-xs" style={{ color: 'var(--amber-text)' }}>
            This build does not have VITE_QUIZ_API_URL configured yet.
          </p>
        )}

        {isQuizConnected ? (
          <div className="space-y-3">
            <div
              className="divide-y rounded-lg border px-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between py-2.5 gap-2">
                <span style={{ color: 'var(--text-secondary)' }}>Model</span>
                <span className="font-mono-num font-semibold" data-testid="ai-quiz-model-name">
                  {settings.aiQuizLastModel ?? 'Not checked yet'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 gap-2">
                <span style={{ color: 'var(--text-secondary)' }}>Today&apos;s usage (UTC)</span>
                <span className="font-mono-num font-semibold" data-testid="ai-quiz-usage-summary">
                  {settings.aiQuizLastUsage
                    ? `${settings.aiQuizLastUsage.generateUsed}/${settings.aiQuizLastUsage.generateLimit} quiz · ${settings.aiQuizLastUsage.gradeUsed}/${settings.aiQuizLastUsage.gradeLimit} grade`
                    : `0/${APP_CONFIG.aiQuiz.dailyGenerateLimit} quiz · 0/${APP_CONFIG.aiQuiz.dailyGradeLimit} grade`}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="ai-quiz-test-connection"
                disabled={quizBusy}
                onClick={() => void handleTestQuizConnection()}
                className="btn-tactile inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                {quizBusy ? 'Testing…' : 'Test connection'}
              </button>
              <button
                type="button"
                data-testid="ai-quiz-disconnect"
                disabled={quizBusy}
                onClick={() => void handleDisconnectQuiz()}
                className="btn-tactile inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--crimson-soft)',
                  borderColor: 'color-mix(in srgb, var(--crimson-solid) 35%, transparent)',
                  color: 'var(--crimson-text)',
                }}
              >
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleConnectQuizToken(e)} className="space-y-2.5">
            <label htmlFor="ai-quiz-token-input" className="block text-xs font-medium">
              Paste token (recommended for installed iPhone app via Universal Clipboard)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="ai-quiz-token-input"
                data-testid="ai-quiz-token-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={quizTokenInput}
                onChange={(e) => setQuizTokenInput(e.target.value)}
                placeholder="Paste your 32-byte AI quiz token"
                className="flex-1 min-w-[200px] min-h-[44px] rounded-[var(--radius-control)] border px-3 py-2 text-xs font-mono-num"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
              <button
                type="submit"
                data-testid="ai-quiz-connect-btn"
                disabled={quizBusy || !isQuizApiReady}
                className="btn-ink btn-tactile inline-flex min-h-[44px] items-center gap-1.5 px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {quizBusy ? 'Connecting…' : 'Connect'}
              </button>
            </div>
          </form>
        )}

        {quizStatusMessage && (
          <p className="text-xs font-medium" style={{ color: 'var(--emerald-text)' }} data-testid="ai-quiz-status-msg">
            {quizStatusMessage}
          </p>
        )}
        {quizError && (
          <p role="alert" className="text-xs font-medium" style={{ color: 'var(--crimson-text)' }} data-testid="ai-quiz-error-msg">
            {quizError}
          </p>
        )}

        <div
          className="flex items-center justify-between gap-3 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <div className="text-sm font-medium">Closed book: block paste in AI quiz</div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              On by default. Blocks paste, drop, and cut-and-paste into quiz answer boxes while keeping typing and dictation enabled.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            data-testid="ai-quiz-block-paste-toggle"
            aria-checked={blockPasteEnabled}
            onClick={() => void handleToggleBlockPaste()}
            className="compact-target inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-colors"
            style={{
              backgroundColor: blockPasteEnabled ? 'var(--accent-solid)' : 'var(--track-inactive)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <span className="visually-hidden">Toggle closed book paste blocking in AI quiz</span>
            <span
              className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${
                blockPasteEnabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </Card>

      {/* Career Settings: Rest Tokens + Skill Tags Editor */}
      <Card className="space-y-5">
        <div>
          <h2 className="text-base font-semibold">Career tracker</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Configure weekly rest tokens and manage core skill tags for{' '}
            <strong>{activeGoal?.jobTitle ?? 'your career goal'}</strong>.
          </p>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium">Rest tokens per week (ISO week)</div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Rest days skip a day cleanly without marking it green or red and without breaking your streak. Choose 0 for strict mode.
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Rest tokens per week">
            {[
              { value: 0, label: '0 (Strict mode)' },
              { value: 1, label: '1 / week (Default)' },
              { value: 2, label: '2 / week' },
              { value: 3, label: '3 / week' },
            ].map((opt) => {
              const active = settings.restTokensPerWeek === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void handleRestTokensChange(opt.value)}
                  className="rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent-solid)' : 'var(--border-subtle)',
                    color: active ? 'var(--accent-text)' : 'var(--text-primary)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="space-y-2 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <label htmlFor="career-cutoff-select" className="block text-xs font-medium">
            Daily career cutoff time (local time)
          </label>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Today stays open until this local time, then flips to Unlogged (still recoverable as a late entry until local midnight). {CUTOFF_COPY.browserLimitationNote}
          </p>
          <select
            id="career-cutoff-select"
            data-testid="career-cutoff-select"
            value={resolveCareerCutoffTime(settings.careerCutoffTime)}
            onChange={(e) => void handleCareerCutoffChange(e.target.value)}
            className="font-mono-num w-full sm:w-56 rounded-lg border px-3 py-2 text-sm"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {getCareerCutoffOptions().map((opt) => (
              <option key={opt} value={opt}>
                {opt}
                {opt === APP_CONFIG.careerCutoff.defaultTime ? ' (Default)' : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Understanding Gate Mode (Standard vs Strict) */}
        <div
          className="space-y-2 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="text-xs font-medium">Understanding gate mode</div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Controls when weak topics (effective rating 1 or 2) hold a day at 74 below emerald.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="group" aria-label="Understanding gate mode">
            {(
              [
                {
                  value: 'standard' as const,
                  label: 'Standard (Default)',
                  detail: 'Holds if weak entries are 25%+ of today’s time, or any yesterday focus topic ends at 1–2.',
                },
                {
                  value: 'strict' as const,
                  label: 'Strict',
                  detail: 'Also holds if any single entry rated 1 or 2 took 30 or more minutes.',
                },
              ] as const
            ).map((opt) => {
              const currentMode: GuardMode = settings.guardMode ?? APP_CONFIG.understandingLog.defaultGuardMode;
              const active = currentMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  data-testid={`guard-mode-${opt.value}`}
                  onClick={() => void handleGuardModeChange(opt.value)}
                  className="btn-tactile flex flex-col items-start rounded-lg border px-3.5 py-2.5 text-left transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent-solid)' : 'var(--border-subtle)',
                  }}
                >
                  <span
                    className="text-xs font-semibold"
                    style={{ color: active ? 'var(--accent-text)' : 'var(--text-primary)' }}
                  >
                    {opt.label}
                  </span>
                  <span className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {opt.detail}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Weekly Job-Hunt Targets */}
        <div
          className="space-y-2.5 border-t pt-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <div className="text-xs font-medium">Weekly job-hunt targets (ISO week Mon–Sun)</div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Tracked separately on the Career page — never changes your daily understanding grade.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {PIPELINE_ACTION_META.map((item) => (
              <div
                key={item.type}
                className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <label htmlFor={`weekly-target-input-${item.type}`} className="font-medium truncate">
                  {item.shortLabel}
                </label>
                <input
                  id={`weekly-target-input-${item.type}`}
                  data-testid={`settings-weekly-target-${item.type}`}
                  type="number"
                  min={0}
                  max={100}
                  value={resolvedWeeklyTargets[item.type]}
                  onChange={(e) => void handleWeeklyTargetChange(item.type, Number(e.target.value))}
                  className="font-mono-num w-16 rounded-md border px-2 py-1 text-center text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                  }}
                />
              </div>
            ))}
          </div>
        </div>

        {activeGoal && (
          <div
            className="space-y-3 border-t pt-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-baseline justify-between">
              <div>
                <div className="text-xs font-medium">
                  Core skill tags ({APP_CONFIG.defaults.minSkillTags}–{APP_CONFIG.defaults.maxSkillTags})
                </div>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  &ldquo;Job search &amp; networking&rdquo; is always treated as on-target.
                </p>
              </div>
              <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
                {activeGoal.skillTags.length} / {APP_CONFIG.defaults.maxSkillTags}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {activeGoal.skillTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-solid)',
                    color: 'var(--accent-text)',
                  }}
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove skill ${tag}`}
                    onClick={() => void handleRemoveSkill(tag)}
                    className="compact-target rounded hover:opacity-75"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                aria-label="Add a new skill tag"
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddSkill();
                  }
                }}
                placeholder="Add skill tag (e.g. Kubernetes, Monitoring)"
                className="flex-1 min-w-[200px] rounded-lg border px-3 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
              <button
                type="button"
                onClick={() => void handleAddSkill()}
                className="btn-ink btn-tactile inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add skill
              </button>
            </div>

            {CLOUD_ENGINEER_SKILLS.some((s) => !activeGoal.skillTags.includes(s)) && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Suggestions:
                </span>
                {CLOUD_ENGINEER_SKILLS.filter((s) => !activeGoal.skillTags.includes(s)).map(
                  (tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => void handleAddSkill(tag)}
                      className="compact-target rounded-md border px-2 py-0.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      + {tag}
                    </button>
                  )
                )}
              </div>
            )}

            {skillError && (
              <p role="alert" className="text-xs font-medium" style={{ color: 'var(--crimson-text)' }}>
                {skillError}
              </p>
            )}
          </div>
        )}
      </Card>

      {/* Custom Categories Manager */}
      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold">Expense categories</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            12 built-in categories plus any custom categories you add.
          </p>
        </div>

        <form onSubmit={handleAddCategory} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
          <div className="sm:col-span-5">
            <label htmlFor="new-cat-name" className="block text-xs font-medium mb-1">
              Custom category name
            </label>
            <input
              id="new-cat-name"
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="e.g. Subscriptions, Gym, Laundry"
              className="w-full rounded-lg border px-3 py-2 text-sm"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
              }}
            />
          </div>
          <div className="sm:col-span-3">
            <label htmlFor="new-cat-type" className="block text-xs font-medium mb-1">
              Default tag
            </label>
            <select
              id="new-cat-type"
              value={newCatType}
              onChange={(e) => setNewCatType(e.target.value as ExpenseType)}
              className="w-full rounded-lg border px-3 py-2 text-sm"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <option value="need">Need</option>
              <option value="want">Want</option>
              <option value="savings">Savings</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <span className="block text-xs font-medium mb-1.5">Color</span>
            <div className="flex items-center gap-1.5">
              {CUSTOM_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Select color ${color}`}
                  aria-pressed={newCatColor === color}
                  onClick={() => setNewCatColor(color)}
                  className="compact-target h-6 w-6 rounded-full border-2"
                  style={{
                    backgroundColor: color,
                    borderColor: newCatColor === color ? 'var(--text-primary)' : 'transparent',
                  }}
                />
              ))}
            </div>
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="btn-ink btn-tactile w-full inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add
            </button>
          </div>
        </form>

        {catError && (
          <p role="alert" className="text-xs font-medium" style={{ color: 'var(--crimson-text)' }}>
            {catError}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {categories?.map((cat) => (
            <span
              key={cat.id}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <CategoryIcon
                icon={cat.icon}
                color={resolveCategoryColor(cat.id, resolvedTheme, cat.color)}
              />
              <span>{cat.name}</span>
              <span className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                {cat.defaultType}
              </span>
              {cat.isCustom && (
                <button
                  type="button"
                  aria-label={`Remove ${cat.name}`}
                  onClick={() => void handleDeleteCustomCategory(cat.id)}
                  className="compact-target ml-0.5 rounded hover:opacity-75"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
        </div>
      </Card>

      {/* Dev-Only Demo Data Loader (absent from production builds) */}
      {import.meta.env.DEV && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical
                className="h-4 w-4"
                style={{ color: 'var(--amber-text)' }}
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold">Developer demo data</h2>
            </div>
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--amber-soft)',
                color: 'var(--amber-text)',
              }}
            >
              DEV ONLY
            </span>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Generates 45 days of tagged demo history ending yesterday (mixed profit/loss, no-spend, wallet-check shortfall, repeated small Food leaks, 3 &amp; 7 green streaks, red after streak, two reds in a row, rest day, and 3-day no-pipeline run). Real records are never overwritten or deleted.
          </p>
          {demoCounts && (
            <div className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
              Tagged demo records in IndexedDB: {demoCounts.money} money · {demoCounts.career} career · {demoCounts.advice} period notes
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={demoBusy}
              onClick={() => void handleLoadDemo()}
              className="btn-ink btn-tactile px-3.5 py-2 text-xs font-semibold disabled:opacity-60"
            >
              {demoBusy ? 'Working…' : 'Load demo data'}
            </button>
            <button
              type="button"
              disabled={demoBusy || ((demoCounts?.money ?? 0) === 0 && (demoCounts?.career ?? 0) === 0 && (demoCounts?.advice ?? 0) === 0)}
              onClick={() => void handleRemoveDemo()}
              className="rounded-lg border px-3.5 py-2 text-xs font-medium disabled:opacity-45"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
              }}
            >
              Remove demo data
            </button>
          </div>
          {demoMessage && (
            <p role="status" aria-live="polite" className="text-xs font-medium" style={{ color: 'var(--accent-text)' }}>
              {demoMessage}
            </p>
          )}
        </Card>
      )}

      {/* Safe Import Confirmation Dialog */}
      <Dialog
        open={pendingImport !== null}
        onClose={() => !importing && setPendingImport(null)}
        title="Confirm backup restore"
        subtitle={pendingImport ? `File: ${pendingImport.fileName}` : undefined}
        maxWidthClass="max-w-[480px]"
        footer={
          pendingImport ? (
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={importing}
                onClick={() => setPendingImport(null)}
                className="min-h-[44px] rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleConfirmImport()}
                className="btn-ink btn-tactile min-h-[44px] px-4 py-2 text-xs font-semibold disabled:opacity-60"
              >
                {importing ? 'Restoring…' : 'Download safety copy & restore'}
              </button>
            </div>
          ) : undefined
        }
      >
        {pendingImport && (
          <div className="space-y-4">
            <div
              className="rounded-lg border p-3.5 text-xs space-y-2"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="font-semibold">Backup contents</div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Money days</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.moneyDaysCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Career days</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.careerDaysCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Goals</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.goalsCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Categories</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.categoriesCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Badges</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.badgesCount}</dd>
                </div>
                <div className="flex justify-between">
                  <dt style={{ color: 'var(--text-muted)' }}>Period notes</dt>
                  <dd className="font-mono-num font-semibold">{pendingImport.preview.periodAdviceCount}</dd>
                </div>
              </dl>
              <div className="text-[11px] pt-1" style={{ color: 'var(--text-muted)' }}>
                Schema v{pendingImport.preview.schemaVersion} · Exported{' '}
                {pendingImport.preview.exportedAt.slice(0, 10)}
              </div>
            </div>

            <div
              className="rounded-lg border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--amber-soft)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--amber-text)',
              }}
            >
              Importing replaces all current Nimbus data in this browser. A safety backup of your current data will download automatically before anything is replaced.
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

export default SettingsPage;
