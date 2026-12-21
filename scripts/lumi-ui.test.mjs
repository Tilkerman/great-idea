// Run against a local Vite server: LUMI_TEST_URL=http://127.0.0.1:5178/ node --test scripts/lumi-ui.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, devices, webkit } from 'playwright';

const url = new URL(process.env.LUMI_TEST_URL || 'http://127.0.0.1:5178/');
assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Use a local test instance');
const engine = process.env.LUMI_TEST_BROWSER === 'webkit' ? webkit : chromium;

async function assertReachable(locator) {
  await locator.scrollIntoViewIfNeeded();
  assert.ok(await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return (!nav.height || rect.bottom <= nav.top + 1) && element.contains(hit);
  }), `${locator} must be fully above the tab bar and clickable`);
}

for (const layout of ['desktop', 'mobile browser', 'iPhone Home']) {
  test(`Lumi saves in place, fits above tabs and exposes reorder: ${layout}`, { timeout: 45_000 }, async () => {
    const desktop = layout === 'desktop';
    const installed = layout === 'iPhone Home';
    const browser = await engine.launch({ executablePath: engine.executablePath() });
    try {
      const { defaultBrowserType: _browserType, ...iphone } = devices['iPhone SE'];
      const context = await browser.newContext(desktop ? {
        viewport: { width: 1280, height: 800 },
      } : iphone);
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
      );
      await context.addInitScript(({ installed }) => {
        localStorage.setItem('tili-onboarding-desktop-done', '1');
        localStorage.setItem('tili-onboarding-mobile-done', '1');
        if (installed) Object.defineProperty(navigator, 'standalone', { get: () => true });
      }, { installed });

      const page = await context.newPage();
      page.setDefaultTimeout(7_000);
      await page.goto(url.href);
      const nav = desktop ? '.side-nav' : '.bottom-nav';
      const tab = (name) => page.locator(`${nav}__item--${name}`);
      const add = page.locator(desktop ? '.side-nav__add' : '.bottom-nav__item--add');
      const root = page.locator('.lumi-root');
      const wish = 'Lumi layout regression';
      await tab('growth').click();
      assert.equal(await page.locator('html').evaluate((html) => html.classList.contains('is-ios-standalone')), installed);

      for (const selector of ['.welcome-button', '.intro-go']) {
        const button = root.locator(selector);
        await assertReachable(button);
        await button.click();
      }

      await add.click();
      await root.locator('#title').fill(wish);
      await root.locator('#details').fill('Long wish description. '.repeat(60));
      for (const step of ['First step', 'Second step']) {
        await root.locator('.action-item-input').fill(step);
        await root.locator('.action-item-add-btn').click();
      }

      const formSave = root.locator('.submit-button');
      await assertReachable(formSave);
      await formSave.click();
      const area = root.locator('.area-picker-item').last();
      await assertReachable(area);
      await area.click();

      const notes = root.locator('.desire-detail-entry-input');
      const header = root.locator('.desire-detail-screen .settings-topbar');
      const before = await header.elementHandle();
      assert.match(await header.innerText(), /Lumi layout regression/);
      const topBeforeEditing = await header.evaluate((el) => el.getBoundingClientRect().top);
      await notes.fill('Today’s saved text');
      if (!desktop) {
        await page.evaluate(() => {
          // A phone can leave the visible viewport panned after closing its keyboard.
          const viewport = window.visualViewport;
          Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 96 });
          viewport.dispatchEvent(new Event('resize'));
          viewport.dispatchEvent(new Event('scroll'));
        });
      }
      const save = root.locator('.desire-detail-save-button');
      await assertReachable(save);
      const detail = root.locator('.desire-detail');
      const scrollTop = await detail.evaluate((el) => el.scrollTop);
      await save.click();
      await root.locator('.desire-detail-confirmation[role="status"]').waitFor();
      assert.ok(await before.evaluate((node) => node.isConnected), 'Saving should not replace the header');
      assert.equal(await notes.inputValue(), 'Today’s saved text');
      assert.ok(Math.abs(await detail.evaluate((el) => el.scrollTop) - scrollTop) < 3, 'Saving should not reset the reading position');
      // Do not call scrollIntoView: doing so can hide a regression.
      assert.ok(await header.evaluate((el) => {
        const viewportTop = window.visualViewport?.offsetTop ?? 0;
        const title = el.querySelector('span').getBoundingClientRect();
        const back = el.querySelector('button').getBoundingClientRect();
        return title.top >= viewportTop - 1 && back.top >= viewportTop - 1;
      }), 'Title and Back must be visible after saving with the viewport still panned');
      if (!desktop) {
        await page.evaluate(() => {
          const viewport = window.visualViewport;
          delete viewport.offsetTop;
          viewport.dispatchEvent(new Event('resize'));
        });
        await page.waitForFunction((initialTop) => Math.abs(
          document.querySelector('.desire-detail-screen .settings-topbar').getBoundingClientRect().top - initialTop,
        ) < 2, topBeforeEditing);
      }

      const edit = root.locator('.desire-detail-secondary-button');
      await assertReachable(root.locator('.desire-detail-delete-button'));
      await edit.click();
      const grips = root.locator('.action-item-grip');
      const orderedSteps = () => root.locator('.action-item-text').allTextContents();
      await root.locator('.action-items-reorder-hint').waitFor();
      assert.equal(await grips.count(), 2);
      await grips.first().scrollIntoViewIfNeeded();
      await grips.last().scrollIntoViewIfNeeded();
      const first = await grips.first().boundingBox();
      const last = await grips.last().boundingBox();
      const x = first.x + first.width / 2;
      const start = first.y + first.height / 2;
      const end = last.y + last.height - 4;
      if (!desktop && engine === chromium) {
        const input = await context.newCDPSession(page);
        const touch = (type, y) => input.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
        });
        await touch('touchStart', start);
        await touch('touchMove', end);
        await touch('touchEnd', end);
      } else {
        await page.mouse.move(x, start);
        await page.mouse.down();
        await page.mouse.move(x, end, { steps: 6 });
        await page.mouse.up();
      }
      assert.deepEqual(await orderedSteps(), ['Second step', 'First step']);
      await grips.first().press('ArrowDown');
      assert.deepEqual(await orderedSteps(), ['First step', 'Second step']);
      await grips.first().press('ArrowDown');
      assert.equal(await root.locator('.action-item-edit-btn').count(), 2);
      assert.equal(await root.locator('.action-item-delete-btn').count(), 2);

      await formSave.click();
      await root.locator('.life-wheel-all-link').click();
      const cardTitle = root.getByRole('heading', { name: wish, exact: true });
      await assertReachable(cardTitle);
      await cardTitle.click();
      assert.equal(await notes.inputValue(), 'Today’s saved text');
      await edit.click();
      await grips.first().waitFor();
      assert.deepEqual(await orderedSteps(), ['Second step', 'First step']);

      await tab('settings').click();
      await page.getByRole('button', { name: /About Lumi|О Lumi|Sobre Lumi/i }).click();
      await page.getByRole('button', { name: /Wish statistics|Статистика желаний|Estadísticas de deseos/i }).click();
      const activity = root.locator('.statistics-card-activity-button').first();
      await assertReachable(activity);
      await activity.click();
      await assertReachable(root.locator('.activity-calendar-close'));
    } finally {
      await browser.close();
    }
  });
}

