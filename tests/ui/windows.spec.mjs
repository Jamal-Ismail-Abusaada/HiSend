import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// These tests use the real Windows UI with a fake IPC boundary. Native transfer
// integration remains covered separately by scripts/e2e/windows.mjs.
async function open(page, lang = 'en') {
  await page.addInitScript((language) => {
    localStorage.lang = language;
    const listeners = {};
    window.fixture = {
      state: { version: 1, me: { name: 'Test computer', receiving: true, addresses: ['192.0.2.1'] }, peers: [], transfers: [], devices: [], history: [] },
      reply: null,
      commands: [],
      event: (name, payload) => listeners[name]?.({ payload }),
      update(change = {}) {
        Object.assign(this.state, change);
        this.state.version++;
        this.event('state', JSON.stringify(this.state));
      },
    };
    window.__TAURI__ = {
      event: { listen: async (name, callback) => { listeners[name] = callback; return () => {}; } },
      core: { invoke: async (name, args) => {
        if (name === 'state') return JSON.stringify(window.fixture.state);
        if (name === 'folder') return 'C:\\Downloads\\HiSend';
        if (name === 'command') {
          window.fixture.commands.push(JSON.parse(args.json));
          return JSON.stringify(window.fixture.reply || { ok: true });
        }
        return [];
      } },
    };
  }, lang);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'HiSend', exact: true })).toBeVisible();
}

test('editing text preserves the selected range and direction across a state update', async ({ page }) => {
  await open(page);
  await page.locator('[data-value=text]').click();
  const field = page.getByRole('textbox');
  await field.fill('A message that is still being edited');
  await field.evaluate((e) => e.setSelectionRange(2, 12, 'backward'));
  await page.evaluate(() => window.fixture.update());
  await expect(field).toBeFocused();
  expect(await field.evaluate((e) => [e.selectionStart, e.selectionEnd, e.selectionDirection])).toEqual([2, 12, 'backward']);
});

test('Escape cancels the exit confirmation without quitting or cancelling a transfer', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.fixture.update({ transfers: [{ id: 'outgoing', out: true, peer: 'Test phone', status: 'active', total: 100, done: 20, files: [], rate: 0 }] });
    window.fixture.event('closing');
  });
  await expect(page.locator('[data-act=stay]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-act=stay]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'HiSend', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.commands)).toEqual([]);
});

test('a send rejected by the engine explains the problem and keeps the draft', async ({ page }) => {
  await open(page);
  await page.locator('[data-value=text]').click();
  await page.getByRole('textbox').fill('Keep this draft');
  await page.locator('[data-act=textNext]').click();
  await page.evaluate(() => {
    window.fixture.reply = { error: 'peer_gone' };
    window.fixture.update({ peers: [{ id: 'phone', name: 'Test phone', kind: 'phone', trust: 'known' }] });
  });
  await page.locator('[data-act=send]').click();
  await expect(page.getByRole('alert')).toContainText('could not reach');
  expect(await page.evaluate(() => window.fixture.commands.at(-1).text)).toBe('Keep this draft');
});

test('an incoming request puts keyboard focus on its heading', async ({ page }) => {
  await open(page);
  await page.locator('[data-act=choose]').focus();
  await page.evaluate(() => window.fixture.update({ transfers: [{ id: 'incoming', out: false, peer: 'Test phone', status: 'request', total: 10, count: 1, files: [{ name: 'sample.txt' }] }] }));
  await expect(page.getByRole('heading')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-act=yes]')).toBeFocused();
});

for (const lang of ['ar', 'en']) {
  for (const screen of ['home', 'settings', 'text', 'received']) {
    test(`automated accessibility: ${lang} ${screen}`, async ({ page }) => {
      await open(page, lang);
      if (screen !== 'home') await page.locator(`[data-act=go][data-value=${screen}]`).click();
      expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    });
  }
}
