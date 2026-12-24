export type Lang = 'en' | 'ar';
export type Platform = 'win' | 'mac';
/** A sentence, or one sentence per platform where the words differ. `{name}` marks a value filled in at lookup. */
export type Entry = string | { win: string; mac: string };

/** Every sentence the main process shows by itself (tray, notifications, dialogs, the browser bubble's bridge). Engine sentences live in `engine-text.ts`. */
export const STRINGS = {
  'tray-open': 'Open MK Downloader',
  'tray-folder': 'Open downloads folder',
  'tray-login': { win: 'Start with Windows', mac: 'Open at login' },
  'tray-quit': 'Quit',
  'tray-tooltip': 'MK Downloader',
  'tray-tooltip-active': 'MK Downloader: {count} active',
  'notify-saved': 'Saved',
  'notify-failed': 'Failed',
  'close-hint-title': 'MK Downloader is still running',
  'close-hint-body': {
    win: 'It waits in the tray, so the browser bubble keeps working. Right-click the tray icon to quit.',
    mac: 'It waits in the menu bar, so the browser bubble keeps working. Click the menu bar icon to quit.'
  },
  'restart-device': { win: 'Restart your PC', mac: 'Restart your Mac' },
  'start-failed-title': 'MK Downloader could not start',
  'move-title': 'Move MK Downloader to the Applications folder?',
  'move-detail': 'It opens at login and updates from there. You can keep using it from here and be asked again next time.',
  'move-yes': 'Move to Applications',
  'move-no': 'Not now',
  'login-blocked-win': 'Turned off in Windows Settings > Apps > Startup.',
  'login-move-first': 'Move MK Downloader to the Applications folder first.',
  'import-cookies-title': 'Import browser cookies',
  'cookie-filter-name': 'Netscape cookie export',
  'save-folder-title': 'Save downloads to',
  'cookies-too-large': 'The cookie export is too large.',
  'sign-in-site': 'Choose a supported site.',
  'nothing-to-copy': 'Nothing to copy.',
  'untrusted-request': 'Untrusted request',
  'file-moved': 'This file has moved or been deleted.',
  'bridge-not-ready': 'MK Downloader is still starting. Try again in a moment.',
  'bridge-busy': 'MK Downloader is busy checking other videos. Try again in a moment.',
  'bridge-expired': 'This check has expired. Open the bubble again.',
  'bridge-bad-request': 'Bad request.',
  'bridge-unknown-action': 'Unknown action.'
} as const satisfies Record<string, Entry>;
export type StringKey = keyof typeof STRINGS;

/** The Arabic table. Mutable so tests can inject a table. */
export const STRINGS_AR: Record<StringKey, Entry> = {
  'tray-open': 'فتح MK Downloader',
  'tray-folder': 'فتح مجلد التنزيلات',
  'tray-login': { win: 'التشغيل مع بدء Windows', mac: 'التشغيل عند بدء الجهاز' },
  'tray-quit': 'إنهاء',
  'tray-tooltip': 'MK Downloader',
  'tray-tooltip-active': '‏MK Downloader‏: قيد التنزيل ({count})',
  'notify-saved': 'تم الحفظ',
  'notify-failed': 'تعذر التنزيل',
  'close-hint-title': '‏MK Downloader ما زال يعمل',
  'close-hint-body': {
    win: 'يبقى بجوار الساعة، فيعمل الزر الأزرق دائمًا. للإنهاء اضغط بزر الفأرة الأيمن على أيقونته بجوار الساعة، واختر «إنهاء».',
    mac: 'يبقى في شريط القوائم، فيعمل الزر الأزرق دائمًا. للإنهاء اضغط على الأيقونة في شريط القوائم واختر «إنهاء».'
  },
  'restart-device': { win: 'أعد تشغيل الكمبيوتر', mac: 'أعد تشغيل Mac' },
  'start-failed-title': 'تعذر بدء MK Downloader',
  'move-title': 'هل تريد نقل MK Downloader إلى مجلد Applications (التطبيقات)؟',
  'move-detail': 'يعمل عند بدء الجهاز ويحصل على التحديثات تلقائيًا من هناك. يمكنك متابعة استخدامه من هنا، وسنسألك في المرة القادمة.',
  'move-yes': 'النقل إلى Applications (التطبيقات)',
  'move-no': 'ليس الآن',
  'login-blocked-win': 'تم إيقافه في إعدادات Windows: Apps (التطبيقات) ثم Startup (بدء التشغيل).',
  'login-move-first': 'انقل MK Downloader إلى مجلد Applications (التطبيقات) أولًا.',
  'import-cookies-title': 'استيراد ملف cookies.txt من المتصفح',
  'cookie-filter-name': 'ملف cookies بصيغة Netscape',
  'save-folder-title': 'حفظ التنزيلات في',
  'cookies-too-large': 'ملف cookies كبير جدًا.',
  'sign-in-site': 'اختر موقعًا مدعومًا.',
  'nothing-to-copy': 'لا يوجد ما يمكن نسخه.',
  'untrusted-request': 'طلب غير موثوق',
  'file-moved': 'تم نقل هذا الملف أو حذفه.',
  'bridge-not-ready': 'MK Downloader يبدأ الآن. حاول مرة أخرى بعد قليل.',
  'bridge-busy': 'MK Downloader مشغول بفحص فيديوهات أخرى. حاول مرة أخرى بعد قليل.',
  'bridge-expired': 'انتهت صلاحية هذا الفحص. اضغط الزر الأزرق مرة أخرى.',
  'bridge-bad-request': 'طلب غير صحيح.',
  'bridge-unknown-action': 'إجراء غير معروف.'
};

const pick = (entry: Entry | undefined, platform: Platform) => entry === undefined ? undefined : typeof entry === 'string' ? entry : entry[platform];

/** The sentence for a key in the user's language and platform; English when the language has none. `{name}` markers take their value from `values`. */
export function str(key: StringKey, lang: Lang, platform: Platform, values?: Record<string, string | number>, table: Partial<Record<StringKey, Entry>> = STRINGS_AR): string {
  const text = (lang === 'ar' ? pick(table[key], platform) : undefined) ?? pick(STRINGS[key], platform)!;
  return values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => Object.hasOwn(values, name) ? String(values[name]) : whole) : text;
}

/** A lookup bound to the platform and to a language read each time, so a settings change shows at once. */
export const makeStrings = (lang: () => Lang, platform: Platform) => (key: StringKey, values?: Record<string, string | number>) => {
  let current: Lang = 'en';
  try { current = lang() === 'ar' ? 'ar' : 'en'; } catch { /* A broken reader reads as English. */ }
  return str(key, current, platform, values);
};
