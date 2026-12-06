// Горыныч — талисман банды. Растёт вместе с уровнем банды: яйцо, одна голова, две, три.
// Сыт, если за рабочий день его покормила хотя бы треть банды. Кормит любое дело, за которое банде идут очки Лиги:
// отметка в офисе, блиц, викторина, морской бой. Отдельной кнопки нет — талисман показывает, как банда живёт.
// Новых данных не заводим: всё считается из очков Лиги по дням.
// Отсюда же кубок недели: он у того, кто принёс банде больше всех очков за прошлую неделю.

const STAGES = [1, 2, 4, 7];   // с какого уровня банды какая стадия: яйцо, одна голова, две, три
const SHARE = 0.3;             // какая доля банды должна покормить за день

function register(ctx) {
  const { q, route, requireUser, U, isMember, HttpError, weekdayName, addDays, levelOf } = ctx;

  const stageOf = (lvl) => { let s = 0; for (let i = 0; i < STAGES.length; i++) if (lvl >= STAGES[i]) s = i; return s; };
  const fedOn = (gid, day) => q(`SELECT u.id, u.nick FROM league_points p JOIN users u ON u.id = p.user_id
    JOIN gang_members m ON m.gang_id = p.gang_id AND m.user_id = p.user_id
    WHERE p.gang_id = ? AND p.day = ? AND p.points > 0 GROUP BY u.id ORDER BY MIN(p.rowid)`).all(gid, day);

  function view(gid, uid) {
    const n = q('SELECT COUNT(*) AS n FROM gang_members WHERE gang_id = ?').get(gid).n;
    const need = Math.max(1, Math.ceil(n * SHARE));
    const today = U.msk().day, workday = !!weekdayName(today);
    const fed = fedOn(gid, today);
    // Пять последних рабочих дней, сегодняшний — последним
    const days = [];
    for (let d = today, guard = 0; days.length < 5 && guard < 20; d = addDays(d, -1), guard++) if (weekdayName(d)) days.unshift({ day: d, n: d === today ? fed.length : fedOn(gid, d).length });
    for (const x of days) x.ok = x.n >= need;
    // Серия сытых рабочих дней: сегодняшний считается, только если уже накормлен, но и не рвёт её, пока день идёт
    let streak = 0;
    for (let d = today, guard = 0; guard < 400; d = addDays(d, -1), guard++) {
      if (!weekdayName(d)) continue;
      const ok = (d === today ? fed.length : fedOn(gid, d).length) >= need;
      if (ok) streak++; else if (d !== today) break;
    }
    const past = days.filter((x) => x.day !== today);
    const last = past[past.length - 1], prev = past[past.length - 2];
    const okToday = workday && fed.length >= need;
    const mood = okToday ? 'happy' : !workday ? (last && last.ok ? 'happy' : 'hungry') : fed.length || (last && last.n) || (prev && prev.n) ? 'hungry' : 'asleep';
    const lvl = levelOf(gid), stage = stageOf(lvl);
    return {
      stage, level: lvl, nextAt: STAGES[stage + 1] || null, mood, workday, need, members: n,
      fed: fed.map((x) => x.nick), meFed: fed.some((x) => x.id === uid), left: Math.max(0, need - fed.length),
      streak, days: days.map((x) => ({ day: x.day, n: x.n, ok: x.ok, today: x.day === today }))
    };
  }

  // Кубок недели: у кого больше очков Лиги для банды за прошлую неделю (пн–вс); рядом — кто впереди на этой
  function cup(gid, uid) {
    const today = U.msk().day, dow = new Date(today + 'T00:00:00Z').getUTCDay();
    const mon = addDays(today, -((dow + 6) % 7));
    const top = (from, to) => q(`SELECT u.id, u.nick, SUM(p.points) AS pts FROM league_points p JOIN users u ON u.id = p.user_id
      JOIN gang_members m ON m.gang_id = p.gang_id AND m.user_id = p.user_id
      WHERE p.gang_id = ? AND p.day >= ? AND p.day <= ? GROUP BY u.id HAVING pts > 0 ORDER BY pts DESC, MIN(p.day), u.id LIMIT 1`).get(gid, from, to);
    const pub = (r) => (r ? { nick: r.nick, points: r.pts, me: r.id === uid } : null);
    return { holder: pub(top(addDays(mon, -7), addDays(mon, -1))), leader: pub(top(mon, today)) };
  }

  route('GET', '/api/gangs/:id/pet', async (req, body, query, params) => {
    const u = requireUser(req);
    const gid = Number(params.id);
    if (!isMember(gid, u.id)) throw new HttpError(404, 'Банда не найдена.');
    return { ...view(gid, u.id), cup: cup(gid, u.id) };
  });

  return { view };
}

module.exports = { register };
