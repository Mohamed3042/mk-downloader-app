/**
 * Every sentence the engine, the media rules and the account store can put in front of a person.
 * Stored state (state.json, job.error inside the engine) always holds the English sentence; what leaves
 * the engine goes through `localize` at that moment, so the language can change without touching history.
 * A sentence may hold `{placeholders}`.
 */
export const ENGINE_TEXT = Object.freeze({
  // Links and what a page offers (media.ts)
  'link-invalid': 'Paste a valid public HTTP or HTTPS link.',
  'link-login-details': 'Use a public HTTP or HTTPS link without a user name or password.',
  'stream-not-started': 'This stream has not started yet. Try again when it goes live.',
  'playlist-not-included': 'This is a playlist. Paste the link of one video.',
  'media-not-found': 'No downloadable media was found at this link.',
  'media-protected-none': 'No unprotected audio or video is available at this link.',
  'not-media': 'This link is a picture or a file, not a video or audio.',
  // Failures put into plain words (media.ts: friendlyError, classifyError)
  'error-drm': 'This is protected with DRM, so it cannot be saved.',
  'error-odd-file': 'This file has an unusual type, so MK Downloader will not save it. Try another link.',
  'error-page-unreadable': 'MK Downloader could not find a video on this page. Open it in your browser, press play, then use the blue button.',
  'error-needs-signin': 'This site needs you to be signed in.',
  'error-needs-signin-help': 'This site needs you to be signed in. Sign in to it in your browser and use the bubble, or add a sign-in in Settings.',
  'error-disk-full': 'Your disk is full. Free some space or choose another folder, then retry.',
  'error-tool-blocked': 'A download tool could not start. Your antivirus may have blocked or removed it. Allow MK Downloader in your antivirus, then check again or reinstall.',
  'error-folder-not-writable': 'This folder is not writable. Choose another download folder and retry.',
  'error-offline': 'MK Downloader cannot reach the site. Check your internet connection, then retry.',
  'error-link-unsupported': 'This link is not supported. Try the direct link to the public video or audio.',
  'error-blocked-region': 'This site is blocking your connection for this video. A VPN can cause this: try it with the VPN off.',
  'error-rate-limited': 'The site is limiting requests. Wait a few minutes, then retry.',
  'error-server-unavailable': 'The source server is temporarily unavailable. Try again later or use another public link.',
  'error-site-blocked': 'The site blocked this request. Try again later or use another public link.',
  'error-site-refused': 'The site refused the download, even when MK Downloader asked the way a browser does. Try a different link to the same video.',
  'error-site-unreadable': "This site's video cannot be read right now. Try again later or try another link.",
  'error-no-video': 'This link has no video or audio to save. It may be a photo post or a link to another page.',
  'error-not-found': 'This page was not found. Check the link.',
  'error-reddit-signin': 'Reddit only lets signed-in people download. Sign in to Reddit in your browser and use the blue button.',
  'error-engine-outdated': 'This site changed and the download engine needs an update. MK Downloader checks for one by itself. Try again in a minute.',
  'error-format-unavailable': 'The site did not offer this quality. Try another quality.',
  'error-media-unavailable': 'This media is unavailable, removed, or restricted in your region.',
  'error-connection-failed': 'The connection failed. Check your internet connection and retry.',
  'error-file-unreadable': 'The downloaded file could not be read or converted. Retry, or try another link.',
  'error-download-failed': 'The download failed. Retry or try another public link.',
  // Job states (engine.ts)
  'job-interrupted': 'Download interrupted. Resume to continue from saved data when the source supports it.',
  'job-interrupted-recording': 'Recording interrupted. Press Save the recording to keep what was captured.',
  'job-reconnecting': 'Connection interrupted. Saved data is kept; trying again automatically.',
  'job-timed-out': 'Connection timed out. Retry this link.',
  'job-metadata-too-large': 'Metadata response is too large.',
  'job-download-stalled': 'The download stopped making progress, so it was cancelled. Retry to continue from saved data.',
  'job-convert-stalled': 'The conversion stopped making progress, so it was cancelled. Retry this download.',
  'job-stop-failed': 'The tool working on this download could not be stopped. Close MK Downloader and open it again.',
  'job-nothing-recorded': 'Nothing was recorded. The stream may have ended before any video arrived.',
  'job-recording-unreadable': 'The recording could not be read, so nothing was saved. Some live streams leave no usable file when stopped.',
  'job-no-complete-file': 'The site returned no complete media file. Try another link.',
  'job-no-audio': 'This media has no audio track.',
  'job-no-video': 'This media has no video track.',
  'job-output-invalid': 'The output failed validation. Retry this download.',
  'job-cut-short': 'Only a part of this video could be saved, so nothing was kept. Retry this download.',
  'job-output-not-mp3': 'The output is not valid MP3 audio.',
  'job-output-not-mp4': 'The output is not compatible MP4 video.',
  'job-saved-invalid': 'Invalid saved download.',
  'job-scratch-link': 'The download scratch folder is a symbolic link.',
  'job-saved-mismatch': 'The saved download does not match this job.',
  // Refusals and requests (engine.ts)
  'app-closing': 'The app is closing.',
  'checks-busy': 'Two links are already being checked. Please wait.',
  'private-not-checked': 'This link points to a device on your own network, so it was not checked.',
  'private-not-downloaded': 'This link points to a device on your own network, so it was not downloaded.',
  'header-refused': 'A request header was refused.',
  'enqueue-too-many': 'Add up to 100 items at a time.',
  'enqueue-check-again': 'Check this link again before downloading.',
  'choose-format': 'Choose MP3 or MP4.',
  'choose-audio-quality': 'Choose an available audio quality.',
  'choose-video-quality': 'Choose an available video quality.',
  'choose-quality': 'Choose an available quality.',
  'choose-item': 'Choose an available item.',
  'recording-no-pause': 'A recording cannot be paused. Press Stop to save it.',
  'recording-stop-only': 'Only a running recording can be stopped.',
  'retry-wait': 'Wait for this download to stop before retrying.',
  'remove-running': 'Stop this download before removing it.',
  'job-saving': 'The file is being saved. It is almost done, so it can no longer be paused or cancelled.',
  'recording-no-restart': 'A recording cannot be restarted. Start a new one from the page.',
  'retry-reopen-page': 'Open the page in your browser and retry from the MK bubble.',
  // Start-up and tool check (engine.ts; main.ts and bridge.ts use the last two)
  'startup-history-unreadable': 'Previous history could not be read. A backup has been kept.',
  'startup-history-unsaved': 'History could not be saved. Check free space and app-data folder permissions.',
  'tools-manifest-missing': 'The list of bundled tools (manifest.json) is missing or unreadable. Reinstall MK Downloader.',
  'tools-missing': 'Bundled {name} is missing (an antivirus may have removed it). Reinstall MK Downloader.',
  'tools-broken': 'Bundled {name} failed its integrity check. Reinstall MK Downloader.',
  'tools-starting': 'Download tools are starting. Please wait a moment.',
  'download-gone': 'That download is gone.',
  // Sign-in (accounts.ts)
  'cookies-choose-file': 'Choose a Netscape cookies.txt export from your browser.',
  'cookies-invalid': 'This cookie export is empty or invalid. Export cookies again and choose that file.',
  'cookies-unreadable': 'The browser session could not be read.',
  'accounts-choose-browser': 'Choose a supported browser.',
  'accounts-storage-unavailable': 'Secure storage is unavailable. Use a browser session instead.',
  'accounts-locked': 'Your saved browser session could not be unlocked. Import its cookies again.',
  'accounts-label-imported': 'Imported browser session',
  'accounts-label-browser': '{browser} session',
  'accounts-label-none': 'Not connected',
  'accounts-label-retired': '{browser} sessions can no longer be read. Import a cookies.txt file instead.',
  'update-address-not-allowed': 'The engine update came from an address that is not allowed.',
  'update-bad-redirect': 'The engine update server sent a broken redirect.',
  'update-server-status': 'The engine update server answered {status}.',
  'update-too-many-redirects': 'The engine update server redirected too many times.',
  'update-too-big': 'The engine update is larger than expected, so it was not downloaded.',
  'update-too-slow': 'The engine update took too long to download.',
  'update-outside-folder': 'The engine update contained a file outside its folder, so it was rejected.',
  'update-link-leaves': 'The engine update contained a link that leaves its folder, so it was rejected.',
  'update-no-program': 'The engine update did not contain the engine program.',
  'update-no-checksum': 'The engine update has no checksum, so it was not installed.',
  'update-bad-checksum': 'The engine update did not match its checksum, so it was not installed.',
  'update-wrong-version': 'The engine update did not report the expected version, so it was not installed.',
  'update-no-version': 'Could not find the newest engine version.',
  'update-check-failed': 'Could not check for an engine update. Try again later.',
  'update-security-blocked': 'Security software blocked the engine update.',
} as const);

