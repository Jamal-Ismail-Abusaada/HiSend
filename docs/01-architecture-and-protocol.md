# HiSend: البنية الهندسية وبروتوكول النقل

المرحلة الأولى (دراسة للمراجعة قبل التنفيذ) · 30 ديسمبر 2026 · النطاق الحالي: Android (ملف APK مباشر، وهاتف Galaxy A26 مرجعًا) وWindows 10/11.

كيف تُقرأ الأرقام: **مقيس** يعني قياسًا منشورًا برابطه، أو قياسًا أجريته بنفسي ومذكورًا كذلك. **تقدير** يعني حسابًا لم يُختبر بعد.

## 0. القرارات المطلوب اعتمادها

### ما تغيّر عن خط الأساس المشترك

1. **Flutter لم يعد الخيار الموصى به.** شرط «أصغر حجم ممكن» يحسم ضده. البديل: نواة Rust واحدة، وواجهة Kotlin/Compose على Android، وواجهة Tauri 2 على Windows. الثمن واجهتان بدل واحدة (القسم 1).
2. **البناء على GitHub Actions وليس على جهازك.** أدوات C++ من Microsoft بإصدار 2026 [لا تدعم Windows 10 العادي أصلًا](https://learn.microsoft.com/en-us/visualstudio/releases/2026/vs-system-requirements)، ومساحة الجهاز لا تكفي براحة. **رفع الكود إلى GitHub يحتاج موافقتك** (القسم 2).
3. **الحاسوب هو من يبدأ الاتصال بالهاتف متى أمكن**، حتى عندما يكون هو المستقبل. هذا يقلل الاعتماد على جدار حماية Windows (القسم 4).

### القرارات

| # | القرار الموصى به | السبب |
|---|---|---|
| ب1 | نواة Rust مشتركة لكل ما يخص الشبكة والأمان والملفات | يُكتب المنطق الحساس ويُختبر مرة واحدة |
| ب2 | Compose على Android وTauri 2 على Windows | أصغر حجم مع عربية وقارئ شاشة ناضجين |
| ب3 | ‏TCP مع TLS 1.3 عبر rustls وring | أسرع من QUIC على الشبكات السريعة، وأبسط على Windows |
| ب4 | ‏BLAKE3 بصمةً للملفات | أسرع بنحو 8 مرات على معالج حاسوبك، ويتحقق من الأجزاء |
| ب5 | الاكتشاف عبر DNS-SD من النظام، ثم بث UDP، ثم QR أو عنوان يدوي | لا تكفي طريقة واحدة على كل الشبكات |
| ب6 | نقل مباشر بلا راوتر، ينشئ فيه الحاسوب الشبكة ويمسح الهاتف QR | قد يكون أسرع من الراوتر (القسم 8) |
| ب7 | لا توافق مع LocalSend ولا نسخ من كوده | الاستقلال الكامل الذي طلبته |

## 1. اختيار إطار الواجهة

### 1.1 الأحجام الفعلية

قرأت محتويات الحزم المنشورة مباشرة من GitHub. الأرقام بالميغابايت، وAndroid لمعمارية arm64.

| التطبيق المنشور | التقنية | Android | Windows (تنزيل / بعد الفك) |
|---|---|---|---|
| [LocalSend 1.19.1](https://github.com/localsend/localsend/releases/tag/v1.19.1) | Flutter + Rust | 46.9 | 19.9 مثبّت، و26.1 ZIP / 65.5 |
| [RustDesk 1.5.5](https://github.com/rustdesk/rustdesk/releases/tag/1.5.5) | Flutter + Rust | 29.3 | 26.4 |
| [DashBeam 0.7.4](https://github.com/tonyantony300/dashbeam/releases/tag/v0.7.4) | Tauri 2 + Rust | 56.1 | 11.1 مثبّت / 45.8 |
| [Slint viewer 1.19.1](https://github.com/slint-ui/slint/releases/tag/v1.19.1) | Slint (Rust) | 23.5 | 16.6 ZIP |
| [Warpinator 1.9](https://github.com/slowscript/warpinator-android/releases/tag/v1.9) | Android أصلي | 9.0 لكل المعماريات | لا يوجد |

هذه تطبيقات بميزات مختلفة، فهي مؤشر لا مقارنة متكافئة. المفيد هو تفصيل حزمة LocalSend:

- **الحد الأدنى الذي يفرضه Flutter:** المحرك وحده 11.3 ميغابايت على Android، و20.8 على Windows بعد الفك.
- **كود Dart المترجم:** ‏14.9 ميغابايت على Android. تطبيق أصغر سيقل كثيرًا عن ذلك.
- **نواة Rust:** ‏16.7 ميغابايت. إذًا Rust ليس صغيرًا تلقائيًا، وDashBeam يؤكد ذلك بمكتبة حجمها 54.2. الانضباط في التبعيات أهم من اختيار اللغة.

أما Compose فكلفته قليلة: في [قياس Google لتطبيق Sunflower](https://developer.android.com/develop/ui/compose/migrate/compare-metrics) كان التنزيل 2,966 كيلوبايت بـ Compose مقابل 2,252 من دونه.

### 1.2 الحجم المتوقع لـ HiSend وميزانيته

| المكوّن | Compose + Tauri (تقدير) | Flutter (تقدير) | **الميزانية الملزمة** |
|---|---|---|---|
| Android arm64، ملف APK | 5–8 | 19–23 | **8 كحد أقصى** |
| Android بعد التثبيت، دون بيانات | 8–15 | 25–35 | **15** |
| Windows x64، ملف المثبّت | 3–6 | نحو 11 | **6** |
| Windows بعد التثبيت | 8–14 | نحو 33 | **15** |
| نواة Rust منها، قبل الضغط | 3–4 | 3–4 | **4** |

يفشل البناء تلقائيًا إذا تجاوز ميزانيته. حجم Tauri لا يشمل WebView2، وهو مكوّن مشترك [مثبت مع كل Windows 11 وعلى معظم أجهزة Windows 10](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution). وجدته مثبتًا على جهازك (الإصدار 159). وعند غيابه [ينزّله المثبّت من الإنترنت](https://v2.tauri.app/distribute/windows-installer/).

وسائل التصغير: معمارية arm64 فقط في الملف الأساسي، و[إعدادات بناء Rust للحجم](https://v2.tauri.app/concept/size/)، وأداة R8، والاكتفاء بالخط المضمّن الصغير المقترح في docs/02 (نحو 94 كيلوبايت).

### 1.3 المقارنة

| المعيار | Compose + Tauri 2 | Flutter 3.50 | Tauri 2 للاثنين | Compose Multiplatform 1.13 | Slint 1.19 |
|---|---|---|---|---|---|
| الحجم | **الأصغر** | متوسط | صغير على Windows، غير محسوم على Android | يحمل بيئة Java على Windows | متوسط |
| السرعة | واحدة في الجميع: النقل داخل نواة Rust | نفسها | نفسها | نفسها | نفسها |
| العربية RTL | ممتازة، من النظام والمتصفح | ممتازة | ممتازة | [مدعومة](https://kotlinlang.org/docs/multiplatform/compose-rtl.html) | لم نتحقق |
| قارئ الشاشة، Windows | محرك Chromium، و[واجهة UIA الأصلية افتراضية فيه منذ 138](https://developer.chrome.com/blog/windows-uia-support-update) | **ضعيف** (أدناه) | مثل العمود الأول | [يتطلب Java Access Bridge المعطل افتراضيًا](https://kotlinlang.org/docs/multiplatform/compose-desktop-accessibility.html) | لم نتحقق |
| التكامل مع Android | **مباشر** | عبر جسور Kotlin | عبر جسور Kotlin | مباشر | عبر جسور |
| الصيانة | واجهتان | **واجهة واحدة** | واجهة واحدة | واجهة واحدة | واجهة واحدة |
| iOS وLinux لاحقًا | Linux بـ Tauri، وiOS بواجهة إضافية | **كلاهما** | كلاهما | كلاهما | كلاهما |
| الترخيص | Apache-2.0 / MIT | BSD-3 | Apache-2.0 / MIT | Apache-2.0 | مجاني [بشرط ذكر Slint](https://docs.rs/crate/slint/latest) |

خيارات استُبعدت مبكرًا:

- **React Native:** ‏[نسخة Windows](https://devblogs.microsoft.com/react-native/) تتطلب Visual Studio 2026 و.NET 10 حسب مقتطف بحث من إعلان الإصدار 0.85، أي بيئة أثقل دون مكسب في الحجم.
- **‏.NET MAUI وAvalonia 12:** يحملان بيئة .NET، ولم نجد دليلًا موثقًا كافيًا على نضج قارئ الشاشة في Avalonia.
- **Qt 6.11:** قوي تقنيًا، لكن ترخيص [LGPLv3 أو التجاري](https://doc.qt.io/qt-6.11/licenses-used-in-qt.html) يخالف تفضيل التراخيص المتساهلة.

### 1.4 هل ما زال Flutter يفوز؟

**لا، ما دام الحجم شرطًا صارمًا.** ولولا هذا الشرط لكان خياري، لأن واجهة واحدة أسهل على فريق من شخصين. أسباب الحسم:

1. **الحجم:** ملف Android أكبر بنحو ثلاث مرات (تقدير).
2. **إمكانية الوصول على Windows:** توجد مشكلات مفتوحة حديثة، منها [وصول القوائم والتبويبات والنوافذ إلى قارئ الشاشة كأزرار أو مجموعات](https://github.com/flutter/flutter/issues/195739)، و[تجمّد التطبيق عند قراءة نص طويل](https://github.com/flutter/flutter/issues/196183). كبار السن من جمهورك.
3. **طبيعة التطبيق:** الخدمة الأمامية ومعرض الصور الأصلي ومخزن المفاتيح تُكتب بـ Kotlin في كل الأحوال، والواجهة نفسها صغيرة.
4. **المعاينة:** واجهة Windows صفحات ويب، فتُفتح في المتصفح على جهازك دون أي بناء.

**ثمن القرار:** كل تعديل بصري يُنفَّذ مرتين، وقد تختلف الواجهتان مع الوقت. نخفف ذلك بملف واحد للألوان والمقاسات، وملف واحد للنصوص العربية والإنجليزية، تُولَّد منهما نسختا Kotlin وCSS.

**متى نتراجع؟** إذا فشلت التجربة ت1 (القسم 9)، أو أصبح iOS أولوية، نعيد تقييم Flutter. النواة لا تتغير في الحالتين.

## 2. بيئة العمل والبناء

### 2.1 ما الذي يحتاجه البناء المحلي؟

جهازك: نحو 18.7 غيغابايت خالية، وذاكرة 8، ومعالج i5-6300U، وWindows 10. الأحجام بعد الفك حسبتها من ملفات التنزيل الرسمية.

| المكوّن | Flutter | Compose + Tauri |
|---|---|---|
| Flutter SDK 3.50.4 | 3.4 GB | لا يلزم |
| Android NDK r28c | 2.3 GB | 2.3 GB |
| JDK 21 وأدوات SDK والمنصة | 0.8 GB | 0.8 GB |
| أدوات C++ من Microsoft | [2.3–60 GB رسميًا](https://learn.microsoft.com/en-us/visualstudio/releases/2026/vs-system-requirements)، ونحو [6 حسب مستخدم](https://users.rust-lang.org/t/installing-microsoft-c-build-tools/133170) | نفسها |
| Rust | نحو 1 GB (تقدير) | نحو 1 GB (تقدير) |
| ملفات البناء المؤقتة | 3–6 GB (تقدير) | 3–6 GB (تقدير) |
| **المجموع التقريبي** | **16–20 GB** | **13–16 GB** |

الخياران يملآن القرص تقريبًا، وهناك مانعان آخران:

- أدوات C++ 2026 تشترط Windows 11 أو Windows Server. إصدار 2022 بديل ممكن على Windows 10.
- لا توصي Google بتشغيل [Android Studio](https://developer.android.com/studio/install) على معالجات Intel من فئة U، وهي فئة معالجك.

### 2.2 التوصية: بناء سحابي، والجهاز للتحرير والاختبار

| الموضوع | GitHub Free لمستودع خاص |
|---|---|
| الرصيد الشهري | [12 دولارًا من وقت البناء](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| السعر | Linux ‏0.006 دولار للدقيقة، وWindows ‏0.010 |
| التخزين | 500 ميغابايت للنواتج، و10 غيغابايت ذاكرة مؤقتة لكل مستودع |
| بعد نفاد الرصيد | يتوقف البناء إن لم توجد وسيلة دفع، فلا تكلفة مفاجئة |
| مستودع عام | وقت البناء القياسي مجاني |

بافتراض 10 دقائق لبناء Android و15 لبناء Windows، تكلف الجولة 0.21 دولار، أي **نحو 57 جولة كاملة شهريًا** (تقدير). أكثر التعديلات تحتاج جزءًا منها فقط.

**سير العمل المقترح، بعد موافقتك على رفع الكود إلى مستودع خاص:**

1. نحرر الكود محليًا، ونعاين واجهة Windows في المتصفح.
2. عند الرفع، يشغّل GitHub الاختبارات ويبني APK والمثبّت ويفحص الحجم.
3. تنزّل الملفين وتجربهما. النواتج تُحذف بعد 7 أيام كي لا يمتلئ التخزين.
4. محليًا نحتاج Git و[platform-tools](https://developer.android.com/tools/releases/platform-tools) فقط (18 ميغابايت).

**التوقيع:** مفتاح الإصدار لا يُرفع إلى GitHub، التزامًا بـ docs/03. يوقّع البناء السحابي نسخ التجربة بمفتاح منفصل واسم حزمة منفصل. أما الإصدار فتوقّعه محليًا، ويتطلب ذلك JDK وbuild-tools ‏(نحو 0.5 غيغابايت).

**العيب:** انتظار 10 إلى 15 دقيقة بدل ثوانٍ. وإذا رفضت GitHub، فالبديل قرص خارجي مع أدوات 2022، وهو أبطأ وأقل راحة.

## 3. بروتوكول النقل السفلي (Transport)

| الخيار | الأداء المنشور | الحكم |
|---|---|---|
| **TCP + TLS 1.3** | الأساس في المقارنات | **مختار** |
| QUIC (quinn) | [يتأخر عن TCP فوق نحو 500–600 Mbit/s، وفي Chrome حتى 45.2%](https://arxiv.org/html/2310.09423v2)، مع استهلاك أعلى للمعالج | مؤجل |
| HTTP/2 فوق TLS | قريب من TCP، مع طبقة تدفق إضافية | لا فائدة بين تطبيقين نملكهما |
| Noise أو تشفير خاص | لا قياس نعتمده | يتطلب بناء ما يوفره TLS جاهزًا |
| WebRTC | [385–392 Mbit/s لاتصال واحد في Pion على الجهاز نفسه](https://webrtc.rs/blog/2026/07/18/from-13-mbps-to-beating-pion) | مصمم لعبور الإنترنت، وتبعياته كبيرة |

**لماذا ليس QUIC الآن؟** ميزته أن ضياع حزمة لا يوقف بقية الملفات، وأنه يتحمل تغير الشبكة. لكنه يعالج الحزم خارج نواة النظام، وتسريع الاستقبال على Windows [معطل افتراضيًا في مكتبته بسبب خلل مفتوح](https://github.com/quinn-rs/quinn/issues/2041). والاستئناف لدينا يعالج تغير الشبكة. القياسات أعلاه على شبكة سلكية لا Wi-Fi، فإذا ظهرت حاجة نقيسه على أجهزتنا.

**هل يبطئنا التشفير؟** لا. قست على حاسوبك بـ OpenSSL 3.5.9، بنواة واحدة وكتل 16 كيلوبايت:

| العملية | السرعة على i5-6300U | حصة نواة واحدة عند 44 MB/s |
|---|---|---|
| AES-128-GCM | 2,426 MB/s | نحو 2% |
| ChaCha20-Poly1305 | 1,172 MB/s | نحو 4% |
| SHA-256 | 268 MB/s | نحو 16% |

ring ليست OpenSSL، لكن الفارق كبير بما يكفي لاستبعاد التشفير كسبب للبطء. نفضّل AES-128-GCM، مع ChaCha20 للأجهزة التي لا تسرّع AES. وهذا متوافق مع docs/03: مفتاح ECDSA P-256، وTLS 1.3 فقط، وشهادتان متبادلتان.

**الاتصالات والمخازن:**

- اتصال تحكم واتصال بيانات واحد افتراضيًا، فلا تنتظر أوامر الإيقاف خلف البيانات.
- لا نضيف اتصالات بيانات (حتى 4) إلا إذا أثبت القياس مكسبًا يزيد على 10%. الاتصالات المتوازية تفيد أساسًا في [المسارات البعيدة والملفات القصيرة](https://www.cs.albany.edu/~mariya/courses/csi516F17/papers/imc231-chenA.pdf)، ولم نجد دليلًا لها على Wi-Fi محلي.
- قراءة وكتابة بكتل 256 كيلوبايت. نترك مخازن TCP للنظام حتى نقيس.

**آلاف الملفات الصغيرة:** لا انتظار بين ملف وآخر. تُرسل الملفات متتابعة على الاتصال نفسه، ويأتي التأكيد لكل 64 ملفًا أو 8 ميغابايت. عنق الزجاجة المتوقع هو إنشاء الملفات على القرص، لا الشبكة.

## 4. اكتشاف الأجهزة

| الترتيب | الطريقة | الملاحظة |
|---|---|---|
| 1 | ‏DNS-SD من النظام: `NsdManager` على Android و[واجهات Win32](https://learn.microsoft.com/en-us/windows/win32/api/windns/nf-windns-dnsservicebrowse) على Windows | لا تزيد الحجم، وتناسب iOS لاحقًا |
| 2 | بث UDP خاص بنا (multicast ثم broadcast) | للشبكات التي تعطل الطريقة الأولى |
| 3 | آخر عنوان معروف لجهاز موثوق | الأسرع لأجهزتك |
| 4 | فحص عناوين الشبكة (/24) عند الضغط على «لا أرى جهازي» | لا يعمل تلقائيًا، لأنه مزعج للشبكة |
| 5 | QR أو عنوان يدوي | يعمل حين يفشل البث |

الاكتشاف تلميح للعنوان فقط. الهوية يثبتها مفتاح القناة، والمعرّف المعلن عشوائي متغير كما في docs/03.

| العائق | المعالجة |
|---|---|
| **إذن الشبكة المحلية في Android 17** | هاتفك مشمول. الإذن [`ACCESS_LOCAL_NETWORK`](https://developer.android.com/privacy-and-security/local-network-permission) إلزامي عند استهداف API 37، ويغطي TCP الصادر والوارد وكل UDP. نطلبه بعد شاشة تشرح السبب |
| رفض الإذن | يظهر كمهلة منتهية في TCP وخطأ `EPERM` في UDP. نكتشفه عبر `android_getnetworkblockedreason` ونعرض زر الإعدادات. البديل [منتقي النظام](https://developer.android.com/privacy-and-security/local-network-permission) لجهاز واحد بلا إذن |
| فلترة البث على Android | قفل `MulticastLock` أثناء شاشة البحث فقط، لحماية البطارية |
| بعض الهواتف ترفض مجموعات بث معينة | [ملاحظة موثقة لدى LocalSend](https://github.com/localsend/protocol). نختبرها على A26 |
| جدار Windows على شبكة «عامة» | الحاسوب يبحث ثم يتصل هو بالهاتف، فلا يحتاج منفذًا واردًا. نجاح ذلك في كل الحالات يُحسم في ت3 |
| عزل الأجهزة (AP isolation) وشبكات الضيوف | لا حل برمجيًا على الشبكة نفسها. نقترح النقل المباشر |
| VPN | نربط الاتصال بواجهة Wi-Fi أو Ethernet صراحة، وعلى Android عبر [`android_setsocknetwork`](https://developer.android.com/ndk/reference/group/networking) |
| iOS لاحقًا | Bonjour يكفيه إذن الشبكة المحلية، أما البث الخاص [فيحتاج تصريحًا من Apple](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) |

## 5. النقل دون راوتر

| الزوج | الطريقة الأولى | البديل |
|---|---|---|
| **Windows 10 ↔ Android** | الحاسوب ينشئ نقطة اتصال عبر [Wi-Fi Direct بالوضع المتوافق](https://learn.microsoft.com/en-us/windows-hardware/drivers/partnerapps/wi-fi-direct) ويعرض QR، والهاتف ينضم عبر [WifiNetworkSpecifier](https://developer.android.com/develop/connectivity/wifi/wifi-bootstrap) | الهاتف ينشئ الشبكة، والحاسوب ينضم عبر [واجهة WLAN](https://learn.microsoft.com/en-us/windows/win32/api/wlanapi/nf-wlanapi-wlanconnect) |
| **Android ↔ Android** | [LocalOnlyHotspot](https://developer.android.com/develop/connectivity/wifi/localonlyhotspot) مع QR | Wi-Fi Direct |
| Windows ↔ Windows | نقطة اتصال من أحدهما، والآخر يُدخل الرمز | كابل Ethernet |
| iOS ↔ Android (لاحقًا) | iPhone ينضم إلى نقطة اتصال Android | Wi-Fi Aware |
| iOS ↔ Windows (لاحقًا) | iPhone ينضم إلى نقطة اتصال الحاسوب | راوتر |

- **لماذا الحاسوب أولًا؟** الكاميرا في الهاتف، فمسح QR منه أسهل. وواجهة Wi-Fi Direct تعمل من تطبيقات سطح المكتب العادية.
- **التردد:** منذ Android 16 يستطيع التطبيق [تحديد إعدادات نقطة الاتصال المحلية](https://developer.android.com/reference/android/net/wifi/WifiManager)، ومنها قناة 5 GHz. أما الوضع المتوافق على Windows [فيعرض الاسم وكلمة المرور فقط](https://learn.microsoft.com/en-us/uwp/api/windows.devices.wifidirect.wifidirectlegacysettings)، وقد يختار 2.4 GHz البطيء. هذا أهم سؤال في ت2.
- **Mobile Hotspot في Windows** [يتيح اختيار 5 GHz](https://learn.microsoft.com/en-us/uwp/api/windows.networking.networkoperators.tetheringwifiband)، لكن واجهته تُبنى على اتصال قائم، ولم نتحقق من عمله دون إنترنت.
- **6 GHz** لا يعني جهازيك الآن، فكلاهما Wi-Fi 5.
- **Wi-Fi Aware** مؤجل. على Apple يعمل منذ [iOS 26 وعلى iPhone 12 فأحدث](https://developer.apple.com/documentation/wifiaware)، و[الاقتران إلزامي](https://developer.apple.com/forums/thread/791628)، وتشغيله مع Android غير مؤكد. ولم نتحقق من دعم A26 له.

**محتوى QR:** إصدار البروتوكول، والعناوين والمنفذ، وبصمة المفتاح كاملة، ورمز سري لمرة واحدة، والصلاحية (3 دقائق حسب docs/03). وفي النقل المباشر يضاف اسم الشبكة وكلمة مرورها، وهما مؤقتان.

## 6. البروتوكول

### 6.1 الطبقات والتسلسل

| الطبقة | المحتوى |
|---|---|
| 5. المحتوى | ملفات، مجلدات، نص، رابط، حافظة |
| 4. العملية (Transfer) | عرض، قبول، استئناف، تأكيد |
| 3. الجلسة (Session) | الإصدار، القدرات، الثقة |
| 2. الإطارات (Framing) | طول، نوع، بيانات |
| 1. القناة | TLS 1.3 فوق TCP |

```mermaid
sequenceDiagram
    autonumber
    participant S as Sender
    participant R as Receiver
    Note over S,R: Discovery or QR gives an address hint only
    S->>R: TCP connect + TLS 1.3 (mutual P-256 certificates)
    Note over S,R: Either side may dial; roles are set by messages
    S->>R: HELLO (protocol versions, capabilities, limits)
    R->>S: HELLO (chosen version, common capabilities)
    opt Unknown device
        S->>R: COMMIT = SHA-256(label, role, fingerprint, Na)
        R->>S: Nb
        S->>R: REVEAL Na
        Note over S,R: Both show the same 6-digit code<br/>bound to the TLS exporter
        S->>R: CONFIRM
        R->>S: CONFIRM
    end
    S->>R: OFFER (transfer id, counts, total size, manifest pages)
    Note over R: "My device" accepts automatically<br/>others ask the user
    R->>S: ACCEPT (free space checked, resume positions)
    loop Files in order, no per-file wait
        S->>R: DATA (file id, offset, bytes)
        S->>R: BLOCK_HASH (every 1 MiB)
        R-->>S: ACK (saved offset, batched)
    end
    S->>R: FILE_END (BLAKE3 root)
    R->>S: FILE_OK or RETRY (block list)
    R->>S: TRANSFER_DONE (per-file results)
```

### 6.2 حالات العملية

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Pairing: unknown key
    Connecting --> Offered: trusted key
    Pairing --> Offered: codes match
    Pairing --> Failed: mismatch or limit reached
    Offered --> Transferring: accepted
    Offered --> Declined
    Transferring --> Paused: either side
    Paused --> Transferring: resume
    Transferring --> Interrupted: connection lost
    Interrupted --> Connecting: automatic retry
    Interrupted --> Failed: partial expired
    Transferring --> Verifying: all bytes saved
    Verifying --> Transferring: bad blocks
    Verifying --> Completed
    Transferring --> Cancelled
    Paused --> Cancelled
    Completed --> [*]
    Cancelled --> [*]
    Declined --> [*]
    Failed --> [*]
```

### 6.3 القواعد

- **قائمة الملفات (Manifest):** معرّف ومسار نسبي وحجم وتاريخ تعديل ونوع لكل عنصر. تُرسل على صفحات، فيبدأ النقل قبل اكتمال قائمة ضخمة. المجلدات الفارغة محفوظة، والروابط الرمزية لا تُرسل.
- **الرسائل:** حد ثابت 64 كيلوبايت لرسالة التحكم، يُفحص قبل القراءة.
- **التحكم في التدفق:** يعتمد على TCP. المستقبل يتوقف عن القراءة إذا امتلأ مخزنه، فيبطئ المرسل تلقائيًا ولا تنمو الذاكرة.
- **الإيقاف والإلغاء:** عبر اتصال التحكم، والهدف استجابة خلال نصف ثانية. الإلغاء يحذف غير المكتمل، والإيقاف يبقيه.
- **عدة عمليات:** عملية نشطة واحدة لكل جهاز والباقي في طابور، وحتى 3 أجهزة معًا.
- **النص والروابط والحافظة:** حتى 64 كيلوبايت داخل رسالة واحدة، والأكبر يُرسل ملفًا. لا تُكتب الحافظة دون ضغطة.
- **الإصدارات:** رقم رئيسي يمنع التشغيل عند الاختلاف مع رسالة «حدّث التطبيق»، وقائمة قدرات تُتجاهل عناصرها المجهولة.

### 6.4 البصمة: لماذا BLAKE3؟

| المعالج | BLAKE3 | SHA-256 | المصدر |
|---|---|---|---|
| Intel Skylake (عائلة معالج حاسوبك) | **0.95 دورة/بايت** | 7.66 | [eBASH](https://bench.cr.yp.to/results-hash/amd64-samba.html) |
| ARM Cortex-A76 (سلف أنوية A26 السريعة) | 3.04 | **2.03** | [eBASH](https://bench.cr.yp.to/results-hash/aarch64-pi5.html) |

- **على الحاسوب:** ‏BLAKE3 أسرع 8 مرات، لأن Skylake لا يملك تعليمات SHA.
- **على الهاتف:** ‏SHA-256 أسرع 1.5 مرة، لكن BLAKE3 يبلغ نحو 790 MB/s بنواة سريعة واحدة (تقدير من الجدول)، أي أضعاف سرعة الشبكة.
- **السبب الحاسم:** ‏BLAKE3 شجرة، [فتُدمج بصمات الأجزاء في بصمة الملف نفسها](https://docs.rs/blake3/latest/blake3/hazmat/index.html). نكتشف الجزء التالف ونعيده وحده دون حساب بصمتين.
- **الحجم:** زيادته صغيرة متوقعة، وتُقاس في ت1. ويبقى SHA-256 داخل ring لبروتوكول الاقتران.

**الحساب يجري أثناء القراءة والإرسال، لا قبلهما.** هذا درس من [LocalSend: حساب البصمة مسبقًا استغرق نحو 3 دقائق لنقل مدته دقيقة](https://github.com/localsend/localsend/issues/3559).

### 6.5 الاستئناف

1. يكتب المستقبل في ملف مؤقت، ويسجل موضعًا آمنًا كل 64 ميغابايت أو كل ثانيتين، أيهما أسبق، بعد تثبيت البيانات على القرص. شرط الثانيتين مأخوذ من docs/04، ويفيد الشبكات البطيئة.
2. عند العودة يرسل آخر موضع آمن لكل ملف، لا آخر بايت وصل.
3. يقارن المرسل الحجم وتاريخ التعديل. إذا تغير الملف يبدأ من الصفر ويخبر المستخدم.
4. يحتفظ الطرفان ببصمات الأجزاء (32 بايت لكل ميغابايت، أي نحو 3.3 ميغابايت لملف 100 غيغابايت) على القرص لا في الذاكرة.
5. يبقى غير المكتمل 7 أيام حسب docs/03.

## 7. بنية النواة والمستودع

```text
core/              # Rust: no UI, no OS-specific screens
  hs-proto/        # message types, limits, versioning (fuzzed)
  hs-crypto/       # rustls config, pinning, pairing code
  hs-discovery/    # UDP beacon, address candidates
  hs-transfer/     # state machine, scheduler, resume journal
  hs-fs/           # name sanitizing, temp files, block hashing
  hs-api/          # the only surface the UIs can call
android/           # Kotlin + Compose, thin JNI bridge
windows/           # Tauri 2 shell + web UI
shared/            # colors, sizes, ar/en strings
tests/             # interop, fault injection, size budgets
docs/
```

- **حدود النواة (FFI):** نحو 15 أمرًا وتيار أحداث واحد. على Windows تُربط النواة مباشرة مع Tauri. على Android جسر JNI صغير بمكتبة [jni](https://docs.rs/crate/jni/latest). استبعدنا UniFFI لأن جسرها على Kotlin [يعتمد على مكتبة JNA](https://mozilla.github.io/uniffi-rs/latest/kotlin/gradle.html) فيزيد الحجم.
- **الموافقة والثقة داخل النواة** لا في الواجهة، كما يشترط docs/03. ومفتاح الهوية يبقى في مخزن النظام، فتطلب النواة التوقيع منه ولا تلمسه.
- **التقدم:** تحديث واحد كل 100 مللي ثانية على الأكثر، يحمل الحالة كاملة. عند إخفاء الواجهة يتوقف التحديث ولا يتوقف النقل.
- **ملفات Android:** يفتح Kotlin عنوان `content://` ويمرر واصف الملف (`detachFd`) إلى Rust، فلا تمر البايتات عبر Kotlin. بطء LocalSend على Android [يُنسب جزئيًا إلى تمرير البيانات عبر جسر الواجهة](https://github.com/flutter-cavalry/saf_stream/issues/4). وإذا كان المصدر تيارًا غير قابل للتقديم، يُعطَّل استئنافه ويُنسخ مؤقتًا عند الحاجة.
- **iOS لاحقًا:** تبقى صلاحية الملف مفتوحة في Swift طوال النقل، ويُمرر واصفه بالطريقة نفسها.
- **إغلاق نافذة Windows** يحرر WebView2 وتبقى النواة في شريط المهام، مراعاةً لذاكرة 8 غيغابايت.

| ميزانية الذاكرة | الهدف |
|---|---|
| النواة أثناء النقل، لأي حجم ملف | 32 ميغابايت أو أقل |
| نمو النواة تحت 1,000 اتصال مجهول | 50 ميغابايت أو أقل (docs/03) |
| تطبيق Android كاملًا أثناء النقل | 150 ميغابايت أو أقل |
| Windows في شريط المهام | 30 ميغابايت أو أقل |

## 8. الأداء المتوقع

**هاتفك Galaxy A26:** يعمل بمعالج [Exynos 1380، أو 1280 في أمريكا اللاتينية](https://www.samsung.com/levant/business/smartphones/galaxy-a/galaxy-a26-5g-black-256gb-sm-a266bzkjmea/buy/)، و[مواصفته الرسمية](https://www.samsung.com/ae/smartphones/galaxy-a/galaxy-a26-5g-black-128gb-sm-a266bzkimea/) هي Wi-Fi 5 بترددي 2.4 و5 GHz وقناة حتى 80 MHz، مع Wi-Fi Direct. صدر بـ Android 15، و[وصله Android 17](https://www.sammobile.com/news/samsung-updates-galaxy-a26-with-one-ui-9-0-android-17/).

**السقف المقيس:** ‏[354 Mbit/s إرسالًا و348 استقبالًا بأداة iperf3](https://www.notebookcheck.net/The-new-Galaxy-A-smartphone-brings-a-breath-of-fresh-air-to-the-mid-range-Samsung-Galaxy-A26-5G-review.1015052.0.html)، أي نحو 44 MB/s. لا يستطيع أي تطبيق تجاوز ذلك على هذا الهاتف.

| الحالة مع A26 (كلها تقدير من القياس أعلاه) | المتوقع | ملف 1 غيغابايت |
|---|---|---|
| الحاسوب موصول بالراوتر سلكيًا، أو نقل مباشر على 5 GHz | 35–42 MB/s | 24–29 ثانية |
| الهاتف والحاسوب على Wi-Fi للراوتر نفسه | 18–27 MB/s | 37–56 ثانية |
| شبكة 2.4 GHz | أبطأ بكثير، يُقاس | - |

**لماذا النصف عبر الراوتر؟** كل بايت يُبث مرتين على القناة نفسها: من الهاتف إلى الراوتر، ثم منه إلى الحاسوب. لذلك قد يكون النقل المباشر أسرع، لا مجرد بديل.

| الجيل | قياس منشور | المصدر |
|---|---|---|
| Wi-Fi 5، هاتف A26 | 348–354 Mbit/s | القياس أعلاه |
| Wi-Fi 6، ‏80 MHz | 931 Mbit/s | [IFIP Networking 2024](https://dl.ifip.org/db/conf/networking/networking2024/1571003562.pdf) |
| Wi-Fi 6، ‏160 MHz، مسافة قصيرة | 1,628 Mbit/s | المصدر نفسه |
| Wi-Fi 7، هواتف رائدة قرب الراوتر | 1,971–4,281 Mbit/s | [اختبار صحفي](https://wccftech.com/galaxy-s26-ultra-vs-iphone-17-pro-max-wi-fi-7-speed-test/) |

**هدف HiSend:** ‏90% أو أكثر من نتيجة iperf3 بين الجهازين نفسيهما وفي المكان نفسه. هذا المعيار عادل لأنه يفصل كفاءة التطبيق عن جودة الشبكة.

## 9. العلاقة بـ LocalSend وغيره

HiSend قريب من LocalSend في الوظيفة: اكتشاف، ثم اختيار جهاز، ثم إرسال، ثم موافقة. وهو مستقل في الاسم والكود والبروتوكول والهوية.

| الموضوع | الوضع | القاعدة عندنا |
|---|---|---|
| كود LocalSend | [ترخيص Apache-2.0](https://github.com/localsend/localsend/blob/main/LICENSE) | لا ننسخ منه شيئًا |
| لو نسخنا جزءًا مستقبلًا | يلزم [إرفاق الترخيص، وبيان التعديلات، وإبقاء الإشعارات](https://www.apache.org/licenses/LICENSE-2.0). ولا يمنح حق استخدام الاسم أو الشعار | قرار صريح مسجل |
| مواصفة بروتوكوله | [المستودع](https://github.com/localsend/protocol) لا يعلن ترخيصًا | لا ننسخ نصها أو رسومها |
| التعلم من الأفكار والسلوك | الترخيص يحمي الكود والنص لا الفكرة عمومًا (ليس رأيًا قانونيًا) | مسموح، ونوثق مصدر الفكرة |

**أين نتفوق؟**

| الجانب | LocalSend اليوم | HiSend |
|---|---|---|
| حجم Android | 46.9 ميغابايت | 8 كحد أقصى |
| الاستئناف بعد الانقطاع | [طلب مفتوح](https://github.com/localsend/localsend/issues/1191) | جزء من البروتوكول |
| التحقق | [SHA-256 اختياري](https://github.com/localsend/protocol) | إلزامي، ولكل جزء |
| السرعة مع التشفير | [بلاغ قديم: 6 MB/s مع التشفير و75 دونه](https://github.com/localsend/localsend/issues/1321)، وتغيرت البنية بعده | تشفير دائم داخل Rust |
| العمل دون راوتر | لم نجده في ملف README | موجّه داخل التطبيق |

**التوافق مع LocalSend: لا.** فائدته الوصول إلى مستخدمين حاليين، وثمنه وراثة نموذج أمان مختلف وقيود بروتوكول لا نملكه. **Quick Share وAirDrop: لا كذلك.** [توافقهما يتوسع إلى أجهزة Samsung](https://www.macrumors.com/2026/05/12/google-quick-share-android/)، لكنه ميزة نظام لا واجهة برمجية مفتوحة للتطبيقات. قيمتنا في Windows مع Android، وفي الجودة المثبتة والاستئناف.

كل المكتبات المختارة متساهلة: rustls ‏(Apache/ISC/MIT)، وring ‏(Apache/ISC)، وblake3 ‏(CC0/Apache)، وTauri ‏(Apache/MIT)، وjni ‏(Apache/MIT). يبقى قرار فتح المصدر أو إغلاقه بيدك.

## 10. أسئلة تحسمها نماذج تجريبية

| # | السؤال | النجاح | عند الفشل |
|---|---|---|---|
| ت1 | هل الميزانية واقعية؟ تطبيق بشاشة واحدة يحوي rustls وring وblake3 | APK ‏5 ميغابايت أو أقل، ومثبّت Windows ‏4 أو أقل، قبل إضافة الميزات | مراجعة التبعيات، ثم إعادة تقييم Flutter |
| ت2 | نقطة اتصال من Windows 10 دون إنترنت ينضم إليها A26 | 9 من 10 محاولات خلال 20 ثانية، وعلى 5 GHz، وبسرعة 30 MB/s أو أكثر | الهاتف ينشئ الشبكة |
| ت3 | الاكتشاف والاتصال وشبكة Windows «عامة» ودون قاعدة جدار حماية | ظهور الجهاز خلال 3 ثوانٍ في 19 من 20 محاولة | قاعدة يضيفها المثبّت، وشرح داخل التطبيق |
| ت4 | كفاءة TCP + TLS بين A26 والحاسوب | 90% من iperf3 أو أكثر باتصال واحد | تجربة 2–4 اتصالات، ثم QUIC |
| ت5 | ‏10,000 ملف بحجم 50 كيلوبايت | 60% من سرعة الملف الكبير أو أكثر | كتابة متوازية، ومراجعة MediaStore |
| ت6 | ملف 20 غيغابايت مع 5 انقطاعات وإغلاق قسري | تطابق كامل، وإعادة إرسال 64 ميغابايت أو أقل لكل انقطاع | تصغير فترة التثبيت |
| ت7 | نقل ساعة والشاشة مطفأة على Android 17 | لا توقف، وذاكرة النواة 32 ميغابايت أو أقل | مراجعة نوع الخدمة وقفل Wi-Fi |
| ت8 | WebView2 على حاسوبك | فتح خلال ثانيتين، و200 ميغابايت أو أقل للنافذة كاملة | تخفيف الواجهة، ثم بديل أصلي |
| ت9 | قارئ الشاشة بالعربية: TalkBack وNVDA | إتمام الإرسال والاستقبال دون مساعدة بصرية | إصلاح قبل أي ميزة جديدة |

**الترتيب:** ت1 أولًا لأنها تحسم التقنية، ثم ت2 وت3 وت4 معًا.

## 11. ما لم نتحقق منه

- أحجام HiSend كلها تقديرات حتى ت1. لا يوجد مرجع منشور لتطبيق مطابق.
- عدد هوائيات A26. السرعة المقيسة توحي بهوائي واحد (1×1)، وهو استنتاج.
- مواصفات بطاقة Wi-Fi في حاسوبك أبعد من دعم 802.11ac، وعليها يعتمد نطاق 18–27 MB/s.
- إصدار Android الدقيق على هاتفك. «One UI أعلى من 9.0» يعني Android 17 على الأرجح.
- عمل Mobile Hotspot على Windows 10 دون إنترنت، وأي تردد يختاره الوضع المتوافق.
- دعم A26 لـ Wi-Fi Aware، وللبقاء على شبكتين معًا.
- استمرار دعم WebView2 على Windows 10. الالتزام المعلن [حتى أكتوبر 2028 على الأقل](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-support-lifecycle).
- سلوك Windows 11، إذ لا يتوفر جهاز اختبار به.
- ذاكرة WebView2 وسلوك جدار الحماية: لا قياس لدينا بعد.
