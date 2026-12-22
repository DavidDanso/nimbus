import { expect, test, type Page } from '@playwright/test';
import {
  MOCK_QUIZ_TOKEN,
  installMockQuizApi,
  seedQuizTokenInBrowser,
} from './helpers/quiz-mock';
import { fillUnderstandingEntriesToWrapup } from './helpers/career-v2';

interface Telemetry {
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  cspViolations: string[];
}

async function attachTelemetry(page: Page): Promise<Telemetry> {
  const telemetry: Telemetry = {
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    cspViolations: [],
  };

  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === 'error') telemetry.consoleErrors.push(text);
    else if (type === 'warning') {
      if (text.includes('was preloaded using link preload but not used')) return;
      telemetry.consoleWarnings.push(text);
    }
  });

  page.on('pageerror', (err) => telemetry.pageErrors.push(String(err)));

  await page.addInitScript(() => {
    (window as unknown as { __nimbusCspViolations?: string[] }).__nimbusCspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __nimbusCspViolations: string[] }).__nimbusCspViolations.push(
        `${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`
      );
    });
  });

  return telemetry;
}

async function assertCleanTelemetry(
  page: Page,
  telemetry: Telemetry,
  context: string
): Promise<void> {
  const csp = await page.evaluate(
    () => (window as unknown as { __nimbusCspViolations?: string[] }).__nimbusCspViolations ?? []
  );
  telemetry.cspViolations.push(...csp);
  expect(telemetry.cspViolations, `${context}: CSP violations`).toEqual([]);
  expect(telemetry.pageErrors, `${context}: page errors`).toEqual([]);
  expect(telemetry.consoleErrors, `${context}: console errors`).toEqual([]);
  expect(telemetry.consoleWarnings, `${context}: console warnings`).toEqual([]);
}

async function completeOnboarding(page: Page, dailyHours?: string): Promise<void> {
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /Continue/i }).click();
  await page.getByRole('button', { name: /Continue/i }).click();
  if (dailyHours) {
    const hoursInput = page.locator('#onb-hours');
    if (await hoursInput.isVisible()) {
      await hoursInput.fill(dailyHours);
    }
  }
  await page.getByRole('button', { name: /Confirm & open Nimbus/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();

  // Anchor goal creation to 09:00 local and cutoff to 23:00 so tests run reliably after 21:00
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('nimbus_db');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const idb = req.result;
        const tx = idb.transaction(['goals', 'settings'], 'readwrite');
        const gStore = tx.objectStore('goals');
        const sStore = tx.objectStore('settings');
        const getGoals = gStore.getAll();
        getGoals.onsuccess = () => {
          const now = new Date();
          const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
          for (const g of getGoals.result) {
            gStore.put({ ...g, createdAt: morning });
          }
        };
        const getSetting = sStore.get('default');
        getSetting.onsuccess = () => {
          if (getSetting.result) {
            sStore.put({ ...getSetting.result, careerCutoffTime: '23:00' });
          }
        };
        tx.oncomplete = () => {
          idb.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  });
}