export type EngineTextKey = keyof typeof ENGINE_TEXT;

/** The Arabic sentences, same keys. Each says what happened and what to do next. A sentence missing here comes back in English from `localize`. */
export const ENGINE_TEXT_AR: Record<string, string> = {
  // Links and what a page offers (media.ts)
  'link-invalid': 'الصق رابطًا عامًا وصحيحًا (HTTP أو HTTPS).',
  'link-login-details': 'استخدم رابطًا عامًا (HTTP أو HTTPS) لا يحتوي على اسم مستخدم أو كلمة مرور.',
  'stream-not-started': 'لم يبدأ هذا البث بعد. حاول مرة أخرى عندما يبدأ.',
  'playlist-not-included': 'هذه قائمة تشغيل. الصق رابط فيديو واحد.',
  'media-not-found': 'لا يوجد في هذا الرابط فيديو أو صوت يمكن تنزيله.',
  'media-protected-none': 'لا يوجد في هذا الرابط فيديو أو صوت غير محمي.',
  'not-media': 'هذا الرابط لصورة أو ملف، وليس فيديو أو صوتًا.',
  // Failures put into plain words (media.ts: friendlyError, classifyError)
  'error-drm': 'هذا المحتوى محمي (DRM)، لذلك لا يمكن حفظه.',
  'error-odd-file': 'نوع هذا الملف غير معتاد، لذلك لن يحفظه MK Downloader. جرب رابطًا آخر.',
  'error-page-unreadable': 'لم يجد MK Downloader فيديو في هذه الصفحة. افتحها في المتصفح، وشغّل الفيديو، ثم اضغط الزر الأزرق.',
  'error-needs-signin': 'يحتاج هذا الموقع إلى تسجيل دخولك.',
  'error-needs-signin-help': 'يحتاج هذا الموقع إلى تسجيل دخولك. سجل الدخول إليه في المتصفح ثم استخدم الزر الأزرق، أو أضف تسجيل الدخول من الإعدادات.',
  'error-disk-full': 'القرص ممتلئ. احذف بعض الملفات أو اختر مجلدًا آخر، ثم أعد المحاولة.',
  'error-tool-blocked': 'تعذر تشغيل إحدى أدوات التنزيل. ربما منعها برنامج الحماية أو حذفها. اسمح لـ MK Downloader في برنامج الحماية، ثم اضغط «تحقق مرة أخرى» أو أعد تثبيت MK Downloader.',
  'error-folder-not-writable': 'لا يمكن الحفظ في هذا المجلد. اختر مجلد تنزيل آخر ثم أعد المحاولة.',
  'error-offline': 'تعذر على MK Downloader الوصول إلى الموقع. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.',
  'error-link-unsupported': 'هذا الرابط غير مدعوم. جرب الرابط المباشر للفيديو أو الصوت.',
  'error-blocked-region': 'هذا الموقع يمنع اتصالك بهذا الفيديو. قد يكون السبب VPN، فجرب بعد إيقافه.',
  'error-rate-limited': 'الموقع يحد من عدد الطلبات. انتظر بضع دقائق ثم أعد المحاولة.',
  'error-server-unavailable': 'خادم الموقع غير متاح الآن. حاول لاحقًا أو جرب رابطًا آخر.',
  'error-site-blocked': 'منع الموقع هذا الطلب. حاول لاحقًا أو جرب رابطًا عامًا آخر.',
  'error-site-refused': 'رفض الموقع التنزيل، حتى بعد أن طلبه MK Downloader بالطريقة التي يطلب بها المتصفح. جرب رابطًا آخر لنفس الفيديو.',
  'error-site-unreadable': 'تعذرت قراءة فيديو هذا الموقع الآن. جرب رابطًا آخر، أو حاول لاحقًا.',
  'error-no-video': 'لا يحتوي هذا الرابط على فيديو أو صوت لحفظه. ربما هو منشور بصورة أو رابط لصفحة أخرى.',
  'error-not-found': 'لم يتم العثور على هذه الصفحة. تأكد من الرابط.',
  'error-reddit-signin': 'يسمح Reddit بالتنزيل لمن سجل الدخول فقط. سجل الدخول إلى Reddit في المتصفح ثم اضغط الزر الأزرق.',
  'error-engine-outdated': 'تغير هذا الموقع، ومحرك التنزيل يحتاج إلى تحديث. يبحث MK Downloader عن تحديث تلقائيًا. حاول مرة أخرى بعد دقيقة.',
  'error-format-unavailable': 'لم يوفر الموقع هذه الجودة. جرب جودة أخرى.',
  'error-media-unavailable': 'هذا المحتوى غير متاح، أو تم حذفه، أو ممنوع في بلدك.',
  'error-connection-failed': 'تعذر الاتصال. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.',
  'error-file-unreadable': 'تعذرت قراءة الملف بعد تنزيله، أو تعذر تحويله. أعد المحاولة، أو جرب رابطًا آخر.',
  'error-download-failed': 'تعذر التنزيل. أعد المحاولة أو جرب رابطًا عامًا آخر.',
  // Job states (engine.ts)
  'job-interrupted': 'انقطع التنزيل. اضغط «إكمال» للمتابعة من الجزء المحفوظ إذا كان الموقع يسمح بذلك.',
  'job-interrupted-recording': 'انقطع التسجيل. يمكنك حفظ ما تم تسجيله حتى الآن.',
  'job-reconnecting': 'انقطع الاتصال. الجزء الذي تم تنزيله محفوظ، والمحاولة مستمرة تلقائيًا.',
  'job-timed-out': 'تأخر الاتصال كثيرًا. أعد المحاولة.',
  'job-metadata-too-large': 'معلومات الفيديو التي وصلت كبيرة جدًا.',
  'job-download-stalled': 'توقف التنزيل عن التقدم، لذلك تم إلغاؤه. أعد المحاولة للمتابعة من الجزء المحفوظ.',
  'job-convert-stalled': 'توقف تجهيز الملف عن التقدم، لذلك تم إلغاؤه. أعد المحاولة.',
  'job-stop-failed': 'تعذر إيقاف الأداة التي تعمل لهذا التحميل. أغلق MK Downloader وافتحه من جديد.',
  'job-nothing-recorded': 'لم يتم تسجيل شيء. ربما انتهى البث قبل وصول أي فيديو.',
  'job-recording-unreadable': 'تعذرت قراءة التسجيل، لذلك لم يتم حفظ شيء. بعض حالات البث المباشر لا تترك ملفًا صالحًا عند إيقافها.',
  'job-no-complete-file': 'لم يرسل الموقع ملفًا كاملًا. جرب رابطًا آخر.',
  'job-no-audio': 'لا يحتوي هذا الملف على صوت.',
  'job-no-video': 'لا يحتوي هذا الملف على فيديو.',
  'job-output-invalid': 'الملف الناتج غير سليم. أعد التنزيل.',
  'job-cut-short': 'لم يصل من هذا الفيديو إلا جزء، لذلك لم يتم حفظ شيء. أعد التنزيل.',
  'job-output-not-mp3': 'الملف الناتج ليس صوت MP3 صالحًا.',
  'job-output-not-mp4': 'الملف الناتج ليس فيديو MP4 صالحًا.',
  'job-saved-invalid': 'بيانات التنزيل المحفوظ غير صالحة.',
  'job-scratch-link': 'مجلد العمل المؤقت للتنزيل هو اختصار إلى مجلد آخر.',
  'job-saved-mismatch': 'التنزيل المحفوظ لا يطابق هذا التنزيل.',
  // Refusals and requests (engine.ts)
  'app-closing': 'جارٍ إغلاق البرنامج.',
  'checks-busy': 'يجري الآن فحص رابطين. انتظر قليلًا.',
  'private-not-checked': 'يشير هذا الرابط إلى جهاز على شبكتك الخاصة، لذلك لم يتم فحصه.',
  'private-not-downloaded': 'يشير هذا الرابط إلى جهاز على شبكتك الخاصة، لذلك لم يتم تنزيله.',
  'header-refused': 'تم رفض جزء من الطلب.',
  'enqueue-too-many': 'أضف حتى 100 عنصر في المرة الواحدة.',
  'enqueue-check-again': 'افحص هذا الرابط مرة أخرى قبل التنزيل.',
  'choose-format': 'اختر MP3 أو MP4.',
  'choose-audio-quality': 'اختر جودة صوت متاحة.',
  'choose-video-quality': 'اختر جودة صورة متاحة.',
  'choose-quality': 'اختر جودة متاحة.',
  'choose-item': 'اختر عنصرًا متاحًا.',
  'recording-no-pause': 'لا يمكن إيقاف التسجيل مؤقتًا. اضغط «إيقاف» لحفظه.',
  'recording-stop-only': 'يمكن إيقاف التسجيل الجاري فقط.',
  'retry-wait': 'انتظر حتى يتوقف هذا التنزيل ثم أعد المحاولة.',
  'remove-running': 'أوقف هذا التنزيل قبل إزالته.',
  'job-saving': 'جارٍ حفظ الملف. اكتمل تقريبًا، لذا لم يعد ممكنًا إيقافه مؤقتًا أو إلغاؤه.',
  'recording-no-restart': 'لا يمكن إعادة بدء التسجيل. ابدأ تسجيلًا جديدًا من الصفحة.',
  'retry-reopen-page': 'افتح الصفحة في المتصفح وأعد المحاولة من الزر الأزرق.',
  // Start-up and tool check (engine.ts; main.ts and bridge.ts use the last two)
  'startup-history-unreadable': 'تعذرت قراءة سجل التنزيلات السابق. تم الاحتفاظ بنسخة احتياطية.',
  'startup-history-unsaved': 'تعذر حفظ سجل التنزيلات. تأكد من وجود مساحة فارغة وأن المجلد يسمح بالحفظ.',
  'tools-manifest-missing': 'قائمة الأدوات المرفقة (manifest.json) مفقودة أو لا يمكن قراءتها. أعد تثبيت MK Downloader.',
  'tools-missing': 'الأداة {name} المرفقة مفقودة (ربما حذفها برنامج الحماية). أعد تثبيت MK Downloader.',
  'tools-broken': 'تعذر التحقق من سلامة الأداة {name} المرفقة. أعد تثبيت MK Downloader.',
  'tools-starting': 'جارٍ تشغيل أدوات التنزيل. انتظر قليلًا.',
  'download-gone': 'هذا التنزيل لم يعد موجودًا.',
  // Sign-in (accounts.ts)
  'cookies-choose-file': 'اختر ملف cookies.txt بصيغة Netscape من متصفحك.',
  'cookies-invalid': 'ملف cookies هذا فارغ أو غير صالح. أنشئ ملفًا جديدًا من المتصفح ثم اختره.',
  'cookies-unreadable': 'تعذرت قراءة تسجيل الدخول المحفوظ من المتصفح.',
  'accounts-choose-browser': 'اختر متصفحًا مدعومًا.',
  'accounts-storage-unavailable': 'التخزين الآمن غير متاح. استخدم تسجيل الدخول من المتصفح بدلًا من ذلك.',
  'accounts-locked': 'تعذر فتح تسجيل الدخول المحفوظ من المتصفح. استورد ملف cookies مرة أخرى.',
  'accounts-label-imported': 'تسجيل دخول مستورد من المتصفح',
  'accounts-label-browser': 'تسجيل الدخول من {browser}',
  'accounts-label-none': 'غير متصل',
  'accounts-label-retired': 'تعذرت قراءة تسجيل الدخول من {browser}. استورد ملف cookies.txt بدلًا من ذلك.',
  'update-address-not-allowed': 'جاء تحديث المحرك من عنوان غير مسموح به.',
  'update-bad-redirect': 'أرسل خادم تحديث المحرك رابط تحويل غير صالح.',
  'update-server-status': 'رد خادم تحديث المحرك بالرمز {status}.',
  'update-too-many-redirects': 'أعاد خادم تحديث المحرك توجيه الطلب مرات كثيرة جدًا.',
  'update-too-big': 'تحديث المحرك أكبر من المتوقع، فتوقف التنزيل.',
  'update-too-slow': 'استغرق تنزيل تحديث المحرك وقتًا طويلًا جدًا.',
  'update-outside-folder': 'احتوى تحديث المحرك على ملف خارج مجلده، لذلك رفضه البرنامج.',
  'update-link-leaves': 'احتوى تحديث المحرك على رابط يخرج من مجلده، لذلك رفضه البرنامج.',
  'update-no-program': 'لا يحتوي تحديث المحرك على برنامج المحرك.',
  'update-no-checksum': 'لا يحتوي تحديث المحرك على بصمة تحقق، لذلك لم يثبته البرنامج.',
  'update-bad-checksum': 'بصمة تحديث المحرك لا تطابق البصمة المنشورة، لذلك لم يثبته البرنامج.',
  'update-wrong-version': 'لم يعلن تحديث المحرك الإصدار المتوقع، لذلك لم يثبته البرنامج.',
  'update-no-version': 'تعذر العثور على أحدث إصدار للمحرك.',
  'update-check-failed': 'تعذر البحث عن تحديث للمحرك. حاول مرة أخرى لاحقًا.',
  'update-security-blocked': 'منع برنامج الحماية تحديث المحرك.'
};

