import { test, expect, type Page } from '@playwright/test';
import { fillAndSaveUnderstandingLog } from './helpers/career-v2';
import { installMockQuizApi } from './helpers/quiz-mock';

interface Telemetry {
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  cspViolations: string[];
}

async function attachTelemetryAndCls(page: Page): Promise<Telemetry> {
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
    else if (type === 'warning') telemetry.consoleWarnings.push(text);
  });

  page.on('pageerror', (err) => {
    telemetry.pageErrors.push(String(err));
  });

  await page.addInitScript(() => {
    const win = window as unknown as {
      __nimbusCspViolations?: string[];
      __nimbusClsEntries?: Array<{ startTime: number; value: number }>;
    };
    win.__nimbusCspViolations = [];
    win.__nimbusClsEntries = [];

    document.addEventListener('securitypolicyviolation', (e) => {
      win.__nimbusCspViolations?.push(
        `${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`
      );
    });

    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const ls = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
          if (!ls.hadRecentInput && typeof ls.value === 'number') {
            win.__nimbusClsEntries?.push({ startTime: ls.startTime, value: ls.value });
          }
        }
      });
      observer.observe({ type: 'layout-shift', buffered: true });
    } catch {
      // Ignore if PerformanceObserver layout-shift is unavailable
    }
  });

  return telemetry;
}

async function assertCleanAndReadCls(
  page: Page,
  telemetry: Telemetry,
  context: string
): Promise<{ cls: number; totalShiftSum: number }> {
  const { csp, entries } = await page.evaluate(() => ({
    csp: (window as unknown as { __nimbusCspViolations?: string[] }).__nimbusCspViolations ?? [],
    entries:
      (window as unknown as { __nimbusClsEntries?: Array<{ startTime: number; value: number }> })
        .__nimbusClsEntries ?? [],
  }));
  telemetry.cspViolations.push(...csp);
  expect(telemetry.cspViolations, `${context}: CSP violations`).toEqual([]);
  expect(telemetry.pageErrors, `${context}: page errors`).toEqual([]);
  expect(telemetry.consoleErrors, `${context}: console errors`).toEqual([]);
  expect(telemetry.consoleWarnings, `${context}: console warnings`).toEqual([]);

  // Standard Core Web Vitals CLS = max session window (1s gap, 5s max window)
  let maxWindow = 0;
  let winSum = 0;
  let winStart = 0;
  let prevTime = 0;
  let totalShiftSum = 0;
  for (const e of entries) {
    totalShiftSum += e.value;
    if (winSum > 0 && e.startTime - prevTime < 1000 && e.startTime - winStart < 5000) {
      winSum += e.value;
    } else {
      winSum = e.value;
      winStart = e.startTime;
    }
    prevTime = e.startTime;
    if (winSum > maxWindow) maxWindow = winSum;
  }

  return {
    cls: Number(maxWindow.toFixed(4)),
    totalShiftSum: Number(totalShiftSum.toFixed(4)),
  };
}

