import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Lock, Plus, Snowflake, X } from 'lucide-react';
import { APP_CONFIG } from '../config/app-config';
import { CLOUD_ENGINEER_SKILLS, db } from '../db/database';
import { SUPPORTED_CURRENCIES, formatMoney } from '../domain/currencies';
import { addDays, defaultGreensNeeded, diffDays, formatDateWithYear } from '../domain/dates';
import { useToday } from '../hooks/useToday';
import type { CurrencyCode, Goal } from '../domain/types';

const DEFAULT_SELECTED_SKILLS = CLOUD_ENGINEER_SKILLS.slice(0, 8);

interface OnboardingPageProps {
  snowfallEnabled?: boolean;
  onToggleSnowfall?: () => void;
}

export function OnboardingPage({
  snowfallEnabled = true,
  onToggleSnowfall,
}: OnboardingPageProps) {
  const navigate = useNavigate();
  const today = useToday();
  const minDeadline = addDays(today, APP_CONFIG.defaults.minDeadlineOffsetDays);
  const initialDeadline = addDays(today, APP_CONFIG.defaults.onboardingDeadlineOffsetDays);

  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Currency
  const [currency, setCurrency] = useState<CurrencyCode>('GHS');

  // Step 2: Optional daily spending cap
  const [dailyCapInput, setDailyCapInput] = useState('');

  // Step 3: Career Goal & Skill Tags
  const [jobTitle, setJobTitle] = useState('Cloud Engineer');
  const [deadline, setDeadline] = useState(initialDeadline);
  const [dailyTargetHours, setDailyTargetHours] = useState<number>(
    APP_CONFIG.defaults.dailyTargetHours
  );
  const [skillTags, setSkillTags] = useState<string[]>(DEFAULT_SELECTED_SKILLS);
  const [customSkill, setCustomSkill] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const hasValidDeadline = /^\d{4}-\d{2}-\d{2}$/.test(deadline);
  const totalDays = hasValidDeadline ? Math.max(1, diffDays(today, deadline)) : 1;
  const greensNeeded = hasValidDeadline ? defaultGreensNeeded(today, deadline) : 1;
  const parsedDailyCap =
    dailyCapInput.trim() === '' ? null : Number(dailyCapInput);

  const handleDeadlineChange = (nextDeadline: string) => {
    setDeadline(nextDeadline);
  };

  const toggleSuggestedSkill = (skill: string) => {
    setError(null);
    if (skillTags.includes(skill)) {
      setSkillTags(skillTags.filter((s) => s !== skill));
    } else if (skillTags.length < 8) {
      setSkillTags([...skillTags, skill]);
    } else {
      setError('Select between 4 and 8 core skill tags.');
    }
  };

  const addCustomSkill = () => {
    const trimmed = customSkill.trim();
    if (!trimmed) return;
    if (skillTags.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setCustomSkill('');
      return;
    }
    if (skillTags.length >= 8) {
      setError('You can include up to 8 core skill tags.');
      return;
    }
    setSkillTags([...skillTags, trimmed]);
    setCustomSkill('');
    setError(null);
  };

  const handleComplete = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!jobTitle.trim()) {
      setError('Enter a target job title.');
      return;
    }
    if (!deadline || diffDays(today, deadline) < 1) {
      setError('Choose a deadline in the future.');
      return;
    }
    if (dailyTargetHours < 0.5 || dailyTargetHours > 16) {
      setError('Daily target hours must be between 0.5 and 16.');
      return;
    }
    if (skillTags.length < 4 || skillTags.length > 8) {
      setError('Choose between 4 and 8 core skill tags.');
      return;
    }

    setSaving(true);
    try {
      const goal: Goal = {
        id: crypto.randomUUID(),
        jobTitle: jobTitle.trim(),
        startDate: today,
        createdAt: new Date().toISOString(),
        deadline,
        dailyTargetHours,
        greensNeeded,
        skillTags,
        status: 'active',
        completedAt: null,
        extensions: [],
      };

      await db.transaction('rw', db.settings, db.goals, db.budgets, async () => {
        const existing = await db.settings.get('default');
        await db.settings.update('default', {
          onboardingCompleted: true,
          currency,
          currencyFirstSetAt: today,
          currencyLastChangedAt: null,
          dailyCap: null,
          starterChecklist: {
            ...(existing?.starterChecklist ?? {
              firstExpense: false,
              firstDayClosed: false,
              goalSet: false,
              firstCareerDay: false,
              usedTomorrowTask: false,
              viewedHistory: false,
              exportedBackup: false,
            }),
            goalSet: true,
          },
        });
        await db.goals.clear();
        await db.goals.add(goal);

        if (
          parsedDailyCap !== null &&
          Number.isFinite(parsedDailyCap) &&
          parsedDailyCap > 0
        ) {
          await db.budgets.put({
            id: `day:${today}`,
            period: 'day',
            periodKey: today,
            amount: Math.round(parsedDailyCap * 100) / 100,
            currency,
            setOnDate: today,
            setAt: new Date().toISOString(),
          });
        }
      });

      navigate('/', { replace: true });
    } catch {
      setError('Could not save your setup. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const stepLabels = ['Currency', 'Daily cap', 'Career goal'];

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-start px-4 pt-10 pb-12 sm:pt-16"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      <div className="w-full max-w-[640px]">
        {/* Brand & Progress Header */}
        <div className="mb-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
              <rect width="24" height="24" rx="6" fill="var(--brand-fill-white)" />
              <path
                d="M6.5 14.5C6.5 12.8431 7.84315 11.5 9.5 11.5C9.68 11.5 9.856 11.516 10.027 11.546C10.562 9.93 12.086 8.75 13.875 8.75C16.084 8.75 17.875 10.541 17.875 12.75C17.875 12.84 17.872 12.929 17.866 13.017C18.54 13.41 19 14.14 19 14.98C19 16.234 17.984 17.25 16.73 17.25H9.25C7.731 17.25 6.5 16.019 6.5 14.5Z"
                fill="#FFFFFF"
              />
            </svg>
            <span className="text-base font-semibold tracking-tight">Nimbus</span>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
              Step {step} of 3
            </span>
            {onToggleSnowfall && (
              <button
                type="button"
                onClick={onToggleSnowfall}
                aria-label={snowfallEnabled ? 'Pause snowfall' : 'Start snowfall'}
                data-testid="onboarding-snowfall-toggle"
                className="btn-tactile inline-flex h-9 w-9 sm:h-9 sm:w-9 items-center justify-center rounded-lg border transition-colors"
                style={{
                  backgroundColor: snowfallEnabled ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: snowfallEnabled ? 'var(--accent-solid)' : 'var(--border-subtle)',
                  color: snowfallEnabled ? 'var(--accent-text)' : 'var(--text-muted)',
                }}
              >
                <Snowflake className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Step Indicator */}
        <ol aria-label="Setup steps" className="mb-6 grid grid-cols-3 gap-2">
          {stepLabels.map((label, idx) => {
            const num = (idx + 1) as 1 | 2 | 3;
            const active = num === step;
            const done = num < step;
            return (
              <li key={label} className="space-y-1.5">
                <div
                  className="h-1.5 rounded-full transition-colors"
                  style={{
                    backgroundColor:
                      done || active ? 'var(--accent-solid)' : 'var(--track-inactive)',
                  }}
                />
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  {done && (
                    <Check
                      className="h-3.5 w-3.5"
                      style={{ color: 'var(--emerald-text)' }}
                      aria-hidden="true"
                    />
                  )}
                  <span
                    style={{
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {label}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>

        {/* Main Card */}
        <main
          data-snow-surface="hero"
          className="rounded-[var(--radius-card)] border p-5 sm:p-8"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          {step === 1 && (
            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                Choose your currency
              </h1>
              <p className="mt-1.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
                Used for logging income, expenses, and daily caps. No automatic exchange-rate conversion.
              </p>

              <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {SUPPORTED_CURRENCIES.map((c) => {
                  const selected = currency === c.code;
                  return (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => setCurrency(c.code)}
                      aria-pressed={selected}
                      className="flex flex-col items-start rounded-lg border p-3 text-left transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                        borderColor: selected ? 'var(--accent-solid)' : 'var(--border-subtle)',
                      }}
                    >
                      <span className="font-mono-num text-sm font-semibold">{c.code}</span>
                      <span className="font-mono-num text-xs mt-0.5" style={{ color: 'var(--accent-text)' }}>
                        {c.symbol}
                      </span>
                      <span
                        className="mt-1 text-[11px] leading-tight"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {c.name}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                className="mt-5 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-xs"
                style={{
                  backgroundColor: 'var(--amber-soft)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--amber-text)',
                }}
              >
                <Lock className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  To keep your records consistent, your initial currency is locked for{' '}
                  <strong className="font-mono-num">{APP_CONFIG.currencyLockDays.initial} days</strong> after setup, then{' '}
                  <strong className="font-mono-num">{APP_CONFIG.currencyLockDays.subsequent} days</strong> after any change.
                </p>
              </div>

              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold"
                >
                  Continue
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                Set today&apos;s optional budget
              </h1>
              <p className="mt-1.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
                Daily budgets are set fresh each day and lock once set — never carried over to tomorrow. You can also set weekly and monthly budgets anytime on Money.
              </p>

              <div className="mt-6">
                <label htmlFor="daily-cap" className="block text-sm font-medium">
                  Today&apos;s budget ({currency}) — optional
                </label>
                <p id="daily-cap-hint" className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Applies to Need + Want expenses for today only. Leave blank to set it on your Dashboard or Money page.
                </p>
                <input
                  id="daily-cap"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  aria-describedby="daily-cap-hint"
                  placeholder="Leave blank to skip"
                  value={dailyCapInput}
                  onChange={(e) => setDailyCapInput(e.target.value)}
                  className="font-mono-num mt-2 w-full rounded-lg border px-3.5 py-2.5 text-sm"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back
                </button>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDailyCapInput('');
                      setStep(3);
                    }}
                    className="rounded-lg px-3.5 py-2 text-sm font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Skip for now
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold"
                  >
                    Continue
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <form onSubmit={handleComplete} className="space-y-5">
              <div>
                <h1 className="text-xl font-semibold tracking-tight">
                  Define your career goal
                </h1>
                <p className="mt-1.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
                  Each logged day is scored objectively from 0–100. Scoring 75 or higher earns an emerald day toward your target.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="job-title" className="block text-sm font-medium">
                    Target job title
                  </label>
                  <input
                    id="job-title"
                    type="text"
                    required
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    placeholder="e.g. Cloud Engineer"
                    className="mt-1.5 w-full rounded-lg border px-3.5 py-2 text-sm"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="deadline" className="block text-sm font-medium">
                    Target deadline
                  </label>
                  <input
                    id="deadline"
                    type="date"
                    required
                    min={minDeadline}
                    value={deadline}
                    onChange={(e) => handleDeadlineChange(e.target.value)}
                    className="font-mono-num mt-1.5 w-full rounded-lg border px-3.5 py-2 text-sm"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="daily-hours" className="block text-sm font-medium">
                    Daily hours
                  </label>
                  <input
                    id="daily-hours"
                    type="number"
                    min="1"
                    max="14"
                    step="0.5"
                    required
                    value={dailyTargetHours}
                    onChange={(e) => setDailyTargetHours(Number(e.target.value))}
                    className="font-mono-num mt-1.5 w-full rounded-lg border px-3.5 py-2 text-sm"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                    }}
                  />
                </div>
              </div>

              {/* Skill tags */}
              <div>
                <div className="flex items-baseline justify-between">
                  <label htmlFor="custom-skill" className="text-sm font-medium">
                    Core skill tags (4–8)
                  </label>
                  <span className="font-mono-num text-xs" style={{ color: 'var(--text-muted)' }}>
                    {skillTags.length} / 8 selected
                  </span>
                </div>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                  &ldquo;Job search &amp; networking&rdquo; is always included as an on-target tag.
                </p>

                {/* Active selected tags */}
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {skillTags.map((tag) => (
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
                        onClick={() => toggleSuggestedSkill(tag)}
                        aria-label={`Remove ${tag}`}
                        className="rounded hover:opacity-75"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>

                {/* Unselected suggestions */}
                {CLOUD_ENGINEER_SKILLS.some((s) => !skillTags.includes(s)) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Suggestions:
                    </span>
                    {CLOUD_ENGINEER_SKILLS.filter((s) => !skillTags.includes(s)).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleSuggestedSkill(tag)}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs transition-colors"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        {tag}
                      </button>
                    ))}
                  </div>
                )}

                {/* Add custom tag */}
                <div className="mt-3 flex gap-2">
                  <input
                    id="custom-skill"
                    type="text"
                    value={customSkill}
                    onChange={(e) => setCustomSkill(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomSkill();
                      }
                    }}
                    placeholder="Add a custom skill tag"
                    className="min-w-0 flex-1 rounded-lg border px-3 py-1.5 text-sm"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                    }}
                  />
                  <button
                    type="button"
                    onClick={addCustomSkill}
                    className="rounded-lg border px-3 py-1.5 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    Add tag
                  </button>
                </div>
              </div>

              {/* Pre-confirmation summary */}
              <div
                className="rounded-lg border p-4 text-xs space-y-2"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="font-semibold text-sm">Review your setup</div>
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Currency</dt>
                    <dd className="font-mono-num font-medium">{currency}</dd>
                  </div>
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Daily cap</dt>
                    <dd className="font-mono-num font-medium">
                      {parsedDailyCap && parsedDailyCap > 0
                        ? formatMoney(parsedDailyCap, currency)
                        : 'Not set'}
                    </dd>
                  </div>
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Target role</dt>
                    <dd className="font-medium truncate">{jobTitle || '—'}</dd>
                  </div>
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Deadline</dt>
                    <dd className="font-mono-num font-medium">
                      {hasValidDeadline
                        ? `${formatDateWithYear(deadline)} (${totalDays}d)`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Daily target</dt>
                    <dd className="font-mono-num font-medium">{dailyTargetHours}h / day</dd>
                  </div>
                  <div>
                    <dt style={{ color: 'var(--text-muted)' }}>Greens needed</dt>
                    <dd className="font-mono-num font-medium">
                      {greensNeeded} {greensNeeded === 1 ? 'day' : 'days'} (auto)
                    </dd>
                  </div>
                </dl>
              </div>

              {error && (
                <p
                  role="alert"
                  className="text-xs font-medium"
                  style={{ color: 'var(--crimson-text)' }}
                >
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  Back
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-ink btn-primary-sheen btn-tactile inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
                >
                  {saving ? 'Saving…' : 'Confirm & open Nimbus'}
                  <Check className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}
        </main>
      </div>
    </div>
  );
}

export default OnboardingPage;