/** The English sentence for a key, `{placeholders}` filled from `values`. */
export function text(key: EngineTextKey, values?: Record<string, string | number>): string {
  return fill(ENGINE_TEXT[key], values);
}

function fill(sentence: string, values?: Record<string, string | number>): string {
  return values ? sentence.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole)) : sentence;
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pattern of an English sentence: placeholders become capture groups, in order of appearance. */
function pattern(sentence: string): {re: RegExp; names: string[]} {
  const names: string[] = [];
  const source = sentence.split(/(\{\w+\})/).map(part => {
    const placeholder = part.match(/^\{(\w+)\}$/);
    if (!placeholder) return escape(part);
    names.push(placeholder[1]);
    return '([\\s\\S]+?)';
  }).join('');
  return {re: new RegExp(`^${source}$`), names};
}

/** English sentences earlier versions saved in state.json, kept so old history rows still translate: old sentence -> current key. */
const LEGACY_TEXT: Record<string, string> = {
  'This video is protected with DRM, so it cannot be saved.': 'error-drm'
};

/**
 * Puts one of the engine's English sentences into the user's language. Anything else (raw tool text, an
 * unknown sentence, a sentence the table does not have yet) comes back as it was. Never throws.
 */
export function localize(message: string, lang: string, table: Record<string, string> = ENGINE_TEXT_AR): string {
  try {
    if (lang !== 'ar' || typeof message !== 'string' || !message) return message;
    const legacy = LEGACY_TEXT[message];
    if (legacy && table[legacy]) return table[legacy];
    for (const [key, english] of Object.entries(ENGINE_TEXT)) {
      const arabic = table[key];
      if (typeof arabic !== 'string' || !arabic) continue;
      if (message === english) return arabic;
      if (!english.includes('{')) continue;
      const {re, names} = pattern(english);
      const match = message.match(re);
      if (!match) continue;
      const values: Record<string, string> = {};
      names.forEach((name, index) => { values[name] = match[index + 1]; });
      return fill(arabic, values);
    }
    return message;
  } catch { return message; }
}
