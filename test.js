// בדיקות למנוע השמירות. הרצה: node test.js
const S = require('./scheduler.js');
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) fail++; };

// --- הגדרות כמו בפלוגה: ש.ג ועמדה צהובה (1 ביום, 2 בלילה), חמ״ל (1) ---
const posts = [
  { id: 'p1', name: 'ש.ג', guards: 1, nightGuards: 2 },
  { id: 'p2', name: 'עמדה צהובה', guards: 1, nightGuards: 2 },
  { id: 'p3', name: 'חמ״ל', guards: 1 }
];
const settings = {};
const soldiers = Array.from({ length: 88 }, (_, i) => 's' + i);

console.log('משבצות');
const slots = S.buildSlots(posts, settings, 480);
const at = (min, post) => slots.find(s => s.s === min && s.post === post);
ok(slots.length === 37, '12 משמרות × 3 עמדות + תורן מטבח = 37 משבצות (יצא ' + slots.length + ')');
ok(slots[0].post === S.KITCHEN && slots[0].s === 480 && slots[0].e === 1200 && slots[0].need === 1, 'תורן מטבח אחד 08:00–20:00');
ok(at(600, 'p1').need === 1, 'ש.ג ב-10:00 — שומר אחד');
ok(at(1440, 'p1').need === 2, 'ש.ג ב-00:00 — 2 שומרים');
ok(at(22 * 60, 'p2').need === 2, 'צהובה ב-22:00 — 2 שומרים');
ok(at(1440, 'p3').need === 1, 'חמ״ל בלילה — שומר אחד');

console.log('הדמיה של 14 ימים, נוכחות משתנה');
let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const boards = []; let date = '2026-11-29'; let worst = 0, sameNight = 0, overlaps = 0, empties = 0;
const kCount = {}; let kNightBefore = 0, kGuardSameDay = 0, twoNights = 0;
const nightIds = sl => new Set(sl.filter(s => s.post !== S.KITCHEN && S.overlapDaily(s.s, s.e, 22 * 60, 6 * 60) > 0).flatMap(s => s.names));
for (let d = 0; d < 14; d++) {
  const present = soldiers.filter(() => rnd() > 0.25);
  const constraints = { [present[0]]: { dayOnly: true }, [present[1]]: { from: '14:00' } };
  const res = S.schedule({ date, present, constraints, posts, settings, history: boards, seed: d + 1, tries: 150 });
  for (const w of res.warnings) { if (w.text === 'משבצת ריקה') empties++; if (w.text.includes('באותו זמן')) overlaps++; }
  worst += res.warnings.filter(w => w.level === 'warn').length;
  // מי ששמר אתמול בלילה באותה שעה בדיוק
  const y = boards[boards.length - 1];
  if (y) for (const sl of res.slots) if (sl.s >= 22 * 60) for (const id of sl.names) if (y.slots.some(q => q.s === sl.s && q.names.includes(id))) sameNight++;
  // אילוצים נשמרו
  ok(!res.slots.some(s => s.names.includes(present[0]) && S.overlapDaily(s.s, s.e, 22 * 60, 6 * 60) > 0), date + ': "רק יום" לא שומר בלילה');
  // שני לילות ברצף
  if (y) { const yn = nightIds(y.slots); for (const id of nightIds(res.slots)) if (yn.has(id)) twoNights++; }
  // תורן מטבח
  const ks = res.slots.find(s => s.post === S.KITCHEN);
  for (const id of ks.names) {
    kCount[id] = (kCount[id] || 0) + 1;
    if (res.slots.some(s => s !== ks && s.names.includes(id) && s.s < ks.e && ks.s < s.e)) kGuardSameDay++;
    if (y && y.slots.some(s => s.post !== S.KITCHEN && s.names.includes(id) && s.e > 24 * 60)) kNightBefore++;
  }
  boards.push({ date, status: 'published', present, slots: res.slots });
  date = S.addDays(date, 1);
}
ok(empties === 0, 'אין משבצות ריקות');
ok(twoNights === 0, 'אף אחד לא שומר שני לילות ברצף (' + twoNights + ')');
ok(Object.values(kCount).every(n => n === 1), 'תורנות מטבח בתור: אף אחד לא קיבל פעמיים (' + Object.keys(kCount).length + ' תורנים שונים ב-14 ימים)');
ok(kGuardSameDay === 0, 'תורן מטבח לא שומר בשעות התורנות');
ok(kNightBefore === 0, 'תורן מטבח לא שמר אחרי 00:00 בלילה שלפני');
ok(overlaps === 0, 'אף אחד לא בשתי עמדות באותו זמן');
ok(worst === 0, 'כולם קיבלו מנוחה של 4 שעות לפחות (אזהרות: ' + worst + ')');
ok(sameNight <= 2, 'כמעט אף אחד לא שומר באותה שעת לילה יומיים ברצף (' + sameNight + ')');
const H = S.summarizeHistory(boards, date, settings);
const rates = Object.values(H).filter(h => h.days >= 5).map(h => h.hours / h.days);
const hard = Object.values(H).filter(h => h.days >= 5).map(h => h.hard / h.days);
const spread = a => Math.max(...a) - Math.min(...a);
console.log('    שעות ליום: ' + Math.min(...rates).toFixed(2) + '–' + Math.max(...rates).toFixed(2) + ' | שעות קשות ליום: ' + Math.min(...hard).toFixed(2) + '–' + Math.max(...hard).toFixed(2));
ok(spread(rates) < 0.6, 'פער שעות ליום בין הלוחמים קטן מ-0.6 שעה');

