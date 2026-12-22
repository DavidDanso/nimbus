import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { fillAndSaveUnderstandingLog } from './helpers/career-v2';

const REQUIRED_SECURITY_HEADERS: Record<string, RegExp> = {
  'x-content-type-options': /^nosniff$/i,
  'referrer-policy': /^no-referrer$/i,
  'x-frame-options': /^DENY$/i,
  'permissions-policy': /camera=\(\).*microphone=\(\).*geolocation=\(\).*payment=\(\)/i,
  'content-security-policy': /default-src 'self'.*script-src 'self'.*font-src 'self'.*frame-ancestors 'none'/i,
};

async function assertRouteSecurityHeaders(
  request: APIRequestContext,
  route: string
): Promise<void> {
  const response = await request.get(route);
  expect(response.status(), `${route}: expected HTTP 200`).toBe(200);
  const headers = response.headers();
  for (const [name, pattern] of Object.entries(REQUIRED_SECURITY_HEADERS)) {
    expect(headers[name], `${route}: missing/invalid ${name} header`).toMatch(pattern);
  }
}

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
    if (type === 'error') {
      telemetry.consoleErrors.push(text);
    } else if (type === 'warning') {
      // Ignore WebKit's benign Vite modulepreload timing warning under slow CPU load
      if (text.includes('was preloaded using link preload but not used')) {
        return;
      }
      telemetry.consoleWarnings.push(text);
    }
  });

  page.on('pageerror', (err) => {
    telemetry.pageErrors.push(String(err));
  });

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

async function collectCspViolations(page: Page, telemetry: Telemetry): Promise<void> {
  const found = await page.evaluate(
    () => (window as unknown as { __nimbusCspViolations?: string[] }).__nimbusCspViolations ?? []
  );
  telemetry.cspViolations.push(...found);
}

function assertCleanTelemetry(telemetry: Telemetry, context: string): void {
  expect(telemetry.cspViolations, `${context}: CSP violations`).toEqual([]);
  expect(telemetry.pageErrors, `${context}: uncaught page errors`).toEqual([]);
  expect(telemetry.consoleErrors, `${context}: console errors`).toEqual([]);
  expect(telemetry.consoleWarnings, `${context}: console warnings`).toEqual([]);
}

