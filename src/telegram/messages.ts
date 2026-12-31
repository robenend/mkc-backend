/**
 * Every Telegram text the church sends, in English, Amharic and Afaan Oromoo, in one layout:
 *
 *   ❌ <b>Title</b>
 *   <i>Church name</i>
 *
 *   📚 <b>Class</b>
 *   🗓 Thursday 24 December
 *   🕒 6:00–8:00 PM
 *   📍 Room 3
 *   <blockquote>📝 Note</blockquote>
 *
 *   <i>Footer hint</i>
 *
 * All user-entered text goes through escapeHtml. Dates and times are in church time
 * (Africa/Addis_Ababa), with AM/PM, in the recipient's language. Courses can choose Ethiopian dates and
 * times: the clock is then Ethiopian only, the date has the international one in brackets, and a line says so. Amharic and Afaan Oromoo
 * wording follows the web interface (apps/web/src/locales) and should be reviewed by a native speaker.
 */
import { CHURCH_TIME_ZONE, clock12 } from '../common/time';
import { LANGUAGE_CODES } from '../settings/settings';

export type Lang = (typeof LANGUAGE_CODES)[number];
export const LANGS: readonly Lang[] = LANGUAGE_CODES;

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);

export interface Localization {
  defaultLanguage?: string;
  languages?: string[];
}

/**
 * The language to write to someone in: their own choice, else the church default, else English.
 * Only languages the church offers are used.
 */
export function resolveLanguage(own: string | null | undefined, loc?: Localization | null): Lang {
  const offered = (loc?.languages ?? []).filter(isLang);
  const ok = (l: unknown): l is Lang => isLang(l) && (offered.length === 0 || offered.includes(l));
  if (ok(own)) return own;
  if (ok(loc?.defaultLanguage)) return loc!.defaultLanguage as Lang;
  if (ok('en')) return 'en';
  return offered[0] ?? 'en';
}

/** A Telegram language_code ("am", "en-US", "om") as one of ours, or null. */
export function fromTelegramLanguage(code: string | null | undefined): Lang | null {
  const base = (code ?? '').toLowerCase().split(/[-_]/)[0];
  return isLang(base) ? base : null;
}

/** Names shown on the language buttons, each in its own language. */
export const LANGUAGE_NAMES: Record<Lang, string> = { en: 'English', am: 'አማርኛ', om: 'Afaan Oromoo' };
export const LANGUAGE_BUTTONS: Record<Lang, string> = { en: '🇬🇧 English', am: '🇪🇹 አማርኛ', om: 'Afaan Oromoo' };

/* ------------------------------------------------------------------------------ dates and times */

const OM_MONTHS = ['Amajjii', 'Guraandhala', 'Bitootessa', 'Ebla', 'Caamsaa', 'Waxabajjii', 'Adoolessa', 'Hagayya', 'Fulbaana', 'Onkoloolessa', 'Sadaasa', 'Muddee'];
const OM_WEEKDAYS = ['Dilbata', 'Wiixata', 'Kibxata', 'Roobii', 'Kamiisa', 'Jimaata', 'Sanbata'];
const AM_WEEKDAYS = ['እሑድ', 'ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ'];
const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Church-local calendar parts of an instant. */
function localParts(d: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CHURCH_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    year: +get('year'),
    month: +get('month'),
    day: +get('day'),
    weekday: EN_WEEKDAYS_SHORT.indexOf(get('weekday')),
    time: `${get('hour').padStart(2, '0').replace(/^24/, '00')}:${get('minute')}`,
  };
}

export const ETHIOPIAN_MONTHS: Record<Lang, string[]> = {
  en: ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miazia', 'Ginbot', 'Sene', 'Hamle', 'Nehase', 'Pagume'],
  am: ['መስከረም', 'ጥቅምት', 'ኅዳር', 'ታኅሣሥ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሐምሌ', 'ነሐሴ', 'ጳጉሜን'],
  om: ['Fulbaana', 'Onkoloolessa', 'Sadaasa', 'Muddee', 'Amajjii', 'Guraandhala', 'Bitootessa', 'Ebla', 'Caamsaa', 'Waxabajjii', 'Adoolessa', 'Hagayya', 'Qaammee'],
};