console.log('שיבוץ מראש');
{
  const present = soldiers.slice(0, 30);
  const pins = [{ post: 'p1', s: 1440 + 120, id: 's5' }, { post: S.KITCHEN, s: 480, id: 's7' }, { post: 'p2', s: 600, id: 's9' }];
  const hist = boards.slice(-3);
  for (let seed = 1; seed <= 3; seed++) {
    const r = S.schedule({ date, present, posts, settings, history: hist, pins, seed, tries: 80 });
    const at = (post, st) => r.slots.find(x => x.post === post && x.s === st);
    ok(at('p1', 1560).names.includes('s5') && at(S.KITCHEN, 480).names[0] === 's7' && at('p2', 600).names.includes('s9'), 'סידור ' + seed + ': השיבוצים הנעולים נשארו במקום');
    ok(!r.slots.some(x => x !== at('p2', 600) && x.names.includes('s9') && x.s < 600 + 240 + 120 && x.e > 600 - 240), 'סידור ' + seed + ': השאר מסתדר סביב השיבוץ (מנוחה נשמרת)');
  }
}

console.log('חמ״ל 8 שעות + 16 מנוחה, כ-30 לוחמים');
{
  const posts2 = [posts[0], posts[1], { id: 'p3', name: 'חמ״ל', guards: 1, shiftLen: 480, restAfter: 960 }];
  const sl2 = S.buildSlots(posts2, settings, 480).filter(x => x.post === 'p3');
  ok(sl2.length === 3 && sl2.map(x => S.fmt(x.s)).join() === '08:00,16:00,00:00', 'חמ״ל: 3 משמרות של 8 שעות (08, 16, 00)');
  const pool = Array.from({ length: 32 }, (_, i) => 'm' + i);
  let sd = 9; const rr = () => (sd = (sd * 1103515245 + 12345) % 2147483648) / 2147483648;
  const bs = []; let dt = '2026-11-29', restBad = 0, empt = 0, shortRest = 0;
  for (let d = 0; d < 10; d++) {
    const present = pool.filter(() => rr() > 0.1);
    const r = S.schedule({ date: dt, present, posts: posts2, settings, history: bs, seed: d + 1, tries: 120 });
    empt += r.warnings.filter(w => w.text === 'משבצת ריקה').length;
    shortRest += r.warnings.filter(w => w.text.startsWith('מנוחה') || w.text.startsWith('צריך מנוחה')).length;
    // אחרי חמ״ל: אין שמירה ב-16 השעות שאחרי (כולל מעבר ליום הבא)
    const all = bs.slice(-1).flatMap(b => b.slots.map(x => Object.assign({}, x, { s: x.s - 1440, e: x.e - 1440 }))).concat(r.slots);
    for (const h of all.filter(x => x.post === 'p3')) for (const id of h.names)
      if (r.slots.some(x => x !== h && x.names.includes(id) && x.s >= h.e && x.s < h.e + 960)) restBad++;
    bs.push({ date: dt, status: 'published', present, slots: r.slots }); dt = S.addDays(dt, 1);
  }
  ok(empt === 0, 'אין משבצות ריקות (כ-29 לוחמים בכל יום)');
  ok(restBad === 0, 'מי שעשה חמ״ל לא שומר ב-16 השעות שאחרי');
  ok(shortRest === 0, 'אין אזהרות מנוחה');
}

