import { test, expect, type Locator, type Page } from '@playwright/test';
import { completeOpenQuizStage } from './helpers/career-v2';
import { installMockQuizApi } from './helpers/quiz-mock';

interface ViewportSpec {
  width: number;
  height: number;
  label: string;
  isTouch: boolean;
}

const CHROMIUM_VIEWPORTS: readonly ViewportSpec[] = [
  { width: 360, height: 740, label: '360x740', isTouch: true },
  { width: 390, height: 844, label: '390x844', isTouch: true },
  { width: 430, height: 932, label: '430x932', isTouch: true },
  { width: 768, height: 1024, label: '768x1024', isTouch: false },
  { width: 820, height: 1180, label: '820x1180', isTouch: false },
  { width: 1024, height: 768, label: '1024x768', isTouch: false },
  { width: 1280, height: 800, label: '1280x800', isTouch: false },
  { width: 1440, height: 900, label: '1440x900', isTouch: false },
  { width: 1920, height: 1080, label: '1920x1080', isTouch: false },
  { width: 844, height: 390, label: '844x390', isTouch: true },
];

const CROSS_BROWSER_VIEWPORTS: readonly ViewportSpec[] = [
  { width: 390, height: 844, label: '390x844', isTouch: true },
  { width: 820, height: 1180, label: '820x1180', isTouch: false },
  { width: 1280, height: 800, label: '1280x800', isTouch: false },
];