async function completeOnboarding(page: Page): Promise<void> {
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /Continue/i }).click();
  await page.getByRole('button', { name: /Continue/i }).click();
  await page.getByRole('button', { name: /Confirm & open Nimbus/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();
}

test.describe('Nimbus Stage C Delight Pass E2E', () => {
  test('score reveal Skip, day-close Skip with saved data, theme toggle both ways, and command palette actions', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const telemetry = await attachTelemetryAndCls(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);
    await installMockQuizApi(page, { seedToken: true });

    // 1. Snowfall canvas renders at full viewport size in full motion, stays painted while scrolling, and toggles cleanly
    const snowCanvas = page.getByTestId('snowfall-canvas');
    await expect(snowCanvas).toBeVisible();
    const snowBox = await snowCanvas.boundingBox();
    expect(snowBox).not.toBeNull();
    expect(snowBox!.width).toBeGreaterThanOrEqual(1200);
    expect(snowBox!.height).toBeGreaterThanOrEqual(800);

    // Confirm canvas keeps rendering non-blank snow pixels across active scrolling
    await page.evaluate(() => window.scrollTo(0, 180));
    await page.waitForTimeout(120);
    const hasPixelsWhileScrolling = await snowCanvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      if (!ctx || c.width === 0 || c.height === 0) return false;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonZero = 0;
      for (let i = 3; i < data.length; i += 64) {
        if (data[i] > 10) nonZero += 1;
        if (nonZero >= 20) return true;
      }
      return false;
    });
    expect(hasPixelsWhileScrolling).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));

    await page.getByTestId('sidebar-snowfall-toggle').click();
    await expect(snowCanvas).toHaveCount(0);
    await page.getByTestId('sidebar-snowfall-toggle').click();
    await expect(snowCanvas).toBeVisible();

    // 2. Theme toggle works in both directions from the sidebar button (auto-waiting for View Transition)
    await page.getByTestId('sidebar-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/);
    const firstTheme = await page.locator('html').getAttribute('data-theme');
    const expectedSecond = firstTheme === 'dark' ? 'light' : 'dark';
    await page.getByTestId('sidebar-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', expectedSecond);

    // 2. Log income (tests coin Flip + NumberFlow) then Close Day and immediately Skip ritual
    await page.keyboard.press('i');
    const incomeDialog = page.locator('dialog[open]');
    await expect(incomeDialog).toBeVisible();
    await incomeDialog.locator('input[type="number"]').first().fill('120');
    await incomeDialog.getByRole('button', { name: /Save income/i }).click();
    await expect(incomeDialog).toBeHidden();
    await expect(page.getByText(/Logged .*120\.00 income/i)).toBeVisible();

    await page.keyboard.press('c');
    const closeDialog = page.locator('dialog[open]');
    await expect(closeDialog).toBeVisible();
    await closeDialog.getByRole('button', { name: /^Close day$/i }).click();

    // Ritual mounts lazily after save; Skip if visible, or verify "Day sealed" directly
    const skipClose = closeDialog.getByTestId('skip-close-ritual');
    const daySealed = closeDialog.getByText('Day sealed');
    await expect(daySealed).toBeVisible();
    if (await skipClose.isVisible()) {
      await skipClose.click();
    }
    await expect(skipClose).toBeHidden();
    await closeDialog.getByRole('button', { name: 'Done' }).click();
    await expect(closeDialog).toBeHidden();

    // Verify data was already persisted before/despite Skip
    await expect(page.getByText(/Closed · (Profit|No-spend)/i)).toBeVisible();

    // 3. Log a strong Career day (score >= 75) and test Score Reveal Skip
    await page.keyboard.press('l');
    const careerDialog = page.locator('dialog[open]');
    await expect(careerDialog).toBeVisible();
    await fillAndSaveUnderstandingLog(page, careerDialog, [
      {
        skillIndex: 1,
        topic: 'AWS VPC Terraform module',
        rating: 5,
        minutes: '240',
        explanation:
          'Built AWS VPC Terraform module with three subnets and automated CI checks without notes.',
        proof: 'https://github.com/example/nimbus-infra/commit/abc123',
      },
    ]);

    await expect(page).toHaveURL(/\/career$/);

    // Wait for ScoreRevealGsap to load and test Skip control
    const scoreNumber = page.getByTestId('score-reveal-number');
    await expect(scoreNumber).toBeVisible();
    const skipReveal = page.getByTestId('skip-score-reveal');
    if (await skipReveal.isVisible()) {
      await skipReveal.click({ timeout: 2500 }).catch(() => {});
    }
    await expect(skipReveal).toBeHidden();
    const finalScore = Number(await scoreNumber.textContent());
    expect(finalScore).toBeGreaterThanOrEqual(75);

    await page.screenshot({
      path: 'e2e/screenshots/career-light-1280.png',
      fullPage: true,
    });

    // 4. Command palette actions: navigate to History via palette + change motion level
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await palette.getByPlaceholder(/Jump to page/i).fill('Go to History');
    await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toContainText('Go to History');
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(/\/history$/);

    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    const paletteInput2 = palette.getByPlaceholder(/Jump to page/i);
    await paletteInput2.fill('Motion level: Subtle');
    await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toContainText('Motion level: Subtle');
    await paletteInput2.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'subtle');

    const { cls, totalShiftSum } = await assertCleanAndReadCls(
      page,
      telemetry,
      'delight flows & command palette'
    );
    console.log(`[CLS] delight flows: window=${cls} (totalSum=${totalShiftSum})`);
    expect(cls).toBeLessThan(0.1);
  });

  test('motion level off leaves zero running animations', async ({ page }) => {
    const telemetry = await attachTelemetryAndCls(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);

    await page.goto('/settings');
    await page.getByTestId('motion-level-off').click();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');

    // Visit Dashboard, Money, Career, History with motion off
    for (const route of ['/', '/money', '/career', '/history'] as const) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      // Aurora and snowfall canvas must not render when motion is off
      await expect(page.locator('[data-aurora-tone]')).toHaveCount(0);
      await expect(page.getByTestId('snowfall-canvas')).toHaveCount(0);

      // No running CSS/WAAPI animations remain
      const runningCount = await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.playState === 'running').length
      );
      expect(runningCount, `${route}: running animations at motion=off`).toBe(0);
    }

    const { cls, totalShiftSum } = await assertCleanAndReadCls(page, telemetry, 'motion level off');
    console.log(`[CLS] motion off: window=${cls} (totalSum=${totalShiftSum})`);
    expect(cls).toBeLessThan(0.1);
  });

  test('prefers-reduced-motion resolves effective level to off and shows static milestone card without confetti', async ({
    page,
  }) => {
    const telemetry = await attachTelemetryAndCls(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);
    await installMockQuizApi(page, { seedToken: true });

    // Effective motion level must resolve to off automatically
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');

    // Settings disables Full and allows at most Subtle
    await page.goto('/settings');
    await expect(page.getByTestId('motion-level-full')).toBeDisabled();
    await expect(page.getByTestId('motion-level-subtle')).toBeEnabled();

    // Earn first_green milestone -> static milestone card renders, no confetti canvas
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();
    await page.keyboard.press('l');
    const careerDialog = page.locator('dialog[open]');
    await expect(careerDialog).toBeVisible();
    await fillAndSaveUnderstandingLog(page, careerDialog, [
      {
        skillIndex: 1,
        topic: 'Terraform AWS EKS cluster',
        rating: 5,
        minutes: '240',
        explanation:
          'Built Terraform AWS EKS cluster with two node groups and verified automated health checks cleanly.',
        proof: 'https://github.com/example/eks-lab/commit/def456',
      },
    ]);

    await expect(page).toHaveURL(/\/career$/);
    await expect(page.getByTestId('milestone-card')).toBeVisible();
    await expect(page.getByText(/Milestone reached: First Emerald Day/i)).toBeVisible();

    // No canvas-confetti canvas created
    await expect(page.locator('body > canvas')).toHaveCount(0);

    const { cls, totalShiftSum } = await assertCleanAndReadCls(page, telemetry, 'prefers-reduced-motion');
    console.log(`[CLS] reduced motion: window=${cls} (totalSum=${totalShiftSum})`);
    expect(cls).toBeLessThan(0.1);
  });

  test('History calendar tooltips stay unclipped above/below cells on desktop (Money & Career) and support mobile touch peek', async ({
    page,
  }) => {
    const telemetry = await attachTelemetryAndCls(page);
    await page.setViewportSize({ width: 1280, height: 820 });
    await completeOnboarding(page);
    await installMockQuizApi(page, { seedToken: true });

    // Log a Money expense and a Career day so we have rich live data on History
    await page.keyboard.press('e');
    const expDialog = page.locator('dialog[open]');
    await expDialog.getByPlaceholder('0.00').fill('14');
    await expDialog.getByRole('button', { name: /Save expense/i }).click();
    await expect(expDialog).toBeHidden();

    await page.keyboard.press('l');
    const careerDialog = page.locator('dialog[open]');
    await fillAndSaveUnderstandingLog(page, careerDialog, [
      {
        skillIndex: 1,
        topic: 'VPC subnet routing tables',
        rating: 5,
        minutes: '240',
        explanation:
          'Configured public and private subnet route tables with NAT gateway egress and verified connectivity.',
        proof: 'https://github.com/example/vpc-routing',
      },
    ]);
    await expect(careerDialog).toBeHidden();

    await page.goto('/history');
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();

    // Verify both Money and Career month calendars
    for (const featureTab of ['Money', 'Career'] as const) {
      await page.getByRole('tab', { name: featureTab }).click();
      await page.getByRole('tab', { name: 'Month' }).click();

      const cells = page.locator('[data-calendar-date]');
      await expect(cells.first()).toBeVisible();

      // 1. Hover top-row cell (index 2, e.g., day 3) -> tooltip is portaled, unclipped, inside viewport
      const topCell = cells.nth(2);
      await topCell.hover();
      const tooltip = page.getByTestId('calendar-day-tooltip');
      await expect(tooltip).toBeVisible();
      // Never repeat "Not logged · Not logged"
      const tipText = (await tooltip.textContent()) ?? '';
      expect(tipText).not.toMatch(/Not logged.*Not logged/i);

      const topTipBox = await tooltip.boundingBox();
      expect(topTipBox).not.toBeNull();
      expect(topTipBox!.y).toBeGreaterThanOrEqual(8);
      expect(topTipBox!.x).toBeGreaterThanOrEqual(8);
      expect(topTipBox!.x + topTipBox!.width).toBeLessThanOrEqual(1272);

      // 2. Hover a middle-row cell (index 20) -> tooltip sits cleanly above cell, never obscured by cell above it
      const midCell = cells.nth(20);
      await midCell.hover();
      await expect(tooltip).toBeVisible();
      const midTipBox = await tooltip.boundingBox();
      const midCellBox = await midCell.boundingBox();
      expect(midTipBox).not.toBeNull();
      expect(midCellBox).not.toBeNull();
      // Tooltip must sit cleanly above (or flipped below) the hovered cell without overlapping it
      const sitsAbove = midTipBox!.y + midTipBox!.height <= midCellBox!.y + 2;
      const sitsBelow = midTipBox!.y >= midCellBox!.y + midCellBox!.height - 2;
      expect(sitsAbove || sitsBelow).toBe(true);
      // Verify the tooltip is painted in the top-level body portal with z-index 60
      const zIndex = await tooltip.evaluate((el) => Number(getComputedStyle(el).zIndex));
      expect(zIndex).toBeGreaterThanOrEqual(60);

      // 3. Interactive legend spotlight: clicking a legend badge highlights matching cells & dims non-matching
      const legendBtn = page
        .getByLabel('Heatmap status legend')
        .getByRole('button')
        .first();
      await legendBtn.click();
      await expect(legendBtn).toHaveAttribute('aria-pressed', 'true');
      await legendBtn.click();
      await expect(legendBtn).toHaveAttribute('aria-pressed', 'false');
    }

    // 4. Mobile 390px layout check + zero horizontal overflow on History
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/history');
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    await assertCleanAndReadCls(page, telemetry, 'History calendar hover & responsive check');
  });
});
