/* Every sentence the extension shows lives in this file. Code asks for a key and passes values
   for the {placeholders}; it never glues sentence parts together, so a translation can reorder
   them. A key may have a ".win" or ".mac" variant, which wins on that platform. Language comes
   from the app's hello, else the browser's, else English. A key missing from `ar` falls back to
   English. */
(function (root) {
  'use strict';

  const en = {
    'panel.label': 'MK Downloader',
    'panel.close': 'Close',
    'menu.download': 'Download with MK Downloader',

    'bubble.ready': 'Download this video',
    'bubble.working': 'Download in progress',
    'bubble.recording': 'Recording. Open to stop.',
    'bubble.done': 'Saved',
    'bubble.failed': 'Download failed',
    'bubble.protected': 'This video is protected',
    'bubble.offline': 'MK Downloader is not running',
    'bubble.unverified': 'MK Downloader needs a restart',
    'bubble.old-app': 'MK Downloader is out of date',
    'bubble.hidden': 'Hidden on this site',

    'status.starting': 'Starting',
    'status.ready': 'Starting',
    'status.done': 'Saved',
    'status.error': 'Stopped',
    'status.interrupted': 'Interrupted',
    'status.queued': 'Starting',
    'status.downloading': 'Downloading',
    'status.waiting': 'Waiting for a free spot',
    'status.converting': 'Finishing up',
    'status.reconnecting': 'Reconnecting',
    'status.paused': 'Paused',
    'eta.left': '{eta} left',
    'progress.label': 'Download progress',

    'meta.live': 'Live',
    'format.label': 'Format',
    'format.mp4': 'MP4',
    'format.mp3': 'MP3',
    'format.video': 'Video',
    'format.audio': 'Audio',
    'quality.video': 'Video quality',
    'quality.audio': 'Audio quality',
    'quality.kbps': '{value} kbps',
    'quality.height': '{value}p',
    'quality.best': 'Best up to {height}p',
    'checking': 'Checking this video…',
    'more.title': 'On this page ({count})',

    'action.download': 'Download',
    'action.download.mp3': 'Download MP3',
    'action.record': 'Record',
    'action.cancel': 'Cancel',
    'action.resume': 'Resume',
    'action.stop': 'Stop and save',
    'action.saving': 'Saving the recording',
    'action.retry': 'Try again',
    'action.salvage': 'Save what was captured',
    'action.play': 'Play',
    'action.reveal': 'Show in folder',
    'action.reveal.mac': 'Show in Finder',

    'footer.hide': 'Hide on {site}',
    'footer.hide.here': 'Hide on this site',
    'hidden.here': 'this site',
    'footer.open': 'Open MK Downloader',
    'hidden.title': 'Hidden on {site}',
    'hidden.body': 'To bring it back, click the MK Downloader button in the browser toolbar.',

    'nothing.title': 'Nothing to save here',
    'nothing.body': 'MK Downloader can’t find a video on this page.',
    'inspect.failed': 'Couldn’t check the quality choices, but Download still works.',
    'inspect.slow': 'Checking took too long, but Download still works.',
    'inspect.busy': 'MK Downloader is busy right now. Try again in a moment.',

    'done.title': 'Saved',
    'done.body': 'It’s in your “{folder}” folder.',
    'failed.title': 'Couldn’t save this',
    'failed.reason': 'The download stopped before it finished.',
    'failed.recording': 'The recording couldn’t be saved',
    'failed.interrupted': 'The recording was interrupted',
    'failed.interrupted.body': 'The stream stopped. You can still save what was captured so far.',
    'start.failed': 'MK Downloader couldn’t start this download.',
    'start.lost': 'The browser lost touch with MK Downloader. Try again.',
    'start.choose': 'The page has changed. Choose the video, then press Download.',

    'protected.title': 'This video is protected',
    'protected.body': 'This site locks its video, so it can’t be saved.',

    'offline.title': 'MK Downloader isn’t running',
    'offline.body.win': 'Open it from the Start menu, or press the button. This panel comes back by itself.',
    'offline.body.mac': 'Open it from the Applications folder, or press the button. This panel comes back by itself.',
    'offline.start': 'Start MK Downloader',
    'offline.starting': 'Starting…',
    'offline.startfail.win': 'MK Downloader didn’t start. Open it from the Start menu.',
    'offline.startfail.mac': 'MK Downloader didn’t start. Open it from the Applications folder.',
    'offline.lost.title': 'Lost contact with MK Downloader',
    'offline.lost.body': 'Open it again to see how the download went.',
    'unverified.title': 'MK Downloader needs a restart',
    'unverified.body.win': 'Right-click its icon in the tray, choose Quit, then open it again.',
    'unverified.body.mac': 'Click its icon in the menu bar, choose Quit, then open it again.',
    'old-app.title': 'MK Downloader is out of date',
    'old-app.body': 'Install the newest MK Downloader, open it, then reload this page.',
    'stale.note': 'The plugin in your browser is an old copy. Open MK Downloader and add the plugin again.',

    'cancel.offline': 'Couldn’t reach MK Downloader, so Cancel did nothing.',
    'stop.offline': 'Couldn’t reach MK Downloader, so the recording may not be saved.',
    'action.offline': 'Couldn’t reach MK Downloader.',
    'incognito.refuse': 'This site needs your sign-in, and MK Downloader can’t use it from a private window. Open the video in a normal window.',

    'error.talk': 'Something went wrong talking to MK Downloader.',
    'error.generic': 'Something went wrong.',
    'error.slow': 'MK Downloader took too long to answer. Try again.',
    'job.gone': 'That download is gone.'
  };

  /* Plain Modern Standard Arabic, Western digits, Latin for product
     names and units, no exclamation marks. */
  const ar = {
    'panel.label': 'MK Downloader',
    'panel.close': 'إغلاق',
    'menu.download': 'التنزيل بواسطة MK Downloader',

    'bubble.ready': 'تنزيل هذا الفيديو',
    'bubble.working': 'جارٍ التنزيل',
    'bubble.recording': 'جارٍ التسجيل. اضغط للإيقاف.',
    'bubble.done': 'تم الحفظ',
    'bubble.failed': 'تعذر التنزيل',
    'bubble.protected': 'هذا الفيديو محمي',
    'bubble.offline': 'MK Downloader لا يعمل',
    'bubble.unverified': 'MK Downloader يحتاج إلى إعادة تشغيل',
    'bubble.old-app': 'MK Downloader بحاجة إلى تحديث',
    'bubble.hidden': 'مخفي في هذا الموقع',

    'status.starting': 'جارٍ البدء',
    'status.ready': 'جارٍ البدء',
    'status.done': 'تم الحفظ',
    'status.error': 'توقف',
    'status.interrupted': 'انقطع',
    'status.queued': 'جارٍ البدء',
    'status.downloading': 'جارٍ التنزيل',
    'status.waiting': 'في انتظار دوره',
    'status.converting': 'جارٍ تجهيز الملف…',
    'status.reconnecting': 'جارٍ إعادة الاتصال',
    'status.paused': 'متوقف مؤقتًا',
    'eta.left': 'باقي {eta}',
    'progress.label': 'تقدم التنزيل',

    'meta.live': 'بث مباشر',
    'format.label': 'الصيغة',
    'format.mp4': 'MP4',
    'format.mp3': 'MP3',
    'format.video': 'فيديو',
    'format.audio': 'صوت',
    'quality.video': 'جودة الصورة',
    'quality.audio': 'جودة الصوت',
    'quality.kbps': '{value} kbps',
    'quality.height': '{value}p',
    'quality.best': 'الأفضل حتى {height}p',
    'checking': 'جارٍ فحص الفيديو…',
    'more.title': 'في هذه الصفحة ({count})',

    'action.download': 'تنزيل',
    'action.download.mp3': 'تنزيل MP3',
    'action.record': 'تسجيل',
    'action.cancel': 'إلغاء',
    'action.resume': 'إكمال',
    'action.stop': 'إيقاف وحفظ',
    'action.saving': 'جارٍ حفظ التسجيل',
    'action.retry': 'إعادة المحاولة',
    'action.salvage': 'حفظ ما تم تسجيله',
    'action.play': 'تشغيل',
    'action.reveal': 'إظهار في المجلد',
    'action.reveal.mac': 'إظهار في Finder',

    'footer.hide': 'إخفاء في {site}',
    'footer.hide.here': 'إخفاء في هذا الموقع',
    'hidden.here': 'هذا الموقع',
    'footer.open': 'فتح MK Downloader',
    'hidden.title': 'مخفي في {site}',
    'hidden.body': 'لإعادته، اضغط على زر MK Downloader في شريط أدوات المتصفح.',

    'nothing.title': 'لا يوجد فيديو هنا',
    'nothing.body': 'لم يجد MK Downloader فيديو في هذه الصفحة.',
    'inspect.failed': 'تعذر فحص خيارات الجودة، لكن زر التنزيل يعمل.',
    'inspect.slow': 'استغرق الفحص وقتًا طويلًا، لكن زر التنزيل يعمل.',
    'inspect.busy': 'MK Downloader مشغول الآن. حاول مرة أخرى بعد قليل.',

    'done.title': 'تم الحفظ',
    'done.body': 'الملف في مجلد «{folder}».',
    'failed.title': 'تعذر الحفظ',
    'failed.reason': 'توقف التنزيل قبل أن يكتمل.',
    'failed.recording': 'تعذر حفظ التسجيل',
    'failed.interrupted': 'انقطع التسجيل',
    'failed.interrupted.body': 'توقف البث. يمكنك حفظ ما تم تسجيله حتى الآن.',
    'start.failed': 'تعذر على MK Downloader بدء هذا التنزيل.',
    'start.lost': 'انقطع اتصال المتصفح بالبرنامج. حاول مرة أخرى.',
    'start.choose': 'تغيرت الصفحة. اختر الفيديو ثم اضغط زر التنزيل.',

    'protected.title': 'هذا الفيديو محمي',
    'protected.body': 'هذا الموقع يقفل الفيديو، لذلك لا يمكن حفظه.',

    'offline.title': 'MK Downloader لا يعمل',
    'offline.body.win': 'افتحه من قائمة Start (ابدأ)، أو اضغط الزر. تعود هذه النافذة تلقائيًا.',
    'offline.body.mac': 'افتحه من مجلد Applications (التطبيقات)، أو اضغط الزر. تعود هذه النافذة تلقائيًا.',
    'offline.start': 'تشغيل MK Downloader',
    'offline.starting': 'جارٍ التشغيل…',
    'offline.startfail.win': 'لم يبدأ MK Downloader. افتحه من قائمة Start (ابدأ).',
    'offline.startfail.mac': 'لم يبدأ MK Downloader. افتحه من مجلد Applications (التطبيقات).',
    'offline.lost.title': 'انقطع الاتصال بالبرنامج',
    'offline.lost.body': 'افتحه مرة أخرى لترى ما حدث للتنزيل.',
    'unverified.title': 'MK Downloader يحتاج إلى إعادة تشغيل',
    'unverified.body.win': 'اضغط بزر الفأرة الأيمن على أيقونته بجوار الساعة، واختر «إنهاء»، ثم افتحه مرة أخرى.',
    'unverified.body.mac': 'اضغط على أيقونته في شريط القوائم، واختر «إنهاء»، ثم افتحه مرة أخرى.',
    'old-app.title': 'MK Downloader بحاجة إلى تحديث',
    'old-app.body': 'احصل على أحدث إصدار من MK Downloader وافتحه، ثم أعد تحميل هذه الصفحة.',
    'stale.note': 'نسخة الزر الأزرق في متصفحك قديمة. افتح MK Downloader واختر «إضافة الزر الأزرق» مرة أخرى.',

    'cancel.offline': 'تعذر الوصول إلى MK Downloader، لذلك لم يتم الإلغاء.',
    'stop.offline': 'تعذر الوصول إلى MK Downloader، وقد لا يتم حفظ التسجيل.',
    'action.offline': 'تعذر الوصول إلى MK Downloader.',
    'incognito.refuse': 'يحتاج هذا الموقع إلى تسجيل دخولك، ولا يستطيع MK Downloader استخدامه من نافذة خاصة. افتح الفيديو في نافذة عادية.',

    'error.talk': 'حدث خطأ أثناء الاتصال بالبرنامج.',
    'error.generic': 'حدث خطأ.',
    'error.slow': 'تأخر MK Downloader في الرد. حاول مرة أخرى.',
    'job.gone': 'هذا التنزيل لم يعد موجودًا.'
  };

  const tables = { en, ar };
  const context = { lang: null, platform: null };

  function browserLang() {
    const name = String((typeof navigator === 'object' && navigator && navigator.language) || '').toLowerCase();
    return name.startsWith('ar') ? 'ar' : 'en';
  }

  function browserPlatform() {
    const text = typeof navigator === 'object' && navigator ? `${navigator.userAgentData?.platform || ''} ${navigator.platform || ''}` : '';
    return /mac/i.test(text) ? 'mac' : 'win';
  }

  /* Values from hello (`lang`, `platform`) win; anything else is ignored. */
  function setContext({ lang, platform } = {}) {
    if (lang === 'en' || lang === 'ar') context.lang = lang;
    if (platform === 'win' || platform === 'mac') context.platform = platform;
  }

  function currentLang() { return context.lang || browserLang(); }
  function currentPlatform() { return context.platform || browserPlatform(); }

  function t(key, values) {
    const lang = currentLang();
    const names = [`${key}.${currentPlatform()}`, key];
    let text;
    for (const table of [tables[lang], tables.en]) {
      for (const name of names) if (table && typeof table[name] === 'string') { text = table[name]; break; }
      if (text !== undefined) break;
    }
    if (text === undefined) return key;
    return text.replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  }

  function isRtl() { return currentLang() === 'ar'; }

  /* Product names, sizes and speeds stay Latin inside Arabic text and must not drag the punctuation
     around them. This cuts a sentence into Arabic parts and Latin runs (words joined by one space,
     never the full stop after them), so the panel can put each Latin run in its own <bdi>. */
  const LATIN_WORD = '[A-Za-z0-9](?:[A-Za-z0-9._/:%+@#&=?-]*[A-Za-z0-9%])?';
  const LATIN_RUN = new RegExp(`${LATIN_WORD}(?: ${LATIN_WORD})*`, 'g');

  function splitLatin(text) {
    const parts = [];
    let last = 0;
    for (const match of String(text).matchAll(LATIN_RUN)) {
      if (match.index > last) parts.push({ text: text.slice(last, match.index), latin: false });
      parts.push({ text: match[0], latin: true });
      last = match.index + match[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last), latin: false });
    return parts;
  }

  const api = { t, setContext, tables, currentLang, currentPlatform, isRtl, splitLatin };
  root.MKStrings = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(globalThis);