async function completeOnboarding(page: Page): Promise<void> {
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Step 1: Currency -> Continue
  await page.getByRole('button', { name: /Continue/i }).click();
  // Step 2: Daily cap -> Continue
  await page.getByRole('button', { name: /Continue/i }).click();
  // Step 3: Career Goal -> Confirm & open Nimbus
  await page.getByRole('button', { name: /Confirm & open Nimbus/i }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();
}

test.describe('Nimbus Stage A Baseline E2E (production preview + CSP)', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`all 6 routes load cleanly in ${theme} theme with zero console errors/warnings, zero CSP violations, and zero overflow at 1280/820/390 widths`, async ({
      page,
      request,
      browserName,
    }) => {
      test.setTimeout(90_000);
      const telemetry = await attachTelemetry(page);
      const widths = [1280, 820, 390] as const;

      // 1. Check /onboarding before completing setup
      await page.emulateMedia({ colorScheme: theme });
      for (const width of widths) {
        await page.setViewportSize({ width, height: 860 });
        if (width === 1280) {
          await assertRouteSecurityHeaders(request, '/onboarding');
        }
        await page.goto('/onboarding');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflow, `/onboarding ${theme} ${width}px overflow`).toBeLessThanOrEqual(1);
      }

      // Complete onboarding cleanly
      await page.setViewportSize({ width: 1280, height: 860 });
      await completeOnboarding(page);

      // Explicitly switch theme via Settings
      await page.goto('/settings');
      await page
        .getByRole('group', { name: 'Theme' })
        .getByRole('button', { name: new RegExp(`^${theme}$`, 'i') })
        .click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const postOnboardingRoutes = ['/', '/money', '/career', '/history', '/settings'] as const;

      for (const width of widths) {
        await page.setViewportSize({ width, height: 860 });
        for (const route of postOnboardingRoutes) {
          if (width === 1280) {
            await assertRouteSecurityHeaders(request, route);
          }
          await page.goto(route);
          await expect(page.locator('#main-content')).toBeVisible();
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth
          );
          expect(overflow, `${route} ${theme} ${width}px overflow`).toBeLessThanOrEqual(1);

          // Save canonical Harbor & Sky screenshot set (light & dark at 1280px, plus Dashboard at 390px)
          if (
            browserName === 'chromium' &&
            ((width === 1280 &&
              (route === '/' ||
                route === '/money' ||
                route === '/history' ||
                route === '/settings')) ||
              (route === '/' && width === 390))
          ) {
            const slug = route === '/' ? 'dashboard' : route.slice(1);
            await page.screenshot({
              path: `e2e/screenshots/${slug}-${theme}-${width}.png`,
              fullPage: true,
            });
          }
        }
      }

      await collectCspViolations(page, telemetry);
      assertCleanTelemetry(telemetry, `6 routes (${theme}) x 3 widths`);
    });
  }

  test('keyboard flows (E expense, C close day, L career log, Ctrl+K palette) and refresh persistence', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(90_000);
    const telemetry = await attachTelemetry(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await completeOnboarding(page);

    // 0. On /money, set today's daily budget (locks immediately) and weekly budget (editable for 2 days)
    await page.goto('/money');
    await page.getByTestId('budget-input-day').fill('65');
    await page.getByTestId('budget-submit-day').click();
    await expect(page.getByTestId('budget-locked-day')).toBeVisible();
    await expect(page.getByTestId('budget-edit-day')).toHaveCount(0);

    await page.getByRole('tab', { name: 'week' }).click();
    await page.getByTestId('budget-input-week').fill('400');
    await page.getByTestId('budget-submit-week').click();
    await expect(page.getByTestId('budget-edit-week')).toBeVisible();
    await page.getByTestId('budget-edit-week').click();
    await page.getByTestId('budget-edit-input-week').fill('450');
    await page.getByTestId('budget-edit-save-week').click();
    await expect(page.getByTestId('budget-card-week')).toContainText('450.00');

    await page.getByRole('tab', { name: 'month' }).click();
    await page.getByTestId('budget-input-month').fill('1500');
    await page.getByTestId('budget-submit-month').click();
    await expect(page.getByTestId('budget-edit-month')).toBeVisible();

    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();

    // 1. Press E -> type amount -> choose category -> Enter logs an expense
    await page.keyboard.press('e');
    const dialog = page.locator('dialog[open]');
    await expect(dialog).toBeVisible();
    const amountInput = dialog.locator('input[type="number"]').first();
    await expect(amountInput).toBeFocused();
    await amountInput.fill('25.50');
    await dialog.getByRole('radio', { name: /Transport/i }).click();
    await amountInput.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Logged .*25\.50 in Transport/i)).toBeVisible();

    // 2. Press C -> close the day
    await page.keyboard.press('c');
    const closeDialog = page.locator('dialog[open]');
    await expect(closeDialog).toBeVisible();
    await closeDialog.getByRole('button', { name: /Close day/i }).click();
    await expect(closeDialog.getByText(/Day closed|Day sealed|Closed/i).first()).toBeVisible();
    await closeDialog.getByRole('button', { name: /Done|Close/i }).first().click();
    await expect(closeDialog).toBeHidden();

    // 3. Press L -> log a career day (Understanding Log Step Cards)
    await page.keyboard.press('l');
    const careerDialog = page.locator('dialog[open]');
    await expect(careerDialog).toBeVisible();
    await fillAndSaveUnderstandingLog(page, careerDialog, [
      {
        skillIndex: 1,
        topic: 'VPC subnet routing tables',
        rating: 5,
        minutes: '240',
        explanation:
          'Configured public and private subnet route tables with NAT gateway routing from memory cleanly.',
        proof: 'https://github.com/example/nimbus-infra/commit/abc123',
      },
    ]);
    await expect(page).toHaveURL(/\/career$/);
    await expect(page.getByText(/Saved .*AI check pending|Saved .*\/100/i)).toBeVisible();

    // 4. Ctrl+K opens the command palette (capture light & dark at 1280px in Chromium)
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    if (browserName === 'chromium') {
      await page.screenshot({
        path: 'e2e/screenshots/command-palette-light-1280.png',
      });
    }
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();

    // Switch to dark theme and capture dark Command Palette + Career score reveal screenshots
    if (browserName === 'chromium') {
      await page.getByTestId('sidebar-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.screenshot({
        path: 'e2e/screenshots/career-dark-1280.png',
        fullPage: true,
      });
      await page.keyboard.press('Control+k');
      await expect(palette).toBeVisible();
      await page.screenshot({
        path: 'e2e/screenshots/command-palette-dark-1280.png',
      });
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
      // Restore light theme for subsequent checks
      await page.getByTestId('sidebar-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    }

    // 5. Refresh keeps persisted data in IndexedDB, sidebar is sticky, and sealed days stay protected
    await page.reload();
    await expect(page).toHaveURL(/\/career$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(
      page.getByTestId('career-day-pending').or(page.getByTestId('career-day-locked'))
    ).toBeVisible();

    // Verify desktop sidebar is sticky and stays pinned at top on scroll
    const sidebar = page.getByTestId('desktop-sidebar');
    await expect(sidebar).toHaveCSS('position', 'sticky');
    await page.evaluate(() => window.scrollTo(0, 500));
    const sidebarTopAfterScroll = await sidebar.evaluate(
      (el) => Math.round(el.getBoundingClientRect().top) || 0
    );
    expect(sidebarTopAfterScroll).toBe(0);

    // Pressing L on a sealed pending day opens straight to the AI check stage (cannot edit steps 1-4)
    await page.keyboard.press('l');
    const reopenedDialog = page.locator('dialog[open]');
    await expect(reopenedDialog).toBeVisible();
    await expect(reopenedDialog.getByTestId('quiz-stage-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reopenedDialog).toBeHidden();

    // Visiting /money shows closed & locked state with no delete buttons, and E/C stay blocked
    await page.goto('/money');
    await expect(page.getByTestId('money-day-locked')).toBeVisible();
    await expect(page.getByRole('button', { name: /Delete/i })).toHaveCount(0);
    if (browserName === 'chromium') {
      await page.screenshot({
        path: 'e2e/screenshots/money-redesign-closed-1280.png',
        fullPage: true,
      });
    }
    await page.keyboard.press('e');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByText(/money day is closed and locked/i)).toBeVisible();

    // Visiting /history shows period budget and all entered days ledger cleanly
    await page.goto('/history');
    await expect(page.getByTestId('history-period-budget')).toBeVisible();
    await expect(page.getByTestId('history-day-ledger')).toBeVisible();
    await expect(page.getByTestId('history-day-ledger')).toContainText('25.50');
    if (browserName === 'chromium') {
      await page.screenshot({
        path: 'e2e/screenshots/history-ledger-1280.png',
        fullPage: true,
      });
    }

    await page.goto('/');
    await expect(page.getByText(/Closed · Loss|Closed · Profit|Closed · No-spend/i)).toBeVisible();
    await expect(page.getByTestId('money-streak-chip')).toContainText('1d streak');
    await expect(page.getByTestId('hero-career-streak')).toContainText('Today logged');
    await expect(page.getByTestId('spending-by-category-card')).toContainText('Transport');
    await expect(page.getByText('5 / 7')).toBeVisible();

    await collectCspViolations(page, telemetry);
    assertCleanTelemetry(telemetry, 'keyboard flows & persistence');
  });
});