console.log('הגעה ועזיבה (מרווח שעתיים)');
{
  const present = soldiers.slice(0, 30);
  const constraints = { s1: { to: '16:00' }, s2: { from: '14:00' } };
  for (let seed = 1; seed <= 3; seed++) {
    const r = S.schedule({ date, present, constraints, posts, settings, history: [], seed, tries: 60 });
    const m1 = r.slots.filter(x => x.names.includes('s1')), m2 = r.slots.filter(x => x.names.includes('s2'));
    ok(m1.every(x => x.e <= 14 * 60), 'סידור ' + seed + ': עוזב ב-16:00 → יורד עד 14:00 לכל היותר');
    ok(m2.every(x => x.s >= 16 * 60), 'סידור ' + seed + ': מגיע ב-14:00 → עולה רק מ-16:00');
  }
}

console.log('צוות "רק כשחסר" (מפל״ג)');
{
  const posts2 = [posts[0], posts[1], { id: 'p3', name: 'חמ״ל', guards: 1, shiftLen: 480, restAfter: 960 }];
  const main = Array.from({ length: 26 }, (_, i) => 'q' + i), res = Array.from({ length: 8 }, (_, i) => 'r' + i);
  const r1 = S.schedule({ date, present: main.concat(res), reserve: res, posts: posts2, settings, history: [], seed: 4, tries: 100 });
  const used1 = r1.slots.filter(x => x.names.some(id => res.includes(id))).length;
  ok(used1 === 0, 'כשיש מספיק לוחמים — מפל״ג לא שומרים (' + used1 + ')');
  const few = main.slice(0, 12);
  const r2 = S.schedule({ date, present: few.concat(res), reserve: res, posts: posts2, settings, history: [], seed: 4, tries: 100 });
  const used2 = r2.slots.filter(x => x.names.some(id => res.includes(id))).length;
  ok(used2 > 0 && r2.warnings.filter(w => w.text === 'משבצת ריקה').length === 0, 'כשחסרים אנשים — מפל״ג משלימים (' + used2 + ' משבצות)');
}

console.log('זיהוי שמות מרשימה מודבקת');
const people = [
  { id: 'a', name: 'גבעוני' }, { id: 'b', name: 'גבעוני משה' }, { id: 'c', name: 'לוי דן' },
  { id: 'd', name: "ג'קו" }, { id: 'e', name: 'אבו יוסף (יוסי)' }, { id: 'f', name: 'רון כהן' }, { id: 'g', name: 'גל כהן' }
];
const m = t => S.matchNames(t, people);
ok(m('דן לוי').ids.join() === 'c', 'סדר הפוך של שם פרטי ומשפחה');
ok(m('ג׳קו').ids.join() === 'd', 'גרש עברי במקום גרש רגיל');
ok(m('גבעוני משה').ids.join() === 'b', '"גבעוני משה" לא מסמן גם את "גבעוני"');
ok(m('צוות גבעוני\nרון כהן').ids.join() === 'f', 'כותרת "צוות גבעוני" לא מסמנת את גבעוני');
ok(m('1. גבעוני').ids.join() === 'a', 'מספור ונקודות לא מפריעים');
ok(m('אבו יוסי').ids.join() === 'e', 'כינוי בסוגריים');
ok(m('[26/11/2026, 18:02:36] ישראל ישראלי: גל כהן').ids.join() === 'g', 'שורת וואטסאפ עם תאריך ושולח');
ok(m('כהן').ids.length === 0, 'שם משפחה לבד לא מסמן אף אחד');
ok(m('יוסי לוי').unknown.length === 1, 'שם לא מוכר מופיע ב"לא זוהו"');

