# Try HiSend and report a result | تجربة هاي سيند

HiSend is experimental. Use synthetic files for testing. The automated tests use an Android emulator / Windows runner against a Rust test peer; they do not establish physical phone-to-PC or real Wi-Fi behavior.

## Install and connect

1. Download the trial ZIP for your platform from [Releases](https://github.com/Jamal-Ismail-Abusaada/HiSend/releases). Extract it and read the included notices and limitations.
2. Android requires Android 10+ on an arm64 phone. Windows requires Windows 10+ and WebView2. Android uses trial signing; Windows has no production signing certificate. Install only a build you intended to test.
3. Connect both devices to the same private Wi-Fi. Open HiSend on both and turn **Receiving** on at the destination. Keep both apps open for the first test.
4. Select a synthetic file and the destination. Compare the pairing numbers shown on your own devices and approve reception. Discovery may fail on some networks; the address in Settings can be entered manually. A router may isolate clients, and Windows may need an appropriate private-network firewall rule.

The native apps do not require installing a certificate authority. The old browser preview is a separate development tool.

## Make a reproducible test set

With Python 3.9+ on your computer, from the repository root:

```sh
python scripts/test-files.py create output/device-test --size-mib 64 --small-files 100
```

This creates a new folder containing synthetic large and small files, Arabic paths, empty files, and repeated basenames in separate subfolders. It refuses to overwrite an existing folder. No real photos or personal documents are needed.

Send the entire `device-test` folder, including `manifest.json`. On the receiving Windows computer, verify the received folder (replace the example path):

```sh
python scripts/test-files.py verify "C:/Users/YourName/Downloads/HiSend/device-test"
```

For a Windows-to-Android test, send the received set back into a separate folder on Windows and verify it there. Report that this was a round-trip check. Never label that result as direct on-phone verification.

## Scenarios worth checking

| Scenario | Record |
| --- | --- |
| First transfer, both directions | Pairing and consent; matching file hashes |
| Arabic paths and repeated basenames | Names preserved, separate folders preserved |
| Large file and many small files | File sizes/counts, elapsed time, network conditions |
| Pause and resume | Whether the running transfer continues and verifies |
| Brief Wi-Fi interruption | Recovery without restarting either app; final hash result |
| Receiving off, or request declined | No file accepted without the intended permission |
| Larger text and keyboard navigation | Unreachable controls, clipped content, lost focus |
| Screen off on the phone | Android version, duration, power settings, actual result |

Resume after closing an app is not implemented. Files over 4 GB, discovery, battery use, and physical-device background operation still require validation. Do not infer transfer speed from CI or loopback results.

## Send a useful report

Use the [bug report form](https://github.com/Jamal-Ismail-Abusaada/HiSend/issues/new?template=bug_report.yml). Include the release/tag, OS versions and phone model, transfer direction, network arrangement, exact steps, and the result. Attach sanitized screenshots or logs if helpful. Keep personal files, addresses, keys, and pairing credentials out of public reports. Vulnerabilities go through [private reporting](SECURITY.md).

## بالعربية

نزّل النسخة التجريبية من Releases، وثبّتها على جهازين تملكهما، ثم وصلهما بالشبكة الخاصة نفسها. فعّل الاستقبال، وقارن رقم الاقتران على الشاشتين، وجرّب ملفات اصطناعية بدلاً من ملفاتك الشخصية. الأوامر أعلاه تنشئ ملفات اختبار وتتحقق من تطابقها بعد النقل.

سجّل نوع الجهازين وإصدارات النظام، واتجاه النقل، وما نجح وما فشل. جرّب الأسماء العربية، والإيقاف والمتابعة، وقطع Wi-Fi لفترة قصيرة دون إغلاق التطبيق. أرسل بلاغاً بخطوات قابلة للتكرار، دون بيانات شخصية. النتائج الفاشلة مفيدة أيضاً؛ لا يوجد شرط لكتابة تقييم إيجابي.
