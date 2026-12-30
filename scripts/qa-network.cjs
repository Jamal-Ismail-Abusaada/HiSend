// Run in the isolated browser launched with output/playwright/network-cli.json.
// This validates browser interactions with the explicitly pinned local server key.
// tests/network.test.mjs separately validates normal CA-chain/hostname verification.
async (page) => {
  function check(condition, message) { if (!condition) throw new Error(message); }
  const origin = 'http://127.0.0.1:5330', checks = [], errors = [], putRequests = [];
  const ownerName = 'حاسوب الاختبار الشبكي', phoneName = 'هاتف الاختبار الشبكي';
  let phoneContext, startedHere = false;
  const observe = target => {
    target.on('pageerror', error => errors.push(error.message));
    target.on('request', request => { if (request.method() === 'PUT') putRequests.push(request.url()); });
  };
  observe(page);
  try {
    await page.goto(origin + '/#settings');
    await page.reload();
    await page.locator('#language').selectOption('ar');
    await page.locator('#text-size').selectOption('100');
    await page.locator('#theme').selectOption('light');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('textbox', { name: 'اسم جهازك', exact: true }).fill(ownerName);
    await page.getByRole('button', { name: 'حفظ الاسم', exact: true }).click();
    await page.getByRole('link', { name: 'ربط هاتف', exact: true }).click();
    if (await page.getByRole('button', { name: 'تشغيل الاتصال المشفّر', exact: true }).count()) {
      await page.getByRole('button', { name: 'تشغيل الاتصال المشفّر', exact: true }).click(); startedHere = true;
    }
    await page.getByRole('link', { name: 'تنزيل شهادة الاتصال', exact: true }).waitFor();
    await page.getByRole('button', { name: 'إنشاء دعوة للهاتف', exact: true }).click();
    const invitation = await page.getByLabel('رابط الدعوة', { exact: true }).inputValue();
    const token = new URL(invitation).hash;
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: 'output/playwright/network-desktop.png', fullPage: true });
    phoneContext = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'HiSend Browser QA (Android)' });
    const phone = await phoneContext.newPage(); observe(phone);
    await phone.goto(invitation);
    await phone.getByRole('heading', { name: 'أهلًا بهاتفك', exact: true }).waitFor();
    check(!phone.url().includes(token), 'Invitation secret must be removed from the address immediately');
    check(await phone.evaluate(() => isSecureContext && Boolean(crypto.subtle)), 'The phone view needs a secure context for hashing');
    await phone.getByRole('textbox', { name: 'اسم جهازك', exact: true }).fill(phoneName);
    await phone.getByRole('button', { name: 'طلب الربط بالحاسوب', exact: true }).click();
    await phone.getByRole('heading', { name: 'خطوة واحدة من الحاسوب', exact: true }).waitFor();
    check(await phone.getByRole('button', { name: 'إرسال الملفات', exact: true }).count() === 0, 'Unapproved phone must not have sending controls');
    await phone.screenshot({ path: 'output/playwright/network-awaiting.png', fullPage: true });
    await page.getByRole('button', { name: 'السماح للجهاز', exact: true }).click();
    await phone.getByText('اتصال مشفّر بالحاسوب', { exact: true }).waitFor();
    checks.push('HTTPS invitation, secret removal, pending state, host approval and secure Web Crypto context');

    await page.getByRole('link', { name: 'استقبال', exact: true }).click();
    await page.getByRole('switch').check();
    await phone.locator('#file-picker').setInputFiles('output/playwright/fixtures/صورة أصلية.heic');
    await phone.getByRole('button', { name: new RegExp(ownerName) }).click();
    const createdResponse = phone.waitForResponse(response => response.url().endsWith('/api/transfers') && response.request().method() === 'POST');
    await phone.getByRole('button', { name: 'إرسال الملفات', exact: true }).click();
    const transfer = await (await createdResponse).json();
    await page.getByRole('button', { name: 'قبول الملفات', exact: true }).waitFor();
    check(putRequests.length === 0, 'No file uploads before transfer approval');
    await page.getByRole('button', { name: 'قبول الملفات', exact: true }).click();
    const downloadLink = page.locator(`[data-transfer="${transfer.id}"]`).getByRole('link', { name: 'حفظ الملف: صورة أصلية.heic', exact: true });
    await downloadLink.waitFor({ timeout: 30000 });
    const downloadPromise = page.waitForEvent('download'); await downloadLink.click();
    const download = await downloadPromise;
    let count = 0;
    for await (const chunk of await download.createReadStream()) for (const byte of chunk) { check(byte === count % 251, 'Downloaded file differs'); count++; }
    check(count === 2 * 1024 * 1024 + 123, 'Downloaded file size differs');
    check(download.suggestedFilename() === 'صورة أصلية.heic', 'Arabic filename differs');
    checks.push('Phone browser → host: 2 MiB+123 bytes, approval and exact downloaded content/name');

    await phone.getByRole('link', { name: 'استقبال', exact: true }).click();
    await phone.getByRole('switch').check();
    await page.getByRole('link', { name: 'إرسال', exact: true }).click();
    await page.locator('#file-picker').setInputFiles('output/playwright/fixtures/صورة أصلية.heic');
    await page.getByRole('button', { name: new RegExp(phoneName) }).click();
    await page.getByRole('button', { name: 'إرسال الملفات', exact: true }).click();
    await phone.getByRole('button', { name: 'قبول الملفات', exact: true }).click();
    const reverseDownload = phone.getByRole('link', { name: 'حفظ الملف: صورة أصلية.heic', exact: true });
    await reverseDownload.waitFor({ timeout: 30000 });
    const reversePromise = phone.waitForEvent('download'); await reverseDownload.click();
    const reverse = await reversePromise;
    count = 0;
    for await (const chunk of await reverse.createReadStream()) for (const byte of chunk) { check(byte === count % 251, 'Reverse file differs'); count++; }
    check(count === 2 * 1024 * 1024 + 123, 'Reverse size differs');
    await phone.screenshot({ path: 'output/playwright/network-phone-received.png', fullPage: true });
    checks.push('Host → phone browser: exact file transfer and manual download');

    await page.getByRole('link', { name: 'ربط هاتف', exact: true }).click();
    await page.getByRole('button', { name: 'قطع الاتصال', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'قطع الاتصال', exact: true }).click();
    await phone.getByText('افتح رابط دعوة جديدًا من شاشة «ربط هاتف» على الحاسوب.', { exact: true }).waitFor();
    checks.push('Host revocation removes phone access and requires a fresh invitation');

    for (const language of ['ar', 'en']) {
      await page.goto(origin + '/#settings');
      await page.locator('#language').selectOption(language);
      await page.locator('#text-size').selectOption('200');
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(origin + '/#connect');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        check(!overflow, `Connection screen overflows at ${width}px, ${language}, 200% text`);
      }
    }
    checks.push('Link screen: Arabic/English, 200% text, four viewport widths without horizontal overflow');
    await page.goto(origin + '/#settings');
    await page.locator('#language').selectOption('ar'); await page.locator('#text-size').selectOption('100');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(origin + '/#connect');
    await page.getByRole('button', { name: 'إيقاف اتصال الشبكة', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'إيقاف اتصال الشبكة', exact: true }).click();
    await page.getByRole('button', { name: 'تشغيل الاتصال المشفّر', exact: true }).waitFor();
    checks.push('Stopping LAN closes phone connections while the host interface stays available');
    check(errors.length === 0, errors.join('\n'));
    return checks;
  } finally {
    if (phoneContext) await phoneContext.close();
    if (startedHere) await page.request.post(origin + '/api/network/stop', { headers: { 'X-HiSend-Client': '1' }, data: {} });
    await page.request.patch(origin + '/api/device', { headers: { 'X-HiSend-Client': '1' }, data: { receiving: false } });
  }
}