console.log('צוות מוצב וצוות כרמל');
{
  // צוות מוצב (12) שומר ותורן מטבח; חמ״ל פלוגתי: כולם חוץ מכרמל (מוצב + 6 של מפל״ג/חפ״ק)
  const ps = [
    { id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 2 },
    { id: 'g2', name: 'צהובה', guards: 1, nightGuards: 2 },
    { id: 'hq', name: 'חמ״ל', guards: 1, shiftLen: 480, restAfter: 960 }
  ];
  const outpost = Array.from({ length: 12 }, (_, i) => 'm' + i);
  const hq = Array.from({ length: 6 }, (_, i) => 'h' + i);
  const pool = outpost.concat(hq); // כרמל לא נכנס בכלל
  const allow = { g1: outpost, g2: outpost, [S.KITCHEN]: outpost };
  const r = S.schedule({ date: '2026-12-03', present: pool, posts: ps, settings: {}, history: [], seed: 5, tries: 150, allow });
  const on = p => r.slots.filter(s => s.post === p).flatMap(s => s.names);
  ok(on('g1').concat(on('g2')).every(id => outpost.includes(id)), 'שמירות רק מצוות המוצב');
  ok(on(S.KITCHEN).every(id => outpost.includes(id)), 'תורן מטבח מצוות המוצב');
  ok(on('hq').length === 3 && on('hq').every(id => pool.includes(id)), 'חמ״ל מכל מי שלא בכרמל');
  ok(!r.warnings.some(w => w.level === 'bad'), 'אין משבצות ריקות או חפיפות');
  const w = S.check({ date: '2026-12-03', slots: [{ s: 600, e: 720, post: 'g1', need: 1, names: ['h0'] }], present: pool, allow });
  ok(w.some(x => x.text.startsWith('לא מתאים לעמדה')), 'אזהרה כששמים בשמירה מישהו שלא מהמוצב');
}

console.log('לופ חמליסטים');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1 }, { id: 'hq', name: 'חמ״ל', guards: 1, shiftLen: 240, restAfter: 960 }];
  const crew = ['c1', 'c2', 'c3', 'c4'], others = Array.from({ length: 12 }, (_, i) => 'o' + i);
  const allow = { g1: others, [S.KITCHEN]: others };
  const r1 = S.schedule({ date: '2026-12-03', present: crew.concat(others), posts: ps, settings: {}, history: [], seed: 2, tries: 50, allow, loops: { hq: crew } });
  const hq1 = r1.slots.filter(s => s.post === 'hq').sort((a, b) => a.s - b.s).map(s => s.names[0]);
  ok(hq1.join() === 'c1,c2,c3,c4,c1,c2', 'חמ״ל בלופ קבוע: ' + hq1.join());
  ok(r1.slots.filter(s => s.post !== 'hq').every(s => s.names.every(id => !crew.includes(id))), 'החמליסטים לא בשמירות ולא במטבח');
  const r2 = S.schedule({ date: '2026-12-04', present: crew.concat(others), posts: ps, settings: {}, history: [Object.assign({ date: '2026-12-03', status: 'published' }, r1)], seed: 3, tries: 50, allow, loops: { hq: crew } });
  const hq2 = r2.slots.filter(s => s.post === 'hq').sort((a, b) => a.s - b.s).map(s => s.names[0]);
  ok(hq2[0] === 'c3', 'למחרת ממשיך מאיפה שעצר (' + hq2.join() + ')');
  ok(!r2.warnings.some(w => w.level === 'bad'), 'בלי משבצות ריקות');
}

