import { Suspense, lazy, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { APP_CONFIG } from '../../config/app-config';
import { CLOUD_ENGINEER_SKILLS } from '../../db/database';
import { startNextGoal } from '../../db/career-actions';
import {
  addDays,
  defaultGreensNeeded,
  diffDays,
} from '../../domain/dates';
import { useToday } from '../../hooks/useToday';
import type { Goal } from '../../domain/types';

const GoalCompleteShowcase = lazy(() => import('./GoalCompleteShowcase'));

interface GoalCompleteModalProps {
  open: boolean;
  goal: Goal;
  greensCount: number;
  redsCount?: number;
  totalDaysLogged?: number;
  avgScore: number;
  totalHours?: number;
  shouldFireConfetti?: boolean;
  onClose: () => void;
  onNextGoalCreated?: (newGoal: Goal) => void;
}

export function GoalCompleteModal({
  open,
  goal,
  greensCount,
  redsCount = 0,
  totalDaysLogged = greensCount,
  avgScore,
  totalHours = 0,
  shouldFireConfetti = false,
  onClose,
  onNextGoalCreated,
}: GoalCompleteModalProps) {
  const today = useToday();
  const defaultNextDeadline = addDays(
    today,
    APP_CONFIG.defaults.onboardingDeadlineOffsetDays
  );

  const [showNextForm, setShowNextForm] = useState(false);
  const [jobTitle, setJobTitle] = useState(goal.jobTitle);
  const [deadline, setDeadline] = useState(defaultNextDeadline);
  const [dailyTargetHours, setDailyTargetHours] = useState(goal.dailyTargetHours);
  const [greensNeeded, setGreensNeeded] = useState(() =>
    defaultGreensNeeded(today, defaultNextDeadline)
  );
  const [skillTags, setSkillTags] = useState<string[]>(goal.skillTags);
  const [customSkill, setCustomSkill] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const totalDays = Math.max(1, diffDays(today, deadline));

  const handleToggleSkill = (skill: string) => {
    if (skillTags.includes(skill)) {
      setSkillTags(skillTags.filter((s) => s !== skill));
    } else if (skillTags.length < APP_CONFIG.defaults.maxSkillTags) {
      setSkillTags([...skillTags, skill]);
    }
  };

  const handleAddCustom = () => {
    const trimmed = customSkill.trim();
    if (!trimmed) return;
    if (
      !skillTags.some((s) => s.toLowerCase() === trimmed.toLowerCase()) &&
      skillTags.length < APP_CONFIG.defaults.maxSkillTags
    ) {
      setSkillTags([...skillTags, trimmed]);
    }
    setCustomSkill('');
  };

  const handleSubmitNext = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!jobTitle.trim()) {
      setError('Enter a target role.');
      return;
    }
    if (
      skillTags.length < APP_CONFIG.defaults.minSkillTags ||
      skillTags.length > APP_CONFIG.defaults.maxSkillTags
    ) {
      setError('Select between 4 and 8 skill tags.');
      return;
    }
    setSaving(true);
    try {
      const created = await startNextGoal({
        jobTitle,
        deadline,
        dailyTargetHours,
        greensNeeded,
        skillTags,
      });
      onNextGoalCreated?.(created);
      onClose();
    } catch {
      setError('Could not create the next goal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Goal complete"
      subtitle="Full history for this goal is preserved permanently."
      maxWidthClass="max-w-[560px]"
    >
      {open && !showNextForm ? (
        <Suspense
          fallback={
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Loading goal summary…
            </div>
          }
        >
          <GoalCompleteShowcase
            goal={goal}
            greensCount={greensCount}
            redsCount={redsCount}
            totalDaysLogged={totalDaysLogged}
            avgScore={avgScore}
            totalHours={totalHours}
            shouldFireConfetti={shouldFireConfetti}
            onStay={onClose}
            onSetNextGoal={() => setShowNextForm(true)}
          />
        </Suspense>
      ) : (
        <form onSubmit={handleSubmitNext} className="space-y-4">
          <div>
            <label htmlFor="next-job-title" className="block text-xs font-medium mb-1">
              Next target job title
            </label>
            <input
              id="next-job-title"
              type="text"
              required
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
              }}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="next-deadline" className="block text-xs font-medium mb-1">
                Deadline
              </label>
              <input
                id="next-deadline"
                type="date"
                min={addDays(today, 7)}
                value={deadline}
                onChange={(e) => {
                  setDeadline(e.target.value);
                  setGreensNeeded(defaultGreensNeeded(today, e.target.value));
                }}
                required
                className="font-mono-num w-full rounded-lg border px-2.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
            </div>
            <div>
              <label htmlFor="next-hours" className="block text-xs font-medium mb-1">
                Daily hours
              </label>
              <input
                id="next-hours"
                type="number"
                min="1"
                max="14"
                step="0.5"
                value={dailyTargetHours}
                onChange={(e) => setDailyTargetHours(Number(e.target.value))}
                required
                className="font-mono-num w-full rounded-lg border px-2.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
            </div>
            <div>
              <label htmlFor="next-greens" className="block text-xs font-medium mb-1">
                Greens needed
              </label>
              <input
                id="next-greens"
                type="number"
                min="1"
                max={totalDays}
                value={greensNeeded}
                onChange={(e) => setGreensNeeded(Number(e.target.value))}
                required
                className="font-mono-num w-full rounded-lg border px-2.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
            </div>
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="font-medium">Core skill tags (4–8)</span>
              <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                {skillTags.length} / 8
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {skillTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-solid)',
                    color: 'var(--accent-text)',
                  }}
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove ${tag}`}
                    onClick={() => handleToggleSkill(tag)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={customSkill}
                onChange={(e) => setCustomSkill(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustom();
                  }
                }}
                placeholder="Add skill tag"
                className="flex-1 rounded-lg border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
              <button
                type="button"
                onClick={handleAddCustom}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                Add
              </button>
            </div>
            {CLOUD_ENGINEER_SKILLS.some((s) => !skillTags.includes(s)) && (
              <div className="mt-2 flex flex-wrap gap-1">
                {CLOUD_ENGINEER_SKILLS.filter((s) => !skillTags.includes(s)).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleToggleSkill(s)}
                    className="rounded border px-2 py-0.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    + {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium" style={{ color: 'var(--crimson-text)' }}>
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowNextForm(false)}
              className="btn-tactile rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
              }}
            >
              Back
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-ink btn-primary-sheen btn-tactile px-4 py-2 text-xs font-semibold"
            >
              {saving ? 'Creating…' : 'Start next goal'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
