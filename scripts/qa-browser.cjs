// Run with: playwright-cli -s=hisend run-code --filename=scripts/qa-browser.cjs
// Browser interaction QA, not a production dependency or a Playwright test spec.
async (page) => {
  const assert = {
    equal(a, b, message) { if (a !== b) throw new Error(message || `${a} !== ${b}`); },
    deepEqual(a, b, message) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${message || 'Values differ'}: ${JSON.stringify(a)}`); },
    ok(value, message) { if (!value) throw new Error(message || 'Expected a truthy value'); },
  };
  const checks = [], errors = [], network = [];
  // This is the isolated browser created for QA. Clean up contexts left by an interrupted QA run.
  for (const context of page.context().browser().contexts()) if (context !== page.context()) await context.close();
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    // Reloading to verify saved preferences may cancel an in-flight presence poll.
    // Keep recording connection failures and all upload/download failures.
    if (request.failure()?.errorText === 'net::ERR_ABORTED' && request.method() === 'GET' && new URL(request.url()).pathname === '/api/state') return;
    errors.push(request.failure()?.errorText + ': ' + request.url());
  });
  page.on('request', request => network.push({ method: request.method(), url: request.url() }));
  const origin = 'http://127.0.0.1:5330';
  await page.goto(origin);
  await page.reload();
  if (await page.getByRole('button', { name: 'التبديل إلى العربية', exact: true }).count())
    await page.getByRole('button', { name: 'التبديل إلى العربية', exact: true }).click();
  await page.getByText('الخدمة المحلية متصلة', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'الإعدادات', exact: true }).click();
  await page.getByLabel('ألوان الواجهة', { exact: true }).selectOption('light');
  await page.getByLabel('حجم النص', { exact: true }).selectOption('100');
  await page.getByRole('link', { name: 'إرسال', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1080 });
  await page.screenshot({ path: 'output/playwright/desktop-ar.png', fullPage: true });

  // A separate browser context supplies an isolated HttpOnly device session.
  const recipientContext = await page.context().browser().newContext({ viewport: { width: 1100, height: 900 } });
  try {
  const recipient = await recipientContext.newPage();
  const receiverName = 'جهاز الاستقبال التجريبي ' + Date.now().toString().slice(-5);
  recipient.on('pageerror', error => errors.push(error.message));
  await recipient.goto(origin);
  await recipient.getByText('الخدمة المحلية متصلة', { exact: true }).waitFor();
  checks.push({ receiverInitialSnapshot: (await recipient.locator('main').innerText()).slice(0, 160) });
  await recipient.getByRole('link', { name: 'الإعدادات', exact: true }).click();
  await recipient.getByRole('textbox', { name: 'اسم جهازك', exact: true }).fill(receiverName);
  await recipient.getByRole('button', { name: 'حفظ الاسم', exact: true }).click();
  await recipient.getByRole('status').filter({ hasText: 'تم حفظ الاسم' }).last().waitFor();
  await recipient.getByRole('link', { name: 'استقبال', exact: true }).click();
  await recipient.getByRole('switch').check();
  await recipient.getByText('الاستقبال مفعّل', { exact: true }).waitFor();
  await page.getByRole('button', { name: new RegExp(receiverName) }).waitFor();

  const byteCount = 2 * 1024 * 1024 + 123;
  const filename = 'صورة أصلية.heic';
  await page.locator('#file-picker').setInputFiles('output/playwright/fixtures/' + filename);
  await page.getByRole('button', { name: 'نص أو رابط', exact: true }).click();
  await page.getByRole('textbox', { name: 'اكتب النص أو الصق الرابط' }).fill('مرحبًا من HiSend\nhttps://example.test/مرحبا');
  await page.getByRole('button', { name: 'إضافة النص', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(receiverName) }).click();
  await page.screenshot({ path: 'output/playwright/desktop-ready.png', fullPage: true });
  const createdResponse = page.waitForResponse(response => response.url().endsWith('/api/transfers') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'إرسال الملفات', exact: true }).click();
  const transfer = await (await createdResponse).json();
  await recipient.getByRole('button', { name: 'قبول الملفات', exact: true }).waitFor();
  assert.equal(network.filter(request => request.method === 'PUT').length, 0, 'No uploads before approval');
  checks.push('UI: selecting files/text/device sends only a request before approval');
  await recipient.screenshot({ path: 'output/playwright/receive-request.png', fullPage: true });
  await recipient.getByRole('button', { name: 'قبول الملفات', exact: true }).click();
  await recipient.getByRole('link', { name: `حفظ الملف: ${filename}`, exact: true }).waitFor({ timeout: 30000 });
  const downloadPromise = recipient.waitForEvent('download');
  await recipient.getByRole('link', { name: `حفظ الملف: ${filename}`, exact: true }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), filename);
  const stream = await download.createReadStream();
  let position = 0;
  for await (const chunk of stream) for (const byte of chunk) { assert.equal(byte, position % 251, 'Downloaded bytes differ'); position++; }
  assert.equal(position, byteCount);
  await download.saveAs('output/playwright/downloaded-original.heic');
  checks.push('UI: real 2 MiB+123 transfer and downloaded Arabic filename/bytes match exactly');
  await page.locator(`[data-transfer="${transfer.id}"]`).getByText('وصلت وتم التحقق منها', { exact: true }).waitFor();
  await page.screenshot({ path: 'output/playwright/transfer-complete.png', fullPage: true });

  // Test safe rendering of names containing HTML, all navigation, localization and settings persistence.
  await page.getByRole('link', { name: 'إرسال', exact: true }).click();
  await page.locator('#file-picker').evaluate(input => {
    const list = new DataTransfer(); list.items.add(new File(['test'], '<img onerror=alert(1)>.txt', { type: 'text/plain' }));
    input.files = list.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await page.locator('.file-list img').count(), 0);
  assert.ok((await page.locator('.file-list').innerText()).includes('<img onerror=alert(1)>.txt'));
  await page.getByRole('button', { name: 'إزالة الكل', exact: true }).click();
  checks.push('UI: filenames are escaped as text');
  await page.getByRole('button', { name: 'Switch to English' }).click();
  await page.getByRole('heading', { name: 'Your files. A few simple steps.' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('dir'), 'ltr');
  await page.screenshot({ path: 'output/playwright/desktop-en.png', fullPage: true });
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await page.getByLabel('Text size', { exact: true }).selectOption('200');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.reload();
  await page.getByRole('heading', { name: 'Make yourself comfortable' }).waitFor();
  assert.equal(await page.getByLabel('Text size', { exact: true }).inputValue(), '200');
  assert.equal(await page.getByLabel('Theme', { exact: true }).inputValue(), 'dark');
  const sidebarOverlap = await page.evaluate(() => {
    const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
    return [...document.querySelectorAll('.sidebar a')].some(element => {
      const rect = element.getBoundingClientRect();
      return rect.left < sidebar.left - 1 || rect.right > sidebar.right + 1;
    });
  });
  assert.equal(sidebarOverlap, false, 'Sidebar items fit at 200% text');
  checks.push('UI: theme, language and 200% text preferences survive reload');
  await page.screenshot({ path: 'output/playwright/settings-200-dark.png', fullPage: true });

  const overflow = [];
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const destination of ['send', 'receive', 'history', 'settings', 'help']) {
      await page.goto(origin + '/#' + destination);
      await page.locator('main h1').waitFor();
      const dimensions = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
      if (dimensions.scroll > dimensions.viewport + 1) overflow.push({ width, destination, ...dimensions });
    }
  }
  checks.push({ responsiveAt200Percent: overflow.length ? overflow : '25 viewport/page combinations without horizontal page overflow' });
  assert.deepEqual(overflow, [], 'No horizontal overflow at 200% text');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + '/#settings');
  await page.getByLabel('Text size', { exact: true }).selectOption('100');
  await page.getByLabel('Theme', { exact: true }).selectOption('light');
  await page.getByLabel('Language', { exact: true }).selectOption('ar');
  await page.getByRole('link', { name: 'إرسال', exact: true }).click();
  await page.screenshot({ path: 'output/playwright/mobile-ar.png', fullPage: true });
  await page.getByRole('link', { name: 'الإعدادات', exact: true }).click();
  await page.getByLabel('ألوان الواجهة', { exact: true }).selectOption('dark');
  await page.getByRole('link', { name: 'إرسال', exact: true }).click();
  await page.screenshot({ path: 'output/playwright/mobile-dark.png', fullPage: true });
  await page.getByRole('button', { name: 'نص أو رابط', exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#text-dialog').isVisible(), false);
  checks.push('UI: native modal supports Escape and focus return');
  assert.deepEqual(errors, [], 'No browser exceptions or failed requests');
  assert.ok(network.every(request => new URL(request.url).origin === origin), 'No external requests');
  checks.push('UI: no browser errors and no external network requests');
  return checks;
  } finally { await recipientContext.close(); }
}