console.log('רק לילה');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 1 }];
  const ids = Array.from({ length: 10 }, (_, i) => 'n' + i);
  const r = S.schedule({ date: '2026-12-03', present: ids, constraints: { n0: { nightOnly: true } }, posts: ps, settings: {}, history: [], seed: 4, tries: 80 });
  const mine = r.slots.filter(s => s.names.includes('n0'));
  ok(mine.length > 0 && mine.every(s => s.post !== S.KITCHEN && S.overlapDaily(s.s, s.e, 22 * 60, 6 * 60) === s.e - s.s), '"רק לילה" שומר רק בלילה (' + mine.map(s => S.fmt(s.s)).join(', ') + ')');
  const w = S.check({ date: '2026-12-03', slots: [{ s: 600, e: 720, post: 'g1', need: 1, names: ['n0'] }], present: ids, constraints: { n0: { nightOnly: true } } });
  ok(w.some(x => x.text === 'מסומן "רק לילה"'), 'אזהרה כששמים אותו ביום');
}

console.log('עמדה עם משמרת משלה ושעות פעילות');
{
  const sl = S.buildSlots([{ id: 'pt', name: 'פטרול', guards: 1, shiftLen: 120, from: '18:00', to: '06:00' }], { kitchenCount: 0 }, 480);
  ok(sl.length === 6 && sl[0].s === 18 * 60 && sl[sl.length - 1].e === 30 * 60, 'פטרול רק 18:00–06:00 (' + sl.map(s => S.fmt(s.s)).join(', ') + ')');
}

console.log('פעם אחת');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 1 }, { id: 'g2', name: 'דרומית', guards: 1, nightGuards: 1 }];
  const ids = Array.from({ length: 8 }, (_, i) => 'o' + i); // מעט לוחמים — כולם צריכים כמה שמירות
  const cons = { o0: { once: true }, o1: { once: true } };
  let maxOnce = 0, kitchenOnce = 0, gotOne = 0;
  for (let sd = 1; sd <= 10; sd++) {
    const r = S.schedule({ date: '2026-12-03', present: ids, constraints: cons, posts: ps, settings: {}, history: [], seed: sd, tries: 60 });
    for (const id of ['o0', 'o1']) {
      const g = r.slots.filter(s => s.post !== S.KITCHEN && s.names.includes(id)).length;
      maxOnce = Math.max(maxOnce, g); if (g === 1) gotOne++;
      if (r.slots.some(s => s.post === S.KITCHEN && s.names.includes(id))) kitchenOnce++;
    }
  }
  ok(maxOnce <= 1, '"פעם אחת" לא מקבל שמירה שנייה גם כשחסרים אנשים (מקסימום ' + maxOnce + ')');
  ok(gotOne === 20, '"פעם אחת" כן מקבל שמירה אחת (' + gotOne + '/20)');
  ok(kitchenOnce === 0, '"פעם אחת" לא תורן מטבח');
  // שיבוץ מראש נספר: אם ננעל פעם אחת — לא מקבל עוד
  const rp = S.schedule({ date: '2026-12-03', present: ids, constraints: cons, posts: ps, settings: {}, history: [], seed: 5, tries: 40, pins: [{ post: 'g1', s: 600, id: 'o0' }] });
  const o0 = rp.slots.filter(s => s.names.includes('o0'));
  ok(o0.length === 1 && o0[0].s === 600, 'שיבוץ מראש של "פעם אחת" — זו השמירה היחידה שלו');
  // max:0 (בסידור 48 שעות, כבר שמר אתמול) — לא שומר בכלל
  const r0 = S.schedule({ date: '2026-12-04', present: ids, constraints: { o0: { once: true, max: 0 } }, posts: ps, settings: {}, history: [], seed: 6, tries: 40 });
  ok(!r0.slots.some(s => s.names.includes('o0')), 'max:0 — לא משובץ בכלל');
  // check: אזהרה כששמים אותו פעמיים ידנית
  const w = S.check({ date: '2026-12-03', present: ids, constraints: cons, slots: [
    { s: 480, e: 600, post: 'g1', need: 1, names: ['o0'] }, { s: 1200, e: 1320, post: 'g2', need: 1, names: ['o0'] }] });
  ok(w.some(x => x.text.includes('פעם אחת') && x.slot === 1 && x.ids[0] === 'o0'), 'אזהרה כש"פעם אחת" משובץ פעמיים: ' + (w.find(x => x.text.includes('פעם אחת')) || {}).text);
  const w1 = S.check({ date: '2026-12-03', present: ids, constraints: cons, slots: [{ s: 480, e: 600, post: 'g1', need: 1, names: ['o0'] }] });
  ok(!w1.some(x => x.text.includes('פעם אחת')), 'בלי אזהרה כשמשובץ פעם אחת');
}

