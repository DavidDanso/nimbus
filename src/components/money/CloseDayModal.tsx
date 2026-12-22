import { Suspense, lazy, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CheckCircle2, Lock, Scale, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { APP_CONFIG } from '../../config/app-config';
import { db } from '../../db/database';
import { closeMoneyDay } from '../../db/money-actions';
import type { ProgressionSyncResult } from '../../db/progression-actions';
import { CURRENCY_MAP, formatMoney } from '../../domain/currencies';
import { formatDateWithYear } from '../../domain/dates';
import { useToday } from '../../hooks/useToday';
import { primeCloseDayAudio } from '../../motion/close-day-sound';
import {
  computeDayTotalsForCurrency,
  computeWalletCheck,
  getPreviousClosingBalance,
  type WalletCheckResult,
} from '../../domain/money';
import type { CurrencyCode, MoneyDay } from '../../domain/types';

interface CloseDayModalProps {
  open: boolean;
  date: string;
  onClose: () => void;
  onClosed?: (
    day: MoneyDay,
    walletCheck: WalletCheckResult | null,
    progression: ProgressionSyncResult
  ) => void;
}

const CloseDayRitual = lazy(() => import('./CloseDayRitual'));

export function CloseDayModal({ open, date, onClose, onClosed }: CloseDayModalProps) {
  const settings = useLiveQuery(() => db.settings.get('default'));
  const allDays = useLiveQuery(() => db.moneyDays.toArray());
  const day = useLiveQuery(() => db.moneyDays.get(date), [date]);

  const currency: CurrencyCode = day?.currency ?? settings?.currency ?? 'GHS';
  const currencySymbol = CURRENCY_MAP[currency].symbol;

  const [actualInput, setActualInput] = useState('');
  const [surplusMode, setSurplusMode] = useState<'log_income' | 'accept_only'>('log_income');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closedResult, setClosedResult] = useState<{
    day: MoneyDay;
    walletCheck: WalletCheckResult | null;
    xpAwarded: number;
  } | null>(null);

  const closeDaySoundEnabled = settings?.closeDaySound !== false;

  const toggleCloseDaySound = () => {
    const next = !closeDaySoundEnabled;
    if (next) {
      primeCloseDayAudio();
    }
    void db.settings.update('default', { closeDaySound: next });
  };

  useEffect(() => {
    if (!open) {
      setClosedResult(null);
      return;
    }
    // Preload the lazy ritual chunk while the user reviews their summary so Close Day starts instantaneously
    void import('./CloseDayRitual');
    setActualInput(day?.closingBalance !== null && day?.closingBalance !== undefined ? String(day.closingBalance) : '');
    setSurplusMode('log_income');
    setError(null);
    setClosedResult(null);
  }, [open, date, day?.closingBalance]);

  // Exclude prior auto-generated wallet reconciliation entries from live preview
  const baseIncomes = useMemo(
    () => (day?.incomes ?? []).filter((i) => i.source !== 'Unrecorded income'),
    [day]
  );
  const baseExpenses = useMemo(
    () => (day?.expenses ?? []).filter((e) => !e.isUnknown),
    [day]
  );

  const totals = useMemo(
    () => computeDayTotalsForCurrency(baseIncomes, baseExpenses, currency),
    [baseIncomes, baseExpenses, currency]
  );

  const prevBalance = useMemo(() => {
    if (!allDays) return null;
    return getPreviousClosingBalance(allDays, date, currency);
  }, [allDays, date, currency]);

  const parsedActual = actualInput.trim() === '' ? null : Number(actualInput);

  const walletPreview = useMemo(() => {
    if (parsedActual === null || !Number.isFinite(parsedActual) || parsedActual < 0) {
      return null;
    }
    return computeWalletCheck({
      previousClosingBalance: prevBalance?.closingBalance ?? null,
      incomesTotal: totals.income,
      allExpensesIncludingSavingsTotal: totals.allOutflows,
      actualBalance: parsedActual,
    });
  }, [parsedActual, prevBalance, totals.income, totals.allOutflows]);

  const today = useToday();
  const isEmptySpending = baseExpenses.length === 0;
  const isToday = date === today;
  const isPastDayLocked = date < today;
  const isAlreadyClosed = Boolean(day?.closed && !closedResult);

  const submitClose = async (isNoSpend: boolean) => {
    setError(null);
    if (isPastDayLocked || !isToday) {
      setError('Past days are locked and can no longer be closed.');
      return;
    }
    if (isAlreadyClosed) {
      setError('This day is already closed and locked.');
      return;
    }
    if (actualInput.trim() !== '') {
      if (parsedActual === null || !Number.isFinite(parsedActual) || parsedActual < 0) {
        setError('Enter a valid non-negative wallet balance, or leave blank to skip Wallet Check.');
        return;
      }
    }

    // Unlock Web Audio synchronously inside the user's click gesture before async IndexedDB save
    if (closeDaySoundEnabled) {
      primeCloseDayAudio();
    }

    setSaving(true);
    try {
      const result = await closeMoneyDay({
        date,
        currency,
        isNoSpend,
        actualBalance: parsedActual,
        previousClosingBalance: prevBalance?.closingBalance ?? null,
        surplusMode,
      });
      const xpAwarded =
        APP_CONFIG.progression.xpAwards.moneyDayClosed +
        (result.day.isNoSpend ? APP_CONFIG.progression.xpAwards.moneyNoSpendBonus : 0);
      onClosed?.(result.day, result.walletCheck, result.progression);
      setClosedResult({ ...result, xpAwarded });
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not close the day. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitClose(false);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        closedResult
          ? `${isToday ? 'Today' : formatDateWithYear(date)} closed`
          : isToday
            ? 'Close today'
            : `Close ${formatDateWithYear(date)}`
      }
      subtitle={
        closedResult
          ? 'Your day result and Coach note have been saved.'
          : 'Review your Day Result and optionally reconcile with your Wallet Check.'
      }
      maxWidthClass="max-w-[540px]"
      footer={
        !closedResult && !isAlreadyClosed && isToday ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={toggleCloseDaySound}
              aria-pressed={closeDaySoundEnabled}
              className="btn-tactile inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: closeDaySoundEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {closeDaySoundEnabled ? (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{closeDaySoundEnabled ? 'Sound on' : 'Sound muted'}</span>
            </button>
            <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="btn-tactile min-h-[44px] rounded-[var(--radius-control)] border px-4 py-2 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="close-day-money-form"
                disabled={saving}
                className="btn-ink btn-primary-sheen btn-tactile min-h-[44px] px-4 py-2 text-sm font-semibold disabled:opacity-60"
              >
                {saving ? 'Closing…' : 'Close day'}
              </button>
            </div>
          </div>
        ) : undefined
      }
    >
      {open && closedResult ? (
        <Suspense
          fallback={
            <div className="flex min-h-[390px] items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Sealing day…
            </div>
          }
        >
          <CloseDayRitual
            day={closedResult.day}
            walletCheck={closedResult.walletCheck}
            xpAwarded={closedResult.xpAwarded}
            soundEnabled={closeDaySoundEnabled}
            onToggleSound={toggleCloseDaySound}
            onDone={onClose}
          />
        </Suspense>
      ) : isAlreadyClosed || !isToday ? (
        <div className="space-y-4">
          <div
            className="flex items-start gap-2.5 rounded-lg border px-4 py-3.5 text-sm"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <Lock className="h-4 w-4 shrink-0 mt-0.5" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold">
                {isAlreadyClosed ? 'Day closed & locked' : 'Past day locked'}
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {isAlreadyClosed
                  ? `${isToday ? 'Today' : formatDateWithYear(date)} has already been closed. Closed days cannot be edited or re-closed.`
                  : `${formatDateWithYear(date)} has already ended. Only today can be logged or closed.`}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="btn-ink btn-tactile px-4 py-2 text-sm font-semibold"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
      <form id="close-day-money-form" onSubmit={handleSubmit} className="space-y-5">
        {/* Summary Grid */}
        <div
          className="rounded-lg border p-4 space-y-3"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="grid grid-cols-3 gap-3 text-xs">
            <div>
              <div style={{ color: 'var(--text-muted)' }}>Income</div>
              <div className="font-mono-num text-sm font-semibold mt-0.5">
                {formatMoney(totals.income, currency)}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--text-muted)' }}>Need + Want</div>
              <div className="font-mono-num text-sm font-semibold mt-0.5">
                {formatMoney(totals.spent, currency)}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--text-muted)' }}>Savings</div>
              <div
                className="font-mono-num text-sm font-semibold mt-0.5"
                style={{ color: 'var(--emerald-text)' }}
              >
                {formatMoney(totals.savings, currency)}
              </div>
            </div>
          </div>

          <div
            className="flex items-center justify-between border-t pt-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div>
              <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                Day Result
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Income − (Need + Want). Savings is not counted as loss.
              </div>
            </div>
            <div
              className="font-mono-num text-lg font-semibold"
              style={{
                color: totals.net >= 0 ? 'var(--emerald-text)' : 'var(--crimson-text)',
              }}
            >
              {totals.net > 0 ? '+' : ''}
              {formatMoney(totals.net, currency)}
            </div>
          </div>
        </div>

        {/* No-spend quick close when empty */}
        {isEmptySpending && (
          <div
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border px-4 py-3"
            style={{
              backgroundColor: 'var(--emerald-soft)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="text-xs">
              <div className="font-medium" style={{ color: 'var(--emerald-text)' }}>
                No expenses logged for this day
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>
                Close immediately as a no-spend day.
              </div>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void submitClose(true)}
              className="btn-ink btn-tactile shrink-0 px-3.5 py-2 text-xs font-semibold"
            >
              I spent nothing today
            </button>
          </div>
        )}

        {/* Optional Wallet Check */}
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4" style={{ color: 'var(--accent-text)' }} aria-hidden="true" />
            <h2 className="text-sm font-semibold">Optional Wallet Check</h2>
          </div>

          <div>
            <label htmlFor="wallet-actual" className="block text-xs font-medium mb-1">
              Money actually left (cash + mobile money combined)
            </label>
            <p id="wallet-hint" className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
              {prevBalance
                ? `Last closing balance (${formatDateWithYear(prevBalance.date)}): ${formatMoney(prevBalance.closingBalance, currency)}`
                : 'Your first Wallet Check sets your starting balance baseline.'}
            </p>
            <div className="relative">
              <span
                className="font-mono-num pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm"
                style={{ color: 'var(--text-muted)' }}
              >
                {currencySymbol}
              </span>
              <input
                id="wallet-actual"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                aria-describedby="wallet-hint"
                placeholder="Leave blank to skip Wallet Check"
                value={actualInput}
                onChange={(e) => setActualInput(e.target.value)}
                className="font-mono-num w-full rounded-lg border py-2 pr-3 pl-10 text-sm font-medium"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              />
            </div>
          </div>

          {walletPreview && (
            <div
              className="rounded-lg border p-3.5 text-xs space-y-2"
              style={{
                backgroundColor:
                  walletPreview.status === 'reconciled' || walletPreview.status === 'baseline'
                    ? 'var(--emerald-soft)'
                    : 'var(--amber-soft)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {walletPreview.status === 'baseline' && (
                <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--emerald-text)' }}>
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Baseline set at{' '}
                    <strong className="font-mono-num">
                      {formatMoney(walletPreview.actualBalance, currency)}
                    </strong>
                    . Future closes will reconcile from this balance.
                  </span>
                </div>
              )}

              {walletPreview.status === 'reconciled' && (
                <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--emerald-text)' }}>
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Exact match — expected{' '}
                    <strong className="font-mono-num">
                      {formatMoney(walletPreview.expectedBalance, currency)}
                    </strong>
                    .
                  </span>
                </div>
              )}

              {walletPreview.status === 'shortfall' && (
                <div className="space-y-1">
                  <div className="font-medium" style={{ color: 'var(--amber-text)' }}>
                    Expected{' '}
                    <span className="font-mono-num">
                      {formatMoney(walletPreview.expectedBalance, currency)}
                    </span>{' '}
                    vs actual{' '}
                    <span className="font-mono-num">
                      {formatMoney(walletPreview.actualBalance, currency)}
                    </span>
                  </div>
                  <p style={{ color: 'var(--text-secondary)' }}>
                    Closing will add an <strong>Unknown</strong> expense of{' '}
                    <strong className="font-mono-num">
                      {formatMoney(walletPreview.unknownExpenseAmount, currency)}
                    </strong>{' '}
                    so your balance reconciles cleanly.
                  </p>
                </div>
              )}

              {walletPreview.status === 'surplus' && (
                <div className="space-y-2">
                  <div className="font-medium" style={{ color: 'var(--amber-text)' }}>
                    You have{' '}
                    <span className="font-mono-num">
                      {formatMoney(walletPreview.unrecordedIncomeAmount, currency)}
                    </span>{' '}
                    more than expected (expected{' '}
                    <span className="font-mono-num">
                      {formatMoney(walletPreview.expectedBalance, currency)}
                    </span>
                    ).
                  </div>
                  <fieldset className="space-y-1.5">
                    <legend className="visually-hidden">How to handle surplus balance</legend>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="surplusMode"
                        checked={surplusMode === 'log_income'}
                        onChange={() => setSurplusMode('log_income')}
                      />
                      <span>
                        Log <strong>&ldquo;Unrecorded income&rdquo;</strong> (+
                        <span className="font-mono-num">
                          {formatMoney(walletPreview.unrecordedIncomeAmount, currency)}
                        </span>
                        ) so the day reconciles <span style={{ color: 'var(--text-muted)' }}>(recommended)</span>
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="surplusMode"
                        checked={surplusMode === 'accept_only'}
                        onChange={() => setSurplusMode('accept_only')}
                      />
                      <span>Accept new closing balance without logging income</span>
                    </label>
                  </fieldset>
                </div>
              )}
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="text-xs font-medium" style={{ color: 'var(--crimson-text)' }}>
            {error}
          </p>
        )}

        <p className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Closing locks this day permanently — you can only edit entries before closing.</span>
        </p>
      </form>
      )}
    </Dialog>
  );
}
