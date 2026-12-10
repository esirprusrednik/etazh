// События банды: встречи, сабантуи к праздникам, дни рождения и другие важные дела.
// Создать может любой член банды. Остальные отвечают «Иду / Может быть / Не смогу».
// Изменить или отменить может автор или владелец банды. Если поменялись дата, время или место —
// тем, кто идёт или думает, приходит пуш, и сутки висит пункт «Изменилось» в сводке «Этажа».
// Утром в день события — напоминание тем, кто идёт или думает.
// Совместное событие: при создании можно позвать ещё одну банду — она видит событие у себя и тоже отвечает «иду».
// Прошедшие события хранятся ещё 7 дней (чтобы было видно «как сходили»), потом удаляются.

const { OFF } = require('./holidays');

const KINDS = {
  meet: { emoji: '🤝', name: 'Встреча' },
  party: { emoji: '🎉', name: 'Сабантуй' },
  bday: { emoji: '🎂', name: 'День рождения' },
  holiday: { emoji: '🎆', name: 'Праздник' },
  lunch: { emoji: '🍕', name: 'Обед или ужин' },
  sport: { emoji: '⚽', name: 'Спорт' },
  work: { emoji: '📌', name: 'Важное по работе' },
  other: { emoji: '✨', name: 'Другое' }
};
const RSVP = ['yes', 'maybe', 'no'];
const MAX_UPCOMING = 20;      // будущих событий в банде одновременно
const PER_DAY = 10;           // создать событий в день одному человеку
const KEEP_DAYS = 7;
const AHEAD_DAYS = 366;
// Профессиональные и просто любимые даты, которых нет среди выходных
const EXTRA_DATES = { '05-07': 'День радио — праздник связистов', '09-13': 'День программиста', '12-25': 'Католическое Рождество', '04-01': 'День смеха' };