console.log('48 שעות: יום ועוד יום');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 1 }, { id: 'g2', name: 'דרומית', guards: 1, nightGuards: 1 }];
  const ids = Array.from({ length: 12 }, (_, i) => 'h' + i);
  const d1 = S.schedule({ date: '2026-12-03', present: ids, posts: ps, settings: {}, history: [], seed: 7, tries: 150 });
  const b1 = { date: '2026-12-03', status: 'published', present: ids, slots: d1.slots };
  const d2 = S.schedule({ date: '2026-12-04', present: ids, posts: ps, settings: {}, history: [b1], seed: 8, tries: 150 });
  ok(!d2.warnings.some(w => w.text.includes('מנוחה')), 'מנוחה של 4 שעות נשמרת גם במעבר בין שני הימים');
  const hrs = {}; for (const sl of d1.slots.concat(d2.slots)) if (sl.post !== S.KITCHEN) for (const id of sl.names) hrs[id] = (hrs[id] || 0) + (sl.e - sl.s) / 60;
  const v = ids.map(id => hrs[id] || 0);
  ok(Math.max(...v) - Math.min(...v) <= 4, 'הוגנות על פני 48 שעות: הפרש שעות ≤ 4 (' + Math.min(...v) + '–' + Math.max(...v) + ')');
  const k = [d1, d2].map(r => r.slots.find(s => s.post === S.KITCHEN).names[0]);
  ok(k[0] !== k[1], 'תורן מטבח שונה בכל יום');
}

console.log('תורן מטבח: 22:00–00:00 אחרי המטבח, 8 שעות מנוחה, לא יומיים ברצף');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 1 }, { id: 'g2', name: 'דרומית', guards: 1, nightGuards: 1 }, { id: 'pt', name: 'פטרול', guards: 1, shiftLen: 120, from: '18:00', to: '06:00' }];
  const ids = Array.from({ length: 12 }, (_, i) => 'k' + i);
  const hist = []; let d = '2026-12-03', win = 0, bad = 0, twice = 0, warnK = 0;
  for (let n = 0; n < 7; n++) {
    const r = S.schedule({ date: d, present: ids, posts: ps, settings: {}, history: hist, seed: 20 + n, tries: 150 });
    const k = r.slots.find(x => x.post === S.KITCHEN).names[0];
    const after = r.slots.filter(x => x.post !== S.KITCHEN && x.names.includes(k) && x.s >= 1200);
    if (after.length === 1 && after[0].s === 1320 && after[0].e === 1440) win++;
    bad += after.filter(x => !(x.s === 1320 && x.e === 1440)).length;
    const y = hist[hist.length - 1];
    if (y && y.slots.find(x => x.post === S.KITCHEN).names[0] === k) twice++;
    warnK += r.warnings.filter(w => w.text.includes('תורן מטבח') || w.text.includes('מטבח גם אתמול')).length;
    hist.push({ date: d, status: 'published', present: ids, slots: r.slots });
    d = S.addDays(d, 1);
  }
  ok(win === 7, 'תורן המטבח שומר 22:00–00:00 בערב של התורנות (' + win + '/7)');
  ok(bad === 0, 'ואחרי זה לא שומר עד 08:00 (' + bad + ')');
  ok(twice === 0, 'אף אחד לא תורן מטבח יומיים ברצף');
  ok(warnK === 0, 'בלי אזהרות מטבח בסידור האוטומטי');
  // check: שמירה בלילה אחרי המטבח (לא 22–00) — אזהרה; 22–00 — בלי אזהרת מנוחה
  const K = { s: 480, e: 1200, post: S.KITCHEN, need: 1, names: ['k0'] };
  const w1 = S.check({ date: '2026-12-03', present: ids, slots: [K, { s: 1320, e: 1440, post: 'g1', need: 1, names: ['k0'] }] });
  ok(!w1.length, '22:00–00:00 אחרי המטבח — בלי אזהרות');
  const w2 = S.check({ date: '2026-12-03', present: ids, slots: [K, { s: 1560, e: 1680, post: 'g1', need: 1, names: ['k0'] }] });
  ok(w2.some(w => w.text.includes('8 שעות מנוחה')), 'שמירה ב-02:00 אחרי המטבח — אזהרה');
  const w3 = S.check({ date: '2026-12-04', present: ids, history: [{ date: '2026-12-03', status: 'published', slots: [K] }], slots: [Object.assign({}, K)] });
  ok(w3.some(w => w.text === 'היה תורן מטבח גם אתמול'), 'אזהרה על מטבח יומיים ברצף');
}