const SCREENSHOT_WIDTHS = new Set([390, 820, 1280]);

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

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow (scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth})`
  ).toBe(metrics.clientWidth);
}

async function assertFitsInViewport(
  page: Page,
  locator: Locator,
  label: string
): Promise<{ width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box, `${label}: missing boundingBox`).not.toBeNull();
  const vp = page.viewportSize()!;
  expect(box!.x, `${label}: left edge outside viewport`).toBeGreaterThanOrEqual(-1);
  expect(box!.y, `${label}: top edge outside viewport`).toBeGreaterThanOrEqual(-1);
  expect(
    box!.x + box!.width,
    `${label}: right edge (${box!.x + box!.width}) exceeds viewport width (${vp.width})`
  ).toBeLessThanOrEqual(vp.width + 1);
  expect(
    box!.y + box!.height,
    `${label}: bottom edge (${box!.y + box!.height}) exceeds viewport height (${vp.height})`
  ).toBeLessThanOrEqual(vp.height + 1);
  return { width: box!.width, height: box!.height };
}

async function assertHitTestable(
  page: Page,
  locator: Locator,
  label: string
): Promise<void> {
  await expect(locator, `${label}: not visible`).toBeVisible();
  await assertFitsInViewport(page, locator, label);
  const hitOk = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const topEl = document.elementFromPoint(cx, cy);
    return Boolean(topEl && (topEl === el || el.contains(topEl) || topEl.contains(el)));
  });
  expect(hitOk, `${label}: covered by another element (elementFromPoint mismatch)`).toBe(true);
}

async function assertBoxesDisjoint(
  a: Locator,
  b: Locator,
  label: string
): Promise<void> {
  const ra = await a.boundingBox();
  const rb = await b.boundingBox();
  expect(ra, `${label}: box A missing`).not.toBeNull();
  expect(rb, `${label}: box B missing`).not.toBeNull();
  const overlapX = ra!.x + ra!.width > rb!.x + 0.5 && ra!.x < rb!.x + rb!.width - 0.5;
  const overlapY = ra!.y + ra!.height > rb!.y + 0.5 && ra!.y < rb!.y + rb!.height - 0.5;
  expect(
    overlapX && overlapY,
    `${label}: boxes overlap A=${JSON.stringify(ra)} B=${JSON.stringify(rb)}`
  ).toBe(false);
}

async function completeOnboarding(page: Page, greensNeeded?: string): Promise<void> {
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /Continue/i }).click();
  await page.getByRole('button', { name: /Continue/i }).click();
  if (greensNeeded) {
    const greensInput = page.locator('#onb-greens');
    if (await greensInput.isVisible()) {
      await greensInput.fill(greensNeeded);
    }
  }
  await page.getByRole('button', { name: /Confirm & open Nimbus/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: /Money Today/i })).toBeVisible();

  // Anchor goal creation to 09:00 local time and cutoff to 23:00 so tests stay open after 21:00 local time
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

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.goto('/settings');
  await page
    .getByRole('group', { name: 'Theme' })
    .getByRole('button', { name: new RegExp(`^${theme}$`, 'i') })
    .click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test.describe('Responsive Layout Matrix & Dialog Geometry (v1.5.1)', () => {
  test('all routes have zero horizontal overflow across viewports and themes, with >= 44px mobile nav targets and screenshots', async ({
    page,
  }, testInfo) => {
    const isChromium = testInfo.project.name === 'chromium';
    test.setTimeout(isChromium ? 180_000 : 120_000);
    const viewports = isChromium ? CHROMIUM_VIEWPORTS : CROSS_BROWSER_VIEWPORTS;
    const telemetry = await attachTelemetry(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await completeOnboarding(page);

    const routes: Array<{ path: string; slug: string; navName: string }> = [
      { path: '/', slug: 'dashboard', navName: 'Dashboard' },
      { path: '/money', slug: 'money', navName: 'Money' },
      { path: '/career', slug: 'career', navName: 'Career' },
      { path: '/history', slug: 'history', navName: 'History' },
      { path: '/settings', slug: 'settings', navName: 'Settings' },
    ];

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const navSelector =
          vp.width >= 1024 ? 'aside nav[aria-label="Primary"]' : '[data-testid="mobile-bottom-nav"]';

        for (const route of routes) {
          const navLink = page.locator(navSelector).getByRole('link', {
            name: new RegExp(`^${route.navName}`, 'i'),
          });
          if (await navLink.isVisible()) {
            await navLink.click();
          } else {
            await page.goto(route.path);
          }
          await expect(page).toHaveURL(
            route.path === '/' ? /\/$/ : new RegExp(`${route.path}$`)
          );
          await expect(page.locator('#main-content')).toBeVisible();
          await assertNoHorizontalOverflow(page, `${route.path} ${theme} ${vp.label}`);

          // Touch viewports below lg (< 1024px) must show >= 44x44px bottom nav items
          if (vp.isTouch && vp.width < 1024) {
            const navItems = page.locator('[data-testid="mobile-bottom-nav"] a');
            const count = await navItems.count();
            expect(count).toBe(5);
            for (let i = 0; i < count; i += 1) {
              const box = await navItems.nth(i).boundingBox();
              expect(box, `mobile nav item ${i} at ${vp.label}`).not.toBeNull();
              expect(box!.width, `mobile nav item ${i} width at ${vp.label}`).toBeGreaterThanOrEqual(44);
              expect(box!.height, `mobile nav item ${i} height at ${vp.label}`).toBeGreaterThanOrEqual(44);
            }
          }

          if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
            await page.screenshot({
              path: `e2e/screenshots/page-${route.slug}-${theme}-${vp.width}.png`,
            });
          }
        }
      }
    }

    // Also verify /onboarding at 360x740 and 1280x800 in a fresh check (direct navigation)
    for (const vp of [
      { width: 360, height: 740, label: '360x740' },
      { width: 1280, height: 800, label: '1280x800' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/onboarding');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await assertNoHorizontalOverflow(page, `/onboarding ${vp.label}`);
    }

    await assertCleanTelemetry(page, telemetry, 'responsive routes matrix');
  });

  test('Understanding Log modal geometry: constant desktop height, unclipped skills, outside dial ticks, disjoint helper/counter, touch targets, and step screenshots', async ({
    page,
  }, testInfo) => {
    const isChromium = testInfo.project.name === 'chromium';
    test.setTimeout(isChromium ? 180_000 : 120_000);
    const telemetry = await attachTelemetry(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await completeOnboarding(page);

    const viewportsToCheck: readonly ViewportSpec[] = isChromium
      ? [
          { width: 360, height: 740, label: '360x740', isTouch: true },
          { width: 390, height: 844, label: '390x844', isTouch: true },
          { width: 430, height: 932, label: '430x932', isTouch: true },
          { width: 820, height: 1180, label: '820x1180', isTouch: false },
          { width: 1280, height: 800, label: '1280x800', isTouch: false },
          { width: 844, height: 390, label: '844x390', isTouch: true },
        ]
      : CROSS_BROWSER_VIEWPORTS;

    let added9thSkill = false;

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.goto('/career');
      await expect(page.getByRole('button', { name: /Log career day/i })).toBeVisible();

      for (const vp of viewportsToCheck) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expect(page.getByRole('button', { name: /Log career day/i })).toBeVisible();

        await page.getByRole('button', { name: /Log career day/i }).click();
        const dialog = page.locator('dialog[open]');
        await expect(dialog.getByTestId('step-1-skill')).toBeVisible();
        await expect(dialog.getByTestId('step-1-skill')).toHaveCSS('opacity', '1');

        const step1Box = await assertFitsInViewport(page, dialog, `UL step1 ${theme} ${vp.label}`);
        await assertNoHorizontalOverflow(page, `UL step1 ${theme} ${vp.label}`);
        await assertHitTestable(page, dialog.getByRole('button', { name: 'Close dialog' }), `UL close ${vp.label}`);
        await assertFitsInViewport(page, dialog.getByTestId('blind-modal-footer'), `UL footer step1 ${vp.label}`);

        // Test "+ New skill" inline form fits cleanly inside dialog & viewport
        if (!added9thSkill) {
          await dialog.getByTestId('add-new-skill-tile').click();
          const newSkillForm = dialog.getByTestId('new-skill-inline-form');
          await expect(newSkillForm).toBeVisible();
          await assertFitsInViewport(page, newSkillForm, `New skill form ${vp.label}`);
          await assertNoHorizontalOverflow(page, `New skill form ${vp.label}`);
          await newSkillForm.locator('#new-skill-inline-input').fill('Monitoring');
          const addSkillBtn = newSkillForm.getByRole('button', { name: /Add skill/i });
          await addSkillBtn.scrollIntoViewIfNeeded();
          await assertHitTestable(page, addSkillBtn, `Add skill button ${vp.label}`);
          await addSkillBtn.click();
          // Adding a skill selects it and advances to Step 2 -> go back to Step 1 so we verify all 9 skills
          await expect(dialog.getByTestId('step-2-topic')).toBeVisible();
          await dialog.getByRole('button', { name: /^Back$/i }).click();
          await expect(dialog.getByTestId('step-1-skill')).toBeVisible();
          await expect(dialog.getByTestId('step-1-skill')).toHaveCSS('opacity', '1');
          added9thSkill = true;
        }

        // All 9 skill names must be completely visible with no ellipsis or horizontal clipping
        for (let s = 1; s <= 9; s += 1) {
          const nameEl = dialog.getByTestId(`skill-tile-name-${s}`);
          await expect(nameEl).toBeVisible();
          const clip = await nameEl.evaluate((el) => ({
            textOverflow: getComputedStyle(el).textOverflow,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            text: el.textContent?.trim() ?? '',
          }));
          expect(clip.textOverflow, `skill ${s} (${clip.text}) textOverflow at ${vp.label}`).not.toBe('ellipsis');
          expect(
            clip.scrollWidth,
            `skill ${s} (${clip.text}) clipped horizontally at ${vp.label}`
          ).toBeLessThanOrEqual(clip.clientWidth + 1);
        }

        // Touch target check on Step 1 interactive buttons for touch viewports
        if (vp.isTouch) {
          const closeBox = await dialog.getByRole('button', { name: 'Close dialog' }).boundingBox();
          expect(closeBox!.width).toBeGreaterThanOrEqual(44);
          expect(closeBox!.height).toBeGreaterThanOrEqual(44);
        }

        if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
          await page.screenshot({
            path: `e2e/screenshots/ul-step1-${theme}-${vp.width}.png`,
          });
        }

        // Step 2: Long topic name
        await dialog.getByTestId('skill-tile-1').click();
        await expect(dialog.getByTestId('step-2-topic')).toBeVisible();
        await expect(dialog.getByTestId('step-2-topic')).toHaveCSS('opacity', '1');
        const step2Box = await assertFitsInViewport(page, dialog, `UL step2 ${theme} ${vp.label}`);
        await assertNoHorizontalOverflow(page, `UL step2 ${theme} ${vp.label}`);
        if (vp.width >= 1280) {
          expect(Math.abs(step2Box.height - step1Box.height)).toBeLessThanOrEqual(1);
        }
        await dialog
          .getByTestId('topic-input')
          .fill('Multi-region VPC transit gateway peering and BGP route tables');
        await assertHitTestable(page, dialog.getByTestId('next-to-understanding'), `UL step2 next ${vp.label}`);

        if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
          await page.screenshot({
            path: `e2e/screenshots/ul-step2-${theme}-${vp.width}.png`,
          });
        }

        // Step 3: Dial geometry, rating buttons / vertical radio list, disjoint helper & counter
        await dialog.getByTestId('next-to-understanding').click();
        await expect(dialog.getByTestId('step-3-understanding')).toBeVisible();
        await expect(dialog.getByTestId('step-3-understanding')).toHaveCSS('opacity', '1');
        const step3Box = await assertFitsInViewport(page, dialog, `UL step3 ${theme} ${vp.label}`);
        await assertNoHorizontalOverflow(page, `UL step3 ${theme} ${vp.label}`);
        if (vp.width >= 1280) {
          expect(Math.abs(step3Box.height - step1Box.height)).toBeLessThanOrEqual(1);
        }

        // Pick rating 2 to verify dial needle vs tick labels AND unclear helper/counter disjointness
        await dialog.getByTestId('rating-option-2').click();
        await expect(dialog.getByTestId('understanding-dial')).toHaveAttribute('data-rating', '2');
        await expect(dialog.getByTestId('followup-helper')).toBeVisible();
        await expect(dialog.getByTestId('followup-counter')).toBeVisible();
        await assertBoxesDisjoint(
          dialog.getByTestId('followup-helper'),
          dialog.getByTestId('followup-counter'),
          `Step 3 unclear helper vs counter (${theme} ${vp.label})`
        );

        // Verify dial tick labels 1..5 do NOT intersect the needle
        const needle = dialog.getByTestId('dial-needle');
        for (let r = 1; r <= 5; r += 1) {
          await assertBoxesDisjoint(
            dialog.getByTestId(`dial-tick-${r}`),
            needle,
            `Dial tick ${r} vs needle at rating 2 (${vp.label})`
          );
        }

        // Verify rating buttons show complete words without ellipsis/clipping
        for (let r = 1; r <= 5; r += 1) {
          const wordEl = dialog.getByTestId(`rating-word-${r}`);
          const wInfo = await wordEl.evaluate((el) => ({
            textOverflow: getComputedStyle(el).textOverflow,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            text: el.textContent?.trim() ?? '',
          }));
          expect(wInfo.textOverflow).not.toBe('ellipsis');
          expect(
            wInfo.scrollWidth,
            `rating ${r} (${wInfo.text}) clipped at ${vp.label}`
          ).toBeLessThanOrEqual(wInfo.clientWidth + 1);

          if (vp.width < 640) {
            const btnBox = await dialog.getByTestId(`rating-option-${r}`).boundingBox();
            expect(btnBox!.height, `vertical radio row ${r} height at ${vp.label}`).toBeGreaterThanOrEqual(48);
          }
        }

        // Fill unclear line via chip, then check rating 4 explanation helper/counter too
        await dialog.getByTestId('chip-cant-tell-yet').click();
        await dialog.getByTestId('rating-option-4').click();
        await expect(dialog.getByTestId('understanding-dial')).toHaveAttribute('data-rating', '4');
        await assertBoxesDisjoint(
          dialog.getByTestId('followup-helper'),
          dialog.getByTestId('followup-counter'),
          `Step 3 explanation helper vs counter (${theme} ${vp.label})`
        );
        await dialog
          .getByTestId('explanation-input')
          .fill(
            'A transit gateway acts as a regional hub connecting VPCs and on-prem networks with centralized route tables.'
          );

        await assertHitTestable(page, dialog.getByTestId('next-to-time'), `UL step3 next ${vp.label}`);
        await assertFitsInViewport(page, dialog.getByTestId('blind-modal-footer'), `UL footer step3 ${vp.label}`);

        if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
          await page.screenshot({
            path: `e2e/screenshots/ul-step3-${theme}-${vp.width}.png`,
          });
        }

        // Step 4: Time chips & sticky action bar
        await dialog.getByTestId('next-to-time').click();
        await expect(dialog.getByTestId('step-4-time')).toBeVisible();
        await expect(dialog.getByTestId('step-4-time')).toHaveCSS('opacity', '1');
        const step4Box = await assertFitsInViewport(page, dialog, `UL step4 ${theme} ${vp.label}`);
        await assertNoHorizontalOverflow(page, `UL step4 ${theme} ${vp.label}`);
        if (vp.width >= 1280) {
          expect(Math.abs(step4Box.height - step1Box.height)).toBeLessThanOrEqual(1);
        }
        await assertFitsInViewport(page, dialog.getByTestId('time-chip-120'), `120m chip ${vp.label}`);
        await dialog.getByTestId('time-chip-90').click();
        await assertHitTestable(page, dialog.getByTestId('finish-entry'), `UL step4 finish ${vp.label}`);
        if (vp.isTouch) {
          const finBox = await dialog.getByTestId('finish-entry').boundingBox();
          expect(finBox!.width).toBeGreaterThanOrEqual(44);
          expect(finBox!.height).toBeGreaterThanOrEqual(44);
        }

        if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
          await page.screenshot({
            path: `e2e/screenshots/ul-step4-${theme}-${vp.width}.png`,
          });
        }

        // Step 5: Wrap-up
        await dialog.getByTestId('finish-entry').click();
        await expect(dialog.getByTestId('step-5-wrapup')).toBeVisible();
        await expect(dialog.getByTestId('step-5-wrapup')).toHaveCSS('opacity', '1');
        const step5Box = await assertFitsInViewport(page, dialog, `UL step5 ${theme} ${vp.label}`);
        await assertNoHorizontalOverflow(page, `UL step5 ${theme} ${vp.label}`);
        if (vp.width >= 1280) {
          expect(Math.abs(step5Box.height - step1Box.height)).toBeLessThanOrEqual(1);
        }
        await assertHitTestable(page, dialog.getByTestId('save-understanding-day'), `UL save day ${vp.label}`);
        await assertFitsInViewport(page, dialog.getByTestId('blind-modal-footer'), `UL footer step5 ${vp.label}`);

        if (isChromium && SCREENSHOT_WIDTHS.has(vp.width) && vp.height >= 800) {
          await page.screenshot({
            path: `e2e/screenshots/ul-step5-${theme}-${vp.width}.png`,
          });
        }

        // Reset draft & close cleanly
        await dialog.getByRole('button', { name: 'Reset' }).click();
        await expect(dialog.getByTestId('step-1-skill')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      }
    }

    await assertCleanTelemetry(page, telemetry, 'Understanding Log responsive geometry');
  });

  test('Quick-Add, Close-the-Day, Command Palette, Day Detail Drawer, Sealed Revision, and Goal Completion dialogs fit viewports with hit-testable primary actions', async ({
    page,
  }, testInfo) => {
    const isChromium = testInfo.project.name === 'chromium';
    test.setTimeout(isChromium ? 150_000 : 120_000);
    page.setDefaultTimeout(12_000);
    const telemetry = await attachTelemetry(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await completeOnboarding(page);
    await installMockQuizApi(page, { seedToken: true });

    const checkViewports: readonly ViewportSpec[] = isChromium
      ? [
          { width: 360, height: 740, label: '360x740', isTouch: true },
          { width: 390, height: 844, label: '390x844', isTouch: true },
          { width: 820, height: 1180, label: '820x1180', isTouch: false },
          { width: 1280, height: 800, label: '1280x800', isTouch: false },
          { width: 844, height: 390, label: '844x390', isTouch: true },
        ]
      : CROSS_BROWSER_VIEWPORTS;

    for (const vp of checkViewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // 1. Quick-Add (Expense) modal
      await page.goto('/money');
      await expect(page.getByRole('button', { name: /Expense/i }).first()).toBeVisible();
      await page.getByRole('button', { name: /Expense/i }).first().click();
      const quickDialog = page.locator('dialog[open]');
      await expect(quickDialog).toBeVisible();
      await assertFitsInViewport(page, quickDialog, `Quick-Add ${vp.label}`);
      await assertNoHorizontalOverflow(page, `Quick-Add ${vp.label}`);
      await assertHitTestable(
        page,
        quickDialog.getByRole('button', { name: /Save expense/i }),
        `Quick-Add Save expense ${vp.label}`
      );
      if (vp.isTouch) {
        const saveBox = await quickDialog.getByRole('button', { name: /Save expense/i }).boundingBox();
        expect(saveBox!.height).toBeGreaterThanOrEqual(44);
        expect(saveBox!.width).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press('Escape');
      await expect(quickDialog).toBeHidden();

      // 2. Close-the-Day modal
      await page.getByRole('button', { name: /Close/i }).first().click();
      const closeDialog = page.locator('dialog[open]');
      await expect(closeDialog).toBeVisible();
      await assertFitsInViewport(page, closeDialog, `Close-the-Day ${vp.label}`);
      await assertNoHorizontalOverflow(page, `Close-the-Day ${vp.label}`);
      await assertHitTestable(
        page,
        closeDialog.getByRole('button', { name: /^Close day$/i }),
        `Close-the-Day primary ${vp.label}`
      );
      await page.keyboard.press('Escape');
      await expect(closeDialog).toBeHidden();

      // 3. Command Palette
      await page.getByRole('button', { name: /Open command palette/i }).first().click();
      const palette = page.getByTestId('command-palette-dialog');
      await expect(palette).toBeVisible();
      await assertFitsInViewport(page, palette, `Command Palette ${vp.label}`);
      await assertNoHorizontalOverflow(page, `Command Palette ${vp.label}`);
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();

      // 4. History Day Detail Drawer
      await page.goto('/history');
      const firstDayBtn = page.locator('main button[aria-label*=","]').first();
      await expect(firstDayBtn).toBeVisible();
      await firstDayBtn.click();
      const drawer = page.getByTestId('day-detail-drawer');
      await expect(drawer).toBeVisible();
      await assertFitsInViewport(page, drawer, `DayDetailDrawer ${vp.label}`);
      await assertNoHorizontalOverflow(page, `DayDetailDrawer ${vp.label}`);
      await assertHitTestable(
        page,
        drawer.getByRole('button', { name: /Close day detail panel/i }),
        `DayDetailDrawer close ${vp.label}`
      );
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
    }

    // 5. Save a v2 green Career day on active goal -> verify Sealed Revision modal, then trigger Goal Completion modal
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/career');
    await page.getByRole('button', { name: /Log career day/i }).click();
    const ul = page.locator('dialog[open]');
    await ul.getByTestId('skill-tile-1').click();
    await ul.getByTestId('topic-input').fill('IAM least privilege and STS assume role');
    await ul.getByTestId('next-to-understanding').click();
    await ul.getByTestId('rating-option-5').click();
    await ul
      .getByTestId('explanation-input')
      .fill('IAM roles issue temporary STS credentials scoped strictly to the session trust policy.');
    await ul.getByTestId('proof-input').fill('https://github.com/example/iam-lab');
    await ul.getByTestId('next-to-time').click();
    await ul.getByTestId('custom-time-input').fill('240');
    await ul.getByTestId('finish-entry').click();
    await ul.getByTestId('save-understanding-day').click();
    await completeOpenQuizStage(ul);

    // Skip score reveal if running, then verify Sealed Revision modal at 390x844 and 1280x800
    const skipBtn = page.getByTestId('skip-score-reveal');
    if (await skipBtn.isVisible()) {
      await skipBtn.click();
    }
    await expect(page.getByTestId('v2-entry-table')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Career score reveal 390x844');

    for (const vp of [
      { width: 390, height: 844, label: '390x844' },
      { width: 1280, height: 800, label: '1280x800' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.getByTestId('open-sealed-revision').click();
      const sealedDialog = page.locator('dialog[open]');
      await expect(sealedDialog).toBeVisible();
      await assertFitsInViewport(page, sealedDialog, `SealedRevisionModal ${vp.label}`);
      await assertNoHorizontalOverflow(page, `SealedRevisionModal ${vp.label}`);
      await assertHitTestable(
        page,
        sealedDialog.getByTestId('save-sealed-revision'),
        `SealedRevisionModal primary ${vp.label}`
      );
      await page.keyboard.press('Escape');
      await expect(sealedDialog).toBeHidden();
    }

    // 6. Verify past days are locked, then seed yesterday as green #1 + clear today so logging TODAY triggers Goal Completion (2/2 greens)
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('nimbus_db');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const idb = req.result;
          const tx = idb.transaction(['goals', 'goalDays'], 'readwrite');
          const goalStore = tx.objectStore('goals');
          const dayStore = tx.objectStore('goalDays');
          const getAll = goalStore.getAll();
          getAll.onsuccess = () => {
            const goal = getAll.result[0];
            if (goal) {
              const now = new Date();
              const pad = (n: number) => String(n).padStart(2, '0');
              const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
              const y = new Date(now.getTime() - 86_400_000);
              const yStr = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
              const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
              const twoDaysAgoStr = `${twoDaysAgo.getFullYear()}-${pad(twoDaysAgo.getMonth() + 1)}-${pad(twoDaysAgo.getDate())}`;
              goalStore.put({ ...goal, startDate: twoDaysAgoStr, createdAt: `${twoDaysAgoStr}T09:00:00.000Z`, greensNeeded: 2 });
              const getToday = dayStore.get(todayStr);
              getToday.onsuccess = () => {
                const existingToday = getToday.result;
                if (existingToday) {
                  dayStore.put({ ...existingToday, date: yStr });
                  dayStore.delete(todayStr);
                }
              };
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

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/career');
    // Stepping back 2 days (unlogged past day) must be locked with no Log button
    await page.getByRole('button', { name: 'Previous day' }).click();
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.getByTestId('career-day-locked')).toBeVisible();
    await expect(page.getByRole('button', { name: /Log this day/i })).toHaveCount(0);
    // Jump back to today and log green #2
    await page.getByRole('button', { name: /Jump to today/i }).click();
    await page.getByRole('button', { name: /Log this day/i }).click();
    const ul2 = page.locator('dialog[open]');
    await ul2.getByTestId('skill-tile-1').click();
    await ul2.getByTestId('topic-input').fill('S3 bucket policies and KMS encryption');
    await ul2.getByTestId('next-to-understanding').click();
    await ul2.getByTestId('rating-option-5').click();
    await ul2
      .getByTestId('explanation-input')
      .fill('S3 bucket policies combine with KMS key policies to enforce least-privilege access to encrypted objects.');
    await ul2.getByTestId('proof-input').fill('https://github.com/example/s3-kms');
    await ul2.getByTestId('next-to-time').click();
    await ul2.getByTestId('custom-time-input').fill('240');
    await ul2.getByTestId('finish-entry').click();
    await ul2.getByTestId('save-understanding-day').click();
    await completeOpenQuizStage(ul2);

    // Goal Completion modal should open automatically (2/2 greens!)
    const goalModal = page.locator('dialog[open]');
    await expect(goalModal).toBeVisible();
    await assertFitsInViewport(page, goalModal, 'GoalCompleteModal 390x844');
    await assertNoHorizontalOverflow(page, 'GoalCompleteModal 390x844');
    const skipGoal = goalModal.getByRole('button', { name: /Skip/i });
    if (await skipGoal.isVisible()) {
      await skipGoal.click();
    }
    await assertHitTestable(
      page,
      goalModal.getByRole('button', { name: /Set next goal/i }),
      'GoalCompleteModal Set next goal 390x844'
    );
    await goalModal.getByRole('button', { name: 'Close dialog' }).click();
    await expect(goalModal).toBeHidden();

    await assertCleanTelemetry(page, telemetry, 'all modals & drawers responsive check');
  });
});