function register(ctx) {
  const { db, q, route, requireUser, bad, U, isMember, gangMembers, notify, fireAndForget, HttpError, rateLimit, readProfile, onEvent, config } = ctx;

  db.exec(`
  CREATE TABLE IF NOT EXISTS gang_events (
    id INTEGER PRIMARY KEY,
    gang_id INTEGER NOT NULL REFERENCES gangs(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL, title TEXT NOT NULL, day TEXT NOT NULL, time TEXT, place TEXT, note TEXT,
    at INTEGER NOT NULL, reminded INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS gang_events_gang ON gang_events(gang_id, day);
  CREATE TABLE IF NOT EXISTS gang_event_rsvp (
    event_id INTEGER NOT NULL REFERENCES gang_events(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    answer TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (event_id, user_id)
  );
  -- Что поменялось или отменилось — для сводки «Этажа». Живёт сутки, видит только тот, кто собирался
  CREATE TABLE IF NOT EXISTS gang_event_notes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id INTEGER NOT NULL, gang_id INTEGER NOT NULL REFERENCES gangs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (user_id, event_id)
  );
  `);
  try { db.exec('ALTER TABLE gang_events ADD COLUMN guest_gang_id INTEGER REFERENCES gangs(id) ON DELETE SET NULL'); } catch {}
  // Гости по ссылке: организатор включает это для события сам. Гость — человек без аккаунта: оставляет только имя,
  // видит, что за событие и сколько человек идёт (без имён), и попадает в список. В базе: имя и хеш случайного ключа
  // из его браузера (чтобы он мог отказаться). Всё стирается через день после события
  try { db.exec('ALTER TABLE gang_events ADD COLUMN open_guests INTEGER NOT NULL DEFAULT 0'); } catch {}
  // Кому событие: список id, выбранный автором. Пусто (старые события) — видит банда-хозяйка
  try { db.exec('ALTER TABLE gang_events ADD COLUMN aud TEXT'); } catch {}
  // Иконка события — ключ из готового набора (атлас public/art/gev.webp, порядок тот же, что в GEV_ICONS на клиенте)
  try { db.exec('ALTER TABLE gang_events ADD COLUMN icon TEXT'); } catch {}
  const ICONS = ['coffee', 'lunch', 'pizza', 'clink', 'cake', 'gift', 'popper', 'tree', 'bowling', 'mic', 'film', 'games', 'dice', 'ball', 'pingpong', 'run', 'bike', 'tent', 'car', 'plane', 'books', 'work', 'trophy', 'friends'];
  const cleanIcon = (v) => { const t = String(v || '').trim(); if (!t) return null; if (!ICONS.includes(t)) throw bad('Выбери иконку из набора.'); return t; };
  const audOf = (e) => { if (!e.aud) return null; try { const a = JSON.parse(e.aud); return Array.isArray(a) ? a : null; } catch { return null; } };
  db.exec(`
  CREATE TABLE IF NOT EXISTS gevent_links (token_hash TEXT PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES gang_events(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS gevent_visitors (
    id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES gang_events(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL, name TEXT NOT NULL, via_user INTEGER, user_id INTEGER, at INTEGER NOT NULL,
    UNIQUE (event_id, key_hash)
  );
  `);
  const MAX_VISITORS = 30;
  const visitorsOf = (eid) => q('SELECT v.id, v.name, v.user_id, u.nick FROM gevent_visitors v LEFT JOIN users u ON u.id = v.user_id WHERE v.event_id = ? ORDER BY v.at').all(eid);
  const NOTE_TTL = 864e5;
  // Кто видит событие: члены банды-хозяйки и банды-гостьи. Для пушей и ссылок — «своя» банда человека
  const sees = (e, uid) => { const a = audOf(e); return a ? e.user_id === uid || a.includes(uid) : isMember(e.gang_id, uid) || (!!e.guest_gang_id && isMember(e.guest_gang_id, uid)); };
  const gangOf = (e, uid) => (isMember(e.gang_id, uid) ? e.gang_id : e.guest_gang_id);
  const gname = (id) => (q('SELECT name FROM gangs WHERE id = ?').get(id) || {}).name || '';
  const chatBoth = (e, uid, text) => { if (audOf(e)) return; const t = U.now(); for (const gid of [e.gang_id, e.guest_gang_id].filter(Boolean)) q('INSERT INTO messages (gang_id, user_id, type, text, at) VALUES (?, ?, ?, ?, ?)').run(gid, uid, 'text', text, t); };
  const note = (ids, e, kind, text) => {
    const st = q('INSERT OR REPLACE INTO gang_event_notes (user_id, event_id, gang_id, kind, title, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const id of ids) st.run(id, e.id, gangOf(e, id) || e.gang_id, kind, e.title, text, U.now());
  };
  const whenOf = (day, time) => `${day.slice(8)}.${day.slice(5, 7)}${time ? ' в ' + time : ''}`;

  const today = () => U.msk().day;
  const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const daysTo = (day) => Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 864e5);
  const lookOf = (r) => { try { return JSON.parse(r.look || '{}'); } catch { return {}; } };

  function clean(s, max) {
    const t = U.cleanText(s || '', max);
    const prob = t && U.moderationProblem(t);
    if (prob) throw bad(prob);
    return t;
  }

  function view(e, uid, ownerId) {
    const rs = q('SELECT r.user_id, r.answer, u.nick, u.look FROM gang_event_rsvp r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.at').all(e.id);
    const author = e.user_id ? q('SELECT nick FROM users WHERE id = ?').get(e.user_id) : null;
    const k = KINDS[e.kind] || KINDS.other;
    const mine = rs.find((r) => r.user_id === uid);
    return {
      id: e.id, kind: e.kind, icon: ICONS.includes(e.icon) ? e.icon : null, emoji: k.emoji, kindName: k.name, title: e.title, day: e.day, time: e.time, place: e.place || '', note: e.note || '',
      inDays: daysTo(e.day), past: e.day < today(),
      aud: audOf(e) ? audOf(e).length : null,
      host: { id: e.gang_id, name: audOf(e) ? '' : gname(e.gang_id) }, guest: e.guest_gang_id ? { id: e.guest_gang_id, name: gname(e.guest_gang_id) } : null,
      author: author ? author.nick : 'удалённый аккаунт', mine: e.user_id === uid, canCancel: e.user_id === uid || ownerId === uid, canEdit: (e.user_id === uid || ownerId === uid) && e.day >= today(),
      my: mine ? mine.answer : null,
      yes: rs.filter((r) => r.answer === 'yes').map((r) => ({ id: r.user_id, nick: r.nick, look: lookOf(r) })),
      maybe: rs.filter((r) => r.answer === 'maybe').map((r) => r.nick),
      no: rs.filter((r) => r.answer === 'no').length,
      openGuests: !!e.open_guests, visitors: visitorsOf(e.id).map((v) => ({ id: v.id, name: v.nick || v.name }))
    };
  }

  const gangOr404 = (gid, uid) => {
    const g = q('SELECT * FROM gangs WHERE id = ? AND hidden = 0').get(Number(gid));
    if (!g || !isMember(g.id, uid)) throw new HttpError(404, 'Банда не найдена.');
    return g;
  };

  // Подсказки: дни рождения банды и праздники в ближайшие три недели, по которым ещё нет события
  function suggestions(g) {
    const t = today();
    const out = [];
    const taken = new Set(q('SELECT day FROM gang_events WHERE gang_id = ? AND day >= ?').all(g.id, t).map((r) => r.day));
    for (const m of gangMembers(g.id)) {
      const p = readProfile(m.profile);
      if (!p.showBday || !/^\d{2}\.\d{2}$/.test(p.bday || '')) continue;
      for (const y of [Number(t.slice(0, 4)), Number(t.slice(0, 4)) + 1]) {
        const day = `${y}-${p.bday.slice(3, 5)}-${p.bday.slice(0, 2)}`;
        const n = daysTo(day);
        if (n >= 0 && n <= 21) { if (!taken.has(day)) out.push({ kind: 'bday', day, title: `ДР: ${m.nick}`, hint: `${m.nick} — ${n === 0 ? 'сегодня' : n === 1 ? 'завтра' : `через ${n} дн.`}` }); break; }
      }
    }
    const seen = new Set();
    for (let i = 0; i <= 21; i++) {
      const day = addDays(t, i);
      const name = OFF[day] || EXTRA_DATES[day.slice(5)];
      if (!name || /^перенос/i.test(name)) continue;
      const short = name.replace(/\s*\(.*\)$/, '');
      if (seen.has(short)) continue;
      seen.add(short);
      // Сабантуй — в последний рабочий день перед праздником (если праздник выпал на выходной)
      let party = day;
      for (let k = 1; k <= 7; k++) {
        const d = addDays(day, -k);
        if (d < t) break;
        const dow = new Date(d + 'T00:00:00Z').getUTCDay();
        if (dow >= 1 && dow <= 5 && !OFF[d]) { party = d; break; }
      }
      if (taken.has(party)) continue;
      out.push({ kind: OFF[day] ? 'holiday' : 'party', day: party, title: `Сабантуй: ${short}`, hint: `${short} — ${day.slice(8)}.${day.slice(5, 7)}` });
    }
    return out.slice(0, 6);
  }

  route('GET', '/api/gangs/:id/gevents', async (req, body, query, params) => {
    const u = requireUser(req);
    const g = gangOr404(params.id, u.id);
    const rows = q('SELECT * FROM gang_events WHERE (gang_id = ? OR guest_gang_id = ?) AND day >= ? ORDER BY day ASC, COALESCE(time, \'99:99\') ASC').all(g.id, g.id, addDays(today(), -KEEP_DAYS));
    const items = rows.map((e) => view(e, u.id, e.gang_id === g.id ? g.owner_id : null));
    return {
      upcoming: items.filter((e) => !e.past), past: items.filter((e) => e.past).reverse().slice(0, 3),
      kinds: Object.entries(KINDS).map(([id, k]) => ({ id, ...k })), suggestions: suggestions(g)
    };
  });

  route('GET', '/api/my/gevents', async (req) => {
    const u = requireUser(req);
    const rows = q('SELECT * FROM gang_events WHERE day >= ? ORDER BY day ASC, COALESCE(time, \'99:99\') ASC').all(addDays(today(), -KEEP_DAYS)).filter((e) => sees(e, u.id));
    const owner = (e) => (audOf(e) ? null : (q('SELECT owner_id FROM gangs WHERE id = ?').get(e.gang_id) || {}).owner_id);
    const items = rows.map((e) => view(e, u.id, owner(e)));
    const g = ctx.myGangs ? ctx.myGangs(u.id)[0] : null;
    return {
      upcoming: items.filter((e) => !e.past), past: items.filter((e) => e.past).reverse().slice(0, 3),
      kinds: Object.entries(KINDS).map(([id, k]) => ({ id, ...k })), suggestions: g ? suggestions(g) : []
    };
  });
  // Событие для выбранных своих. to — id; не передали — все свои. Остальных автор зовёт ссылкой (guests)
  route('POST', '/api/my/gevents', async (req, body) => {
    const u = requireUser(req);
    const mine = new Set(ctx.circle(u.id));
    const aud = Array.isArray(body.to) ? [...new Set(body.to.map(Number))].filter((id) => mine.has(id)) : [...mine];
    const g = q('SELECT * FROM gangs WHERE id = ?').get(ctx.boxGang(u.id));
    return createEvent(u, g, { ...body, guest: null }, aud);
  });
  route('POST', '/api/gangs/:id/gevents', async (req, body, query, params) => {
    const u = requireUser(req);
    return createEvent(u, gangOr404(params.id, u.id), body, null);
  });
  function createEvent(u, g, body, aud) {
    rateLimit('gevent:' + u.id, PER_DAY, 24 * 3600e3);
    const kind = KINDS[body.kind] ? body.kind : 'other';
    const title = clean(body.title, 60);
    if (title.length < 3) throw bad('Как назовём событие?');
    const day = String(body.day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(Date.parse(day))) throw bad('Выбери дату.');
    if (day < today()) throw bad('Эта дата уже прошла.');
    if (daysTo(day) > AHEAD_DAYS) throw bad('Не дальше чем на год вперёд.');
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(body.time || '') ? body.time : null;
    const place = clean(body.place, 60) || null;
    const note = clean(body.note, 300) || null;
    const guest = Number(body.guest) && Number(body.guest) !== g.id ? q('SELECT * FROM gangs WHERE id = ? AND hidden = 0').get(Number(body.guest)) : null;
    if (body.guest && Number(body.guest) !== g.id && (!guest || (guest.company || 'mts') !== (g.company || 'mts'))) throw bad('Такой банды нет.');
    if (aud && q('SELECT COUNT(*) AS n FROM gang_events WHERE user_id = ? AND day >= ?').get(u.id, today()).n >= MAX_UPCOMING) throw bad(`У тебя уже ${MAX_UPCOMING} будущих событий — хватит планов.`);
    if (!aud && q('SELECT COUNT(*) AS n FROM gang_events WHERE gang_id = ? AND day >= ?').get(g.id, today()).n >= MAX_UPCOMING) throw bad(`В банде уже ${MAX_UPCOMING} будущих событий — хватит планов, пора отдыхать.`);
    cleanIcon(body.icon);
    const t = U.now();
    const id = Number(q('INSERT INTO gang_events (gang_id, user_id, kind, title, day, time, place, note, at, guest_gang_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(g.id, u.id, kind, title, day, time, place, note, t, guest ? guest.id : null).lastInsertRowid);
    q('INSERT INTO gang_event_rsvp (event_id, user_id, answer, at) VALUES (?, ?, ?, ?)').run(id, u.id, 'yes', t);
    const icon = cleanIcon(body.icon);
    if (icon) q('UPDATE gang_events SET icon = ? WHERE id = ?').run(icon, id);
    const k = KINDS[kind];
    if (aud) {
      q('UPDATE gang_events SET aud = ?, open_guests = ? WHERE id = ?').run(JSON.stringify(aud), body.guests ? 1 : 0, id);
      fireAndForget(notify(aud, { title: `${k.emoji} ${title}`, body: `${day.slice(8)}.${day.slice(5, 7)}${time ? ' в ' + time : ''}${place ? ' · ' + place : ''} — ${u.nick} зовёт`, url: '/#near', tag: `gevent-${id}` }));
      if (onEvent) onEvent('gang_event', u.id);
      return { id, event: view(q('SELECT * FROM gang_events WHERE id = ?').get(id), u.id, null) };
    }
    const when = `${day.slice(8)}.${day.slice(5, 7)}${time ? ' в ' + time : ''}`;
    q('INSERT INTO messages (gang_id, user_id, type, text, at) VALUES (?, ?, ?, ?, ?)').run(g.id, u.id, 'text', `${k.emoji} Событие: «${title}» — ${when}${guest ? ` вместе с бандой «${guest.name}»` : ''}. Отметься в «Событиях» выше`, t);
    const others = gangMembers(g.id).filter((m) => m.id !== u.id).map((m) => m.id);
    fireAndForget(notify(others, { title: `${k.emoji} ${g.name}: ${title}`, body: `${when}${place ? ' · ' + place : ''} — ${u.nick} зовёт${guest ? ` вместе с «${guest.name}»` : ''}`, url: `/#gang/${g.id}`, tag: `gevent-${id}` }));
    if (guest) {
      q('INSERT INTO messages (gang_id, user_id, type, text, at) VALUES (?, ?, ?, ?, ?)').run(guest.id, u.id, 'text', `${k.emoji} Банда «${g.name}» зовёт вас: «${title}» — ${when}. Отметься в «Событиях» выше`, t);
      const gm = gangMembers(guest.id).filter((m) => m.id !== u.id && !others.includes(m.id)).map((m) => m.id);
      fireAndForget(notify(gm, { title: `${k.emoji} «${g.name}» зовёт вашу банду`, body: `${title} — ${when}${place ? ' · ' + place : ''}`, url: `/#gang/${guest.id}`, tag: `gevent-${id}` }));
    }
    if (onEvent) onEvent('gang_event', u.id);
    return { id, event: view(q('SELECT * FROM gang_events WHERE id = ?').get(id), u.id, g.owner_id) };
  }

  const eventOr404 = (id, uid) => {
    const e = q('SELECT * FROM gang_events WHERE id = ?').get(Number(id));
    if (!e || !sees(e, uid)) throw new HttpError(404, 'Событие не найдено.');
    return e;
  };

  route('POST', '/api/gevents/:id/rsvp', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    if (e.day < today()) throw bad('Событие уже прошло.');
    if (!RSVP.includes(body.answer)) throw bad('Иду, может быть или не смогу?');
    const was = q('SELECT answer FROM gang_event_rsvp WHERE event_id = ? AND user_id = ?').get(e.id, u.id);
    if (was && was.answer === body.answer) q('DELETE FROM gang_event_rsvp WHERE event_id = ? AND user_id = ?').run(e.id, u.id);
    else q('INSERT OR REPLACE INTO gang_event_rsvp (event_id, user_id, answer, at) VALUES (?, ?, ?, ?)').run(e.id, u.id, body.answer, U.now());
    // Автору — пуш, когда кто-то идёт (не чаще одного на событие в час, тег перезаписывает)
    if (body.answer === 'yes' && e.user_id && e.user_id !== u.id && !(was && was.answer === 'yes')) {
      fireAndForget(notify([e.user_id], { title: e.title, body: `${u.nick} ${U.g(u.look, 'идёт', 'идёт')}`, url: `/#gang/${e.gang_id}`, tag: `gevent-yes-${e.id}` }));
    }
    const g = q('SELECT owner_id FROM gangs WHERE id = ?').get(e.gang_id);
    return { event: view(e, u.id, g ? g.owner_id : null) };
  });

  route('POST', '/api/gevents/:id/cancel', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    const g = q('SELECT * FROM gangs WHERE id = ?').get(e.gang_id);
    if (e.user_id !== u.id && (!g || g.owner_id !== u.id)) throw bad('Отменить может автор события или владелец банды.');
    const going = q("SELECT user_id FROM gang_event_rsvp WHERE event_id = ? AND answer IN ('yes', 'maybe') AND user_id != ?").all(e.id, u.id).map((r) => r.user_id);
    q('DELETE FROM gang_events WHERE id = ?').run(e.id);
    if (e.day >= today()) {
      note(going, e, 'cancel', `${u.nick} ${U.g(u.look, 'отменил', 'отменила')} — было ${whenOf(e.day, e.time)}`);
      chatBoth(e, u.id, `Отменено: «${e.title}» (${e.day.slice(8)}.${e.day.slice(5, 7)})`);
      for (const id of going) fireAndForget(notify([id], { title: `Отменено: ${e.title}`, body: `${u.nick} ${U.g(u.look, 'отменил', 'отменила')} событие`, url: `/#gang/${gangOf(e, id) || e.gang_id}`, tag: `gevent-${e.id}` }));
    }
    return { ok: true };
  });

  // Каких банд можно позвать на совместное событие: все видимые, кроме своей
  route('GET', '/api/gangs/:id/gevent-guests', async (req, body, query, params) => {
    const u = requireUser(req);
    const g = gangOr404(params.id, u.id);
    const rows = q(`SELECT g.id, g.name, (SELECT COUNT(*) FROM gang_members m WHERE m.gang_id = g.id) AS n FROM gangs g WHERE g.hidden = 0 AND g.id != ? AND g.company = ? ORDER BY n DESC, g.name LIMIT 100`).all(g.id, g.company || 'mts');
    return { items: rows.map((r) => ({ id: r.id, name: r.name, members: r.n })) };
  });

  // Изменить событие. Важные правки (дата, время, место) — пуш и пункт в сводке тем, кто идёт или думает
  route('POST', '/api/gevents/:id/edit', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    return editEvent(u, e, body);
  });
  function editEvent(u, e, body) {
    const g = q('SELECT * FROM gangs WHERE id = ?').get(e.gang_id);
    if (e.user_id !== u.id && (!g || g.owner_id !== u.id)) throw bad('Изменить может автор события или владелец банды.');
    if (e.day < today()) throw bad('Событие уже прошло.');
    const kind = KINDS[body.kind] ? body.kind : e.kind;
    const title = clean(body.title ?? e.title, 60);
    if (title.length < 3) throw bad('Как назовём событие?');
    const day = String(body.day || e.day);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(Date.parse(day))) throw bad('Выбери дату.');
    if (day < today()) throw bad('Эта дата уже прошла.');
    if (daysTo(day) > AHEAD_DAYS) throw bad('Не дальше чем на год вперёд.');
    const time = body.time === undefined ? e.time : /^([01]\d|2[0-3]):[0-5]\d$/.test(body.time || '') ? body.time : null;
    const place = body.place === undefined ? e.place : clean(body.place, 60) || null;
    const noteText = body.note === undefined ? e.note : clean(body.note, 300) || null;
    const changes = [];
    if (day !== e.day || (time || null) !== (e.time || null)) changes.push(`теперь ${whenOf(day, time)}`);
    if ((place || null) !== (e.place || null)) changes.push(place ? `место: ${place}` : 'место уточнят');
    if (body.icon !== undefined) q('UPDATE gang_events SET icon = ? WHERE id = ?').run(cleanIcon(body.icon), e.id);
    q('UPDATE gang_events SET kind = ?, title = ?, day = ?, time = ?, place = ?, note = ?, reminded = CASE WHEN ? != day THEN 0 ELSE reminded END WHERE id = ?')
      .run(kind, title, day, time, place, noteText, day, e.id);
    const fresh = q('SELECT * FROM gang_events WHERE id = ?').get(e.id);
    if (changes.length) {
      const text = changes.join(' · ');
      const going = q("SELECT user_id FROM gang_event_rsvp WHERE event_id = ? AND answer IN ('yes', 'maybe') AND user_id != ?").all(e.id, u.id).map((r) => r.user_id);
      note(going, fresh, 'edit', text);
      chatBoth(e, u.id, `Изменилось: «${title}» — ${text}`);
      const k = KINDS[kind] || KINDS.other;
      for (const id of going) fireAndForget(notify([id], { title: `${k.emoji} Изменилось: ${title}`, body: `${text} — ${u.nick}`, url: `/#gang/${gangOf(e, id) || e.gang_id}`, tag: `gevent-${e.id}` }));
    }
    return { event: view(fresh, u.id, g ? g.owner_id : null), notified: changes.length > 0 };
  }

  // Для сводки «Этажа»: на что ты не ответил, что у тебя сегодня-завтра, что поменялось или отменилось
  function pending(uid) {
    const t = today(), soon = addDays(t, 14), tomorrow = addDays(t, 1);
    const rows = q(`SELECT e.*, g.name AS gname, g.hidden AS ghidden, r.answer FROM gang_events e JOIN gangs g ON g.id = e.gang_id
                    LEFT JOIN gang_event_rsvp r ON r.event_id = e.id AND r.user_id = ?
                    WHERE e.day >= ? AND e.day <= ? ORDER BY e.day, COALESCE(e.time, '99:99')`).all(uid, t, soon)
      .filter((e) => (audOf(e) || !e.ghidden) && sees(e, uid));
    const now = U.msk().hhmm;
    const out = [], seen = new Set();
    for (const e of rows) {
      if (e.day === t && e.time && e.time < now) continue; // уже началось
      const k = KINDS[e.kind] || KINDS.other;
      const rel = e.day === t ? 'сегодня' : e.day === tomorrow ? 'завтра' : whenOf(e.day, null);
      const tail = [rel, e.time, e.place].filter(Boolean).join(' · ');
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const my = gangOf(e, uid);
      const label = audOf(e) ? 'Свои' : my === e.gang_id ? e.gname : `${gname(my)} + ${e.gname}`;
      if (!e.answer && e.user_id !== uid) out.push({ type: 'ask', event: e, gname: label, gang: my, kindName: k.name, tail });
      else if ((e.answer === 'yes' || e.answer === 'maybe') && e.day <= tomorrow) out.push({ type: 'soon', event: e, gname: label, gang: my, tail, maybe: e.answer === 'maybe' });
    }
    const notes = q('SELECT n.*, g.name AS gname FROM gang_event_notes n JOIN gangs g ON g.id = n.gang_id WHERE n.user_id = ? AND n.at > ? ORDER BY n.at DESC').all(uid, U.now() - NOTE_TTL);
    return { events: out, notes };
  }

  // Утреннее напоминание в день события — тем, кто идёт или думает
  function remind() {
    const m = U.msk();
    if (m.hour < 9) return;
    for (const e of q('SELECT e.*, g.name AS gname FROM gang_events e JOIN gangs g ON g.id = e.gang_id WHERE e.day = ? AND e.reminded = 0').all(m.day)) {
      q('UPDATE gang_events SET reminded = 1 WHERE id = ?').run(e.id);
      const ids = q("SELECT user_id FROM gang_event_rsvp WHERE event_id = ? AND answer IN ('yes', 'maybe')").all(e.id).map((r) => r.user_id);
      const k = KINDS[e.kind] || KINDS.other;
      if (ids.length) fireAndForget(notify(ids, { title: `${k.emoji} Сегодня: ${e.title}`, body: `${e.gname}${e.time ? ' · ' + e.time : ''}${e.place ? ' · ' + e.place : ''}`, url: `/#gang/${e.gang_id}`, tag: `gevent-${e.id}` }));
    }
  }
  setInterval(() => { try { remind(); } catch (err) { console.error('gevents', err); } }, 5 * 60e3).unref();

  // ---------- Гости по ссылке ----------
  const canManage = (e, uid) => e.user_id === uid || (q('SELECT owner_id FROM gangs WHERE id = ?').get(e.gang_id) || {}).owner_id === uid;
  const fresh = (e, uid) => view(q('SELECT * FROM gang_events WHERE id = ?').get(e.id), uid, (q('SELECT owner_id FROM gangs WHERE id = ?').get(e.gang_id) || {}).owner_id);
  route('POST', '/api/gevents/:id/guests', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    if (!canManage(e, u.id)) throw bad('Включить гостей может автор события или владелец банды.');
    q('UPDATE gang_events SET open_guests = ? WHERE id = ?').run(body.on ? 1 : 0, e.id);
    // Выключили — старые ссылки перестают работать; уже записавшиеся гости остаются в списке
    if (!body.on) q('DELETE FROM gevent_links WHERE event_id = ?').run(e.id);
    return { event: fresh(e, u.id) };
  });
  // Личная ссылка на событие: работает до конца дня события
  route('POST', '/api/gevents/:id/link', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    if (!e.open_guests) throw bad('Для этого события гости по ссылке выключены.');
    if (e.day < today()) throw bad('Событие уже прошло.');
    rateLimit('gev-link:' + u.id, 20, 864e5);
    const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const token = Array.from(require('node:crypto').randomBytes(12), (b) => ABC[b % ABC.length]).join('');
    q('INSERT INTO gevent_links (token_hash, event_id, user_id, expires_at) VALUES (?, ?, ?, ?)').run(U.sha256(token), e.id, u.id, Date.parse(addDays(e.day, 1) + 'T00:00:00Z') + 21 * 3600e3);
    return { link: `${config.baseUrl}/e/${token}` };
  });
  route('POST', '/api/gevents/:id/visitors/:vid/remove', async (req, body, query, params) => {
    const u = requireUser(req);
    const e = eventOr404(params.id, u.id);
    if (!canManage(e, u.id)) throw bad('Убрать гостя может автор события или владелец банды.');
    q('DELETE FROM gevent_visitors WHERE id = ? AND event_id = ?').run(Number(params.vid), e.id);
    return { event: fresh(e, u.id) };
  });
  // Дальше — без входа. Отдаём минимум: что, когда, где, кто зовёт (ник) и сколько человек идёт
  const byToken = (t) => {
    const l = /^[A-Za-z0-9]{12}$/.test(String(t)) ? q('SELECT * FROM gevent_links WHERE token_hash = ? AND expires_at > ?').get(U.sha256(String(t).toUpperCase()), U.now()) : null;
    const e = l ? q('SELECT * FROM gang_events WHERE id = ?').get(l.event_id) : null;
    if (!e || !e.open_guests) throw new HttpError(404, 'Приглашение на событие больше не работает — попроси новую ссылку.');
    return { l, e };
  };
  const keyHash = (k) => (/^[A-Za-z0-9_-]{16,64}$/.test(String(k || '')) ? U.sha256('gev:' + k) : null);
  function publicView(l, e, kh) {
    const g = q('SELECT * FROM gangs WHERE id = ?').get(e.gang_id) || {};
    const from = q('SELECT nick FROM users WHERE id = ?').get(l.user_id);
    const k = KINDS[e.kind] || KINDS.other;
    const mine = kh ? q('SELECT name FROM gevent_visitors WHERE event_id = ? AND key_hash = ?').get(e.id, kh) : null;
    return {
      event: { kind: e.kind, icon: ICONS.includes(e.icon) ? e.icon : null, emoji: k.emoji, kindName: k.name, title: e.title, day: e.day, time: e.time, place: e.place || '', inDays: daysTo(e.day) },
      gang: { id: g.id, name: g.name || '', color: g.color, ...U.crestPub(g) }, from: from ? from.nick : null,
      going: q("SELECT COUNT(*) AS n FROM gang_event_rsvp WHERE event_id = ? AND answer = 'yes'").get(e.id).n + q('SELECT COUNT(*) AS n FROM gevent_visitors WHERE event_id = ?').get(e.id).n,
      mine: mine ? mine.name : null
    };
  }
  route('GET', '/api/event-invite/:token', async (req, body, query, params) => {
    rateLimit('gev-view:' + (req.ip || ''), 120, 3600e3);
    const { l, e } = byToken(params.token);
    return publicView(l, e, keyHash(query.key));
  });
  route('POST', '/api/event-invite/:token/go', async (req, body, query, params) => {
    rateLimit('gev-go:' + (req.ip || ''), 12, 3600e3);
    const { l, e } = byToken(params.token);
    const kh = keyHash(body.key);
    if (!kh) throw bad('Не получилось записать — обнови страницу и попробуй ещё раз.');
    if (!body.consent) throw bad('Отметь согласие: без него имя записать нельзя.');
    const name = clean(body.name, 30);
    if (name.length < 2) throw bad('Как тебя записать? Имя — хотя бы две буквы.');
    const prob = U.moderationProblem(name);
    if (prob) throw bad(prob);
    const had = q('SELECT id FROM gevent_visitors WHERE event_id = ? AND key_hash = ?').get(e.id, kh);
    if (!had && q('SELECT COUNT(*) AS n FROM gevent_visitors WHERE event_id = ?').get(e.id).n >= MAX_VISITORS) throw bad('Гостей уже слишком много — напиши тому, кто позвал.');
    if (had) q('UPDATE gevent_visitors SET name = ? WHERE id = ?').run(name, had.id);
    else {
      q('INSERT INTO gevent_visitors (event_id, key_hash, name, via_user, at) VALUES (?, ?, ?, ?, ?)').run(e.id, kh, name, l.user_id, U.now());
      const to = [...new Set([e.user_id, l.user_id].filter(Boolean))];
      fireAndForget(notify(to, { title: `Гость на «${e.title}»`, body: `${name} идёт — по ссылке-приглашению`, url: `/#gang/${e.gang_id}`, tag: `gev-guest-${e.id}` }));
    }
    return publicView(l, e, kh);
  });
  route('POST', '/api/event-invite/:token/leave', async (req, body, query, params) => {
    const { l, e } = byToken(params.token);
    const kh = keyHash(body.key);
    if (kh) q('DELETE FROM gevent_visitors WHERE event_id = ? AND key_hash = ?').run(e.id, kh);
    return publicView(l, e, kh);
  });
  // Гость вошёл по рабочей почте: его запись привязывается к аккаунту — в списке вместо имени будет ник
  route('POST', '/api/event-invite/:token/claim', async (req, body, query, params) => {
    const u = requireUser(req);
    const { l, e } = byToken(params.token);
    const kh = keyHash(body.key);
    if (kh) q('UPDATE gevent_visitors SET user_id = ? WHERE event_id = ? AND key_hash = ?').run(u.id, e.id, kh);
    return { ok: true, gang: e.gang_id, member: isMember(e.gang_id, u.id) };
  });

  function cleanup() {
    // Гости и ссылки прошедших событий — через день
    q('DELETE FROM gevent_visitors WHERE event_id IN (SELECT id FROM gang_events WHERE day < ?)').run(addDays(today(), -1));
    q('DELETE FROM gevent_links WHERE expires_at < ?').run(U.now());
    q('DELETE FROM gang_events WHERE day < ?').run(addDays(today(), -KEEP_DAYS));
    q('DELETE FROM gang_event_notes WHERE at < ?').run(U.now() - NOTE_TTL);
  }
  // Ближайшее событие — для строки банды в чатах
  const next = (gid) => q('SELECT title, day, time, kind FROM gang_events WHERE gang_id = ? AND day >= ? ORDER BY day, COALESCE(time, \'99:99\') LIMIT 1').get(gid, today()) || null;

  return { cleanup, remind, next, KINDS, pending };
}

module.exports = { register, KINDS };