console.log('תיקון מקומי אחרי שינוי ידני');
{
  const ps = [{ id: 'g1', name: 'ש.ג', guards: 1, nightGuards: 1 }, { id: 'g2', name: 'דרומית', guards: 1, nightGuards: 1 }];
  const ids = Array.from({ length: 12 }, (_, i) => 'r' + i);
  const base = { date: '2026-12-03', present: ids, posts: ps, settings: {}, history: [] };
  const b = S.schedule(Object.assign({ seed: 9, tries: 100 }, base));
  // הורדה: מוציאים מישהו, אוסרים עליו את המשבצת, ומבקשים למלא
  const i = b.slots.findIndex(x => x.post === 'g1' && x.s === 600), who = b.slots[i].names[0];
  const cut = b.slots.map(x => Object.assign({}, x, { names: x.names.slice() })); cut[i].names[0] = '';
  const r = S.repair(Object.assign({ slots: cut, free: [i], bans: [{ post: 'g1', s: 600, id: who }] }, base));
  ok(r.slots[i].names[0] && r.slots[i].names[0] !== who, 'הורדה: נכנס מחליף אחר (' + r.slots[i].names[0] + ')');
  ok(r.changes.length <= 3 && r.slots.every((x, j) => j === i || r.changes.some(c => c.i === j) || x.names.join() === b.slots[j].names.join()), 'שאר הלוח לא השתנה (' + r.changes.length + ' שינויים)');
  ok(!S.check(Object.assign({ slots: r.slots }, base)).some(w => w.level === 'bad'), 'אין משבצות ריקות או כפולות');
  // שיבוץ ידני שיוצר התנגשות: שמים מישהו במשבצת צמודה למשמרת שלו
  const j = b.slots.findIndex(x => x.post !== S.KITCHEN && x.s >= 600 && x.names[0]);
  const x = b.slots[j].names[0];
  const near = b.slots.findIndex(y => y.post !== S.KITCHEN && y !== b.slots[j] && !y.names.includes(x) && Math.abs(y.s - b.slots[j].e) < 120);
  const man = b.slots.map(y => Object.assign({}, y, { names: y.names.slice() })); man[near].names[0] = x;
  const r2 = S.repair(Object.assign({ slots: man, changed: [x], fixed: [{ i: near, id: x }] }, base));
  ok(r2.slots[near].names[0] === x, 'שיבוץ ידני נשאר במקום');
  ok(!r2.slots[j].names.includes(x) && r2.slots[j].names[0], 'המשמרת הצמודה שלו עברה למישהו אחר (' + r2.slots[j].names[0] + ')');
  ok(!S.check(Object.assign({ slots: r2.slots }, base)).some(w => w.ids[0] === x && w.text.includes('מנוחה')), 'אין לו בעיית מנוחה');
  // כשחסרים אנשים: שיבוץ ידני לא פותח חורים — אם אין מחליף, מי שהיה נשאר (עם אזהרה)
  const few = ['f0', 'f1', 'f2', 'f3'];
  const fb = { date: '2026-12-03', present: few, posts: ps, settings: { kitchenCount: 0 }, history: [] };
  const b4 = S.schedule(Object.assign({ seed: 3, tries: 30 }, fb));
  const emptyBefore = b4.slots.filter(x => x.names.some(n => !n)).length;
  const sh = b4.slots.findIndex(x => x.names[0] === 'f0' && x.s > 600);
  const tgt = b4.slots.findIndex(x => !x.names.includes('f0') && x.s === b4.slots[sh].e);
  const m4 = b4.slots.map(y => Object.assign({}, y, { names: y.names.slice() })); const old4 = m4[tgt].names[0]; m4[tgt].names[0] = 'f0';
  const r4 = S.repair(Object.assign({ slots: m4, changed: ['f0', old4], fixed: [{ i: tgt, id: 'f0' }] }, fb));
  const newHoles = r4.slots.map((x, q) => q).filter(q => r4.slots[q].names.some(n => !n) && !b4.slots[q].names.some(n => !n));
  ok(newHoles.every(q => r4.unfilled.includes(q)), 'כשחסרים אנשים — כל עמדה שנשארה ריקה מדווחת לסמל (' + newHoles.length + ')');
  ok(r4.slots.every((x, q) => !x.names.includes('f0') || q === tgt || !S.clash(x, r4.slots[tgt], S.cfg({}))), 'ולא נשארת לו התנגשות עם השיבוץ החדש');
  ok(r4.changes.length <= 4, 'ושינויים מעטים בלבד (' + r4.changes.length + ')');
  // schedule מכבד הורדות
  const r3 = S.schedule(Object.assign({ seed: 9, tries: 50, bans: [{ post: 'g1', s: 600, id: who }] }, base));
  ok(!r3.slots.find(y => y.post === 'g1' && y.s === 600).names.includes(who), '"סדר מחדש" לא מחזיר את מי שהורד');
}

