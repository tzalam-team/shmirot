/*
 * מנוע סידור שמירות.
 * רץ בדפדפן (ואפשר גם ב-node לבדיקות). לא תלוי בשרת.
 *
 * זמנים: כל לוח שייך לתאריך (YYYY-MM-DD) ומתחיל בשעה מסוימת. בתוך הלוח
 * הזמנים הם דקות מחצות של אותו תאריך (יכולים לעבור 1440, כלומר למחרת).
 * לחישובים בין ימים משתמשים בזמן "מוחלט" = מספר יום * 1440 + דקות.
 */
(function (root) {
  'use strict';

  const DAY = 1440;

  const DEFAULT_SETTINGS = {
    dayStart: '08:00',   // תחילת יום שמירות
    dayLen: 120,         // אורך משמרת ביום (דקות)
    nightLen: 120,       // אורך משמרת בלילה (דקות)
    nightFrom: '22:00', nightTo: '06:00',
    hardFrom: '00:00', hardTo: '06:00', // השעות הקשות שמתחלקות שווה
    minRest: 240,        // מנוחה מינימלית בין שמירות (דקות)
    kitchenCount: 1,     // כמה תורני מטבח ביום (0 = בלי)
    kitchenFrom: '08:00', kitchenTo: '20:00',
    arriveTime: '14:00', // שעת הגעה ביום "הגעה" בלו״ז צוותים
    moveBuffer: 120,     // מגיע: עולה רק X דקות אחרי ההגעה. עוזב: יורד לפחות X דקות לפני
    windowDays: 14       // כמה ימים אחורה נחשבים להוגנות
  };

  /* ---------- עזרי זמן ---------- */

  function hm(s) { // "HH:MM" -> דקות
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    return (+m[1]) * 60 + (+m[2]);
  }
  function fmt(min) { // דקות -> "HH:MM" (שעון, בלי יום)
    min = ((min % DAY) + DAY) % DAY;
    return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
  }
  function dayIndex(date) { // "YYYY-MM-DD" -> מספר ימים מאז 1970
    const [y, m, d] = date.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 864e5);
  }
  function dateFromIndex(i) {
    return new Date(i * 864e5).toISOString().slice(0, 10);
  }
  function addDays(date, n) { return dateFromIndex(dayIndex(date) + n); }

  /** כמה דקות מהקטע [s,e) נופלות בחלון שעון יומי [wf,wt) (החלון יכול לעבור חצות) */
  function overlapDaily(s, e, wf, wt) {
    if (wf == null || wt == null || wf === wt) return 0;
    let total = 0;
    const len = wt > wf ? wt - wf : wt + DAY - wf;
    for (let k = Math.floor(s / DAY) - 1; k <= Math.floor(e / DAY); k++) {
      const a = k * DAY + wf, b = a + len;
      total += Math.max(0, Math.min(e, b) - Math.max(s, a));
    }
    return total;
  }

  function cfg(settings) {
    const o = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    return {
      dayStart: hm(o.dayStart) ?? 480,
      dayLen: Math.max(15, +o.dayLen || 120),
      nightLen: Math.max(15, +o.nightLen || 120),
      nightFrom: hm(o.nightFrom), nightTo: hm(o.nightTo),
      hardFrom: hm(o.hardFrom), hardTo: hm(o.hardTo),
      minRest: Math.max(0, +o.minRest || 0),
      windowDays: Math.max(1, +o.windowDays || 14),
      kitchenCount: Math.max(0, Math.floor(o.kitchenCount === '' ? 0 : +o.kitchenCount || 0)),
      kitchenFrom: hm(o.kitchenFrom) ?? 480, kitchenTo: hm(o.kitchenTo) ?? 1200,
      moveBuffer: Math.max(0, o.moveBuffer === '' ? 0 : +o.moveBuffer || 0)
    };
  }

  const KITCHEN = '__kitchen'; // "עמדה" מיוחדת לתורן מטבח
  // פיזור: כמה חשוב שהמנוחה בין שמירות תהיה ארוכה ושווה
  const GAP_W = 0.4, GAP_GOAL = 8, GAP_SCORE = 0.6;

  /** תורן מטבח יכול לשמור בלילה שלפני רק עד 00:00 (למשל 22:00–00:00), ואז ישן עד התורנות */
  function kitchenRest(t, c) {
    const mid = Math.floor(t / DAY) * DAY; // חצות שלפני תחילת התורנות
    return Math.max(c.minRest, t - mid);
  }

  /**
   * אחרי המטבח (החלטת הסמל 2.12): תורן המטבח שומר באותו ערב רק בשעתיים שלפני חצות (22:00–00:00),
   * ואז 8 שעות מנוחה (עד 08:00). ke = סוף התורנות.
   */
  const K_NIGHT = 120, K_REST = 480;
  function kitchenAfter(ke) { const mid = Math.ceil(ke / DAY) * DAY; return { ke, wf: Math.max(ke, mid - K_NIGHT), mid, free: mid + K_REST }; }
  /** 'win' = המשמרת של 22:00–00:00 שמתאימה לו, 'block' = אסור (בין סוף המטבח ל-08:00), null = לא קשור */
  function kitchenZone(k, sl) {
    if (!k || sl.s < k.ke || sl.s >= k.free) return null;
    return sl.s >= k.wf && sl.e <= k.mid ? 'win' : 'block';
  }

  /* ---------- בניית משבצות ---------- */

  /**
   * יוצר את רשימת המשבצות ללוח: לכל עמדה פעילה, לכל משמרת, כמה שומרים צריך.
   * המשמרות זהות לכל העמדות. במעבר בין יום ללילה משמרת נחתכת.
   */
  function buildSlots(posts, settings, startMin) {
    const c = cfg(settings);
    const start = startMin == null ? c.dayStart : startMin;
    const end = start + DAY;
    const inNight = t => overlapDaily(t, t + 1, c.nightFrom, c.nightTo) > 0;
    // נקודות המעבר יום/לילה בתוך הלוח
    const marks = [];
    for (let k = -1; k <= 2; k++) {
      if (c.nightFrom != null) marks.push(k * DAY + c.nightFrom);
      if (c.nightTo != null) marks.push(k * DAY + c.nightTo);
    }
    const times = [];
    let t = start;
    while (t < end) {
      const len = inNight(t) ? c.nightLen : c.dayLen;
      let next = Math.min(t + len, end);
      for (const m of marks) if (m > t && m < next) next = m;
      times.push([t, next]);
      t = next;
    }
    const slots = [];
    const active = (posts || []).filter(p => p.active !== false && (+p.guards || 0) > 0);
    // עמדה עם אורך משמרת משלה (למשל חמ״ל 8 שעות): לוח זמנים נפרד, בלי חיתוך יום/לילה
    const own = p => (+p.shiftLen || 0) >= 15;
    // ואם יש לה שעות פעילות (למשל פטרול 18:00–06:00) — רק בתוך החלון
    const ownTimes = p => {
      const out = [], L = +p.shiftLen, pf = hm(p.from), pt = hm(p.to);
      const wins = [];
      if (pf != null && pt != null && pf !== pt) {
        const len = pt > pf ? pt - pf : pt + DAY - pf;
        for (let k = Math.floor(start / DAY) - 1; k <= Math.floor(end / DAY); k++) {
          const a = Math.max(start, k * DAY + pf), b = Math.min(end, k * DAY + pf + len);
          if (b > a) wins.push([a, b]);
        }
      } else wins.push([start, end]);
      for (const [a, b] of wins) for (let x = a; x < b; x += L) out.push([x, Math.min(x + L, b)]);
      return out;
    };
    for (const p of active.filter(own)) for (const [s, e] of ownTimes(p)) {
      slots.push({ s, e, post: p.id, need: Math.max(1, Math.floor(+p.guards)), names: [], rest: (+p.restAfter || 0) || undefined });
    }
    for (const [s, e] of times) {
      for (const p of active.filter(p => !own(p))) {
        const pf = hm(p.from), pt = hm(p.to);
        let ss = s, ee = e;
        if (pf != null && pt != null && pf !== pt) {
          // העמדה פעילה רק בחלק מהיממה: חותכים את המשמרת לחלון
          const len = pt > pf ? pt - pf : pt + DAY - pf;
          let best = null;
          for (let k = Math.floor(s / DAY) - 1; k <= Math.floor(e / DAY); k++) {
            const a = Math.max(s, k * DAY + pf), b = Math.min(e, k * DAY + pf + len);
            if (b > a && (!best || b - a > best[1] - best[0])) best = [a, b];
          }
          if (!best) continue;
          [ss, ee] = best;
        }
        // מספר שומרים: בלילה אפשר מספר אחר (ריק = כמו ביום)
        const ng = +p.nightGuards;
        const need = inNight(ss) && ng > 0 ? ng : +p.guards;
        slots.push({ s: ss, e: ee, post: p.id, need: Math.max(1, Math.floor(need)), names: [], rest: (+p.restAfter || 0) || undefined });
      }
    }
    slots.sort((a, b) => a.s - b.s); // לפי זמן
    // תורן מטבח: משבצת אחת ליום, ראשונה ברשימה
    if (c.kitchenCount > 0) {
      const ks = c.kitchenFrom < start ? c.kitchenFrom + DAY : c.kitchenFrom;
      let ke = c.kitchenTo < start ? c.kitchenTo + DAY : c.kitchenTo;
      if (ke <= ks) ke += DAY;
      slots.unshift({ s: ks, e: ke, post: KITCHEN, need: c.kitchenCount, names: [] });
    }
    return slots;
  }

  /* ---------- היסטוריה ---------- */

  /**
   * מסכם לוחות שפורסמו לפני התאריך המבוקש: שעות, שעות קשות, ימים נוכחות,
   * שעות שעון שבהן שמר לאחרונה, עמדות לאחרונה, ומתי סיים לשמור לאחרונה.
   */
  function summarizeHistory(boards, date, settings) {
    const c = cfg(settings);
    const target = dayIndex(date);
    const H = {};
    const get = id => H[id] || (H[id] = { hours: 0, hard: 0, days: 0, shifts: 0, kitchen: 0, prevNight: false, hourW: new Float32Array(24), postW: {}, lastEnd: -Infinity, freeAt: -Infinity });
    for (const b of boards || []) {
      if (!b || !b.date) continue;
      const di = dayIndex(b.date);
      const ago = target - di;
      if (ago < 1) continue; // רק ימים קודמים
      const base = di * DAY;
      const published = b.status === 'published';
      // מנוחה ולילה קודם: גם מלוח שנשמר רק כטיוטה (כדי שלא יעלה מישהו שעתיים אחרי ששמר)
      for (const sl of b.slots || []) {
        for (const id of sl.names || []) {
          if (!id) continue;
          const h = get(id);
          h.lastEnd = Math.max(h.lastEnd, base + sl.e);
          h.freeAt = Math.max(h.freeAt, base + sl.e + (+sl.rest || 0)); // מנוחה ארוכה אחרי עמדה מיוחדת (חמ״ל)
          if (sl.post === KITCHEN) { // תורנויות נספרות על כל התקופה, לפי תור
            if (published) h.kitchen++;
            if (ago === 1) h.kYest = true; // לא תורן מטבח יומיים ברצף
            h.freeAt = Math.max(h.freeAt, base + kitchenAfter(sl.e).free);
          }
          else if (ago === 1 && overlapDaily(base + sl.s, base + sl.e, c.nightFrom, c.nightTo) > 0) h.prevNight = true; // שמר בלילה של אתמול
        }
      }
      if (!published || ago > c.windowDays) continue; // הוגנות: רק לוחות שפורסמו
      for (const id of b.present || []) get(id).days++;
      const w = ago === 1 ? 3 : ago === 2 ? 2 : ago === 3 ? 1 : 0; // כמה "טרי" היום הזה
      for (const sl of b.slots || []) {
        if (sl.post === KITCHEN) continue; // לא נספר בשעות שמירה
        const dur = sl.e - sl.s;
        const hard = overlapDaily(base + sl.s, base + sl.e, c.hardFrom, c.hardTo);
        for (const id of sl.names || []) {
          if (!id) continue;
          const h = get(id);
          h.hours += dur / 60; h.hard += hard / 60; h.shifts++;
          if (w) {
            for (let m = sl.s; m < sl.e; m += 60) h.hourW[Math.floor(((m % DAY) + DAY) % DAY / 60)] += w;
            h.postW[sl.post] = (h.postW[sl.post] || 0) + w;
          }
        }
      }
    }
    return H;
  }

  /* ---------- אילוצים ---------- */

  /** האם הלוחם יכול לשמור במשבצת (בלי קשר לשאר הלוח) */
  function allowed(con, sl, c, start) {
    if (!con) return true;
    if (con.dayOnly && overlapDaily(sl.s, sl.e, c.nightFrom, c.nightTo) > 0) return false;
    // רק לילה: כל המשמרת בתוך הלילה (ולכן גם לא תורן מטבח)
    if (con.nightOnly && overlapDaily(sl.s, sl.e, c.nightFrom, c.nightTo) < sl.e - sl.s) return false;
    // "זמין מ/עד" בתוך ה-24 שעות של הלוח (שעה לפני תחילת הלוח = למחרת)
    const rel = x => { x = hm(x); if (x == null) return null; return x < start ? x + DAY : x; };
    // from = שעת הגעה, to = שעת עזיבה. עולה רק אחרי מרווח מההגעה, ויורד לפחות מרווח לפני העזיבה
    const f = rel(con.from), t = rel(con.to), buf = c.moveBuffer || 0;
    if (f != null && sl.s < f + buf) return false;
    if (t != null && sl.e > (t <= (f ?? start) ? t + DAY : t) - buf) return false;
    return true;
  }

  /** כמה שמירות מותר ללוחם בלוח הזה: "פעם אחת" = 1, max = מספר מפורש (למשל 0 אם כבר שמר אתמול בסידור 48 שעות) */
  function maxShifts(con) {
    if (!con) return Infinity;
    if (con.max != null && con.max !== '') return Math.max(0, +con.max);
    return con.once ? 1 : Infinity;
  }

  /* ---------- הסידור ---------- */

  function rng(seed) { // מחולל אקראי פשוט עם זרע
    let x = (seed >>> 0) || 1;
    return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  }

  /**
   * בונה לוח הוגן.
   * input: { date, present:[id], constraints:{id:{dayOnly,nightOnly,once,max,from,to}}, posts, settings, history:boards, seed, tries,
 *          pins:[{post, s, id}] — שיבוץ מראש,
 *          reserve:[id] — "רק כשחסר": מקבלים משמרת רק כשאין מישהו אחר שנח מספיק,
 *          allow:{post:[id]} — מי מותר בעמדה (למשל רק צוות המוצב). עמדה שלא מופיעה = כולם,
 *          loops:{post:[id]} — לופ קבוע (חמליסטים): המשמרות של העמדה עוברות ביניהם לפי הסדר, וממשיכות מהלוח הקודם }
   * מחזיר: { slots, warnings, score }
   */
  function schedule(input) {
    const c = cfg(input.settings);
    const start = input.startMin == null ? c.dayStart : input.startMin;
    const base = dayIndex(input.date) * DAY;
    const present = (input.present || []).slice();
    const cons = input.constraints || {};
    const hist = summarizeHistory(input.history, input.date, input.settings);
    const H = id => hist[id] || { hours: 0, hard: 0, days: 0, shifts: 0, kitchen: 0, prevNight: false, hourW: new Float32Array(24), postW: {}, lastEnd: -Infinity, freeAt: -Infinity };
    const template = buildSlots(input.posts, input.settings, start);
    const tries = input.tries || 300;
    const rand = rng(input.seed || Date.now());
    const reserve = new Set(input.reserve || []);
    const allow = allowSets(input.allow);
    const bans = input.bans || [];
    const loops = {};
    for (const p in input.loops || {}) {
      const ids = (input.loops[p] || []).filter(Boolean);
      if (ids.length) loops[p] = { ids, start: loopStart(input.history, input.date, p, ids) };
    }

    // סדר המשבצות: לפי זמן, ובתוך אותו זמן קודם הקשות (לילה) כדי שיקבלו את הבחירה הטובה
    template.forEach((sl, i) => {
      sl.i = i;
      sl.hardMin = overlapDaily(sl.s, sl.e, c.hardFrom, c.hardTo);
      sl.nightMin = sl.post === KITCHEN ? 0 : overlapDaily(sl.s, sl.e, c.nightFrom, c.nightTo);
      sl.hourKeys = [];
      for (let m = sl.s; m < sl.e; m += 60) sl.hourKeys.push(Math.floor((m % DAY) / 60));
    });

    let best = null;
    for (let attempt = 0; attempt < tries; attempt++) {
      const res = attemptOnce();
      if (!best || res.score < best.score) best = res;
    }
    best.warnings = check({
      date: input.date, slots: best.slots, present, constraints: cons, settings: input.settings,
      history: input.history, startMin: start, posts: input.posts, allow: input.allow
    });
    return best;

    function attemptOnce() {
      const noise = 0.15 + rand() * 0.6;
      const st = {};
      for (const id of present) {
        const h = H(id);
        st[id] = { guards: 0, hours: 0, hard: 0, busy: [], lastEnd: h.lastEnd - base, lastEnd0: h.lastEnd - base, freeAt: h.freeAt - base, sameHour: 0, posts: {} };
      }
      const slots = template.map(t => Object.assign({ s: t.s, e: t.e, post: t.post, need: t.need, names: [] }, t.rest ? { rest: t.rest } : {})); // rest נשמר בלוח — כדי שהמנוחה אחרי חמ״ל תיבדק גם למחרת
      let penalty = 0;
      // שיבוץ מראש: הסמל קבע מי במשבצת — שמים אותו קודם, והשאר מסתדר סביבו
      for (const p of input.pins || []) {
        const j = template.findIndex(t => t.post === p.post && t.s === p.s);
        if (j < 0 || !p.id) continue;
        const t = template[j], sl = slots[j];
        if (sl.names.includes(p.id) || sl.names.length >= t.need) continue;
        const s = st[p.id] || (st[p.id] = { guards: 0, hours: 0, hard: 0, busy: [], lastEnd: H(p.id).lastEnd - base, freeAt: H(p.id).freeAt - base, posts: {} });
        sl.names.push(p.id);
        s.busy.push([t.s, t.e]);
        s.freeAt = Math.max(s.freeAt, t.e + (+t.rest || 0));
        if (t.post === KITCHEN) { s.hours += 3; s.kit = kitchenAfter(t.e); }
        else { s.guards++; s.hours += (t.e - t.s) / 60; s.hard += t.hardMin / 60; s.posts[t.post] = (s.posts[t.post] || 0) + 1; }
      }
      // לופ קבוע: כל משמרת לבא בתור
      for (const p in loops) {
        const L = loops[p];
        let c = 0;
        template.map((t, i) => ({ t, i })).filter(x => x.t.post === p).sort((a, b) => a.t.s - b.t.s).forEach(({ t, i }) => {
          const sl = slots[i];
          while (sl.names.length < t.need) {
            const id = L.ids[(L.start + c++) % L.ids.length];
            if (sl.names.includes(id)) break;
            const s = st[id] || (st[id] = { guards: 0, hours: 0, hard: 0, busy: [], lastEnd: H(id).lastEnd - base, freeAt: H(id).freeAt - base, posts: {} });
            sl.names.push(id);
            s.busy.push([t.s, t.e]); s.guards++;
            s.lastEnd = Math.max(s.lastEnd, t.e);
            s.hours += (t.e - t.s) / 60; s.hard += t.hardMin / 60; s.posts[t.post] = (s.posts[t.post] || 0) + 1;
          }
        });
      }
      for (let i = 0; i < template.length; i++) {
        const t = template[i], sl = slots[i];
        for (let k = sl.names.length; k < t.need; k++) {
          let pick = null, pickCost = Infinity;
          for (const id of present) {
            const s = st[id];
            if (sl.names.includes(id)) continue;
            if (allow[t.post] && !allow[t.post].has(id)) continue;
            if (bans.some(b => b.post === t.post && b.s === t.s && b.id === id)) continue; // הסמל הוריד אותו מכאן
            if (!allowed(cons[id], t, c, start)) continue;
            // "פעם אחת": לא במטבח, ולא שמירה שנייה
            const mx = maxShifts(cons[id]);
            if (mx < Infinity && (t.post === KITCHEN || s.guards >= mx)) continue;
            if (s.busy.some(([a, b]) => a < t.e && t.s < b)) continue;
            const h = H(id);
            const days = h.days + 1;
            const dur = (t.e - t.s) / 60;
            let cost = 0;
            if (t.post === KITCHEN) {
              // תורן מטבח: לפי תור (מי שעשה הכי מעט), ולא מי ששמר בלילה שלפני
              const lastK = Math.max(s.lastEnd, ...s.busy.filter(([, b]) => b <= t.s).map(([, b]) => b));
              if (t.s - lastK < kitchenRest(t.s, c) || t.s < s.freeAt) cost += 1000;
              if (h.kYest) cost += 1000; // היה במטבח אתמול
              cost += 10 * h.kitchen + 2 * h.kitchen / days + noise * 2 * rand() + (reserve.has(id) ? 500 : 0);
              if (cost < pickCost) { pickCost = cost; pick = id; }
              continue;
            }
            // 0. תורן המטבח של היום: 22:00–00:00 שלו, ואחרי זה מנוחה עד 08:00
            const kz = kitchenZone(s.kit, t), kWin = kz === 'win' && !s.kitWin;
            if (kz && !kWin) cost += 3000; // חזק יותר ממנוחה קצרה של מישהו אחר
            if (kWin) cost -= 40;
            else {
              // 1. מנוחה
              const rest = t.s - Math.max(s.lastEnd, ...s.busy.filter(([, b]) => b <= t.s).map(([, b]) => b));
              if (rest < c.minRest || t.s < s.freeAt) cost += 1000 + Math.max(c.minRest - rest, s.freeAt - t.s);
              else cost -= GAP_W * Math.min(rest, 12 * 60) / 60; // עדיפות למי שנח יותר — מפזר את השמירות שווה
              // 1ב. לא שני לילות ברצף
              if (t.nightMin && h.prevNight && !(cons[id] && cons[id].nightOnly)) cost += 600; // מי שרק לילה — שומר כל לילה
            }
            // 2. סך שעות (ממוצע ליום נוכחות, כולל היום)
            cost += 3 * (h.hours + s.hours + dur) / days;
            // 3. שעות קשות
            if (t.hardMin) cost += 4 * (h.hard + s.hard + t.hardMin / 60) / days;
            //    ולא באותה שעה כמו בימים האחרונים
            let same = 0;
            for (const k2 of t.hourKeys) same += h.hourW[k2];
            cost += (t.hardMin ? 1.2 : 0.4) * same;
            // 4. החלפת עמדות
            cost += 0.6 * ((h.postW[t.post] || 0) + 2 * (s.posts[t.post] || 0));
            cost += noise * 2 * rand();
            if (reserve.has(id)) cost += 500; // רק כשחסר
            if (cost < pickCost) { pickCost = cost; pick = id; }
          }
          if (pick == null) { penalty += 10000; sl.names.push(''); continue; }
          const s = st[pick];
          const pickWin = t.post !== KITCHEN && kitchenZone(s.kit, t) === 'win' && !s.kitWin;
          if (pickWin) s.kitWin = true;
          sl.names.push(pick);
          s.busy.push([t.s, t.e]);
          s.freeAt = Math.max(s.freeAt, t.e + (+t.rest || 0));
          if (t.post === KITCHEN) { s.hours += 3; s.kit = kitchenAfter(t.e); if (pickCost >= 1000) penalty += pickCost; continue; } // יום תורנות = פחות שמירות
          s.guards++;
          s.hours += (t.e - t.s) / 60;
          s.hard += t.hardMin / 60;
          s.posts[t.post] = (s.posts[t.post] || 0) + 1;
          if (pickCost >= 1000) penalty += pickCost;
          if (t.nightMin && !pickWin && H(pick).prevNight && !(cons[pick] && cons[pick].nightOnly)) penalty += 600;
          if (reserve.has(pick)) penalty += 300;
        }
      }
      // ציון כולל: פיזור שעות ושעות קשות בין הלוחמים + חזרות
      const rates = [], hards = [];
      let reps = 0;
      for (const id of present) {
        if (reserve.has(id)) continue; // לא נכנסים לחישוב הפיזור
        const h = H(id), s = st[id], days = h.days + 1;
        rates.push((h.hours + s.hours) / days);
        hards.push((h.hard + s.hard) / days);
        for (const p in s.posts) if (s.posts[p] > 1) reps += s.posts[p] - 1;
      }
      for (let i = 0; i < template.length; i++) for (const id of slots[i].names) {
        for (const k2 of template[i].hourKeys) reps += H(id).hourW[k2] * (template[i].hardMin ? 0.5 : 0.15);
      }
      // הפרשים: לכל לוחם, מנוחה קצרה בין שמירות (מתחת ל-GAP_GOAL) עולה בריבוע
      let gaps = 0;
      for (const id of present) {
        const s = st[id];
        const b = s.busy.slice().sort((x, y) => x[0] - y[0]);
        let prev = s.lastEnd0;
        for (const [a, e] of b) {
          if (prev > -Infinity) { const g = (a - prev) / 60; if (g < GAP_GOAL) gaps += (GAP_GOAL - g) * (GAP_GOAL - g); }
          prev = e;
        }
      }
      const score = penalty + 20 * variance(rates) + 30 * variance(hards) + reps + GAP_SCORE * gaps;
      return { slots, score };
    }
  }


  /* ---------- תיקון מקומי (אחרי שינוי ידני) ---------- */

  /** האם שתי משמרות של אותו לוחם מתנגשות (חפיפה, מנוחה קצרה, חמ״ל, כללי מטבח) */
  function clash(a, b, c) {
    let x = a, y = b;
    if (y.s < x.s || (y.s === x.s && y.e < x.e)) { x = b; y = a; }
    if (x.e > y.s) return true; // חופפות
    if (x.post === KITCHEN && y.post === KITCHEN) return y.s - x.e < c.minRest;
    if (x.post === KITCHEN) return kitchenZone(kitchenAfter(x.e), y) === 'block';
    if (y.post === KITCHEN) return y.s - x.e < kitchenRest(y.s, c);
    if (y.s < x.e + (+x.rest || 0)) return true; // מנוחה ארוכה אחרי חמ״ל
    return y.s - x.e < c.minRest;
  }

  /** שתי משמרות שמותר להשאיר "במצוקה": רק מנוחה קצרה רגילה (לפחות שעה), לא מטבח ולא מנוחה אחרי חמ״ל */
  function softOk(a, b, c0) {
    let x = a, y = b;
    if (y.s < x.s) { x = b; y = a; }
    if (x.e > y.s) return false;
    if (x.post === KITCHEN || y.post === KITCHEN) return !clash(x, y, c0);
    if (y.s < x.e + (+x.rest || 0)) return false;
    return y.s - x.e >= 60;
  }

  /**
   * תיקון מקומי: משנה רק את מה שחייב, ולא מסדר הכל מחדש.
   * input: { date, startMin, slots, present, constraints, settings, history, pins, bans:[{post,s,id}], allow, reserve,
   *          next: הלוח של מחר (אם יש, כדי לא לשבור מנוחה בבוקר),
   *          changed: [id] — לוחמים שהסמל הזיז, fixed: [{i,id}] — מה שהסמל שם עכשיו (לא זז),
   *          free: [i] — משבצות שצריך למלא (למשל אחרי "הורד") }
   * מחזיר { slots, changes:[{i, from, to}], unfilled:[i] — נשארו ריקות, kept:[i] — אין מחליף ולכן נשאר מי שהיה (עם אזהרה) }
   */
  function repair(input) {
    const c = cfg(input.settings);
    const start = input.startMin == null ? c.dayStart : input.startMin;
    const base = dayIndex(input.date) * DAY;
    const slots = (input.slots || []).map(x => Object.assign({}, x, { names: (x.names || []).slice() }));
    const cons = input.constraints || {};
    const present = (input.present || []).filter(Boolean);
    const hist = summarizeHistory(input.history, input.date, input.settings);
    const allow = allowSets(input.allow);
    const reserve = new Set(input.reserve || []);
    const okI = i => Number.isInteger(+i) && slots[+i] != null;
    const bans = input.bans || [], pins = input.pins || [], fixed = (input.fixed || []).filter(f => f && okI(f.i)).map(f => ({ i: +f.i, id: f.id }));
    const banned = (sl, id) => bans.some(b => b.post === sl.post && b.s === sl.s && b.id === id);
    const isFixed = (i, id) => fixed.some(f => f.i === i && f.id === id) || pins.some(p => p.post === slots[i].post && p.s === slots[i].s && p.id === id);
    const next = ((input.next && input.next.slots) || []).map(x => Object.assign({}, x, { s: x.s + DAY, e: x.e + DAY, names: x.names || [] }));
    const changes = [], unfilled = [], kept = [];
    const mine = id => slots.map((sl, i) => ({ sl, i })).filter(x => x.sl.names.includes(id));
    const take = (i, id) => { const k = slots[i].names.indexOf(id); if (k >= 0) { slots[i].names[k] = ''; changes.push({ i, from: id, to: '' }); } };
    const put = (i, id) => {
      const k = slots[i].names.findIndex(n => !n);
      if (k >= 0) slots[i].names[k] = id; else slots[i].names.push(id);
      const ch = changes.filter(x => x.i === i && !x.to).pop();
      if (ch) ch.to = id; else changes.push({ i, from: '', to: id });
    };
    const queue = new Set((input.free || []).filter(okI).map(Number));

    // 1. לוחם שהוזז: משמרות אחרות שלו שמתנגשות עם מה שהסמל שם עכשיו — משתחררות (חוץ מנעולות).
    //    התנגשויות ישנות שהיו לפני השינוי (למשל כשחסרים אנשים) — לא נוגעים בהן.
    const freedBy = {}, keepAny = {};
    for (const id of new Set(input.changed || [])) {
      if (!id) continue;
      const now = fixed.filter(f => f.id === id && slots[f.i] && slots[f.i].names.includes(id)).map(f => slots[f.i]);
      for (const x of mine(id)) {
        if (isFixed(x.i, id)) continue;
        if (now.some(k => k !== x.sl && clash(k, x.sl, c))) { take(x.i, id); queue.add(x.i); freedBy[x.i] = id; }
      }
      // "פעם אחת": אם יש לו יותר מדי — משחררים את מה שלא נעול
      let mx = maxShifts(cons[id]);
      if (mx < Infinity && mine(id).some(x => x.sl.post === KITCHEN && isFixed(x.i, id))) mx = 0; // "פעם אחת" שהסמל שם במטבח — בלי שמירות
      if (mx < Infinity) {
        const g = mine(id).filter(x => x.sl.post !== KITCHEN);
        for (const x of g.filter(x => !isFixed(x.i, id)).reverse()) {
          if (mine(id).filter(y => y.sl.post !== KITCHEN).length <= mx) break;
          take(x.i, id); queue.add(x.i); freedBy[x.i] = id;
        }
      }
    }

    // recheck: הלוח הזה מול הימים שלפניו (אחרי שינוי ביום הקודם) — משחררים רק מי שכבר לא עומד בכללים
    if (input.recheck) slots.forEach((sl, i) => sl.names.forEach(id => {
      const h = id && hist[id];
      if (!h || isFixed(i, id)) return;
      const le = h.lastEnd - base, fa = h.freeAt - base, kit = sl.post === KITCHEN;
      if (sl.s < fa || sl.s - le < (kit ? kitchenRest(sl.s, c) : c.minRest) || (kit && h.kYest)) {
        take(i, id); queue.add(i);
        freedBy[i] = id; keepAny[i] = id; // אין מחליף בכלל — עדיף שיישאר (עם אזהרה) מאשר עמדה ריקה
      }
    }));
    // recheck: תורן מטבח ששובץ לשמירה אסורה (אחרי המטבח, לא 22:00–00:00) כשהיה חסר אנשים — מנסים להחליף
    if (input.recheck) slots.forEach((k, ki) => { if (k.post === KITCHEN) k.names.forEach(id => {
      if (!id) return;
      for (const x of mine(id)) if (x.i !== ki && x.sl.post !== KITCHEN && !isFixed(x.i, id) && clash(k, x.sl, c)) { take(x.i, id); queue.add(x.i); freedBy[x.i] = id; keepAny[x.i] = id; }
    }); });

    // האם לוחם יכול להיכנס למשבצת i בלי לשבור כלל (מתעלם מהמשבצת skip)
    function feasible(id, i, skip) {
      const sl = slots[i];
      if (sl.names.includes(id) || banned(sl, id)) return false;
      if (allow[sl.post] && !allow[sl.post].has(id)) return false;
      if (!allowed(cons[id], sl, c, start)) return false;
      const mx = maxShifts(cons[id]);
      if (mx < Infinity && (sl.post === KITCHEN || mine(id).some(x => x.i !== skip && x.sl.post === KITCHEN) || mine(id).filter(x => x.i !== skip && x.sl.post !== KITCHEN).length >= mx)) return false;
      const h = hist[id];
      if (h) {
        const le = h.lastEnd - base, fa = h.freeAt - base;
        if (sl.s < fa || sl.s - le < (sl.post === KITCHEN ? kitchenRest(sl.s, c) : c.minRest)) return false;
        if (sl.post === KITCHEN && h.kYest) return false;
      }
      for (const x of mine(id)) if (x.i !== skip && clash(x.sl, sl, c)) return false;
      for (const o of next) if (o.names.includes(id) && (clash(sl, o, c) || (sl.post === KITCHEN && o.post === KITCHEN))) return false;
      return true;
    }
    function cost(id, i) {
      const sl = slots[i], h = hist[id] || { hours: 0, hard: 0, days: 0, kitchen: 0 }, days = (h.days || 0) + 1;
      if (sl.post === KITCHEN) return 10 * h.kitchen + (reserve.has(id) ? 500 : 0);
      let hrs = 0, hard = 0;
      for (const x of mine(id)) if (x.sl.post !== KITCHEN) { hrs += (x.sl.e - x.sl.s) / 60; hard += overlapDaily(x.sl.s, x.sl.e, c.hardFrom, c.hardTo) / 60; }
      const dur = (sl.e - sl.s) / 60, hm2 = overlapDaily(sl.s, sl.e, c.hardFrom, c.hardTo) / 60;
      let v = 3 * (h.hours + hrs + dur) / days + (hm2 ? 4 * (h.hard + hard + hm2) / days : 0);
      const ks = mine(id).find(x => x.sl.post === KITCHEN);
      const win = ks && kitchenZone(kitchenAfter(ks.sl.e), sl) === 'win';
      if (win) v -= 40;
      else if (h.prevNight && overlapDaily(sl.s, sl.e, c.nightFrom, c.nightTo) > 0 && !(cons[id] && cons[id].nightOnly)) v += 600;
      // עדיפות למי שנח יותר לפני ואחרי
      let gap = 12 * 60;
      for (const x of mine(id)) { if (x.sl.e <= sl.s) gap = Math.min(gap, sl.s - x.sl.e); if (x.sl.s >= sl.e) gap = Math.min(gap, x.sl.s - sl.e); }
      if (h.lastEnd > -Infinity) gap = Math.min(gap, sl.s - (h.lastEnd - base));
      v -= GAP_W * gap / 60;
      if (reserve.has(id)) v += 500;
      return v;
    }

    // 2. ממלאים את המשבצות הפנויות לפי הזמן
    const order = [...queue].sort((a, b) => slots[a].s - slots[b].s || (slots[a].post === KITCHEN ? -1 : 1));
    for (const i of order) {
      const sl = slots[i];
      while (sl.names.filter(Boolean).length < sl.need) {
        let best = null, bc = Infinity;
        for (const id of present) if (feasible(id, i)) { const v = cost(id, i); if (v < bc) { bc = v; best = id; } }
        if (best) { put(i, best); continue; }
        // 3. אין מי שפנוי: מחליפים שרשרת קצרה — לוחם שתפוס במשמרת אחת (לא נעולה) עובר לכאן, ומישהו אחר נכנס במקומו שם
        let chain = null, cc = Infinity;
        for (const id of present) {
          if (sl.names.includes(id) || banned(sl, id) || (allow[sl.post] && !allow[sl.post].has(id)) || !allowed(cons[id], sl, c, start)) continue;
          const blockers = mine(id).filter(x => clash(x.sl, sl, c));
          if (blockers.length !== 1) continue;
          const j = blockers[0].i;
          if (isFixed(j, id) || slots[j].post === KITCHEN) continue;
          // מנסים: מוציאים אותו מ-j ובודקים
          const kj = slots[j].names.indexOf(id);
          slots[j].names[kj] = '';
          if (feasible(id, i)) {
            sl.names.push(id);
            for (const r of present) if (r !== id && feasible(r, j)) {
              const v = cost(id, i) + cost(r, j);
              if (v < cc) { cc = v; chain = { id, j, r }; }
            }
            sl.names.pop();
          }
          slots[j].names[kj] = id;
        }
        if (chain) { take(chain.j, chain.id); put(i, chain.id); put(chain.j, chain.r); continue; }
        // אין מחליף: מי ששוחרר רק בגלל מנוחה קצרה חוזר למקומו (עדיף מנוחה קצרה עם אזהרה מאשר עמדה ריקה)
        const back = freedBy[i];
        if (back && !sl.names.includes(back) && (keepAny[i] === back || (maxShifts(cons[back]) === Infinity && mine(back).every(x => softOk(x.sl, sl, c))))) {
          put(i, back); kept.push(i); delete freedBy[i]; continue;
        }
        unfilled.push(i);
        break;
      }
    }
    // ניקוי: מחזירים "" במקום חסר, ומאחדים שינויים
    for (const sl of slots) while (sl.names.length > sl.need && sl.names.includes('')) sl.names.splice(sl.names.indexOf(''), 1);
    return { slots, changes: changes.filter(x => x.from !== x.to), unfilled, kept };
  }

  /** לופ: מאיפה ממשיכים — מי שבא אחרי האחרון שעשה את העמדה בלוח הקודם */
  function loopStart(boards, date, post, ids) {
    const prev = (boards || []).filter(b => b && b.date < date && (b.slots || []).some(s => s.post === post))
      .sort((a, b) => a.date < b.date ? -1 : 1).pop();
    if (!prev) return 0;
    const list = prev.slots.filter(s => s.post === post).sort((a, b) => a.s - b.s).flatMap(s => s.names || []);
    for (let r = 0; r < list.length; r++) {
      const j = ids.indexOf(list[list.length - 1 - r]);
      if (j >= 0) return (j + 1 + r) % ids.length;
    }
    return 0;
  }

  /** {post:[id]} -> {post:Set} */
  function allowSets(a) {
    const o = {};
    for (const k in a || {}) if (Array.isArray(a[k])) o[k] = new Set(a[k]);
    return o;
  }

  function variance(a) {
    if (!a.length) return 0;
    const m = a.reduce((x, y) => x + y, 0) / a.length;
    return a.reduce((x, y) => x + (y - m) * (y - m), 0) / a.length;
  }

  /**
   * בודק לוח (גם אחרי עריכה ידנית) ומחזיר אזהרות.
   * כל אזהרה: { level:'bad'|'warn', text, ids:[soldier], slot:index }
   */
  function check(input) {
    const c = cfg(input.settings);
    const start = input.startMin == null ? c.dayStart : input.startMin;
    const base = dayIndex(input.date) * DAY;
    const hist = summarizeHistory(input.history, input.date, input.settings);
    const cons = input.constraints || {};
    const present = new Set(input.present || []);
    const allow = allowSets(input.allow);
    const out = [];
    const per = {};
    const kitOf = {}; // מי תורן מטבח בלוח הזה
    for (const sl of input.slots || []) if (sl.post === KITCHEN) for (const id of sl.names || []) if (id) kitOf[id] = kitchenAfter(sl.e);
    (input.slots || []).forEach((sl, i) => {
      const empty = (sl.need || 0) - (sl.names || []).filter(Boolean).length;
      if ((sl.names || []).some(x => !x) || empty > 0) out.push({ level: 'bad', text: 'משבצת ריקה', slot: i, ids: [] });
      for (const id of sl.names || []) {
        if (!id) continue;
        (per[id] = per[id] || []).push(i);
        if (!present.has(id)) out.push({ level: 'warn', text: 'לא מסומן כנוכח', slot: i, ids: [id] });
        else if (allow[sl.post] && !allow[sl.post].has(id)) out.push({ level: 'warn', text: 'לא מתאים לעמדה (לא מצוות המוצב / לא מורשה)', slot: i, ids: [id] });
        if (sl.post !== KITCHEN && kitchenZone(kitOf[id], sl) !== 'win' && !(cons[id] && cons[id].nightOnly) && hist[id] && hist[id].prevNight && overlapDaily(sl.s, sl.e, c.nightFrom, c.nightTo) > 0)
          out.push({ level: 'warn', text: 'שמר גם בלילה הקודם', slot: i, ids: [id] });
        if (!allowed(cons[id], sl, c, start)) out.push({ level: 'warn', text: cons[id] && cons[id].dayOnly ? 'מסומן "רק יום"' : cons[id] && cons[id].nightOnly ? 'מסומן "רק לילה"' : 'מחוץ לשעות שהוא זמין', slot: i, ids: [id] });
      }
    });
    for (const id in per) {
      const mx = maxShifts(cons[id]);
      if (mx < Infinity) {
        const g = per[id].filter(i => input.slots[i].post !== KITCHEN);
        const k = per[id].find(i => input.slots[i].post === KITCHEN);
        if (k != null) out.push({ level: 'warn', text: 'מסומן "פעם אחת" — לא תורן מטבח', slot: k, ids: [id] });
        if (g.length > mx) out.push({ level: 'warn', text: mx === 0 ? 'כבר שמר (פעם אחת) בסידור של אתמול' : 'מסומן "פעם אחת" — משובץ ' + g.length + ' פעמים', slot: g[mx], ids: [id] });
      }
      const list = per[id].map(i => input.slots[i]).map((sl, j) => ({ sl, i: per[id][j] })).sort((a, b) => a.sl.s - b.sl.s);
      const h = hist[id];
      let prevEnd = h ? h.lastEnd - base : -Infinity, freeAt = h ? h.freeAt - base : -Infinity;
      let kit = null, kitWin = false;
      for (const { sl, i } of list) {
        const kz = sl.post === KITCHEN ? null : kitchenZone(kit, sl);
        if (sl.post === KITCHEN && h && h.kYest) out.push({ level: 'warn', text: 'היה תורן מטבח גם אתמול', slot: i, ids: [id] });
        if (kz === 'win' && !kitWin) { // 22:00–00:00 אחרי המטבח — מותר
          kitWin = true;
          if (sl.s < prevEnd && sl.s >= kit.ke) out.push({ level: 'bad', text: 'שומר בשתי עמדות באותו זמן', slot: i, ids: [id] });
        } else if (kz) out.push({ level: 'warn', text: 'תורן מטבח — אחרי המטבח שומר רק 22:00–00:00, ואז 8 שעות מנוחה', slot: i, ids: [id] });
        else if (sl.s >= prevEnd && sl.s < freeAt) out.push({ level: 'warn', text: 'צריך מנוחה ארוכה אחרי חמ״ל (פנוי מ-' + fmt(freeAt) + ')', slot: i, ids: [id] });
        else if (sl.s < prevEnd) out.push({ level: 'bad', text: sl.post === KITCHEN ? 'שומר בזמן התורנות' : 'שומר בשתי עמדות באותו זמן', slot: i, ids: [id] });
        else if (sl.post === KITCHEN && sl.s - prevEnd < kitchenRest(sl.s, c)) out.push({ level: 'warn', text: 'שמר אחרי 00:00 בלילה שלפני התורנות', slot: i, ids: [id] });
        else if (sl.s - prevEnd < c.minRest) out.push({ level: 'warn', text: 'מנוחה של ' + fmtDur(sl.s - prevEnd) + ' בלבד', slot: i, ids: [id] });
        prevEnd = Math.max(prevEnd, sl.e);
        freeAt = Math.max(freeAt, sl.e + (+sl.rest || 0));
        if (sl.post === KITCHEN) kit = kitchenAfter(sl.e);
      }
    }
    return out;
  }

  function fmtDur(m) {
    const h = Math.floor(m / 60), r = m % 60;
    return (h ? h + ' ש׳' : '') + (h && r ? ' ' : '') + (r ? r + ' ד׳' : '') || '0';
  }

  /** סטטיסטיקה להצגה: לכל לוחם בחלון הזמן (כולל לוח נוסף אופציונלי) */
  function stats(boards, untilDate, settings, extra) {
    const all = (boards || []).filter(b => b.status === 'published' && b.date !== (extra && extra.date));
    if (extra) all.push(Object.assign({}, extra, { status: 'published' }));
    return summarizeHistory(all, addDays(untilDate, 1), settings);
  }

  /* ---------- זיהוי שמות מרשימה מודבקת ---------- */

  // מנקה טקסט: גרשיים, סימנים, ספרות, אימוג'ים → מילים בעברית/אנגלית
  function words(t) {
    return String(t || '')
      .replace(/[׳'`´"״]/g, '')
      .replace(/[^֐-׿a-zA-Z\s]/g, ' ')
      .split(/\s+/).filter(Boolean);
  }

  /**
   * מקבל טקסט חופשי (למשל הודעת וואטסאפ) ורשימת לוחמים, ומחזיר מי זוהה.
   * לוחם מזוהה אם כל המילים של השם שלו מופיעות באותה שורה (בכל סדר).
   * אם בשורה זוהו גם "כהן" וגם "כהן משה" — נשאר רק השם הארוך.
   * מחזיר { ids:[...], unknown:[שורות שלא זוהה בהן אף אחד] }
   */
  function matchNames(text, soldiers) {
    const variants = soldiers.map(s => {
      const name = String(s.name || '');
      const paren = /\(([^)]+)\)/.exec(name);
      const base = words(name.replace(/\([^)]*\)/g, ' '));
      const list = [base];
      if (paren) { // "לוי יהונתן (יוני)" → גם "לוי יוני"
        const alt = words(paren[1]);
        if (base.length > 1 && alt.length) list.push(base.slice(0, -1).concat(alt));
      }
      return { id: s.id, list: list.filter(v => v.length) };
    });
    const ids = new Set(), unknown = [];
    for (const raw of String(text || '').split(/\n/)) {
      // מורידים "צוות X" (כותרות), חותמות זמן של וואטסאפ ושם השולח
      let line = raw.replace(/^\s*\[[^\]]*\]\s*[^:]{0,40}:\s*/, '').replace(/צוות\s+\S+/g, ' ');
      const w = new Set(words(line));
      if (!w.size) continue;
      const hits = [];
      for (const v of variants) {
        const m = v.list.find(ws => ws.every(x => w.has(x)));
        if (m) hits.push({ id: v.id, ws: m });
      }
      const keep = hits.filter(h => !hits.some(o => o !== h && o.ws.length > h.ws.length && h.ws.every(x => o.ws.includes(x))));
      keep.forEach(h => ids.add(h.id));
      if (!keep.length && /[֐-׿]{2,}/.test(line)) unknown.push(raw.trim());
    }
    return { ids: [...ids], unknown };
  }

  const api = { KITCHEN, kitchenRest, matchNames, DEFAULT_SETTINGS, hm, fmt, fmtDur, dayIndex, addDays, overlapDaily, buildSlots, summarizeHistory, schedule, check, stats, allowed, maxShifts, kitchenAfter, kitchenZone, clash, repair, cfg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Scheduler = api;
})(typeof self !== 'undefined' ? self : this);