/** Church-local day, month and year in the Ethiopian calendar. */
function ethiopianParts(d: Date) {
  const parts = new Intl.DateTimeFormat('en-u-ca-ethiopic-nu-latn', { timeZone: CHURCH_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value ?? '', 10);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** "15 Tahsas (24 December)". Oromo uses the same month names in both calendars, so its bracket is numeric. */
function ethiopianDayMonth(d: Date, lang: Lang, now: Date): string {
  const e = ethiopianParts(d);
  const month = ETHIOPIAN_MONTHS[lang][e.month - 1];
  const year = e.year !== ethiopianParts(now).year ? ` ${e.year}` : '';
  const p = localParts(d);
  const international = lang === 'om' ? `${p.day}/${p.month}/${p.year}` : formatDayMonth(d, lang, now);
  return `${lang === 'am' ? `${month} ${e.day}` : `${e.day} ${month}`}${year} (${international})`;
}

/**
 * A 24-hour "18:00" (or a range) on the Ethiopian 12-hour clock, which counts from sunrise and sunset:
 * "12:00–1:30 in the evening". The part of the day is always given; the 24-hour time is left out on
 * purpose, because two clock readings side by side confused people.
 */
export function ethiopianClock(start: string, end: string | null | undefined, lang: Lang): string {
  const read = (hhmm: string) => {
    const [h, m] = hhmm.split(':');
    const part = +h < 6 ? 'atNight' : +h < 12 ? 'inMorning' : +h < 18 ? 'inAfternoon' : 'inEvening';
    return { clock: `${(+h + 6) % 12 || 12}:${m}`, part: tr(part, lang) };
  };
  // Amharic puts the part of the day first.
  const say = (clock: string, part: string) => (lang === 'am' ? `${part} ${clock}` : `${clock} ${part}`);
  const a = read(start);
  if (!end) return say(a.clock, a.part);
  const b = read(end);
  return a.part === b.part ? say(`${a.clock}–${b.clock}`, a.part) : `${say(a.clock, a.part)} – ${say(b.clock, b.part)}`;
}

/** "Thursday 24 December" / "ሐሙስ፣ ዲሴምበር 24" / "Kamiisa, 24 Muddee" (with the year when it is not this year). */
export function formatDate(d: Date, lang: Lang, now = new Date(), ethiopian = false): string {
  const p = localParts(d);
  if (ethiopian) {
    const weekday = lang === 'om' ? OM_WEEKDAYS[p.weekday] : lang === 'am' ? AM_WEEKDAYS[p.weekday] : EN_WEEKDAYS[p.weekday];
    return `${weekday}${lang === 'am' ? '፣' : lang === 'om' ? ',' : ''} ${ethiopianDayMonth(d, lang, now)}`;
  }
  const withYear = p.year !== localParts(now).year;
  if (lang === 'om') return `${OM_WEEKDAYS[p.weekday]}, ${p.day} ${OM_MONTHS[p.month - 1]}${withYear ? ` ${p.year}` : ''}`;
  return new Intl.DateTimeFormat(lang === 'am' ? 'am-ET' : 'en-GB', {
    timeZone: CHURCH_TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
  }).format(d);
}

/** "24 December" without the weekday (for an end date). */
export function formatDayMonth(d: Date, lang: Lang, now = new Date(), ethiopian = false): string {
  if (ethiopian) return ethiopianDayMonth(d, lang, now);
  const p = localParts(d);
  const withYear = p.year !== localParts(now).year;
  if (lang === 'om') return `${p.day} ${OM_MONTHS[p.month - 1]}${withYear ? ` ${p.year}` : ''}`;
  return new Intl.DateTimeFormat(lang === 'am' ? 'am-ET' : 'en-GB', {
    timeZone: CHURCH_TIME_ZONE, day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
  }).format(d);
}

/** "6:00 PM" or "6:00–8:00 PM", church time; with `ethiopianIn`, the Ethiopian clock in that language instead. */
export function formatTime(start: Date, end?: Date | null, ethiopianIn?: Lang | null): string {
  if (ethiopianIn) return ethiopianClock(localParts(start).time, end ? localParts(end).time : null, ethiopianIn);
  return clock12(localParts(start).time, end ? localParts(end).time : null);
}

/** "Thursday 24 December, 6:00–8:00 PM" on one line. */
export const formatWhen = (start: Date, end: Date | null | undefined, lang: Lang, now?: Date, ethiopian = false) =>
  `${formatDate(start, lang, now, ethiopian)}${lang === 'am' ? '፣' : ','} ${formatTime(start, end, ethiopian ? lang : null)}`;

const weekdayName = (day: number, lang: Lang) => (lang === 'om' ? OM_WEEKDAYS[day] : lang === 'am' ? AM_WEEKDAYS[day] : EN_WEEKDAYS_SHORT[day]) ?? '';

export type Slot = { day: number; start: string; end?: string | null; location?: string | null };

/** Weekly times as plain text, one per slot: "Tue 6:00–8:00 PM · Room 3". */
export function scheduleText(slots: Slot[], lang: Lang, ethiopian = false): string[] {
  return slots.map((x) => `${weekdayName(x.day, lang)} ${ethiopian ? ethiopianClock(x.start, x.end, lang) : clock12(x.start, x.end)}${x.location ? ` · ${x.location}` : ''}`);
}

/** The same, escaped for HTML. */
export const scheduleLines = (slots: Slot[], lang: Lang, ethiopian = false) => scheduleText(slots, lang, ethiopian).map(escapeHtml);

/* ---------------------------------------------------------------------------------- the strings */

type Text = Record<Lang, string>;

const T = {
  // Facts
  was: { en: 'Was', am: 'ቀድሞ', om: 'Kanaan dura' },
  now: { en: 'Now', am: 'አሁን', om: 'Amma' },
  next: { en: 'Next session', am: 'ቀጣይ ክፍለ ጊዜ', om: 'Yeroo barnootaa itti aanu' },
  until: { en: 'Until', am: 'እስከ', om: 'Hanga' },
  topic: { en: 'Topic', am: 'ርዕስ', om: 'Mata duree' },
  reason: { en: 'Reason', am: 'ምክንያት', om: 'Sababa' },
  tbc: { en: 'to be confirmed', am: 'ገና አልተወሰነም', om: 'ammaaf hin murtoofne' },
  today: { en: 'Today', am: 'ዛሬ', om: 'Har’a' },
  tomorrow: { en: 'Tomorrow', am: 'ነገ', om: 'Boru' },
  inMorning: { en: 'in the morning', am: 'ጠዋት', om: 'ganama' },
  inAfternoon: { en: 'in the afternoon', am: 'ከሰዓት', om: 'waaree booda' },
  inEvening: { en: 'in the evening', am: 'ምሽት', om: 'galgala' },
  atNight: { en: 'at night', am: 'ሌሊት', om: 'halkan' },
  ethiopianNote: {
    en: 'Ethiopian date and time. The international date is in brackets.',
    am: 'በኢትዮጵያ ቀን እና ሰዓት። በቅንፍ ውስጥ ያለው የአውሮፓ ቀን ነው።',
    om: 'Guyyaa fi sa’aatii Itoophiyaa. Kan hammattuu keessaa guyyaa idil-addunyaati.',
  },
  weekly: { en: 'Every week', am: 'በየሳምንቱ', om: 'Torban torbaniin' },

  // Class messages to students
  cancelled: { en: 'Class cancelled', am: 'ክፍለ ጊዜው ተሰርዟል', om: 'Yeroon barnootaa haqameera' },
  moved: { en: 'Class moved', am: 'ክፍለ ጊዜው ተዛውሯል', om: 'Yeroon barnootaa jijjiirameera' },
  room: { en: 'Room changed', am: 'የመማሪያ ቦታው ተቀይሯል', om: 'Iddoon barnootaa jijjiirameera' },
  restored: { en: 'Class is back on', am: 'ክፍለ ጊዜው ይካሄዳል', om: 'Yeroon barnootaa ni geggeeffama' },
  extra: { en: 'Extra class session', am: 'ተጨማሪ ክፍለ ጊዜ', om: 'Yeroo barnootaa dabalataa' },
  times: { en: 'New class times', am: 'አዲስ የክፍል ሰዓቶች', om: 'Sa’aatii kutaa haaraa' },
  reminder: { en: 'Class reminder', am: 'የክፍል ማስታወሻ', om: 'Yaadachiisa kutaa' },
  footSorry: { en: 'Sorry for the change. See you at the next session.', am: 'ስለ ለውጡ ይቅርታ። በቀጣዩ ክፍለ ጊዜ እንገናኝ።', om: 'Jijjiirama kanaaf dhiifama. Yeroo barnootaa itti aanutti wal arganna.' },
  footNote: { en: 'Please take note of the change.', am: 'እባክዎ ለውጡን ልብ ይበሉ።', om: 'Maaloo jijjiirama kana hubadhaa.' },
  footSee: { en: 'See you there!', am: 'እዚያ እንገናኝ!', om: 'Achitti wal arganna!' },

  // Bot conversation
  welcome: { en: 'Welcome, {name}!', am: 'እንኳን ደህና መጡ፣ {name}!', om: 'Baga nagaan dhuftan, {name}!' },
  welcomeUser: {
    en: 'Your staff account is now connected. Approvals, assigned requests and class changes will arrive here.',
    am: 'የሠራተኛ መለያዎ ተገናኝቷል። ማጽደቆች፣ የተመደቡ ጥያቄዎች እና የክፍል ለውጦች እዚህ ይደርሳሉ።',
    om: 'Herregni hojjetaa kee walqabateera. Mirkaneessa, gaaffiileen ramadamanii fi jijjiiramni kutaa as ni dhufu.',
  },
  welcomePerson: {
    en: 'You’re connected. Class reminders and updates from the church will arrive here.',
    am: 'ተገናኝተዋል። የክፍል ማስታወሻዎች እና ከቤተ ክርስቲያኑ የሚላኩ ዜናዎች እዚህ ይደርሳሉ።',
    om: 'Walqabattaniittu. Yaadachiisni kutaa fi oduun waldaa irraa as ni dhufa.',
  },
  chooseLanguage: { en: 'Choose the language for your messages:', am: 'የመልእክቶችዎን ቋንቋ ይምረጡ፦', om: 'Afaan ergaa keessanii filadhaa:' },
  languageTitle: { en: 'Language', am: 'ቋንቋ', om: 'Afaan' },
  languageCurrent: { en: 'Messages are sent in {language}.', am: 'መልእክቶች የሚላኩት በ{language} ነው።', om: 'Ergaan {language}n ergama.' },
  languageSaved: { en: 'Done! Messages will now be sent in English.', am: 'ተሳክቷል! ከአሁን ጀምሮ መልእክቶች በአማርኛ ይላካሉ።', om: 'Tole! Amma booda ergaan Afaan Oromootiin ergama.' },
  languageOnlyOne: { en: 'Your church sends messages in {language} only.', am: 'ቤተ ክርስቲያንዎ መልእክቶችን የሚልከው በ{language} ብቻ ነው።', om: 'Waldaan keessan ergaa {language} qofaan erga.' },
  connectFirst: { en: 'Connect first with the link the church gave you.', am: 'መጀመሪያ ቤተ ክርስቲያኑ በሰጠዎት ሊንክ ይገናኙ።', om: 'Dursaa liinkii waldaan isiniif kenneen walqabadhaa.' },
  expiredTitle: { en: 'Link expired', am: 'ሊንኩ ጊዜው አልፏል', om: 'Liinkiin yeroon isaa darbeera' },
  expired: {
    en: 'This link has expired or was already used. Ask the church office for a new one.',
    am: 'ይህ ሊንክ ጊዜው አልፏል ወይም ቀደም ሲል ጥቅም ላይ ውሏል። ከቤተ ክርስቲያኑ ቢሮ አዲስ ሊንክ ይጠይቁ።',
    om: 'Liinkiin kun yeroon isaa darbeera ykn duraan itti fayyadamameera. Waajjira waldaa irraa liinkii haaraa gaafadhaa.',
  },
  stoppedTitle: { en: 'Disconnected', am: 'ተቋርጧል', om: 'Addaan citeera' },
  stopped: {
    en: 'You won’t get any more messages here. To reconnect, ask the church for a new link.',
    am: 'ከእንግዲህ እዚህ መልእክት አይደርስዎትም። እንደገና ለመገናኘት ከቤተ ክርስቲያኑ አዲስ ሊንክ ይጠይቁ።',
    om: 'Kana booda ergaan as isiniif hin dhufu. Irra deebiin walqabachuuf waldaa irraa liinkii haaraa gaafadhaa.',
  },
  notConnected: { en: 'This chat is not connected, so there is nothing to stop.', am: 'ይህ ውይይት አልተገናኘም፤ የሚቆም ነገር የለም።', om: 'Chaatiin kun hin walqabanne; wanti dhaabamu hin jiru.' },
  helloTitle: { en: 'Hello!', am: 'ሰላም!', om: 'Akkam!' },
  helpTitle: { en: 'Help', am: 'እገዛ', om: 'Gargaarsa' },
  helpConnected: {
    en: 'You’re connected as {name}. Messages from the church arrive here automatically.',
    am: 'እንደ {name} ተገናኝተዋል። ከቤተ ክርስቲያኑ የሚላኩ መልእክቶች እዚህ በራሳቸው ይደርሳሉ።',
    om: 'Akka {name}tti walqabattaniittu. Ergaan waldaa irraa ofumaan as dhufa.',
  },
  helpShare: {
    en: 'If you are already registered at church, press “Share my phone number”. If you are new, press “Register”.',
    am: 'በቤተ ክርስቲያኑ ከተመዘገቡ «ስልክ ቁጥሬን አጋራ» የሚለውን ይጫኑ። አዲስ ከሆኑ «ተመዝገብ» የሚለውን ይጫኑ።',
    om: 'Waldaa keessatti yoo galmooftan “Lakkoofsa bilbilaa koo qoodi” tuqaa. Haaraa yoo taatan “Galmaa’i” tuqaa.',
  },
  sharePhone: { en: 'Share my phone number', am: 'ስልክ ቁጥሬን አጋራ', om: 'Lakkoofsa bilbilaa koo qoodi' },
  phoneThanks: { en: 'Thank you! We found you in the church register.', am: 'እናመሰግናለን! በቤተ ክርስቲያኑ መዝገብ ውስጥ አግኝተንዎታል።', om: 'Galatoomaa! Galmee waldaa keessatti isin argineerra.' },
  phoneUnknownTitle: { en: 'Number not found', am: 'ቁጥሩ አልተገኘም', om: 'Lakkoofsi hin argamne' },
  phoneUnknown: {
    en: 'We couldn’t match this number to one person in the church register. If you are new, press “Register”. If you are already registered, ask the church office to save it as your Telegram number.',
    am: 'ይህን ቁጥር በቤተ ክርስቲያኑ መዝገብ ውስጥ ካለ አንድ ሰው ጋር ማዛመድ አልቻልንም። አዲስ ከሆኑ «ተመዝገብ» የሚለውን ይጫኑ። ከተመዘገቡ ደግሞ የቤተ ክርስቲያኑ ቢሮ እንደ ቴሌግራም ቁጥርዎ እንዲመዘግበው ይጠይቁ።',
    om: 'Lakkoofsa kana nama tokko galmee waldaa keessa jiru wajjin walsimsiisuu hin dandeenye. Haaraa yoo taatan “Galmaa’i” tuqaa. Yoo galmooftan, waajjirri waldaa akka lakkoofsa Telegraamii keessaniitti akka galmeessu gaafadhaa.',
  },
  phoneOwnOnly: { en: 'Please share your own number with the button below.', am: 'እባክዎ ከታች ባለው ቁልፍ የራስዎን ቁጥር ያጋሩ።', om: 'Maaloo lakkoofsa mataa keessanii qabduu gadiitiin qoodaa.' },

  // Registering in the chat
  regButton: { en: 'Register', am: 'ተመዝገብ', om: 'Galmaa’i' },
  regTitle: { en: 'Registration', am: 'ምዝገባ', om: 'Galmee' },
  regIntro: { en: 'Five short questions. Only the church’s leaders see your answers.', am: 'አምስት አጫጭር ጥያቄዎች። መልሶችዎን የሚያዩት የቤተ ክርስቲያኑ መሪዎች ብቻ ናቸው።', om: 'Gaaffii gaggabaaboo shan. Deebii keessan hoggantoota waldaa qofatu arga.' },
  regName: { en: 'Name', am: 'ስም', om: 'Maqaa' },
  regGender: { en: 'Gender', am: 'ጾታ', om: 'Saala' },
  regBirth: { en: 'Date of birth', am: 'የልደት ቀን', om: 'Guyyaa dhalootaa' },
  regPhone: { en: 'Phone', am: 'ስልክ', om: 'Bilbila' },
  regArea: { en: 'Area', am: 'አካባቢ', om: 'Naannoo' },
  regAskName: { en: 'What is your full name?', am: 'ሙሉ ስምዎ ማን ነው?', om: 'Maqaan keessan guutuun eenyu?' },
  regHintName: { en: 'Write your name and your father’s name.', am: 'የእርስዎን ስምና የአባትዎን ስም ይጻፉ።', om: 'Maqaa keessanii fi maqaa abbaa keessanii barreessaa.' },
  regAskGender: { en: 'Are you male or female?', am: 'ጾታዎ ምንድን ነው?', om: 'Saalli keessan maali?' },
  regMale: { en: 'Male', am: 'ወንድ', om: 'Dhiira' },
  regFemale: { en: 'Female', am: 'ሴት', om: 'Dubartii' },
  regAskBirth: { en: 'When were you born?', am: 'የተወለዱት መቼ ነው?', om: 'Yoom dhalattan?' },
  regHintBirthEt: { en: 'Day, month and year in the Ethiopian calendar, for example 15/4/2000.', am: 'ቀን፣ ወርና ዓመት በኢትዮጵያ አቆጣጠር፣ ለምሳሌ 15/4/2000።', om: 'Guyyaa, ji’aa fi waggaa lakkoofsa Itoophiyaatiin, fakkeenyaaf 15/4/2000.' },
  regHintBirthInt: { en: 'Day, month and year in the international calendar, for example 24/12/2007.', am: 'ቀን፣ ወርና ዓመት በአውሮፓ አቆጣጠር፣ ለምሳሌ 24/12/2007።', om: 'Guyyaa, ji’aa fi waggaa lakkoofsa idil-addunyaatiin, fakkeenyaaf 24/12/2007.' },
  regEthiopian: { en: 'Ethiopian', am: 'የኢትዮጵያ', om: 'Kan Itoophiyaa' },
  regInternational: { en: 'International', am: 'የአውሮፓ', om: 'Idil-addunyaa' },
  regAskPhone: { en: 'What is your phone number?', am: 'ስልክ ቁጥርዎ ስንት ነው?', om: 'Lakkoofsi bilbila keessanii meeqa?' },
  regHintPhone: { en: 'Press the button below, or write another number.', am: 'ከታች ያለውን ቁልፍ ይጫኑ፣ ወይም ሌላ ቁጥር ይጻፉ።', om: 'Qabduu gadii tuqaa, yookiin lakkoofsa biraa barreessaa.' },
  regAskArea: { en: 'Which area do you live in?', am: 'የሚኖሩት የት አካባቢ ነው?', om: 'Naannoo kam jiraattu?' },
  regHintArea: { en: 'For example a kebele or a well-known place nearby.', am: 'ለምሳሌ ቀበሌ ወይም በአቅራቢያ ያለ የታወቀ ቦታ።', om: 'Fakkeenyaaf ganda yookiin bakka beekamaa dhihoo jiru.' },
  regSkip: { en: 'Skip', am: 'እለፍ', om: 'Irra darbi' },
  regBack: { en: 'Back', am: 'ተመለስ', om: 'Duubatti' },
  regCancel: { en: 'Cancel', am: 'ሰርዝ', om: 'Haqi' },
  regCheck: { en: 'Is everything right?', am: 'ሁሉም ትክክል ነው?', om: 'Hundi sirriidhaa?' },
  regCheckHint: { en: 'A church leader checks it, then you are registered.', am: 'የቤተ ክርስቲያኑ መሪ ካየው በኋላ ይመዘገባሉ።', om: 'Hogganaan waldaa erga ilaalee booda ni galmooftu.' },
  regSend: { en: 'Send', am: 'ላክ', om: 'Ergi' },
  regChange: { en: 'Change', am: 'አስተካክል', om: 'Sirreessi' },
  regChangeWhat: { en: 'What do you want to change?', am: 'የቱን ማስተካከል ይፈልጋሉ?', om: 'Maal sirreessuu barbaaddu?' },
  regSentTitle: { en: 'Thank you! We have received it.', am: 'እናመሰግናለን! ደርሶናል።', om: 'Galatoomaa! Nu ga’eera.' },
  regSent: { en: 'A church leader will check it. You will get a message here when you are registered.', am: 'የቤተ ክርስቲያኑ መሪ ያየዋል። ሲመዘገቡ እዚህ መልእክት ይደርስዎታል።', om: 'Hogganaan waldaa ni ilaala. Yeroo galmooftan ergaan as isin ga’a.' },
  regWaitingTitle: { en: 'Your registration is waiting', am: 'ምዝገባዎ በመጠበቅ ላይ ነው', om: 'Galmeen keessan eegaa jira' },
  regWaiting: { en: 'We have your details. A church leader will check them, and you will get a message here.', am: 'መረጃዎ ደርሶናል። የቤተ ክርስቲያኑ መሪ ያየዋል፣ መልእክትም እዚህ ይደርስዎታል።', om: 'Odeeffannoon keessan nu ga’eera. Hogganaan waldaa ni ilaala, ergaanis as isin ga’a.' },
  regAlready: { en: 'You are already registered. Send /learn to open your classes.', am: 'አስቀድመው ተመዝግበዋል። ክፍሎችዎን ለመክፈት /learn ብለው ይላኩ።', om: 'Duraanuu galmooftaniittu. Kutaalee keessan banuuf /learn ergaa.' },
  regCancelled: { en: 'Cancelled. Nothing was saved. Send /register to begin again.', am: 'ተሰርዟል። ምንም አልተቀመጠም። እንደገና ለመጀመር /register ብለው ይላኩ።', om: 'Haqameera. Wanti kuufame hin jiru. Irra deebitanii jalqabuuf /register ergaa.' },
  regTooYoung: { en: 'Thank you! For children under {n}, please ask a parent to register you at the church office. We look forward to seeing you.', am: 'እናመሰግናለን! ከ{n} ዓመት በታች ያሉ ልጆችን ወላጅ በቤተ ክርስቲያኑ ቢሮ እንዲያስመዘግብ እባክዎ ይጠይቁ። በደስታ እንጠብቅዎታለን።', om: 'Galatoomaa! Ijoollee waggaa {n} gadiif, maatiin waajjira waldaatti akka galmeessu gaafadhaa. Gammachuun isin eegna.' },
  regBadName: { en: 'Please write your name and your father’s name, with letters only.', am: 'እባክዎ ስምዎንና የአባትዎን ስም በፊደላት ብቻ ይጻፉ።', om: 'Maaloo maqaa keessanii fi maqaa abbaa keessanii qubee qofaan barreessaa.' },
  regBadBirth: { en: 'I couldn’t read that date. Write it as in the example, and check which calendar is ticked.', am: 'ቀኑን ማንበብ አልቻልኩም። በምሳሌው መሠረት ይጻፉት፣ የተመረጠውንም የቀን አቆጣጠር ይመልከቱ።', om: 'Guyyaa sana dubbisuu hin dandeenye. Akka fakkeenyaatti barreessaa, lakkoofsa filatames ilaalaa.' },
  regBadPhone: { en: 'That doesn’t look like a phone number. Press the button, or write it like 0911 22 33 44.', am: 'ይህ ስልክ ቁጥር አይመስልም። ቁልፉን ይጫኑ፣ ወይም እንደ 0911 22 33 44 አድርገው ይጻፉ።', om: 'Kun lakkoofsa bilbilaa hin fakkaatu. Qabduu tuqaa, yookiin akka 0911 22 33 44tti barreessaa.' },
  regBadArea: { en: 'Please write it in a few words.', am: 'እባክዎ በጥቂት ቃላት ይጻፉት።', om: 'Maaloo jechoota muraasaan barreessaa.' },
  regUseButtons: { en: 'Please use the buttons.', am: 'እባክዎ ቁልፎቹን ይጠቀሙ።', om: 'Maaloo qabduuwwan fayyadamaa.' },
  regApproved: { en: 'You are registered, {name}!', am: 'ተመዝግበዋል፣ {name}!', om: 'Galmooftaniittu, {name}!' },
  regApprovedLead: { en: 'Welcome to the church family. Messages from the church will arrive here.', am: 'እንኳን ወደ ቤተ ክርስቲያን ቤተሰብ በደህና መጡ። ከቤተ ክርስቲያኑ የሚላኩ መልእክቶች እዚህ ይደርሳሉ።', om: 'Baga gara maatii waldaatti nagaan dhuftan. Ergaan waldaa irraa as dhufa.' },
  regDeclinedTitle: { en: 'About your registration', am: 'ስለ ምዝገባዎ', om: 'Waa’ee galmee keessanii' },
  regDeclined: { en: 'We couldn’t complete it this time. Please talk to the church office; they will be glad to help.', am: 'በዚህ ጊዜ ልናጠናቅቀው አልቻልንም። እባክዎ የቤተ ክርስቲያኑን ቢሮ ያነጋግሩ፣ በደስታ ይረዱዎታል።', om: 'Yeroo kana xumuruu hin dandeenye. Maaloo waajjira waldaa haasofsiisaa, gammachuun isin gargaaru.' },
  cmdRegister: { en: 'Register with the church', am: 'በቤተ ክርስቲያኑ ይመዝገቡ', om: 'Waldaatti galmaa’aa' },

  // Self-paced classes
  learnTitle: { en: 'My classes', am: 'ክፍሎቼ', om: 'Kutaalee koo' },
  learnLead: { en: 'Open your lessons and quizzes here. Your progress is saved as you go.', am: 'ትምህርቶችዎንና ፈተናዎችዎን እዚህ ይክፈቱ። እድገትዎ በራሱ ይቀመጣል።', om: 'Barnootaa fi qormaata keessan asitti banaa. Adeemsi keessan ofumaan kuufama.' },
  learnSoon: { en: 'The lessons can’t be opened here yet. Please ask the church office.', am: 'ትምህርቶቹን እዚህ ገና መክፈት አይቻልም። እባክዎ የቤተ ክርስቲያኑን ቢሮ ይጠይቁ።', om: 'Barnoota asitti banuun ammaaf hin danda’amu. Maaloo waajjira waldaa gaafadhaa.' },
  learnOpen: { en: 'Open my lessons', am: 'ትምህርቶቼን ክፈት', om: 'Barnoota koo bani' },
  studyAdded: { en: 'You’re in a new class', am: 'አዲስ ክፍል ውስጥ ገብተዋል', om: 'Kutaa haaraa keessa jirtu' },
  studyAddedLead: { en: 'Learn at your own pace, a little each week. Press the button to begin.', am: 'በየሳምንቱ ጥቂት በጥቂት፣ በራስዎ ፍጥነት ይማሩ። ለመጀመር ቁልፉን ይጫኑ።', om: 'Torban torbaniin xiqqoo xiqqoon, saffisa keessaniin baradhaa. Jalqabuuf qabduu tuqaa.' },
  studyInvite: { en: 'Join this class', am: 'ይህን ክፍል ይቀላቀሉ', om: 'Kutaa kanatti makamaa' },
  studyStarts: { en: 'Starts', am: 'የሚጀምረው', om: 'Kan jalqabu' },
  studyWeek: { en: 'Week {n} is open', am: 'ሳምንት {n} ተከፍቷል', om: 'Torbaan {n} banameera' },
  studyWeekLead: { en: 'New lessons are ready for you.', am: 'አዳዲስ ትምህርቶች ተዘጋጅተውልዎታል።', om: 'Barnoonni haaraan isiniif qophaa’eera.' },
  studyNudge: { en: 'Ready for your next lesson?', am: 'ለቀጣዩ ትምህርት ዝግጁ ነዎት?', om: 'Barnoota itti aanuuf qophiidhaa?' },
  studyNudgeLead: { en: 'You can continue from where you stopped. Even ten minutes helps.', am: 'ካቆሙበት መቀጠል ይችላሉ። አሥር ደቂቃ እንኳ ይጠቅማል።', om: 'Bakka dhaabdanii itti fufuu dandeessu. Daqiiqaan kudhan illee ni fayyada.' },
  cmdLearn: { en: 'My lessons and quizzes', am: 'ትምህርቶቼና ፈተናዎቼ', om: 'Barnootaa fi qormaata koo' },
  cmdStart: { en: 'Connect with your church link', am: 'በቤተ ክርስቲያኑ ሊንክ ይገናኙ', om: 'Liinkii waldaatiin walqabadhaa' },
  cmdLanguage: { en: 'Change the message language', am: 'የመልእክት ቋንቋ ይቀይሩ', om: 'Afaan ergaa jijjiiraa' },
  cmdHelp: { en: 'What this bot does', am: 'ይህ ቦት ምን እንደሚሠራ', om: 'Bootiin kun maal akka hojjetu' },
  cmdStop: { en: 'Stop messages', am: 'መልእክቶችን ያቁሙ', om: 'Ergaa dhaabaa' },
  footCommands: { en: '/language · change language   /stop · stop messages', am: '/language · ቋንቋ ለመቀየር   /stop · መልእክቶችን ለማቆም', om: '/language · afaan jijjiiruuf   /stop · ergaa dhaabuuf' },

  // Staff notifications
  open: { en: 'Open', am: 'ክፈት', om: 'Bani' },
  newThing: { en: 'New {label}', am: 'አዲስ {label}', om: '{Label} haaraa' },
  newConfidential: { en: 'New confidential {label}', am: 'አዲስ ሚስጥራዊ {label}', om: '{Label} icciitii haaraa' },
  from: { en: 'From {name}', am: 'ላኪ፦ {name}', om: 'Kan erge: {name}' },
  noName: { en: 'someone who did not give a name', am: 'ስማቸውን ያልገለጹ ሰው', om: 'nama maqaa hin kennine' },
  topicLine: { en: 'Topic: {subject}', am: 'ርዕስ፦ {subject}', om: 'Mata duree: {subject}' },
  openToRead: { en: 'Open it to read the details.', am: 'ዝርዝሩን ለማንበብ ይክፈቱት።', om: 'Bal’ina isaa dubbisuuf bani.' },
  madeTeacher: { en: '{actor} made you the teacher of a class', am: '{actor} የክፍል መምህር አድርገው መድበውዎታል', om: '{actor} barsiisaa kutaa godhee si ramadeera' },
  sessionsScheduled: { en: '{n} sessions scheduled', am: '{n} ክፍለ ጊዜዎች ተይዘዋል', om: 'Yeroon barnootaa {n} qophaa’eera' },
  timesChangedBy: { en: 'Class times changed by {actor}', am: 'የክፍል ሰዓቶች በ{actor} ተቀይረዋል', om: 'Sa’aatiin kutaa {actor}n jijjiirameera' },
  changedBy: { en: 'Changed by {actor}', am: 'የቀየሩት፦ {actor}', om: 'Kan jijjiire: {actor}' },
  submitted: { en: '{actor} submitted a {label} for approval', am: '{actor} {label} ለማጽደቅ አቅርበዋል', om: '{actor} {label} mirkaneessuuf dhiyeesseera' },
  approved: { en: '{actor} approved your {label}', am: '{actor} የእርስዎን {label} አጽድቀዋል', om: '{actor} {label} kee mirkaneesseera' },
  returned: { en: '{actor} sent your {label} back for changes', am: '{actor} የእርስዎን {label} ለማስተካከያ መልሰዋል', om: '{actor} {label} kee akka sirreeffamuuf deebiseera' },
  assigned: { en: '{actor} assigned you a {label}', am: '{actor} {label} መድበውልዎታል', om: '{actor} {label} siif ramadeera' },
  statusChanged: { en: '{actor} marked a {label} as {status}', am: '{actor} {label}ን «{status}» ብለው ምልክት አድርገዋል', om: '{actor} {label} akka «{status}»tti mallatteesseera' },
  testTitle: { en: 'Test message', am: 'የሙከራ መልእክት', om: 'Ergaa yaalii' },
  testBody: {
    en: '{actor} sent this to check that church messages reach you. You don’t need to do anything.',
    am: '{actor} ይህን የላኩት የቤተ ክርስቲያኑ መልእክቶች እንደሚደርሱዎት ለማረጋገጥ ነው። ምንም ማድረግ አያስፈልግዎትም።',
    om: '{actor} ergaan waldaa akka isin ga’u mirkaneessuuf kana erge. Waan tokko illee gochuun isin hin barbaachisu.',
  },
  footStaff: { en: 'Church management', am: 'የቤተ ክርስቲያን አስተዳደር', om: 'Bulchiinsa waldaa' },
} satisfies Record<string, Text>;

export type TextKey = keyof typeof T;

/** One string in a language, with {placeholders} filled in (values are inserted as given). */
export function tr(key: TextKey, lang: Lang, vars: Record<string, string | number> = {}): string {
  return T[key][lang].replace(/\{(\w+)\}/g, (m, k: string) => {
    const v = vars[k] ?? vars[k[0].toLowerCase() + k.slice(1)];
    if (v === undefined) return m;
    const s = String(v);
    // {Label} capitalises the value (Oromo puts the noun first).
    return k[0] === k[0].toUpperCase() ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  });
}

/** Labels staff messages use, keyed by the English text callers store. */
const LABELS: Record<string, Text> = {
  'membership application': { en: 'membership application', am: 'የአባልነት ማመልከቻ', om: 'iyyannoo miseensummaa' },
  'baptism registration': { en: 'baptism registration', am: 'የጥምቀት ምዝገባ', om: 'galmee cuuphaa' },
  'transfer application': { en: 'transfer application', am: 'የዝውውር ማመልከቻ', om: 'iyyannoo jijjiirraa' },
  registration: { en: 'registration', am: 'ምዝገባ', om: 'galmee' },
  application: { en: 'application', am: 'ማመልከቻ', om: 'iyyannoo' },
  'prayer request': { en: 'prayer request', am: 'የጸሎት ጥያቄ', om: 'gaaffii kadhannaa' },
  'contact message': { en: 'contact message', am: 'የመገናኛ መልእክት', om: 'ergaa quunnamtii' },
  'volunteer offer': { en: 'volunteer offer', am: 'የበጎ ፈቃድ አገልግሎት ጥያቄ', om: 'fedhii tajaajila tola ooltummaa' },
  sermon: { en: 'sermon', am: 'ስብከት', om: 'lallaba' },
  event: { en: 'event', am: 'ዝግጅት', om: 'taatee' },
  'news post': { en: 'news post', am: 'ዜና', om: 'oduu' },
  'ministry page': { en: 'ministry page', am: 'የአገልግሎት ገጽ', om: 'fuula tajaajilaa' },
  'giving campaign': { en: 'giving campaign', am: 'የስጦታ ዘመቻ', om: 'duula kennaa' },
  // Request statuses
  new: { en: 'new', am: 'አዲስ', om: 'haaraa' },
  'in progress': { en: 'in progress', am: 'በሂደት ላይ', om: 'adeemsa irra' },
  'followed up': { en: 'followed up', am: 'ክትትል ተደርጓል', om: 'hordofame' },
  closed: { en: 'closed', am: 'ተዘግቷል', om: 'cufame' },
};

/** A known English label in another language; unknown labels are returned as written. */
export const label = (english: string, lang: Lang) => LABELS[english.toLowerCase()]?.[lang] ?? english;

/* ---------------------------------------------------------------------------------- the layout */

export interface Fact {
  icon: string;
  /** Already-safe HTML. */
  html: string;
  /** Optional label before the value, e.g. "Was". */
  label?: string;
}

export interface Card {
  icon: string;
  title: string;
  church?: string;
  /** Already-safe HTML paragraph under the header. */
  lead?: string;
  facts?: Fact[];
  /** Plain text, quoted. Escaped here. */
  note?: string | null;
  noteLabel?: string;
  /** Plain text, in italics at the end. */
  footer?: string;
  /** For punctuation: Amharic labels end in ፦ rather than a colon. */
  lang?: Lang;
}

/** The one message layout. Title, church and footer are plain text and escaped here. */
export function card(c: Card): string {
  const colon = c.lang === 'am' ? '፦' : ':';
  const out = [`${c.icon} <b>${escapeHtml(c.title)}</b>`];
  if (c.church) out.push(`<i>${escapeHtml(c.church)}</i>`);
  const body: string[] = [];
  if (c.lead) body.push(c.lead);
  if (c.facts?.length) body.push(c.facts.map((f) => `${f.icon} ${f.label ? `${escapeHtml(f.label)}${colon} ` : ''}${f.html}`).join('\n'));
  if (c.note?.trim()) body.push(`<blockquote>📝 ${c.noteLabel ? `<b>${escapeHtml(c.noteLabel)}${colon}</b> ` : ''}${escapeHtml(c.note.trim())}</blockquote>`);
  if (body.length) out.push('', body.join('\n\n'));
  if (c.footer) out.push('', `<i>${escapeHtml(c.footer)}</i>`);
  return out.join('\n');
}

/** What every message knows about its recipient. */
export interface Ctx {
  lang: Lang;
  /** Church name for the header line (may be empty). */
  church: string;
  /** The course uses Ethiopian dates and times (the international date follows in brackets). */
  ethiopian?: boolean;
  /** "Now", for relative words like today/tomorrow; tests pass a fixed time. */
  now?: Date;
}

/* ------------------------------------------------------------------------- messages to students */

export interface SessionInfo {
  className: string;
  startsAt: Date;
  endsAt?: Date | null;
  place?: string | null;
  topic?: string | null;
}

const classFact = (name: string): Fact => ({ icon: '📚', html: `<b>${escapeHtml(name)}</b>` });
const dateFact = (d: Date, ctx: Ctx, label?: string, html = (s: string) => s): Fact => ({ icon: '🗓', html: html(formatDate(d, ctx.lang, ctx.now, ctx.ethiopian)), label });
const timeFact = (s: Date, e: Date | null | undefined, ctx: Ctx, label?: string, html = (x: string) => x): Fact => ({ icon: '🕒', html: html(formatTime(s, e, ctx.ethiopian ? ctx.lang : null)), label });
const placeFact = (p: string | null | undefined, label?: string, html = (x: string) => x): Fact | null => (p ? { icon: '📍', html: html(escapeHtml(p)), label } : null);
const topicFact = (t: string | null | undefined, ctx: Ctx): Fact | null => (t ? { icon: '📖', html: escapeHtml(t), label: tr('topic', ctx.lang) } : null);
const facts = (...f: (Fact | null)[]) => f.filter((x): x is Fact => !!x);
/** The closing line, after a line saying which calendar and clock the message uses when that is the Ethiopian one. */
const foot = (key: TextKey | null, ctx: Ctx) => [ctx.ethiopian ? tr('ethiopianNote', ctx.lang) : '', key ? tr(key, ctx.lang) : ''].filter(Boolean).join('\n') || undefined;
const strike = (s: string) => `<s>${s}</s>`;
const bold = (s: string) => `<b>${s}</b>`;

export function sessionCancelled(ctx: Ctx, s: SessionInfo, reason?: string | null): string {
  return card({
    icon: '❌', title: tr('cancelled', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(classFact(s.className), dateFact(s.startsAt, ctx, undefined, strike), timeFact(s.startsAt, s.endsAt, ctx, undefined, strike), placeFact(s.place)),
    note: reason, noteLabel: tr('reason', ctx.lang),
    footer: foot('footSorry', ctx),
  });
}

export function sessionMoved(ctx: Ctx, m: { className: string; from: Date; fromEnd?: Date | null; to: Date; toEnd?: Date | null; place?: string | null; note?: string | null }): string {
  const was = `${formatWhen(m.from, m.fromEnd, ctx.lang, ctx.now, ctx.ethiopian)}`;
  return card({
    icon: '🔁', title: tr('moved', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(
      classFact(m.className),
      { icon: '↩️', label: tr('was', ctx.lang), html: strike(was) },
      dateFact(m.to, ctx, tr('now', ctx.lang), bold),
      timeFact(m.to, m.toEnd, ctx, undefined, bold),
      placeFact(m.place),
    ),
    note: m.note,
    footer: foot('footNote', ctx),
  });
}

export function roomChanged(ctx: Ctx, r: SessionInfo & { was?: string | null; note?: string | null }): string {
  return card({
    icon: '📍', title: tr('room', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(
      classFact(r.className),
      dateFact(r.startsAt, ctx),
      timeFact(r.startsAt, r.endsAt, ctx),
      r.was ? { icon: '↩️', label: tr('was', ctx.lang), html: strike(escapeHtml(r.was)) } : null,
      { icon: '📍', label: tr('now', ctx.lang), html: bold(escapeHtml(r.place || tr('tbc', ctx.lang))) },
    ),
    note: r.note,
    footer: foot('footNote', ctx),
  });
}

export function sessionRestored(ctx: Ctx, s: SessionInfo): string {
  return card({
    icon: '✅', title: tr('restored', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(classFact(s.className), dateFact(s.startsAt, ctx, undefined, bold), timeFact(s.startsAt, s.endsAt, ctx, undefined, bold), placeFact(s.place), topicFact(s.topic, ctx)),
    footer: foot('footSee', ctx),
  });
}

export function extraSession(ctx: Ctx, s: SessionInfo): string {
  return card({
    icon: '➕', title: tr('extra', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(classFact(s.className), dateFact(s.startsAt, ctx, undefined, bold), timeFact(s.startsAt, s.endsAt, ctx, undefined, bold), placeFact(s.place), topicFact(s.topic, ctx)),
    footer: foot('footSee', ctx),
  });
}

export function newClassTimes(ctx: Ctx, c: { className: string; slots: Slot[]; next?: { startsAt: Date; endsAt?: Date | null } | null; endsOn?: Date | null; place?: string | null }): string {
  const lines = scheduleLines(c.slots, ctx.lang, ctx.ethiopian);
  return card({
    icon: '🗓', title: tr('times', ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(
      classFact(c.className),
      lines.length ? { icon: '🔁', label: tr('weekly', ctx.lang), html: lines.length === 1 ? bold(lines[0]) : `\n${lines.map((l) => `   • <b>${l}</b>`).join('\n')}` } : null,
      c.next ? { icon: '⏭', label: tr('next', ctx.lang), html: formatWhen(c.next.startsAt, c.next.endsAt, ctx.lang, ctx.now, ctx.ethiopian) } : null,
      c.endsOn ? { icon: '🏁', label: tr('until', ctx.lang), html: formatDayMonth(c.endsOn, ctx.lang, ctx.now, ctx.ethiopian) } : null,
      placeFact(c.place),
    ),
    footer: foot('footNote', ctx),
  });
}

export function sessionReminder(ctx: Ctx, s: SessionInfo): string {
  const now = ctx.now ?? new Date();
  const day = (d: Date) => { const p = localParts(d); return `${p.year}-${p.month}-${p.day}`; };
  const when = day(s.startsAt) === day(now) ? tr('today', ctx.lang) : day(s.startsAt) === day(new Date(+now + 86400_000)) ? tr('tomorrow', ctx.lang) : null;
  return card({
    icon: '⏰', title: tr('reminder', ctx.lang), church: ctx.church, lang: ctx.lang,
    lead: when ? bold(`${escapeHtml(when)}, ${formatTime(s.startsAt, null, ctx.ethiopian ? ctx.lang : null)}`) : undefined,
    facts: facts(classFact(s.className), dateFact(s.startsAt, ctx), timeFact(s.startsAt, s.endsAt, ctx), placeFact(s.place), topicFact(s.topic, ctx)),
    footer: foot('footSee', ctx),
  });
}

/* --------------------------------------------------------------------------- self-paced classes */

/** The answer to a shared class link. */
export const studyInvite = (ctx: Ctx, c: { className: string; startsOn?: Date | null }) => studyAdded(ctx, c, 'studyInvite');

export function studyAdded(ctx: Ctx, c: { className: string; startsOn?: Date | null }, title: 'studyAdded' | 'studyInvite' = 'studyAdded'): string {
  const later = c.startsOn && c.startsOn > (ctx.now ?? new Date()) ? c.startsOn : null;
  return card({
    icon: '🌱', title: tr(title, ctx.lang), church: ctx.church, lang: ctx.lang,
    facts: facts(classFact(c.className), later ? dateFact(later, ctx, tr('studyStarts', ctx.lang)) : null),
    footer: tr('studyAddedLead', ctx.lang),
  });
}

export function studyWeek(ctx: Ctx, w: { className: string; n: number; title: string }): string {
  return card({
    icon: '📖', title: tr('studyWeek', ctx.lang, { n: w.n }), church: ctx.church, lang: ctx.lang,
    facts: facts(classFact(w.className), topicFact(w.title, ctx)),
    footer: tr('studyWeekLead', ctx.lang),
  });
}

export function studyNudge(ctx: Ctx, c: { className: string }): string {
  return card({ icon: '👋', title: tr('studyNudge', ctx.lang), church: ctx.church, lang: ctx.lang, facts: facts(classFact(c.className)), footer: tr('studyNudgeLead', ctx.lang) });
}

export const learnMenu = (ctx: Ctx, ready: boolean) =>
  card({ icon: '📚', title: tr('learnTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr(ready ? 'learnLead' : 'learnSoon', ctx.lang)) });

/* ------------------------------------------------------------------------------ bot conversation */

export const registrationApproved = (ctx: Ctx, name: string) => card({ icon: '🎉', title: tr('regApproved', ctx.lang, { name: name.split(/\s+/)[0] }), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('regApprovedLead', ctx.lang)), footer: tr('footCommands', ctx.lang) });
export const registrationDeclined = (ctx: Ctx) => card({ icon: '💬', title: tr('regDeclinedTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('regDeclined', ctx.lang)) });

export const phoneThanks = (ctx: Ctx) => `✅ ${escapeHtml(tr('phoneThanks', ctx.lang))}`;
export const phoneOwnOnly = (ctx: Ctx) => escapeHtml(tr('phoneOwnOnly', ctx.lang));
export const phoneUnknown = (ctx: Ctx) => card({ icon: '🔎', title: tr('phoneUnknownTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('phoneUnknown', ctx.lang)) });


export function welcome(ctx: Ctx, name: string, kind: 'user' | 'person', canChooseLanguage: boolean): string {
  return card({
    icon: '👋', title: tr('welcome', ctx.lang, { name }), church: ctx.church, lang: ctx.lang,
    lead: escapeHtml(tr(kind === 'user' ? 'welcomeUser' : 'welcomePerson', ctx.lang)) + (canChooseLanguage ? `\n\n${escapeHtml(tr('chooseLanguage', ctx.lang))}` : ''),
    footer: tr('footCommands', ctx.lang),
  });
}

export function languagePrompt(ctx: Ctx, offered: Lang[]): string {
  const many = offered.length > 1;
  return card({
    icon: '🌐', title: tr('languageTitle', ctx.lang), church: ctx.church, lang: ctx.lang,
    lead: escapeHtml(many ? `${tr('languageCurrent', ctx.lang, { language: LANGUAGE_NAMES[ctx.lang] })}\n${tr('chooseLanguage', ctx.lang)}` : tr('languageOnlyOne', ctx.lang, { language: LANGUAGE_NAMES[ctx.lang] })),
  });
}

export const languageSaved = (ctx: Ctx) => card({ icon: '✅', title: tr('languageTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('languageSaved', ctx.lang)), footer: tr('footCommands', ctx.lang) });

export const linkExpired = (ctx: Ctx) => card({ icon: '⚠️', title: tr('expiredTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('expired', ctx.lang)) });

export const stopped = (ctx: Ctx) => card({ icon: '🔕', title: tr('stoppedTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('stopped', ctx.lang)) });

export const notConnected = (ctx: Ctx) => card({ icon: 'ℹ️', title: tr('helpTitle', ctx.lang), church: ctx.church, lang: ctx.lang, lead: escapeHtml(tr('notConnected', ctx.lang)) });

/** /help and the reply to anything the bot does not understand. */
export function help(ctx: Ctx, connectedAs: string | null): string {
  const commands = [
    connectedAs ? `/learn · ${escapeHtml(tr('cmdLearn', ctx.lang))}` : `/register · ${escapeHtml(tr('cmdRegister', ctx.lang))}`,
    `/language · ${escapeHtml(tr('cmdLanguage', ctx.lang))}`,
    `/help · ${escapeHtml(tr('cmdHelp', ctx.lang))}`,
    `/stop · ${escapeHtml(tr('cmdStop', ctx.lang))}`,
  ].join('\n');
  return card({
    icon: connectedAs ? 'ℹ️' : '👋',
    title: tr(connectedAs ? 'helpTitle' : 'helloTitle', ctx.lang),
    church: ctx.church, lang: ctx.lang,
    lead: `${escapeHtml(connectedAs ? tr('helpConnected', ctx.lang, { name: connectedAs }) : tr('helpShare', ctx.lang))}\n\n${commands}`,
  });
}

/** Bot command menu, per language (setMyCommands). */
export const commandList = (lang: Lang) => [
  { command: 'start', description: tr('cmdStart', lang) },
  { command: 'learn', description: tr('cmdLearn', lang) },
  { command: 'register', description: tr('cmdRegister', lang) },
  { command: 'language', description: tr('cmdLanguage', lang) },
  { command: 'help', description: tr('cmdHelp', lang) },
  { command: 'stop', description: tr('cmdStop', lang) },
];

/* --------------------------------------------------------------------------- staff notifications */

/** A staff notification's Telegram content in one language. Title and body are plain text. */
export interface StaffNote {
  icon?: string;
  title: string;
  body?: string | null;
  facts?: Fact[];
  note?: string | null;
  footer?: string;
}

export function staffNotification(ctx: Ctx, n: StaffNote): string {
  return card({
    icon: n.icon ?? '🔔',
    title: n.title,
    church: ctx.church, lang: ctx.lang,
    lead: n.body ? escapeHtml(n.body) : undefined,
    facts: n.facts,
    note: n.note,
    footer: n.footer,
  });
}

/** Sent from the People page to check that a person's Telegram works. */
export const testMessage = (ctx: Ctx, actor: string) =>
  staffNotification(ctx, { icon: '🧪', title: tr('testTitle', ctx.lang), body: tr('testBody', ctx.lang, { actor }) });

/** Staff side of a class change: what happened, to which class, when. */
export type ClassChange =
  | { kind: 'teacher'; sessions?: number }
  | { kind: 'times'; slots: Slot[] }
  | { kind: 'cancelled' | 'moved' | 'room' | 'restored'; startsAt: Date; endsAt?: Date | null; place?: string | null };

export function classChangeNote(lang: Lang, actor: string, className: string, change: ClassChange, now?: Date, ethiopian = false): StaffNote {
  const cls = classFact(className);
  const ctx: Ctx = { lang, church: '', now, ethiopian };
  if (change.kind === 'teacher') {
    return {
      icon: '👩‍🏫', title: tr('madeTeacher', lang, { actor }),
      facts: facts(cls, change.sessions !== undefined ? { icon: '🗓', html: escapeHtml(tr('sessionsScheduled', lang, { n: change.sessions })) } : null),
    };
  }
  if (change.kind === 'times') {
    const lines = scheduleLines(change.slots, lang, ethiopian);
    return {
      icon: '🗓', title: tr('timesChangedBy', lang, { actor }),
      facts: facts(cls, lines.length ? { icon: '🔁', label: tr('weekly', lang), html: lines.join(', ') } : null),
      footer: foot(null, ctx),
    };
  }
  const icons = { cancelled: '❌', moved: '🔁', room: '📍', restored: '✅' } as const;
  return {
    icon: icons[change.kind],
    title: tr(change.kind, lang),
    facts: facts(cls, dateFact(change.startsAt, ctx), timeFact(change.startsAt, change.endsAt, ctx), placeFact(change.place), { icon: '👤', html: escapeHtml(tr('changedBy', lang, { actor })) }),
    footer: foot(null, ctx),
  };
}
