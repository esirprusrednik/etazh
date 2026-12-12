// «Этаж» пишет сам: живая сводка того, что ждёт человека прямо сейчас.
// Это не лента сообщений: пункт исчезает, как только дело сделано, поэтому сводка не копится.
// Раз в рабочий день (кроме пятницы — там своя сводка недели) — один пуш, и только если:
//   человек сегодня ещё не заходил, включил «Утреннюю сводку» и в сводке есть что-то кроме заданий дня.
// То, что и так приходит пушем сразу (ход в бою, дуэль, кофе-ответ), в утренний пуш не попадает.

const PUSH_FROM = 10.5, PUSH_TO = 11.5; // «Не забудь отметиться» — по будням 10:30–11:30 по Москве
const LUNCH_FROM = 14, LUNCH_TO = 14.75; // «Как обед?» — тем, кто сегодня в офисе, 14:00–14:45
const { streakBeans } = require('./catalog');

function register(ctx) {
  const { recentNotifs, db, q, route, requireUser, U, notify, fireAndForget, myGangs, readProfile, weekdayName, features, blitz, advent, santa } = ctx;

  db.exec('CREATE TABLE IF NOT EXISTS inbox_push (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL)');

  const ddmm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  const nick = (id) => (q('SELECT nick FROM users WHERE id = ?').get(id) || {}).nick || 'соперник';

  // Пункты сводки. push: false — уже приходит отдельным пушем в момент события
  function items(u) {
    const out = [];
    const uid = u.id, day = U.msk().day;

    // Морской бой: твой ход или расстановка
    for (const b of q("SELECT * FROM battles WHERE status != 'done' AND (a = ? OR b = ?)").all(uid, uid)) {
      const s = b.a === uid ? 'a' : 'b', opp = s === 'a' ? b.b : b.a;
      const mine = (b.status === 'play' && b.turn === uid) || (b.status === 'setup' && !b[s + '_ready']);
      if (mine) out.push({ id: `battle-${b.id}`, kind: 'battle', icon: 'anchor', push: false, title: b.status === 'setup' ? `Расставь корабли против ${nick(opp)}` : `Твой ход в морском бое с ${nick(opp)}`, go: { act: 'battle-go', id: b.id, opp } });
    }
    // Дуэли, где ждут тебя
    const duelTurns = (ctx.duels && ctx.duels.myTurns) ? ctx.duels.myTurns(uid) : 0;
    if (duelTurns) out.push({ id: 'duels', kind: 'duel', icon: 'game', push: false, title: duelTurns === 1 ? 'Дуэль ждёт твоего хода' : `${duelTurns} дуэли ждут твоего хода`, go: { act: 'tab', v: 'games' } });
    // Фанты после дуэлей: должнику — напоминание, победителю — что долг ещё открыт
    for (const f of (ctx.duels && ctx.duels.debts) ? ctx.duels.debts(uid) : []) out.push({ id: `forfeit-${f.id}`, kind: 'duel', icon: 'game', push: false, title: f.mine ? `За тобой фант для ${f.opp.nick}` : `Фант от ${f.opp.nick} ещё не получен`, text: f.mine ? `Проигравший ${f.text}` : `Проигравший ${f.text}. Получишь — отметь в личке`, go: { act: 'tab', v: 'games' } });

    // Погода на завтра, если завтра в офис и погода необычная (пуш — отдельно, вечером)
    if (ctx.weather) {
      const w = ctx.weather.adviceFor(uid, u.profile);
      if (w) out.push({ id: `weather-${w.day}`, kind: 'weather', icon: w.icon, push: false, title: w.text.replace(/\. [^.]*$/, ''), text: `Завтра в офис · ${w.temp}`, go: { act: 'tab', v: 'near' } });
    }
    // Непрочитанные секретные сообщения (текста сервер не знает — только от кого)
    try {
      for (const r of q('SELECT m.from_id, u.nick, COUNT(*) AS n FROM secret_msgs m JOIN users u ON u.id = m.from_id WHERE m.to_id = ? AND m.read_at IS NULL AND m.at > ? GROUP BY m.from_id').all(uid, U.now() - 7 * 864e5)) {
        out.push({ id: `secret-${r.from_id}-${r.n}`, kind: 'secret', icon: 'lock', push: false, title: `${r.nick}: ${r.n === 1 ? 'секретное сообщение' : `${r.n} секретных сообщения`}`, text: 'Откроется только на твоём устройстве', go: { act: 'secret-open', id: r.from_id } });
      }
    } catch {}
    // Вопрос на доске по твоей теме «Спроси меня про…»
    try {
      const prof = typeof u.profile === 'string' ? readProfile(u.profile) : (u.profile || {});
      const tags = (prof.askMe || []).map((t) => t.toLocaleLowerCase('ru'));
      if (tags.length) {
        for (const b of q("SELECT b.id, b.text, us.nick FROM board_posts b JOIN users us ON us.id = b.user_id WHERE b.kind = 'ask' AND b.hidden = 0 AND us.company = (SELECT company FROM users WHERE id = ?) AND b.user_id != ? AND b.at > ? AND b.until >= ? ORDER BY b.at DESC LIMIT 20").all(uid, uid, U.now() - 3 * 864e5, U.msk().day)) {
          const low = b.text.toLocaleLowerCase('ru');
          // Падежи: «парковка» должна находить «парковку» — сравниваем по основе без окончания
          const hit = tags.find((t) => low.includes(t.length > 5 ? t.slice(0, -2) : t));
          if (hit) out.push({ id: `ask-${b.id}`, kind: 'ask', icon: 'help', push: false, title: `${b.nick} спрашивает про «${hit}»`, text: b.text.length > 70 ? b.text.slice(0, 70) + '…' : b.text, go: { act: 'tab', v: 'office', to: '.bboard' } });
        }
      }
    } catch {}
    // Пятничная пятиминутка: не ответил на этой неделе
    { const td = ctx.todos && ctx.todos(); const n = td ? td.pending(uid) : 0;
      if (n) out.push({ id: 'todos-today', kind: 'todo', icon: 'check', push: false, title: `Дела дня: ${n}`, text: 'Закроешь все — похвала и +2 зерна', go: { act: 'tab', v: 'near', to: '.todos' } }); }
    { const bt = ctx.battery && ctx.battery();
      if (bt) {
        if (bt.pending(uid)) out.push({ id: 'battery-week', kind: 'battery', icon: 'bolt', push: false, title: 'Батарейка недели', text: 'Пять вопросов, 30 секунд. Результат видишь только ты', go: { act: 'open', v: 'battery' } });
        for (const p of bt.needs(uid)) out.push({ id: `boost-${p.id}`, kind: 'boost', icon: 'bolt', push: false, title: `${p.nick} просит подзарядку`, text: 'Позови на кофе, пришли шоколадку или дай пять', go: { act: 'boost-open', id: p.id, nick: p.nick } });
      } }
    if (ctx.wave) for (const x of ctx.wave.pending(uid, myGangs(uid))) out.push({ id: `wave-${x.wave.id}`, kind: 'wave', icon: 'hand', push: false, title: `Волна в «${x.gang.name}» — вставай!`, text: `Осталось ${Math.max(1, Math.ceil((x.wave.ends_at - U.now()) / 60e3))} мин. Банда ждёт`, go: { act: 'wave-open', id: x.gang.id } });
    if (ctx.friday) for (const x of ctx.friday.pending(uid, myGangs(uid))) out.push({ id: `friday-${x.gang.id}-${x.week}`, kind: 'friday', icon: 'chat', push: false, title: `Пятиминутка «${x.gang.name}»`, text: 'Три вопроса о неделе, ответ — одна строка. +3 зерна', go: { act: 'gang-open', id: x.gang.id, to: '.friday' } });
    // Блиц: не начат или не доигран
    const set = blitz && blitz.activeSet();
    if (set) {
      const run = q('SELECT finished_at FROM blitz_runs WHERE user_id = ? AND set_id = ?').get(uid, set.id);
      if (!run) out.push({ id: `blitz-${set.id}`, kind: 'blitz', icon: 'bolt', push: true, title: `Блиц «${set.title}» — до ${ddmm(set.to)}`, text: 'Одна попытка, несколько минут. Лидеры видны всем', go: { act: 'tab', v: 'games', to: '.blitz' } });
    }
    // Квиз недели без ответа
    const quiz = q('SELECT COUNT(*) AS n FROM quizzes z WHERE closes_at > ? AND NOT EXISTS (SELECT 1 FROM quiz_answers a WHERE a.quiz_id = z.id AND a.user_id = ?)').get(U.now(), uid).n;
    if (quiz) out.push({ id: 'quiz', kind: 'quiz', icon: 'bulb', push: true, title: quiz === 1 ? 'Квиз недели ждёт ответа' : `${quiz} квиза ждут ответа`, text: '+3 зерна за верный ответ', go: { act: 'tab', v: 'games', to: '.quiz' } });

    // Адвент-календарь
    if (advent) {
      const a = advent.view(uid);
      if (a.active && !a.today.opened) out.push({ id: `advent-${day}`, kind: 'advent', icon: 'tree', push: true, title: `Окошко адвента № ${a.today.n}`, text: a.today.kind === 'open' ? 'Сегодня без задания — просто открой' : a.today.title, go: { act: 'tab', v: 'games', to: '.adv' } });
    }
    // Тайный Санта: записаться или вручить подарок
    if (santa) {
      for (const g of myGangs(uid)) {
        const s = santa.view(u, g);
        if (!s.visible) continue;
        if (s.regOpen && !s.joined) out.push({ id: `santa-join-${g.id}-${s.year}`, kind: 'santa', icon: 'gift', push: true, title: `Тайный Санта в «${g.name}»`, text: `Запись до ${ddmm(s.drawDay)}, ${s.count ? `уже ${s.count}` : 'пока никто — будь первым'}`, go: { act: 'gang-open', id: g.id, to: '.santa' } });
        if (s.status === 'drawn' && s.joined && !s.myGifted && s.target) out.push({ id: `santa-gift-${g.id}-${s.year}`, kind: 'santa', icon: 'gift', push: true, title: `Подарок для ${s.target.nick}`, text: day >= santa.remindDay(s.year) && day.slice(5, 7) === '12' ? 'До Нового года пара дней — ещё успеваешь. Вручишь — отметь в карточке' : 'Когда вручишь — отметь в карточке Санты', go: { act: 'gang-open', id: g.id, to: '.santa' } });
      }
    }
    // События банды: что поменялось или отменилось (сутки), на что не ответил, что у тебя сегодня-завтра.
    // Пуши о них уходят в момент события, поэтому в утреннюю сводку не попадают
    if (ctx.gevents) {
      const ev = ctx.gevents.pending(uid);
      for (const n of ev.notes) out.push({ id: `gev-note-${n.event_id}-${n.at}`, kind: n.kind === 'cancel' ? 'gev-cancel' : 'gev-edit', icon: n.kind === 'cancel' ? 'x' : 'cal', push: false,
        title: `${n.kind === 'cancel' ? 'Отменено' : 'Изменилось'}: ${n.title}`, text: `${n.gname} · ${n.text}`, go: { act: 'gang-open', id: n.gang_id, to: '.gevents' } });
      for (const x of ev.events) {
        const e = x.event;
        if (x.type === 'ask') out.push({ id: `gev-ask-${e.id}`, kind: 'gev', icon: 'cal', push: false, title: `${e.title} — идёшь?`, text: `${x.gname} · ${x.tail}`, go: { act: 'gang-open', id: x.gang || e.gang_id, to: '.gevents' } });
        else out.push({ id: `gev-soon-${e.id}-${e.day}`, kind: 'gev', icon: 'cal', push: false, title: `${x.tail.startsWith('сегодня') ? 'Сегодня' : 'Завтра'}: ${e.title}`, text: `${x.gname}${e.time ? ' · ' + e.time : ''}${e.place ? ' · ' + e.place : ''}${x.maybe ? ' · ты пока «может быть»' : ''}`, go: { act: 'gang-open', id: x.gang || e.gang_id, to: '.gevents' } });
      }
    }
    // Споры: где ещё не поставил и свои, которые пора рассудить
    if (ctx.bets) {
      const wm = ctx.bets.waiting(uid, null);
      for (const b of wm.judge) out.push({ id: `bet-judge-${b.id}`, kind: 'poll', icon: 'scales', push: true, title: 'Пора рассудить спор', text: b.question, go: { act: 'life-open', v: 'bets' } });
      if (wm.put.length) out.push({ id: `bets-my-${wm.put.map((b) => b.id).join('.')}`, kind: 'poll', icon: 'scales', push: false, title: wm.put.length === 1 ? `Спор: ${wm.put[0].question}` : 'Свои спорят — ставки ещё принимают', go: { act: 'life-open', v: 'bets' } });
      for (const g of myGangs(uid)) {
        const w = ctx.bets.waiting(uid, g.id);
        for (const b of w.judge) out.push({ id: `bet-judge-${b.id}`, kind: 'poll', icon: 'scales', push: true, title: 'Пора рассудить спор', text: b.question, go: { act: 'gang-open', id: g.id, to: '.bets' } });
        if (w.put.length) out.push({ id: `bets-${g.id}-${w.put.map((b) => b.id).join('.')}`, kind: 'poll', icon: 'scales', push: false, title: w.put.length === 1 ? `Спор в «${g.name}»: ${w.put[0].question}` : `В «${g.name}» спорят — ставки ещё принимают`, go: { act: 'gang-open', id: g.id, to: '.bets' } });
      }
    }
    // Опросы банды без твоего голоса
    if (ctx.polls) {
      for (const g of myGangs(uid)) {
        const n = ctx.polls.unvoted(uid, g.id);
        if (n) out.push({ id: `polls-${g.id}-${n}`, kind: 'poll', icon: 'chart', push: false, title: n === 1 ? `Опрос в «${g.name}» ждёт твоего голоса` : `${n} опроса в «${g.name}» ждут твоего голоса`, go: { act: 'gang-open', id: g.id, to: '.polls' } });
      }
    }
    // Случайный кофе: договориться или ответить
    const p = features && features.myPair(uid);
    if (p) {
      if (p.canReply) out.push({ id: `coffee-reply-${p.id}`, kind: 'coffee', icon: 'coffee', push: false, title: `${p.partner.nick} зовёт на кофе`, text: p.ping.opt, go: { act: 'open', v: 'coffee' } });
      else if (!p.ping) out.push({ id: `coffee-${p.id}`, kind: 'coffee', icon: 'coffee', push: true, title: `Кофе с ${p.partner.nick}`, text: 'Пара на этой неделе. Предложи время', go: { act: 'open', v: 'coffee' } });
    }
    // Задания дня — в конце: они есть каждый день и сами по себе пуш не заслуживают
    const qs = features && features.questSummary(uid);
    if (qs && qs.left) out.push({ id: `quests-${day}`, kind: 'quests', icon: 'target', push: false, title: qs.left === qs.total ? `Задания дня: ${qs.total}` : `Заданий дня осталось: ${qs.left} из ${qs.total}`, text: '+3 зерна за каждое', go: { act: 'tab', v: 'games', to: '.quests' } });
    return out;
  }

  route('GET', '/api/inbox', async (req) => {
    const u = requireUser(req);
    return { items: items(u), recent: recentNotifs ? recentNotifs(u.id) : [] };
  });

  db.exec('CREATE TABLE IF NOT EXISTS lunch_push (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL)');
  const markedToday = (uid, day) => !!q("SELECT 1 FROM ledger WHERE user_id = ? AND day = ? AND reason IN ('checkin', 'home')").get(uid, day)
    || !!q('SELECT 1 FROM checkins WHERE user_id = ? AND day = ?').get(uid, day);
  // Напоминалки: утром — «отметься» (с серией и суммой), после обеда — «оцени столовую», если сегодня в офисе
  function tick() {
    const now = U.msk(), h = now.hour + now.minute / 60, day = now.day;
    if (!weekdayName(day)) return;
    if (h >= PUSH_FROM && h < PUSH_TO) {
      for (const r of q('SELECT DISTINCT user_id AS id FROM push_subs').all()) {
        const u = q('SELECT * FROM users WHERE id = ? AND nick IS NOT NULL').get(r.id);
        if (!u) continue;
        const sent = q('SELECT day FROM inbox_push WHERE user_id = ?').get(u.id);
        if (sent && sent.day === day) continue;
        q('INSERT INTO inbox_push (user_id, day) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET day = excluded.day').run(u.id, day);
        const prof = readProfile(u.profile);
        if (prof.digest === false || markedToday(u.id, day)) continue;
        // В отпуске, на больничном или уже сказал «из дома» — не дёргаем
        if (prof.today && (prof.today.day === day || (prof.today.kind === 'sick' && prof.today.to >= day))) continue;
        if ((prof.vacations || []).some((v) => v.from <= day && v.to >= day)) continue;
        const n = ctx.markStreak ? ctx.markStreak(u.id) : 0;
        const amt = streakBeans(n + 1);
        const body = n >= 2 ? `Серия ${n} дн. — сегодня +${amt} зёрен. Не дай ей сгореть` : `Офис или из дома — одно нажатие, и банда знает, где ты. +${amt} зёрен`;
        fireAndForget(notify([u.id], { title: 'Не забудь отметиться', body, url: '/#near', tag: 'checkin-remind' }));
      }
    }
    if (h >= LUNCH_FROM && h < LUNCH_TO) {
      for (const r of q('SELECT DISTINCT c.user_id AS id, c.office_id AS office FROM checkins c JOIN push_subs s ON s.user_id = c.user_id WHERE c.day = ?').all(day)) {
        const sent = q('SELECT day FROM lunch_push WHERE user_id = ?').get(r.id);
        if (sent && sent.day === day) continue;
        q('INSERT INTO lunch_push (user_id, day) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET day = excluded.day').run(r.id, day);
        const u = q('SELECT profile FROM users WHERE id = ?').get(r.id);
        if (!u || readProfile(u.profile).digest === false) continue;
        if (q('SELECT 1 FROM canteen_rates WHERE day = ? AND user_id = ?').get(day, r.id)) continue;
        fireAndForget(notify([r.id], { title: 'Как обед?', body: 'Оцени столовую одним нажатием — коллеги поймут, идти ли завтра', url: '/#rate', tag: 'lunch-rate' }));
      }
    }
  }
  setInterval(() => { try { tick(); } catch (e) { console.error('inbox', e); } }, 5 * 60e3).unref();

  return { items, tick };
}

module.exports = { register };