test.describe('AI Quiz (v1.7.0) — End-to-End Verification', () => {
  test('not connected shows wrap-up warning, keeps day pending (never green), and Dashboard banner dismisses cleanly', async ({
    page,
  }) => {
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);

    // One-time dismissible Dashboard banner appears when disconnected
    const banner = page.getByTestId('ai-quiz-connect-banner');
    await expect(banner).toBeVisible();
    await page.getByTestId('dismiss-ai-quiz-banner').click();
    await expect(banner).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();
    await expect(page.getByTestId('ai-quiz-connect-banner')).toHaveCount(0);

    // Open Understanding Log -> log a strong study day while NOT connected
    await page.keyboard.press('l');
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();
    await fillUnderstandingEntriesToWrapup(page, dialog, [
      {
        skillIndex: 1,
        topic: 'VPC route tables and NAT',
        rating: 5,
        minutes: '240',
        explanation:
          'Public subnets route 0.0.0.0/0 to IGW while private subnets route through NAT gateway cleanly.',
        proof: 'https://github.com/example/vpc-routing',
      },
    ]);

    // Wrap-up must warn that today cannot turn green without the AI check
    await expect(dialog.getByTestId('wrapup-quiz-warning')).toBeVisible();
    await expect(dialog.getByTestId('wrapup-quiz-warning')).toContainText(
      /cannot turn green without the AI check/i
    );
    await dialog.getByTestId('save-understanding-day').click();
    await expect(dialog).toBeHidden();

    // Career page shows Pending card (grade hidden, NOT green!)
    await expect(page).toHaveURL(/\/career$/);
    await expect(page.getByTestId('pending-quiz-card')).toBeVisible();
    await expect(page.getByTestId('career-day-pending')).toBeVisible();
    await expect(page.getByTestId('verdict-card')).toHaveCount(0);

    // Dashboard also shows the pending card and hides the score
    await page.goto('/');
    await expect(page.getByTestId('pending-quiz-card')).toBeVisible();
    await expect(page.getByTestId('today-career-status')).toContainText('AI check pending');

    await assertCleanTelemetry(page, telemetry, 'not connected pending flow');
  });

  test('#connect fragment connects device once, strips hash, verifies /v1/health, and Settings reflects connection', async ({
    page,
  }) => {
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    const mock = await installMockQuizApi(page, { seedToken: false });
    await completeOnboarding(page);

    // Navigate with #connect=<token>
    await page.goto(`/#connect=${MOCK_QUIZ_TOKEN}`);
    await expect(page.getByText('AI quiz connected')).toBeVisible();

    // Hash must be immediately removed from URL
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');
    expect(mock.healthCalls).toBeGreaterThanOrEqual(1);

    // Settings AI quiz card shows Connected, model name, usage, and working Test connection + Disconnect
    await page.goto('/settings');
    await expect(page.getByTestId('ai-quiz-settings-card')).toBeVisible();
    await expect(page.getByTestId('ai-quiz-connection-status')).toHaveText('Connected');
    await expect(page.getByTestId('ai-quiz-model-name')).toContainText('gemini-3.6-flash');
    await page.getByTestId('ai-quiz-test-connection').click();
    await expect(page.getByTestId('ai-quiz-status-msg')).toContainText(/Healthy/i);

    await assertCleanTelemetry(page, telemetry, '#connect fragment flow');
  });

  test('connected full flow: allocation (5+3=8), skeleton, paste block + toggle, reload resume, Ctrl+Enter, exact formula reveal, dispute recompute, and History v3 detail', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page, '3'); // 180m daily target

    // Connect with mock API: delay generation 350ms so skeleton is observable;
    // score 3 on every answered question, 0 on "I don't know"
    const mock = await installMockQuizApi(page, {
      seedToken: true,
      generateDelayMs: 350,
    });
    mock.setScoreRule((item) => {
      if (item.dontKnow || !item.answer.trim()) return 0;
      return 3;
    });

    await page.goto('/career');
    await expect(page.getByRole('button', { name: /Log career day/i })).toBeVisible();
    await page.keyboard.press('l');
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();

    // Two topics: 100m (5) + 60m (4 -> trimmed to 3 by 8/day cap) => 8 questions total!
    // Self grade (4h = 240m default target): 160m at rating 5 (100% share) => floor(160/240 * 100) = 66!
    await fillUnderstandingEntriesToWrapup(page, dialog, [
      {
        skillIndex: 1,
        topic: 'Bastion host architecture',
        rating: 5,
        minutes: '100',
        explanation:
          'Isolated jump host in a public subnet using Session Manager or strict SSH ingress.',
        proof: 'https://github.com/example/bastion-lab',
      },
      {
        skillIndex: 1,
        topic: 'IAM permission boundaries',
        rating: 5,
        minutes: '60',
        explanation:
          'Permission boundaries cap the maximum effective permissions a delegated IAM role can exercise.',
        proof: 'https://github.com/example/iam-boundaries',
      },
    ]);

    const primaryBtn = dialog.getByTestId('save-understanding-day');
    await expect(primaryBtn).toHaveText(/Continue to AI check/i);
    await primaryBtn.click();

    // Generation skeleton appears inside the SAME dialog
    await expect(dialog.getByTestId('quiz-stage-panel')).toBeVisible();
    await expect(dialog.getByTestId('quiz-generating-state')).toBeVisible();

    // Questions arrive: exact allocated count 8, left rail shows "AI CHECK"
    await expect(dialog.getByTestId('quiz-question-stage')).toBeVisible();
    await expect(dialog.getByTestId('quiz-question-counter')).toHaveText('Question 1 of 8');
    await expect(dialog.getByTestId('quiz-left-rail')).toContainText('AI CHECK');
    await expect(dialog.getByTestId('quiz-left-rail')).toContainText('Bastion host architecture');
    await expect(dialog.getByTestId('quiz-left-rail')).toContainText('1 of 5');

    // Focus moves to the question heading on question change
    await expect(dialog.getByTestId('quiz-question-text')).toBeFocused();

    // Closed-book paste blocking works by default
    const textarea = dialog.getByTestId('quiz-answer-textarea');
    await textarea.focus();
    await textarea.dispatchEvent('paste');
    await expect(dialog.getByTestId('paste-blocked-notice')).toContainText(
      'Closed book: paste is off'
    );

    // Answer Q1, move next via Ctrl+Enter, mark Q2 as "I don't know", go Back to Q1 and edit!
    await textarea.fill('Private subnets isolate workloads while SSM removes inbound SSH ports.');
    await textarea.press('Control+Enter');
    await expect(dialog.getByTestId('quiz-question-counter')).toHaveText('Question 2 of 8');

    await dialog.getByTestId('quiz-dont-know-btn').click();
    await expect(textarea).toBeDisabled();

    // Wait >400ms debounce so autosave persists to IndexedDB, then RELOAD page and resume!
    await page.waitForTimeout(550);
    await page.reload();

    // Pending card appears on Career page -> clicking Resume opens right back into the quiz!
    await expect(page.getByTestId('pending-quiz-card')).toBeVisible();
    await page.getByTestId('resume-ai-quiz-btn').click();

    const resumedDialog = page.locator('dialog[open]');
    await expect(resumedDialog.getByTestId('quiz-question-stage')).toBeVisible();
    // Q1 & Q2 were answered/marked -> resumes directly at Q3!
    await expect(resumedDialog.getByTestId('quiz-question-counter')).toHaveText('Question 3 of 8');

    // Back to Q1 confirms autosaved text is preserved
    await resumedDialog.getByTestId('quiz-back-btn').click();
    await expect(resumedDialog.getByTestId('quiz-question-counter')).toHaveText('Question 2 of 8');
    await resumedDialog.getByTestId('quiz-back-btn').click();
    await expect(resumedDialog.getByTestId('quiz-question-counter')).toHaveText('Question 1 of 8');
    await expect(resumedDialog.getByTestId('quiz-answer-textarea')).toHaveValue(
      /Private subnets isolate workloads/
    );

    // Answer Q3..Q8 (leaving Q2 as "I don't know" -> 7×3 = 21 out of 24 => Q = floor(2100/24) = 87%)
    // L = floor(160/180 * 100) = 88. Blended = floor((35*88 + 65*87)/100) = floor((3080+5655)/100) = 87!
    await resumedDialog.getByTestId('quiz-next-btn').click(); // Q2 (already dontKnow)
    await resumedDialog.getByTestId('quiz-next-btn').click(); // Q3
    for (let q = 3; q <= 8; q += 1) {
      await expect(resumedDialog.getByTestId('quiz-question-counter')).toHaveText(
        `Question ${q} of 8`
      );
      await resumedDialog
        .getByTestId('quiz-answer-textarea')
        .fill(`Reasoning for question ${q}: scope blast radius, enforce least privilege, verify telemetry.`);
      if (q < 8) {
        await resumedDialog.getByTestId('quiz-next-btn').click();
      } else {
        await resumedDialog.getByTestId('quiz-submit-btn').click();
      }
    }

    await expect(resumedDialog).toBeHidden();

    // Score reveal displays exact formula result: L=66, Q=87% -> floor((35*66 + 65*87)/100) = 79!
    const skipBtn = page.getByTestId('skip-score-reveal');
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click().catch(() => {});
    }
    await expect(page.getByTestId('score-reveal-number')).toHaveText('79');
    await expect(page.getByTestId('ai-quiz-blend-summary')).toContainText(
      'Self grade 66, AI check 87%'
    );
    await expect(page.getByTestId('ai-quiz-topic-bars')).toBeVisible();
    await expect(page.getByTestId('ai-quiz-overall-note')).toBeVisible();
    await expect(page.getByTestId('ai-quiz-question-row')).toHaveCount(8);

    // Dispute Q2 (the 0/3 "I don't know" question) -> remaining 7 questions all 3/3 => Q=100%,
    // final = floor((35*66 + 65*100)/100) = floor(8810/100) = 88!
    await page.getByTestId('dispute-question-q-1-2').click();
    await expect(page.getByTestId('disputed-badge-q-1-2')).toBeVisible();
    await expect(page.getByTestId('score-reveal-number')).toHaveText('88');
    await expect(page.getByTestId('ai-quiz-blend-summary')).toContainText(
      'Self grade 66, AI check 100%'
    );

    // Settings paste-block toggle turns off cleanly
    await page.goto('/settings');
    const pasteToggle = page.getByTestId('ai-quiz-block-paste-toggle');
    await expect(pasteToggle).toHaveAttribute('aria-checked', 'true');
    await pasteToggle.click();
    await expect(pasteToggle).toHaveAttribute('aria-checked', 'false');

    // History Day detail renders v3 AI check breakdown cleanly
    await page.goto('/history');
    await page.getByRole('tab', { name: 'Career' }).click();
    await page.getByRole('tab', { name: 'day' }).click();
    await expect(page.getByTestId('history-v3-detail')).toBeVisible();
    await expect(page.getByTestId('ai-quiz-blend-summary')).toContainText(
      'Self grade 66, AI check 100%'
    );

    await assertCleanTelemetry(page, telemetry, 'connected full AI quiz flow');
  });

  test('offline + fake clock past local midnight finalizes pending day to capped 74 with "AI check unavailable"', async ({
    page,
    context,
  }) => {
    const telemetry = await attachTelemetry(page);
    await page.clock.install({ time: new Date(2026, 11, 18, 19, 30, 0) });
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);
    await seedQuizTokenInBrowser(page, MOCK_QUIZ_TOKEN);

    // Go offline and log a 100-grade study day
    await page.goto('/career');
    const logBtn = page.getByRole('button', { name: /Log (career|this) day/i }).first();
    await expect(logBtn).toBeVisible();
    await context.setOffline(true);
    await logBtn.click();
    const dialog = page.locator('dialog[open]');
    await fillUnderstandingEntriesToWrapup(page, dialog, [
      {
        skillIndex: 1,
        topic: 'CloudFront OAC policies',
        rating: 5,
        minutes: '240',
        explanation:
          'Origin Access Control signs S3 requests with SigV4 so the bucket stays completely private.',
        proof: 'https://github.com/example/cf-oac',
      },
    ]);
    await expect(dialog.getByTestId('wrapup-quiz-warning')).toBeVisible();
    await dialog.getByTestId('save-understanding-day').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('pending-quiz-card')).toBeVisible();

    // Advance fake clock past local midnight (Dec 19 00:05) and reload -> finalizer runs!
    await context.setOffline(false);
    await page.clock.setSystemTime(new Date(2026, 11, 19, 0, 5, 0));
    await page.reload();

    // Step back to Dec 18 on Career page -> finalized at 74 with "AI check unavailable"
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.getByTestId('score-reveal-number')).toHaveText('74');
    await expect(page.getByTestId('ai-quiz-unavailable-note')).toContainText(
      'AI check unavailable'
    );

    await assertCleanTelemetry(page, telemetry, 'offline midnight fallback');
  });

  test('handles 502 retry recovery, 429 daily limit, and 390px mobile layout with zero overflow', async ({
    page,
  }) => {
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await completeOnboarding(page);

    const mock = await installMockQuizApi(page, { seedToken: true });
    // First 2 fetches fail with 502 (client retries once on 502, so set persistent 502 first to surface Retry button)
    mock.setGeneratePersistentError(502, 'UPSTREAM_ERROR', 'Upstream Gemini error', true);

    await page.goto('/career');
    await page.getByRole('button', { name: /Log career day/i }).click();
    const dialog = page.locator('dialog[open]');
    await fillUnderstandingEntriesToWrapup(page, dialog, [
      {
        skillIndex: 1,
        topic: 'Lambda concurrency limits',
        rating: 4,
        minutes: '60',
        explanation:
          'Reserved concurrency guarantees capacity and caps blast radius for downstream APIs.',
      },
    ]);
    await dialog.getByTestId('save-understanding-day').click();

    // 502 surfaces error card with Retry button
    await expect(dialog.getByTestId('quiz-generation-error')).toBeVisible();
    await expect(dialog.getByTestId('quiz-retry-generate')).toBeVisible();

    // Switch to 429 daily limit -> non-retryable calm error
    mock.setGeneratePersistentError(
      429,
      'DAILY_LIMIT',
      'Daily AI quiz limit reached. Try again tomorrow.',
      false
    );
    await dialog.getByTestId('quiz-retry-generate').click();
    await expect(dialog.getByTestId('quiz-generation-error')).toContainText(
      /Daily AI quiz limit reached/i
    );

    // Now clear error and retry once more (attempt 3 of 3) -> succeeds at 390px!
    mock.clearGenerateError();
    await dialog.getByTestId('quiz-retry-generate').click();
    await expect(dialog.getByTestId('quiz-question-stage')).toBeVisible();

    // Verify 390px mobile layout: zero horizontal overflow & >= 44px button targets
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    const nextBox = await dialog.getByTestId('quiz-next-btn').boundingBox();
    expect(nextBox).not.toBeNull();
    expect(nextBox!.height).toBeGreaterThanOrEqual(44);
    await expect(dialog.getByTestId('quiz-phone-edit-topics')).toBeVisible();

    // Ignore Chromium's expected network status console logs from the intentionally mocked 502/429 responses
    telemetry.consoleErrors = telemetry.consoleErrors.filter(
      (msg) => !/status of (502|429)\b/.test(msg)
    );
    await assertCleanTelemetry(page, telemetry, '502/429 & 390px mobile layout');
  });

  test('Back button on Q1 returns to wrap-up to edit topics and regenerates tailored questions', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);
    const mock = await installMockQuizApi(page, { seedToken: true });

    await page.goto('/career');
    await page.getByRole('button', { name: /Log career day/i }).click();
    const dialog = page.locator('dialog[open]');

    await fillUnderstandingEntriesToWrapup(page, dialog, [
      {
        skillIndex: 1,
        topic: 'VPC and Subnets',
        rating: 4,
        minutes: '45',
        explanation:
          'Divided a /16 VPC CIDR into public and private subnets across two AZs cleanly.',
      },
    ]);
    await dialog.getByTestId('save-understanding-day').click();
    await expect(dialog.getByTestId('quiz-question-stage')).toBeVisible();
    await expect(dialog.getByTestId('quiz-topic-chip')).toContainText('VPC and Subnets');
    expect(mock.generateCalls).toBe(1);

    // Desktop rail "Edit topics & notes" button must stay strictly above the modal footer (never obscured)
    const railEditBtn = dialog.getByTestId('quiz-rail-edit-topics');
    const modalFooter = dialog.getByTestId('blind-modal-footer');
    await expect(railEditBtn).toBeVisible();
    const editBox = await railEditBtn.boundingBox();
    const footerBox = await modalFooter.boundingBox();
    expect(editBox).not.toBeNull();
    expect(footerBox).not.toBeNull();
    expect(editBox!.y + editBox!.height).toBeLessThanOrEqual(footerBox!.y + 1);
    const editHitOk = await railEditBtn.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(topEl && (topEl === el || el.contains(topEl)));
    });
    expect(editHitOk).toBe(true);

    // Click Back ("Edit topics") on Q1 -> returns to wrap-up!
    const backBtn = dialog.getByTestId('quiz-back-btn');
    await expect(backBtn).toBeEnabled();
    await backBtn.click();
    await expect(dialog.getByTestId('step-5-wrapup')).toBeVisible();

    // Return without changing anything -> reuses existing questions (no extra API call)
    await dialog.getByTestId('save-understanding-day').click();
    await expect(dialog.getByTestId('quiz-question-stage')).toBeVisible();
    expect(mock.generateCalls).toBe(1);

    // Click Edit topics again, edit the topic to Docker layers -> regenerates tailored questions!
    await dialog.getByTestId('quiz-back-btn').click();
    await expect(dialog.getByTestId('step-5-wrapup')).toBeVisible();
    await dialog.getByRole('button', { name: /Edit VPC and Subnets/i }).click();
    // Advance skill -> edit topic -> rating -> time -> wrap-up
    await expect(dialog.getByTestId('step-1-skill')).toBeVisible();
    await dialog.getByTestId('skill-tile-1').click();
    await expect(dialog.getByTestId('step-2-topic')).toBeVisible();
    await dialog.getByTestId('topic-input').fill('Dockerfile multi-stage builds');
    await dialog.getByTestId('next-to-understanding').click();
    await expect(dialog.getByTestId('step-3-understanding')).toBeVisible();
    await dialog.getByTestId('next-to-time').click();
    await expect(dialog.getByTestId('step-4-time')).toBeVisible();
    await dialog.getByTestId('finish-entry').click();
    await expect(dialog.getByTestId('step-5-wrapup')).toBeVisible();

    await dialog.getByTestId('save-understanding-day').click();
    await expect(dialog.getByTestId('quiz-question-stage')).toBeVisible();
    expect(mock.generateCalls).toBe(2);
    await expect(dialog.getByTestId('quiz-topic-chip')).toContainText(
      'Dockerfile multi-stage builds'
    );

    await assertCleanTelemetry(page, telemetry, 'back-to-edit and regenerate');
  });
});