test('Cloud sync keeps the open wish on screen and refreshes its title', { timeout: 45_000 }, async () => {
  const browser = await engine.launch({ executablePath: engine.executablePath() });
  try {
    const { defaultBrowserType: _browserType, ...iphone } = devices['iPhone SE'];
    const context = await browser.newContext(iphone);
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
    );
    await context.addInitScript(() => {
      localStorage.setItem('tili-onboarding-desktop-done', '1');
      localStorage.setItem('tili-onboarding-mobile-done', '1');
      Object.defineProperty(navigator, 'standalone', { get: () => true });
    });

    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    await page.goto(url.href);
    const root = page.locator('.lumi-root');
    await page.locator('.bottom-nav__item--growth').click();
    for (const selector of ['.welcome-button', '.intro-go']) {
      await root.locator(selector).click();
    }

    await page.locator('.bottom-nav__item--add').click();
    await root.locator('#title').fill('Stay in this wish');
    await root.locator('.submit-button').click();
    await root.locator('.area-picker-item').last().click();
    const header = root.locator('.desire-detail-screen .settings-topbar');
    await header.waitFor();
    assert.match(await header.innerText(), /Stay in this wish/);

    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('tili-lumi-desires');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const desires = await new Promise((resolve, reject) => {
        const tx = db.transaction('desires', 'readwrite');
        const store = tx.objectStore('desires');
        const all = store.getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => reject(all.error);
        tx.oncomplete = () => {};
      });
      const wish = desires.find((row) => row.title === 'Stay in this wish');
      if (!wish) throw new Error('wish missing before sync');
      wish.title = 'Wish after cloud sync';
      await new Promise((resolve, reject) => {
        const tx = db.transaction('desires', 'readwrite');
        tx.objectStore('desires').put(wish);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      window.dispatchEvent(new Event('tili-lumi-cloud-sync'));
    });

    await header.getByText('Wish after cloud sync').waitFor();
    assert.equal(await root.locator('.life-wheel-grid').count(), 0, 'Sync must not throw the open wish back to the wheel');
    assert.match(await header.innerText(), /Wish after cloud sync/);
  } finally {
    await browser.close();
  }
});