console.log('\nמחר מתעדכן אחרי שינוי היום (recheck):');
{
  const ps = [{ id: 'g1', name: 'a', guards: 1 }, { id: 'g2', name: 'b', guards: 1 }];
  const ids = Array.from({ length: 12 }, (_, i) => 'r' + i);
  const b1 = S.schedule({ date: '2026-12-03', startMin: 480, present: ids, posts: ps, settings: {}, history: [], tries: 50 });
  const B1 = { date: '2026-12-03', slots: b1.slots, present: ids };
  const b2 = S.schedule({ date: '2026-12-04', startMin: 480, present: ids, posts: ps, settings: {}, history: [B1], tries: 50 });
  const r0 = S.repair({ date: '2026-12-04', startMin: 480, slots: b2.slots, present: ids, settings: {}, history: [B1], recheck: true });
  ok(r0.changes.length === 0, 'לוח תקין — מחר לא משתנה');
  const f2 = b2.slots.filter(x => x.post !== S.KITCHEN).sort((a, b) => a.s - b.s)[0], who = f2.names[0];
  b1.slots.filter(x => x.post !== S.KITCHEN).sort((a, b) => b.e - a.e)[0].names[0] = who;
  const r = S.repair({ date: '2026-12-04', startMin: 480, slots: b2.slots, present: ids, settings: {}, history: [B1], recheck: true });
  ok(!r.slots.find(x => x.post === f2.post && x.s === f2.s).names.includes(who), 'מי ששם לסוף הלילה היום — יורד מהשמירה הראשונה מחר');
  ok(r.changes.filter(c => c.from).length === 1 && !r.unfilled.length, 'רק המשמרת הזו הוחלפה, שום דבר לא נשאר ריק');
  // תורן מטבח ששובץ אחרי המטבח (לא 22–00) — מוחלף
  const k2 = r.slots.find(x => x.post === S.KITCHEN), kid = k2.names[0];
  const late = r.slots.find(x => x.post !== S.KITCHEN && x.s >= 1440 + 120 && x.s < 1440 + 300);
  late.names[0] = kid;
  const r5 = S.repair({ date: '2026-12-04', startMin: 480, slots: r.slots, present: ids, settings: {}, history: [B1], recheck: true });
  ok(!r5.slots.find(x => x.post === late.post && x.s === late.s).names.includes(kid) && !r5.unfilled.length, 'תורן המטבח שקיבל שמירה בלילה אחרי המטבח — מוחלף');
}

console.log(fail ? '\n❌ ' + fail + ' בדיקות נכשלו' : '\n✅ כל הבדיקות עברו');
process.exit(fail ? 1 : 0);
