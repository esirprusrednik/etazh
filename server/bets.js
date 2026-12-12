// Споры своих: «совещание закончится до трёх?» — каждый ставит одинаково, банк делят угадавшие.
// Автор спора — судья: сам не ставит и отмечает, чем кончилось. Забыл — через неделю после срока ставки возвращаются.
// Зёрна только перетекают между своими: в очки Лиги выигрыш не идёт, новых зёрен спор не создаёт.

const STAKES = [1, 3, 5, 10];
const HOURS = [1, 4, 24, 72];      // сколько принимаются ставки
const MAX_OPTIONS = 4;
const MAX_OPEN = 3;                // незакрытых споров у одного автора
const JUDGE_DAYS = 7;              // сколько ждём судью после окончания ставок
const KEEP_DAYS = 3;               // сколько виден итог

function register(ctx) {
  const { db, q, route, requireUser, bad, U, isMember, gangMembers, notify, fireAndForget, HttpError, rateLimit, addBeans, spendBeans } = ctx;

  db.exec(`
  CREATE TABLE IF NOT EXISTS bets (
    id INTEGER PRIMARY KEY,
    gang_id INTEGER NOT NULL REFERENCES gangs(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    question TEXT NOT NULL, stake INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', result INTEGER,
    at INTEGER NOT NULL, closes_at INTEGER NOT NULL, done_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS bets_gang ON bets(gang_id, status);
  CREATE TABLE IF NOT EXISTS bet_options (
    id INTEGER PRIMARY KEY,
    bet_id INTEGER NOT NULL REFERENCES bets(id) ON DELETE CASCADE,
    text TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS bet_stakes (
    bet_id INTEGER NOT NULL REFERENCES bets(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_id INTEGER NOT NULL REFERENCES bet_options(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL, won INTEGER, at INTEGER NOT NULL,
    PRIMARY KEY (bet_id, user_id)
  );
  `);

  // Кому спор: список id (все свои автора на момент создания). Пусто (старые споры) — видит банда
  try { db.exec('ALTER TABLE bets ADD COLUMN aud TEXT'); } catch {}
  const audOf = (b) => { if (!b.aud) return null; try { const a = JSON.parse(b.aud); return Array.isArray(a) ? a : null; } catch { return null; } };
  const sees = (b, uid) => { const a = audOf(b); return a ? b.user_id === uid || a.includes(uid) : isMember(b.gang_id, uid); };
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const stakesOf = (id) => q('SELECT s.*, u.nick FROM bet_stakes s JOIN users u ON u.id = s.user_id WHERE s.bet_id = ? ORDER BY s.at').all(id);

  function view(b, uid) {
    const opts = q('SELECT * FROM bet_options WHERE bet_id = ? ORDER BY id').all(b.id);
    const st = stakesOf(b.id);
    const mine = st.find((s) => s.user_id === uid);
    const author = b.user_id ? (q('SELECT nick FROM users WHERE id = ?').get(b.user_id) || {}).nick : null;
    const taking = b.status === 'open' && b.closes_at > U.now();
    return {
      id: b.id, question: b.question, author: author || 'удалённый аккаунт', judge: b.user_id === uid,
      stake: b.stake, pot: st.reduce((n, s) => n + s.amount, 0), people: st.length,
      status: b.status, taking, closesAt: b.closes_at, judgeUntil: b.closes_at + JUDGE_DAYS * 864e5,
      result: b.result, my: mine ? mine.option_id : null, won: mine && mine.won != null ? mine.won : null,
      options: opts.map((o) => ({ id: o.id, text: o.text, who: st.filter((s) => s.option_id === o.id).map((s) => s.nick), win: b.status === 'done' && b.result === o.id }))
    };
  }

  const betOr404 = (id, uid) => {
    const b = q('SELECT * FROM bets WHERE id = ?').get(Number(id));
    if (!b || !sees(b, uid)) throw new HttpError(404, 'Спор не найден.');
    return b;
  };
  const gangName = (gid) => (q('SELECT name FROM gangs WHERE id = ?').get(gid) || {}).name || 'Спор';

  // Вернуть всем ставки: спор отменён, судья пропал или угадавших нет
  function refund(b, status) {
    for (const s of stakesOf(b.id)) { addBeans(s.user_id, 'bet_back', s.amount); q('UPDATE bet_stakes SET won = ? WHERE bet_id = ? AND user_id = ?').run(s.amount, b.id, s.user_id); }
    q('UPDATE bets SET status = ?, done_at = ? WHERE id = ?').run(status, U.now(), b.id);
  }

  route('GET', '/api/gangs/:id/bets', async (req, body, query, params) => {
    const u = requireUser(req);
    const gangId = Number(params.id);
    if (!isMember(gangId, u.id)) throw new HttpError(404, 'Банда не найдена.');
    const rows = q("SELECT * FROM bets WHERE gang_id = ? AND (status = 'open' OR done_at > ?) ORDER BY (status != 'open') ASC, at DESC LIMIT 20").all(gangId, U.now() - KEEP_DAYS * 864e5);
    return { items: rows.map((b) => view(b, u.id)), stakes: STAKES, hours: HOURS };
  });

  // Споры без банды в адресе: видят все свои автора. Этим путём ходит главный экран
  route('GET', '/api/my/bets', async (req) => {
    const u = requireUser(req);
    const rows = q("SELECT * FROM bets WHERE status = 'open' OR done_at > ? ORDER BY (status != 'open') ASC, at DESC").all(U.now() - KEEP_DAYS * 864e5).filter((b) => sees(b, u.id)).slice(0, 20);
    return { items: rows.map((b) => view(b, u.id)), stakes: STAKES, hours: HOURS };
  });
  route('POST', '/api/my/bets', async (req, body) => {
    const u = requireUser(req);
    const aud = ctx.circle(u.id).filter((id) => id !== u.id);
    if (!aud.length) throw bad('Спорить пока не с кем. Отправь своим ссылку — кнопка «Позвать» рядом с лицами на главном экране.');
    return createBet(u, ctx.boxGang(u.id), body, aud);
  });
  route('POST', '/api/gangs/:id/bets', async (req, body, query, params) => {
    const u = requireUser(req);
    const gangId = Number(params.id);
    if (!isMember(gangId, u.id)) throw new HttpError(404, 'Банда не найдена.');
    return createBet(u, gangId, body, null);
  });
  function createBet(u, gangId, body, aud) {
    rateLimit('bet:' + u.id, 8, 24 * 3600e3);
    if (q("SELECT COUNT(*) AS n FROM bets WHERE user_id = ? AND status = 'open'").get(u.id).n >= MAX_OPEN) throw bad(`У тебя уже ${MAX_OPEN} незакрытых спора — сначала рассуди их.`);
    const question = U.cleanText(body.question || '', 120);
    if (question.length < 5) throw bad('Напиши, о чём спор.');
    let prob = U.moderationProblem(question);
    if (prob) throw bad(prob);
    const options = [];
    for (const o of (Array.isArray(body.options) ? body.options : []).slice(0, MAX_OPTIONS)) {
      const t = U.cleanText(o || '', 40);
      if (!t) continue;
      prob = U.moderationProblem(t);
      if (prob) throw bad(prob);
      if (!options.some((x) => x.toLocaleLowerCase('ru') === t.toLocaleLowerCase('ru'))) options.push(t);
    }
    if (options.length < 2) throw bad('Нужно хотя бы два исхода.');
    const stake = STAKES.includes(Number(body.stake)) ? Number(body.stake) : 3;
    const hours = HOURS.includes(Number(body.hours)) ? Number(body.hours) : 24;
    const t = U.now();
    const bid = tx(() => {
      const id = Number(q('INSERT INTO bets (gang_id, user_id, question, stake, at, closes_at) VALUES (?, ?, ?, ?, ?, ?)').run(gangId, u.id, question, stake, t, t + hours * 3600e3).lastInsertRowid);
      const ins = q('INSERT INTO bet_options (bet_id, text) VALUES (?, ?)');
      for (const o of options) ins.run(id, o);
      return id;
    });
    if (aud) {
      q('UPDATE bets SET aud = ? WHERE id = ?').run(JSON.stringify(aud), bid);
      fireAndForget(notify(aud.filter((id) => id !== u.id), { title: 'Спор', body: `${u.nick} спорит: ${question}`, url: '/#near', tag: `bet-${bid}` }));
    } else {
      q('INSERT INTO messages (gang_id, user_id, type, text, at) VALUES (?, ?, ?, ?, ?)').run(gangId, u.id, 'text', `Спор: «${question}» — ставки в «Жизни»`, t);
      const others = gangMembers(gangId).filter((m) => m.id !== u.id).map((m) => m.id);
      fireAndForget(notify(others, { title: gangName(gangId), body: `${u.nick} спорит: ${question}`, url: `/#gang/${gangId}`, tag: `bet-${bid}` }));
    }
    return { id: bid, bet: view(q('SELECT * FROM bets WHERE id = ?').get(bid), u.id) };
  }

  route('POST', '/api/bets/:id/put', async (req, body, query, params) => {
    const u = requireUser(req);
    const b = betOr404(params.id, u.id);
    if (b.status !== 'open' || b.closes_at <= U.now()) throw bad('Ставки уже не принимаются.');
    if (b.user_id === u.id) throw bad('Автор спора — судья: сам не ставит.');
    const opt = q('SELECT * FROM bet_options WHERE id = ? AND bet_id = ?').get(Number(body.option), b.id);
    if (!opt) throw bad('Нет такого исхода.');
    if (q('SELECT 1 FROM bet_stakes WHERE bet_id = ? AND user_id = ?').get(b.id, u.id)) throw bad('Ставка уже сделана — передумать нельзя.');
    tx(() => {
      if (!spendBeans(u.id, b.stake, 'bet')) throw bad('Не хватает зёрен на ставку.');
      q('INSERT INTO bet_stakes (bet_id, user_id, option_id, amount, at) VALUES (?, ?, ?, ?, ?)').run(b.id, u.id, opt.id, b.stake, U.now());
    });
    return { bet: view(b, u.id) };
  });

  // Судья отмечает исход: банк поровну угадавшим; остаток от деления — тем, кто поставил раньше
  route('POST', '/api/bets/:id/settle', async (req, body, query, params) => {
    const u = requireUser(req);
    const b = betOr404(params.id, u.id);
    if (b.user_id !== u.id) throw bad('Рассудить спор может только автор.');
    if (b.status !== 'open') throw bad('Спор уже закрыт.');
    const opt = q('SELECT * FROM bet_options WHERE id = ? AND bet_id = ?').get(Number(body.option), b.id);
    if (!opt) throw bad('Нет такого исхода.');
    const st = stakesOf(b.id);
    const winners = st.filter((s) => s.option_id === opt.id);
    const pot = st.reduce((n, s) => n + s.amount, 0);
    tx(() => {
      if (!winners.length || winners.length === st.length) refund(b, 'done');
      else {
        const share = Math.floor(pot / winners.length);
        let rest = pot - share * winners.length;
        for (const s of st) {
          const got = s.option_id === opt.id ? share + (rest-- > 0 ? 1 : 0) : 0;
          if (got) addBeans(s.user_id, 'bet_win', got);
          q('UPDATE bet_stakes SET won = ? WHERE bet_id = ? AND user_id = ?').run(got, b.id, s.user_id);
        }
        q("UPDATE bets SET status = 'done', done_at = ? WHERE id = ?").run(U.now(), b.id);
      }
      q('UPDATE bets SET result = ? WHERE id = ?').run(opt.id, b.id);
    });
    const text = !st.length ? null : !winners.length ? 'никто не угадал, ставки вернулись' : winners.length === st.length ? 'угадали все, ставки вернулись' : `банк ${pot} забирают: ${winners.map((s) => s.nick).join(', ')}`;
    if (text) {
      if (!audOf(b)) q('INSERT INTO messages (gang_id, user_id, type, text, at) VALUES (?, ?, ?, ?, ?)').run(b.gang_id, u.id, 'text', `Спор «${b.question}»: ${opt.text} — ${text}`, U.now());
      fireAndForget(notify(st.map((s) => s.user_id), { title: 'Спор', body: `Спор решён: ${opt.text} — ${text}`, url: '/#near', tag: `bet-${b.id}` }));
    }
    return { bet: view(q('SELECT * FROM bets WHERE id = ?').get(b.id), u.id) };
  });

  route('POST', '/api/bets/:id/cancel', async (req, body, query, params) => {
    const u = requireUser(req);
    const b = betOr404(params.id, u.id);
    if (b.user_id !== u.id) throw bad('Отменить спор может только автор.');
    if (b.status !== 'open') throw bad('Спор уже закрыт.');
    const st = stakesOf(b.id);
    tx(() => refund(b, 'void'));
    if (st.length) fireAndForget(notify(st.map((s) => s.user_id), { title: 'Спор', body: `Спор «${b.question}» отменён, ставка вернулась`, url: '/#near', tag: `bet-${b.id}` }));
    return { bet: view(q('SELECT * FROM bets WHERE id = ?').get(b.id), u.id) };
  });

  // Судья не объявился за неделю — ставки назад; старые итоги убираем
  function cleanup() {
    for (const b of q("SELECT * FROM bets WHERE status = 'open' AND closes_at < ?").all(U.now() - JUDGE_DAYS * 864e5)) tx(() => refund(b, 'void'));
    q("DELETE FROM bets WHERE status != 'open' AND done_at < ?").run(U.now() - 30 * 864e5);
  }

  // Что ждёт человека: споры, где он ещё не поставил, и свои, которые пора рассудить
  function waiting(uid, gangId) {
    // gangId задан — старые споры этой банды; не задан — споры своих (с адресатами)
    const rows = gangId ? q("SELECT * FROM bets WHERE gang_id = ? AND status = 'open' AND aud IS NULL").all(gangId) : q("SELECT * FROM bets WHERE status = 'open' AND aud IS NOT NULL").all().filter((b) => sees(b, uid));
    return {
      put: rows.filter((b) => b.user_id !== uid && b.closes_at > U.now() && !q('SELECT 1 FROM bet_stakes WHERE bet_id = ? AND user_id = ?').get(b.id, uid)).map((b) => ({ id: b.id, question: b.question })),
      judge: rows.filter((b) => b.user_id === uid && b.closes_at <= U.now()).map((b) => ({ id: b.id, question: b.question }))
    };
  }

  return { cleanup, waiting };
}

module.exports = { register };
