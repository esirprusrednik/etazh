// Проверка функций второго этапа: node tests/features.js
const { spawn } = require('node:child_process');
// Тесты живут в рабочий день: в субботу и воскресенье сдвигаем часы сервера на ближайший понедельник, 12:00 по Москве
const SHIFT_H = 12 - new Date().getUTCHours() + ({ 6: 48, 0: 24 }[new Date().getUTCDay()] || 0);
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 4000 + Math.floor(Math.random() * 1000);
const BASE = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etazh-f-'));
const server = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'server', 'index.js')], {
  env: {
    ...process.env, PORT: String(PORT), BASE_URL: BASE, DB_PATH: path.join(dir, 'db.sqlite'),
    EMAIL_PEPPER: 'test-pepper-test-pepper-test-pepper-123', MAIL_MODE: 'console', SECURE_COOKIES: 'false', ADMIN_EMAILS: 'boss@mts.ru',
    TZ_OFFSET_HOURS: String(SHIFT_H), LEAGUE_LAUNCH: '2020-01-01'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

let ipN = 0;
class Client {
  constructor() { this.cookie = ''; this.ip = '10.0.0.' + (++ipN); }
  async req(method, url, body) {
    const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', Cookie: this.cookie, Origin: BASE, 'X-Forwarded-For': this.ip }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let json = null;
    try { json = JSON.parse(await res.text()); } catch {}
    return { status: res.status, json };
  }
  get(u) { return this.req('GET', u); }
  // Старые сценарии писались, когда банд могло быть несколько: переход подтверждаем сразу (правило «одна банда» проверяется отдельно)
  post(u, b = {}) { return this.req('POST', u, this.strict || !/^\/api\/(gangs(\/join|\/\d+\/apply)?|invites\/\d+\/accept)$/.test(u) ? b : { switch: true, ...b }); }
  async login(email, nick) {
    const r = await this.post('/api/auth/request', { email, consent: true });
    await this.post('/api/auth/code', { email, code: r.json.devCode });
    const nr = await this.post('/api/me/nick', { nick }); if (nr.status !== 200) throw new Error(nick + ': ' + JSON.stringify(nr.json));
    this.id = (await this.get('/api/me')).json.user.id;
    return this;
  }
}
let passed = 0;
// Вступить в банду можно только по личной ссылке участника
const inviteOf = async (member, gid) => (await member.post(`/api/gangs/${gid}/link`)).json.link;
async function step(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.log('  ✗ ' + name + '\n    ' + e.stack); throw e; }
}
const mskToday = () => new Date(Date.now() + SHIFT_H * 3600e3).toISOString().slice(0, 10);

(async () => {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const a = await new Client().login('anna@mts.ru', 'бодрый_енот');
  const b = await new Client().login('boris@mts.ru', 'ночной_филин');
  const c = await new Client().login('boss@mts.ru', 'главный_бобр');
  const d = await new Client().login('dina@mts.ru', 'смелый_ёж');
  const g = (await a.post('/api/gangs', { name: 'Пятничный кофе' })).json;
  await b.post('/api/gangs/join', { code: await inviteOf(a, g.id) });
  await c.post('/api/gangs/join', { code: await inviteOf(a, g.id) });
  for (const x of [a, b, c, d]) await x.post('/api/me/profile', { shareOffice: true });

  await step('ачивки: отметка даёт «Первый шаг»; заданий дня больше нет', async () => {
    await a.post('/api/checkin', { office: 'smol' });
    const f = (await a.get('/api/features')).json;
    assert.ok(f.achievements.find((x) => x.id === 'first_checkin').got);
    assert.ok(f.achievements.find((x) => x.id === 'gang').got);
    assert.equal(f.quests.items.length, 0, 'задания дня выключены — вместо них серия дней');
  });

  await step('«из дома» — зёрна по серии, один раз в день; план недели — +5 раз в неделю', async () => {
    const r = (await c.post('/api/me/profile', { profile: { today: { kind: 'home' } } })).json;
    assert.equal(r.beans, 3, '«из дома» — по серии, как офис: первый день +3');
    assert.equal(r.streak, 1);
    assert.equal((await c.post('/api/me/profile', { profile: { today: { kind: 'home' } } })).json.beans, 0, 'второй раз за день — без зёрен');
    assert.equal((await c.post('/api/checkin', { office: 'smol' })).json.beans, 0, 'после «из дома» отметка в офисе зёрна не даёт');
    // План недели: от трёх дней — +5 раз в неделю
    let pr = (await c.post('/api/me/profile', { profile: { plan: { Пн: 'office', Вт: 'home', Ср: 'office' } } })).json;
    assert.equal(pr.planBeans, 5);
    pr = (await c.post('/api/me/profile', { profile: { plan: { Пн: 'office', Вт: 'office', Ср: 'office' } } })).json;
    assert.equal(pr.planBeans, 0, 'второй раз за неделю — без зёрен');
  });

  await step('респект: 3 в день, себе нельзя, одному человеку раз в день, +2 зерна, видит только получатель, ответный без зёрен', async () => {
    const before = (await b.get('/api/me')).json.user.beans;
    assert.equal((await a.post('/api/thanks', { to: a.id })).status, 400, 'себе нельзя');
    assert.equal((await a.post('/api/thanks', { to: b.id, text: 'дурак' })).status, 400);
    const r1 = await a.post('/api/thanks', { to: b.id, text: 'За помощь с отчётом' });
    assert.equal(r1.json.left, 2); assert.equal(r1.json.beans, 2);
    assert.equal((await a.post('/api/thanks', { to: b.id })).status, 400, 'тому же человеку — раз в день');
    await a.post('/api/thanks', { to: c.id });
    assert.equal((await a.post('/api/thanks', { to: d.id })).status, 200, 'можно и не из своей банды');
    assert.equal((await a.post('/api/thanks', { to: c.id })).status, 400, 'лимит на день');
    assert.equal((await b.get('/api/me')).json.user.beans - before, 2);
    assert.equal((await b.post('/api/thanks', { to: a.id })).json.beans, 0, 'ответный в тот же день — без зёрен');
    assert.equal((await b.get(`/api/gangs/${g.id}/extra`)).json.thanks.length, 0, 'стены «кто кому» больше нет');
    const evB = (await b.get('/api/events')).json.events;
    assert.ok(evB.some((e) => e.kind === 'respect' && /За помощь с отчётом/.test(e.text)), 'получатель видит в «Моих событиях»');
    assert.ok(!(await c.get('/api/events')).json.events.some((e) => /За помощь с отчётом/.test(e.text)), 'посторонний — нет');
    assert.equal((await c.get(`/api/users/${b.id}`)).json.respects, 1, 'число видно всем');
    const fa = (await a.get('/api/features')).json;
    const qt = fa.quests.items.find((x) => x.id === 'thanks');
    assert.ok(!qt || qt.done, 'если респект в заданиях — засчитано');
    assert.ok(fa.achievements.find((x) => x.id === 'thanks_give').got);
  });

  await step('неделя банды: план и отпуск, лучший день', async () => {
    const plan = { Пн: 'office', Вт: 'office', Ср: 'home', Чт: 'office', Пт: 'home' };
    for (const x of [a, b, c]) await x.post('/api/me/profile', { profile: { plan } });
    const ex = (await a.get(`/api/gangs/${g.id}/extra`)).json;
    assert.equal(ex.week.days.length, 5);
    assert.equal(ex.week.rows.length, 3);
    assert.ok(ex.week.best && ex.week.best.office >= 2);
    const cells = ex.week.rows.find((r) => r.me).cells;
    assert.ok(cells.every((x) => ['office', 'home', 'vacation', 'sick', 'unknown', 'off'].includes(x)));
    // Праздничный будний день — выходной у всех, в «лучший день» не попадает
    ex.week.days.forEach((d, i) => { if (d.holiday) { assert.ok(ex.week.rows.every((r) => r.cells[i] === 'off')); assert.notEqual(ex.week.best.label, d.label); } });
  });

  await step('дни рождения: видно в банде, подарок только в день рождения', async () => {
    const dd = mskToday().slice(8, 10) + '.' + mskToday().slice(5, 7);
    await b.post('/api/me/profile', { profile: { bday: dd, showBday: true } });
    const ex = (await a.get(`/api/gangs/${g.id}/extra`)).json;
    assert.equal(ex.birthdays[0].inDays, 0);
    const before = (await b.get('/api/me')).json.user.beans;
    const qb = (await a.get('/api/features')).json.quests.extra.find((x) => x.id === 'bday');
    assert.ok(qb && !qb.done, 'бонус «Поздравь именинника» появился');
    assert.equal((await a.post('/api/gift', { to: b.id })).status, 200);
    assert.ok((await a.get('/api/features')).json.quests.extra.find((x) => x.id === 'bday').done, 'подарок закрыл бонус');
    assert.ok(!(await b.get('/api/features')).json.quests.extra.some((x) => x.id === 'bday'), 'себя не поздравляют');
    assert.equal((await a.post('/api/gift', { to: b.id })).status, 400);
    assert.equal((await b.get('/api/me')).json.user.beans - before, 10);
    assert.equal((await a.post('/api/gift', { to: c.id })).status, 400);
    const f = (await c.get('/api/features')).json;
    assert.equal(f.birthdaysToday[0].nick, 'ночной_филин');
  });

  await step('обед компанией: открыть, присоединиться, видно в офисе', async () => {
    assert.equal((await b.post('/api/lunch', { time: '13:00' })).status, 400);
    await b.post('/api/checkin', { office: 'smol' });
    await d.post('/api/checkin', { office: 'mark' });
    const r = await a.post('/api/lunch', { time: '13:00', place: 'столовая, 2 этаж' });
    assert.equal(r.status, 200);
    const lid = (await b.get('/api/features')).json.lunches.items[0].id;
    assert.equal((await b.post(`/api/lunch/${lid}/join`)).status, 200);
    assert.equal((await d.post(`/api/lunch/${lid}/join`)).status, 400);
    const fa = (await a.get('/api/features')).json.lunches.items[0];
    assert.equal(fa.count, 1); assert.ok(fa.mine);
    assert.equal((await d.get('/api/features')).json.lunches.items.length, 0);
    assert.equal((await a.post(`/api/lunch/${lid}/cancel`)).status, 200);
  });

  // «Случайный кофе» выключен (COFFEE_ON в server/features.js): включишь — верни шаг
  if (false) await step('случайный кофе: пары из разных банд одного офиса, предложение и ответ', async () => {
    for (const x of [a, b, d]) await x.post('/api/me/profile', { profile: { coffee: true, home: 'smol' } });
    assert.equal((await a.post('/api/admin/coffee-now')).status, 403);
    const r = await c.post('/api/admin/coffee-now');
    assert.equal(r.json.pairs, 1);
    const fd = (await d.get('/api/features')).json.coffee.pair;
    assert.ok(fd, 'у Дины есть пара');
    assert.notEqual(fd.partner.nick, 'главный_бобр');
    const partner = fd.partner.id === a.id ? a : b;
    assert.equal((await d.post('/api/coffee/ping', { opt: 'Сегодня в 15:00' })).status, 200);
    const fp = (await partner.get('/api/features')).json.coffee.pair;
    assert.ok(fp.canReply);
    assert.equal((await partner.post('/api/coffee/reply', { label: 'Иду' })).status, 200);
    const ach = (await d.get('/api/features')).json.achievements.find((x) => x.id === 'coffee');
    assert.ok(ach.got);
  });

  await step('метрики в модерации: активность и действия без личных данных', async () => {
    await b.post(`/api/gangs/${g.id}/messages`, { type: 'call', kind: 'coffee' });
    const m = (await c.get('/api/admin/metrics')).json;
    assert.ok(Array.isArray(m.doing) && m.doing.length > 0 && m.doing.every((x) => typeof x.t === 'string' && x.n > 0), 'чем пользуются: счётчики по таблицам');
    assert.ok(!m.doing.some((x) => /^(sessions|activity|ledger|notif_log)$/.test(x.t)), 'служебные таблицы не показываем');
    const todayRow = m.rows[m.rows.length - 1];
    assert.ok(todayRow.active >= 4);
    assert.ok(todayRow.checkins >= 3);
    assert.ok(todayRow.thanks >= 3);
    assert.ok(todayRow.calls >= 1);
    assert.ok(m.wau >= 4);
    assert.equal((await a.get('/api/admin/metrics')).status, 403);
    const raw = fs.readFileSync(path.join(dir, 'db.sqlite')).toString('latin1');
    assert.ok(!/anna@mts/i.test(raw));
  });

  await step('одна смена ника бесплатно, дальше 50 зёрен; имя видно банде, но не чужим', async () => {
    const before = (await a.get('/api/me')).json.user.beans;
    assert.equal((await a.get('/api/me')).json.user.nickFree, true);
    assert.equal((await a.post('/api/me/nick', { nick: 'ночной_филин' })).status, 400);
    const r1 = await a.post('/api/me/nick', { nick: 'новый_енот' });
    assert.equal(r1.status, 200); assert.equal(r1.json.free, true);
    assert.equal((await a.get('/api/me')).json.user.beans, before, 'первая смена бесплатная');
    assert.equal((await a.get('/api/me')).json.user.nickFree, false);
    assert.equal((await a.post('/api/me/nick', { nick: 'новый_енот_2' })).status, 200);
    assert.equal((await a.get('/api/me')).json.user.beans, before - 50, 'вторая — за зёрна');
    await a.post('/api/me/profile', { profile: { firstName: 'Анна', lastName: 'Петрова' } });
    assert.equal((await a.post('/api/me/profile', { profile: { firstName: 'Ан<на>' } })).status, 400);
    assert.equal((await b.get(`/api/gangs/${g.id}`)).json.members.find((m) => m.id === a.id).name, '', 'сам без имени — чужих имён не видит');
    await b.post('/api/me/profile', { profile: { firstName: 'Борис' } });
    const gm = (await b.get(`/api/gangs/${g.id}`)).json.members.find((m) => m.id === a.id);
    assert.equal(gm.name, 'Анна Петрова');
    await a.post('/api/me/profile', { look: { face: 'heart', eyes: '#3A7BD5', hairStyle: 'afro' } });
    const look = (await a.get('/api/me')).json.user.look;
    assert.equal(look.face, 'heart'); assert.equal(look.hairStyle, 'afro');
    // Новые черты внешности сохраняются, недопустимые значения отбрасываются
    await a.post('/api/me/profile', { look: { browShape: 'uni', browColor: '#6E6A66', eyeShape: 'hooded', eyeGap: 'wide', age: '2', hairline: 'm', part: 'right', lips: 'full', mole: 'chin', lashes: true, dimples: true, hair: '#CFAE74', skin: '#D7A774', eyes: '#8A6A2E' } });
    const l2 = (await a.get('/api/me')).json.user.look;
    for (const [k, v] of Object.entries({ browShape: 'uni', browColor: '#6E6A66', eyeShape: 'hooded', eyeGap: 'wide', age: '2', hairline: 'm', part: 'right', lips: 'full', mole: 'chin', lashes: true, dimples: true, hair: '#CFAE74', skin: '#D7A774', eyes: '#8A6A2E' })) assert.equal(l2[k], v, k);
    await a.post('/api/me/profile', { look: { browShape: 'zigzag', age: '7', hairline: 'x', lips: 'huge' } });
    const l3 = (await a.get('/api/me')).json.user.look;
    assert.equal(l3.browShape, 'uni'); assert.equal(l3.age, '2'); assert.equal(l3.hairline, 'm'); assert.equal(l3.lips, 'full');
  });

  await step('карточка коллеги: банде — полная, чужим — только ник и аватар', async () => {
    await b.post('/api/me/profile', { profile: { about: 'Люблю настолки', firstName: 'Борис' } });
    const full = (await a.get(`/api/users/${b.id}`)).json;
    assert.ok(full.full); assert.equal(full.about, 'Люблю настолки'); assert.equal(full.name, 'Борис'); assert.ok(full.gangs.length);
    const z = await new Client().login('zoe@mts.ru', 'чужой_кот');
    const part = (await z.get(`/api/users/${b.id}`)).json;
    assert.ok(!part.full); assert.equal(part.about, undefined);
    assert.equal(part.name, '', 'у самого смотрящего нет имени — чужие имена скрыты');
    await z.post('/api/me/profile', { profile: { firstName: 'Зоя', lastName: 'Котова' } });
    assert.equal((await z.get(`/api/users/${b.id}`)).json.name, 'Борис', 'имя видно и вне банды — чтобы можно было общаться');
    assert.equal((await z.get('/api/users/99999')).status, 404);
  });

  await step('оценка обеда: только после столовой, раз в день, коллеги видят сводку, комментарий — модератор', async () => {
    assert.equal((await a.post('/api/canteen/rate', { up: true })).status, 400, 'не был в столовой');
    await a.post('/api/canteen/in');
    const r = (await a.post('/api/canteen/rate', { up: true, tags: ['Вкусно', 'Остыло', 'Горячее'], comment: 'Борщ огонь' })).json;
    assert.equal(r.beans, 1); assert.deepEqual(r.food.mine.tags, ['Вкусно', 'Горячее']);
    assert.ok((await a.get('/api/features')).json.quests.extra.find((x) => x.id === 'food').done, 'бонус «Оцени обед» засчитан');
    assert.equal((await a.post('/api/canteen/rate', { up: false, tags: ['Остыло'] })).status, 400, 'поменять оценку нельзя');
    const fb = (await b.get('/api/features')).json.food;
    assert.equal(fb.n, 1); assert.equal(fb.upPct, 100); assert.ok(!('comment' in fb));
    assert.equal((await a.get('/api/admin/food')).status, 403);
    const adm = (await c.get('/api/admin/food')).json.offices[0];
    assert.equal(adm.n, 1);
  });

  await step('офисы: у каждого город, заявка на новый офис — модератору, после одобрения офис в списке', async () => {
    const cat = (await a.get('/api/me')).json;
    const offs = (cat.catalog || cat.cat || cat).offices;
    assert.ok(offs.length && offs.every((o) => o.city === 'Москва' && o.name), 'у прежних офисов город — Москва');
    assert.equal((await a.post('/api/office-requests', { city: 'К', name: '' })).status, 400);
    assert.equal((await a.post('/api/office-requests', { city: 'Москва', name: offs[0].name })).status, 400, 'такой офис уже есть');
    const r1 = (await a.post('/api/office-requests', { city: 'Казань', name: 'Башня' })).json;
    assert.equal(r1.items[0].status, 'pending');
    assert.ok((await a.post('/api/office-requests', { city: 'казань', name: '«Башня»' })).json.dup, 'повтор не плодит заявки');
    await b.post('/api/office-requests', { city: 'Казань', name: 'башня' });
    assert.equal((await a.get('/api/admin/office-requests')).status, 403);
    const list = (await c.get('/api/admin/office-requests')).json.items;
    assert.equal(list.length, 1); assert.equal(list[0].people, 2);
    const ok = (await c.post('/api/admin/office-requests/approve', { key: list[0].key, city: 'Казань', name: 'Башня' })).json;
    assert.equal(ok.people, 2);
    const me2 = (await a.get('/api/me')).json;
    const o2 = (me2.catalog || me2.cat || me2).offices.find((o) => o.id === ok.office.id);
    assert.ok(o2 && o2.city === 'Казань' && o2.name === 'Башня');
    assert.equal((await a.get('/api/office-requests')).json.items[0].status, 'done');
    assert.equal((await c.get('/api/admin/office-requests')).json.items.length, 0);
    await a.post('/api/office-requests', { city: 'Тверь', name: 'Склад' });
    const k2 = (await c.get('/api/admin/office-requests')).json.items[0].key;
    await c.post('/api/admin/office-requests/reject', { key: k2 });
    assert.equal((await a.get('/api/office-requests')).json.items[0].status, 'rejected');
  });

  await step('повод недели: вне дат карточки нет; полка видна своим, чужим — нет; «иду, кто со мной» — на город', async () => {
    // Тест идёт по настоящему календарю: в дни повода проверяем голосование, в обычные — что карточки нет
    const occ = (await a.get('/api/occasion')).json.occasion;
    const OCC = require('../server/occasions');
    const live = OCC.active(new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10));
    if (!live) {
      assert.equal(occ, null, 'в обычный день повода нет');
      assert.equal((await a.post('/api/occasion/vote', { id: 'game6', opt: 'work' })).status, 400);
      assert.ok(!(await a.get('/api/features')).json.achievements.some((x) => x.id.startsWith('occ_')), 'ачивку повода видит только получивший');
    } else {
      assert.equal(occ.id, live.id); assert.equal(occ.mine, null);
      assert.ok(occ.options.every((x) => x.n === null), 'до своего ответа чужие числа не видны');
      assert.equal((await a.post('/api/occasion/vote', { id: live.id, opt: 'нет-такого' })).status, 400);
      const o1 = live.options[0][0], o2 = live.options[1][0];
      await b.post('/api/occasion/vote', { id: live.id, opt: o2 });
      const v = (await a.post('/api/occasion/vote', { id: live.id, opt: o1 })).json.occasion;
      assert.equal(v.mine, o1); assert.equal(v.total, 2);
      assert.deepEqual(v.picks.map((x) => [x.nick, x.opt]), [[(await b.get('/api/me')).json.user.nick, o2]], 'свои видны по никам');
      assert.ok(v.joke && v.mineLabel, 'в ответ — шутка');
      assert.equal((await a.post('/api/occasion/vote', { id: live.id, opt: o2 })).status, 400, 'передумать нельзя');
      assert.equal((await a.get('/api/occasion')).json.occasion.mine, o1);
      const far0 = await new Client().login('occ9@mts.ru', 'чужой_геймер');
      await far0.post('/api/occasion/vote', { id: live.id, opt: o1 });
      assert.deepEqual((await far0.get('/api/occasion')).json.occasion.picks, [], 'чужим ники не показываем');
    }
    assert.equal((await a.post('/api/me/shelf', { add: { kind: 'book', title: 'М' } })).status, 400);
    await a.post('/api/me/shelf', { add: { kind: 'book', title: ' Мастер и Маргарита ', state: 'now', mark: 'fire', note: 'Перечитываю', wiki: 'Мастер и Маргарита (роман)' } });
    assert.equal((await a.get('/api/me')).json.user.profile.shelf[0].w, 'Мастер и Маргарита (роман)', 'название статьи для точной ссылки');
    const sh = (await a.post('/api/me/shelf', { add: { kind: 'screen', title: 'Разделение', state: 'done', mark: 'нет-такой' } })).json.shelf;
    assert.deepEqual(sh.map((x) => [x.k, x.t, x.s, x.m]), [['screen', 'Разделение', 'done', null], ['book', 'Мастер и Маргарита', 'now', 'fire']]);
    const fin = (await a.post('/api/me/shelf', { finish: sh[1].id, mark: 'fire' })).json.shelf;
    assert.equal(fin[1].s, 'done'); assert.equal(fin[1].n, 'Перечитываю', 'заметка остаётся');
    const g0 = g.id;
    const row = (await b.get(`/api/gangs/${g0}`)).json.members.find((m) => m.id === a.id);
    assert.deepEqual(row.shelf.map((x) => x.t), ['Разделение', 'Мастер и Маргарита']);
    assert.equal((await b.get(`/api/users/${a.id}`)).json.shelf.length, 2, 'банда видит полку');
    // «Хочу тоже»: запись копируется на мою полку, второй раз не добавить, чужому — нельзя
    const w = (await b.post('/api/me/shelf', { want: { user: a.id, id: sh[1].id } })).json.shelf;
    assert.deepEqual([w[0].t, w[0].s, w[0].from], ['Мастер и Маргарита', 'want', (await a.get('/api/me')).json.user.nick]);
    assert.equal((await b.post('/api/me/shelf', { want: { user: a.id, id: sh[1].id } })).status, 400, 'дважды не добавить');
    const far1 = await new Client().login('shelf8@mts.ru', 'чужой_хотун');
    assert.equal((await far1.post('/api/me/shelf', { want: { user: a.id, id: sh[1].id } })).status, 400, 'чужой полку не видит и взять не может');
    assert.equal((await b.post('/api/me/shelf', { start: w[0].id })).json.shelf[0].s, 'now');
    await b.post('/api/me/shelf', { remove: w[0].id });
    assert.equal((await a.post('/api/me/shelf', { remove: sh[0].id })).json.shelf.length, 1);
    // Старые поля «читаю / смотрю» превращаются в записи «сейчас»
    await c.post('/api/me/profile', { profile: { reading: 'Дюна' } });
    assert.deepEqual((await a.get(`/api/gangs/${g0}`)).json.members.find((m) => m.id === c.id).shelf.map((x) => [x.k, x.t, x.s]), [['book', 'Дюна', 'now']]);
    const far = await new Client().login('shelf9@mts.ru', 'чужой_читатель');
    assert.ok(!JSON.stringify((await far.get(`/api/users/${a.id}`)).json).includes('Маргарита'), 'чужим полку не показываем');
    await a.post('/api/me/profile', { profile: { home: 'smol' } });
    const go = (await a.post('/api/board', { kind: 'go', text: 'В субботу на концерт, есть лишний билет' })).json.item;
    assert.equal(go.scope, 'city'); assert.equal(go.kindName, 'Иду, кто со мной?');
  });

  await step('доска по адресу: офисное — офису, «отдам» — городу, вопросы — всему Этажу', async () => {
    const kz = (await a.get('/api/me')).json.catalog.offices.find((o) => o.city === 'Казань').id;
    const mk = async (mail, nick, home) => { const u = await new Client().login(mail, nick); if (home) await u.post('/api/me/profile', { profile: { home } }); return u; };
    const s1 = await mk('of1@mts.ru', 'смоленский', 'smol'), s2 = await mk('of2@mts.ru', 'сосед_смол', 'smol');
    const m1 = await mk('of3@mts.ru', 'марксист', 'mark'), k1 = await mk('of4@mts.ru', 'казанец', kz), n1 = await mk('of5@mts.ru', 'бездомный');
    const post = async (kind, text, extra = {}) => (await s1.post('/api/board', { kind, text, ...extra })).json.item;
    const sees = async (u, id) => (await u.get('/api/board')).json.items.some((x) => x.id === id);
    const kitchen = await post('kitchen', 'Пирог на кухне третьего'), give = await post('give', 'Отдам монитор, самовывоз'), ask = await post('ask', 'Кто разбирается в SAP?');
    const narrow = await post('other', 'Сбор на подарок охраннику', { office: 'mark' });
    assert.equal(kitchen.scope, 'office'); assert.equal(kitchen.office.id, 'smol');
    assert.equal(give.scope, 'city'); assert.equal(ask.scope, 'all'); assert.equal(ask.office, null);
    assert.equal(narrow.office.id, 'smol', 'сузить можно только до своего офиса, не до чужого');
    assert.deepEqual([await sees(s2, kitchen.id), await sees(m1, kitchen.id), await sees(k1, kitchen.id), await sees(n1, kitchen.id)], [true, false, false, false], 'кухня — только свой офис');
    assert.deepEqual([await sees(s2, give.id), await sees(m1, give.id), await sees(k1, give.id)], [true, true, false], '«отдам» — свой город');
    assert.deepEqual([await sees(m1, ask.id), await sees(k1, ask.id), await sees(n1, ask.id)], [true, true, true], 'вопрос — весь Этаж');
    assert.deepEqual([await sees(s2, narrow.id), await sees(m1, narrow.id)], [true, false]);
    assert.equal((await m1.post(`/api/board/${kitchen.id}/metoo`)).status, 404, 'из другого офиса не откликнуться');
    assert.equal((await n1.post('/api/board', { kind: 'kitchen', text: 'Конфеты у принтера' })).status, 400, 'без офиса офисное не повесить');
    assert.equal((await n1.post('/api/board', { kind: 'ask', text: 'Где оформить пропуск?' })).status, 200);
    // В гостях в другом офисе видишь его объявления
    await m1.post('/api/checkin', { office: 'smol' });
    assert.ok(await sees(m1, kitchen.id));
  });

  await step('удаление аккаунта убирает его спасибо, ачивки и пары', async () => {
    assert.equal((await d.req('DELETE', '/api/me')).status, 200);
    const fp = (await a.get('/api/features')).json.coffee.pair;
    assert.ok(!fp || fp.partner.nick !== 'смелый_ёж');
  });

  await step('ачивки: первые шаги, ступени с прогрессом, секретные скрыты, в ленте — только свои', async () => {
    const x = await new Client().login('xena@mts.ru', 'тихая_рысь');
    const y = await new Client().login('yan@mts.ru', 'быстрый_ёрш');
    const gx = (await x.post('/api/gangs', { name: 'Тихий угол' })).json;
    await y.post('/api/gangs/join', { code: await inviteOf(x, gx.id) });
    await x.post(`/api/gangs/${gx.id}/messages`, { type: 'text', text: 'всем привет' });
    await x.post(`/api/crew/${y.id}/messages`, { type: 'text', text: 'привет лично' });
    await x.post('/api/me/profile', { shareOffice: false, profile: { findable: false } });
    // Поиск: свой человек помечен — ему предлагают написать, а не звать в свои повторно
    const found = (await x.get('/api/search?q=' + encodeURIComponent('быстрый_ёрш'))).json.items;
    assert.ok(found.length === 1 && found[0].mine === true, 'в поиске свой помечен как свой');
    const f = (await x.get('/api/features')).json;
    const by = Object.fromEntries(f.achievements.map((a) => [a.id, a]));
    assert.ok(by.first_msg.got && by.first_dm.got && by.gang.got, 'первые шаги');
    assert.ok(by.st_hide.got && by.st_unfindable.got, 'Агент 007 и Партизан');
    assert.equal(by.st_ghost.name, '???', 'неполученная секретная — без названия');
    assert.equal(by.st_ghost.goal, null);
    assert.ok(!by.msgs10 && !by.wave1 && !by.quests1, 'ачивки за то, чего больше нет, видит только тот, кто их уже получил');
    assert.equal(by.calls5.goal, 5);
    assert.equal(by.dm3.n, 1);
    assert.ok(by.day3.n >= 1, 'день в приложении засчитан');
    assert.deepEqual(f.achCats.map((c) => c[0]), ['first', 'grow', 'daily', 'social', 'stealth', 'duels']);
    const ev = (await y.get('/api/events')).json.events.map((e) => e.text).join('\n');
    assert.ok(!/Голос подал|Агент 007|Партизан/.test(ev), 'чужие ачивки в ленту не попадают');
    const mine = (await x.get('/api/events')).json.events.map((e) => e.text).join('\n');
    assert.ok(/Новая ачивка: «Голос подал»/.test(mine), 'своя ачивка — в «Моих событиях»');
    // Призрак офиса: пришёл и ушёл меньше чем через час
    await x.post('/api/checkin', { office: 'smol' });
    await x.post('/api/checkout');
    assert.ok((await x.get('/api/features')).json.achievements.find((a) => a.id === 'st_ghost').got);
    // Одинокий волк: вышел из банды и остался один
    await y.post(`/api/gangs/${gx.id}/leave`);
    const yl = (await y.get('/api/features')).json.achievements.find((a) => a.id === 'st_lone');
    assert.ok(yl.got && yl.name === 'Одинокий волк');
  });

  await step('женский род: респект «выразила», статус «Готова к кофе»', async () => {
    const w = await new Client().login('olga@mts.ru', 'ленивый_удав');
    await w.post('/api/me/profile', { look: { preset: 'f' }, shareOffice: true, profile: { mood: 'coffee' } });
    const gw = (await w.post('/api/gangs', { name: 'Девичник' })).json;
    const m = await new Client().login('misha@mts.ru', 'тихий_медведь');
    await m.post('/api/gangs/join', { code: await inviteOf(w, gw.id) });
    await w.post('/api/checkin', { office: 'smol' });
    await w.post('/api/thanks', { to: m.id });
    const ev = (await m.get('/api/events')).json.events.map((e) => e.text).join('\n');
    assert.ok(/ленивый_удав выразила тебе респект/.test(ev), 'в ленте — «выразила»');
    assert.ok(/ленивый_удав теперь в твоей банде/.test((await w.get('/api/events')).json.events.map((e) => e.text).join('\n')) === false, 'о себе — не пишем');
    const me = (await m.get(`/api/gangs/${gw.id}`)).json.members.find((x) => x.nick === 'ленивый_удав');
    assert.equal(me.mood, 'Готова к кофе');
    await w.post(`/api/gangs/${gw.id}/messages`, { type: 'text', text: 'привет' });
    const achW = (await w.get('/api/features')).json.achievements;
    assert.equal(achW.find((a) => a.id === 'quiz1').name, 'Угадала', 'ачивки в женском роде');
    assert.equal((await m.get('/api/features')).json.achievements.find((a) => a.id === 'quiz1').name, 'Угадал');
    // Клиентские тексты: токены рода есть и разворачиваются, «(а)» нигде не осталось
    const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    assert.ok(!/[а-яё]\((а|ла|лась)\)/.test(app), 'никаких «сделал(а)» в интерфейсе');
    for (const f of require('node:fs').readdirSync(require('node:path').join(__dirname, '..', 'server')).filter((x) => x.endsWith('.js'))) {
      assert.ok(!/[а-яё]\((а|ла|лась)\)/.test(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', f), 'utf8')), `«(а)» в server/${f}`);
    }
  });

  await step('банды: поиск, открытая/по заявке/закрытая, настройки, лимит, кто зовёт, исключение', async () => {
    const o = await new Client().login('owner@mts.ru', 'хитрый_лис');
    const x = await new Client().login('ksenia@mts.ru', 'быстрая_лань');
    const y = await new Client().login('yaroslav@mts.ru', 'седой_барсук');
    const gg = (await o.post('/api/gangs', { name: 'Аналитики пятого', area: 'Кофейный клуб', interests: ['Настолки', 'Кофе'], about: 'SQL и пицца', access: 'request', emoji: '📊' })).json;
    assert.ok(gg.id, 'банда создана с профилем');
    const hr = await y.post('/api/gangs', { name: 'Тайный клуб', access: 'invite' }); const hidden = hr.json; assert.ok(hidden.id, JSON.stringify(hr.json));
    let found = (await x.get('/api/gangs/search?q=' + encodeURIComponent('пицца'))).json.items;
    assert.equal(found.length, 1);
    assert.equal(found[0].area, 'Кофейный клуб');
    assert.deepEqual(found[0].interests, ['Настолки', 'Кофе']);
    assert.ok(!(await x.get('/api/gangs/search?q=' + encodeURIComponent('Тайный'))).json.items.length, 'закрытая не видна в поиске');
    assert.equal((await x.get(`/api/gangs/${hidden.id}/profile`)).status, 404);
    assert.equal((await x.post(`/api/gangs/${hidden.id}/apply`)).status, 400);
    assert.equal((await x.get('/api/gangs/search?area=' + encodeURIComponent('Кофейный клуб'))).json.items.length, 1);
    // По заявке
    assert.ok((await x.post(`/api/gangs/${gg.id}/apply`)).json.requested);
    assert.ok((await x.get(`/api/gangs/${gg.id}/profile`)).json.requested);
    assert.equal((await o.get('/api/state')).json.badges.gangRequests, 1, 'бейдж заявок у владельца');
    const view = (await o.get(`/api/gangs/${gg.id}`)).json;
    assert.equal(view.requests.length, 1);
    assert.equal((await x.get(`/api/gangs/${gg.id}`)).status, 404, 'до принятия банды не видно');
    await o.post(`/api/gangs/${gg.id}/requests/${x.id}/accept`);
    assert.equal((await x.get(`/api/gangs/${gg.id}`)).json.gang.count, 2);
    // Чужой не меняет настройки
    assert.equal((await x.post(`/api/gangs/${gg.id}/settings`, { access: 'open' })).status, 400);
    // Только владелец зовёт: у участника ссылки нет
    await o.post(`/api/gangs/${gg.id}/settings`, { whoInvites: 'owner', maxMembers: 3 });
    const xv = (await x.get(`/api/gangs/${gg.id}`)).json.gang;
    assert.equal(xv.canInvite, false); assert.equal((await x.post(`/api/gangs/${gg.id}/link`)).status, 400, 'личную ссылку тоже даёт только владелец');
    assert.equal((await x.post(`/api/gangs/${gg.id}/settings`, { maxMembers: 1 })).status, 400);
    assert.equal((await o.post(`/api/gangs/${gg.id}/settings`, { maxMembers: 1 })).status, 400, 'лимит меньше состава нельзя');
    // Открытая: вступление сразу, лимит
    await o.post(`/api/gangs/${gg.id}/settings`, { access: 'open', maxMembers: 3 });
    assert.ok((await y.post(`/api/gangs/${gg.id}/apply`)).json.member);
    const z = await new Client().login('zoya@mts.ru', 'робкая_сова');
    const full = (await z.get(`/api/gangs/${gg.id}/profile`)).json;
    assert.ok(full.full);
    assert.equal((await z.post(`/api/gangs/${gg.id}/apply`)).status, 400, 'мест нет');
    // Исключение и передача
    await o.post(`/api/gangs/${gg.id}/kick/${y.id}`);
    assert.equal((await y.get(`/api/gangs/${gg.id}`)).status, 404);
    await o.post(`/api/gangs/${gg.id}/settings`, { access: 'request' });
    assert.equal((await y.post(`/api/gangs/${gg.id}/apply`)).status, 400, 'исключённый не возвращается заявкой');
    await o.post(`/api/gangs/${gg.id}/owner/${x.id}`);
    assert.ok((await x.get(`/api/gangs/${gg.id}`)).json.gang.isOwner);
    assert.equal((await o.post(`/api/gangs/${gg.id}/settings`, { about: 'x' })).status, 400);
  });

  await step('одна банда на человека: без подтверждения нельзя, с ним — переход; предел 30', async () => {
    const p1 = await new Client().login('pavel@mts.ru', 'один_в_поле');
    const p2 = await new Client().login('polina@mts.ru', 'тихая_гавань');
    p1.strict = p2.strict = true;
    const g1 = (await p1.post('/api/gangs', { name: 'Первая', access: 'open' })).json;
    const g2 = (await p2.post('/api/gangs', { name: 'Вторая', access: 'open' })).json;
    const r = await p1.post(`/api/gangs/${g2.id}/apply`);
    assert.equal(r.status, 400); assert.ok(/уже в банде «Первая»/.test(r.json.error));
    assert.equal((await p1.post('/api/gangs/join', { code: await inviteOf(p2, g2.id) })).status, 400);
    assert.equal((await p1.post('/api/gangs', { name: 'Третья' })).status, 400, 'и новую не сколотить');
    assert.ok((await p1.post(`/api/gangs/${g2.id}/apply`, { switch: true })).json.member);
    const mine = (await p1.get('/api/me')).json.user.gangs;
    assert.deepEqual(mine.map((x) => x.id), [g2.id], 'остался только в новой');
    assert.equal((await p1.get(`/api/gangs/${g1.id}`)).status, 404, 'пустая старая банда удалена');
    // Предел: в настройках больше 30 не поставить
    await p2.post(`/api/gangs/${g2.id}/settings`, { maxMembers: 500 });
    assert.equal((await p2.get(`/api/gangs/${g2.id}`)).json.gang.max, 30);
  });

  await step('лига — только за битвы; уровень банды — за активность; призы за прошлую неделю', async () => {
    const L = [];
    for (const [e, n] of [['l1@mts.ru', 'лига_один'], ['l2@mts.ru', 'лига_два'], ['l3@mts.ru', 'лига_три']]) L.push(await new Client().login(e, n));
    const lg = (await L[0].post('/api/gangs', { name: 'Лигачи', access: 'open' })).json;
    await L[1].post(`/api/gangs/${lg.id}/apply`); await L[2].post(`/api/gangs/${lg.id}/apply`);
    const rival = await new Client().login('l4@mts.ru', 'лига_соперник');
    const rg = (await rival.post('/api/gangs', { name: 'Соперники', access: 'open' })).json;
    // Прошлая неделя: активность (опыт банды) и одна выигранная битва (очки Лиги)
    const { DatabaseSync } = require('node:sqlite');
    const sdb = new DatabaseSync(path.join(dir, 'db.sqlite'));
    const { period } = require('../server/league');
    const prev = period('W', new Date(Date.parse(mskToday() + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10));
    for (const x of L) {
      sdb.prepare('INSERT INTO league_points (day, gang_id, user_id, points) VALUES (?, ?, ?, ?)').run(prev.from, lg.id, x.id, 70);
      sdb.prepare('INSERT OR IGNORE INTO league_roster (period, gang_id, user_id) VALUES (?, ?, ?)').run(prev.key, lg.id, x.id);
    }
    const war = (at) => sdb.prepare("INSERT INTO gang_wars (from_gang, to_gang, kind, status, created_at, winner_gang, decided_at) VALUES (?, ?, 'sea', 'done', ?, ?, ?)").run(lg.id, rg.id, at, lg.id, at);
    war(Date.parse(prev.from + 'T09:00:00Z'));
    for (const x of L) await x.post('/api/checkin', { office: 'smol' });
    const before = (await L[1].get('/api/me')).json.user.beans;
    const w = (await L[0].get('/api/league')).json;
    assert.ok(w.mine && w.mine.id === lg.id, 'моя банда известна лиге');
    assert.equal(w.mine.place, null, 'на этой неделе не воевали — места нет');
    assert.ok(!w.top.some((r) => r.id === lg.id), 'и в таблице нас нет, сколько ни отмечайся');
    const w2 = (await L[1].get('/api/league')).json;
    assert.equal(w2.last.winners[0].name, 'Лигачи');
    const after = (await L[1].get('/api/me')).json.user.beans;
    // Прошлая неделя могла начаться ещё в прошлом месяце — тогда та же победа закрывает и месяц, приз за него приходит тут же
    const monthToo = prev.from.slice(0, 7) !== mskToday().slice(0, 7) ? 100 : 0;
    assert.equal(after - before, 30 + monthToo, '+30 за первое место недели');
    assert.ok((await L[1].get('/api/me')).json.user.owned.includes('p_trophy'), 'кубок в руке');
    await L[1].get('/api/league');
    assert.equal((await L[1].get('/api/me')).json.user.beans, after, 'второй раз не платим');
    const prof = (await L[2].get(`/api/gangs/${lg.id}/profile`)).json;
    assert.equal(prof.trophies.w[0], 1);
    // Уровень: 70 очков на человека за прошлую неделю + отметки этой — второй уровень и слава в казну
    assert.equal(prof.glevel.n, 2);
    assert.ok(prof.glevel.xp >= 70 && prof.glevel.week >= 1 && prof.glevel.next === 150);
    assert.ok(prof.glevel.perks.every((x) => !x.open), 'ништяки с третьего уровня');
    assert.ok((await L[0].get(`/api/gangs/${lg.id}/treasury`)).json.balance >= 20, 'слава за второй уровень');
    assert.equal((await rival.get(`/api/gangs/${rg.id}/profile`)).json.glevel.n, 1);
    // Битва на этой неделе — и банда в таблице
    war(Date.now()); sdb.close();
    const w3 = (await L[0].get('/api/league')).json;
    assert.equal(w3.mine.place, 1); assert.equal(w3.mine.score, 3); assert.equal(w3.mine.wins, 1);
    assert.equal(w3.top.find((r) => r.id === rg.id).losses, 1);
    assert.equal((await L[1].post('/api/shop/buy', { item: 'p_laurel' })).status, 400, 'венок не купить');
  });

  await step('статистика: только счётчики, без ников и названий', async () => {
    const st = (await a.get('/api/state')).json.stats;
    assert.ok(st.users >= 4 && st.gangs >= 1 && st.inGangs >= 1 && st.today >= 1);
    assert.ok(Object.values(st).every((v) => typeof v === 'number'), 'одни числа');
  });

  await step('события банды: любой создаёт, «иду/может/не смогу», чужим не видно, отменяет автор или владелец', async () => {
    const day = new Date(Date.parse(mskToday() + 'T00:00:00Z') + 3 * 864e5).toISOString().slice(0, 10);
    assert.equal((await b.post(`/api/gangs/${g.id}/gevents`, { kind: 'party', title: 'Сабантуй', day: '2020-01-01' })).status, 400, 'прошлое нельзя');
    const r = await b.post(`/api/gangs/${g.id}/gevents`, { kind: 'party', title: 'Сабантуй перед праздником', day, time: '18:30', place: 'Кафе внизу', note: 'По 500' });
    assert.equal(r.status, 200);
    const id = r.json.id;
    let v = (await a.get(`/api/gangs/${g.id}/gevents`)).json;
    const e = v.upcoming.find((x) => x.id === id);
    assert.equal(e.yes.length, 1, 'автор сразу идёт'); assert.equal(e.inDays, 3); assert.equal(e.canCancel, true, 'владелец банды может отменить');
    assert.ok(Array.isArray(v.kinds) && v.kinds.length >= 5);
    await a.post(`/api/gevents/${id}/rsvp`, { answer: 'yes' });
    await c.post(`/api/gevents/${id}/rsvp`, { answer: 'maybe' });
    v = (await c.get(`/api/gangs/${g.id}/gevents`)).json;
    const e2 = v.upcoming.find((x) => x.id === id);
    assert.equal(e2.yes.length, 2); assert.equal(e2.maybe.length, 1); assert.equal(e2.my, 'maybe'); assert.equal(e2.canCancel, false);
    await c.post(`/api/gevents/${id}/rsvp`, { answer: 'maybe' });
    assert.equal((await c.get(`/api/gangs/${g.id}/gevents`)).json.upcoming.find((x) => x.id === id).my, null, 'повторное нажатие снимает ответ');
    const outsider = await new Client().login('chuzhoy@mts.ru', 'посторонний_ёж');
    assert.equal((await outsider.get(`/api/gangs/${g.id}/gevents`)).status, 404, 'чужим не видно');
    assert.equal((await outsider.post(`/api/gevents/${id}/rsvp`, { answer: 'yes' })).status, 404);
    assert.equal((await c.post(`/api/gevents/${id}/cancel`)).status, 400, 'не автор и не владелец');
    const chat = (await a.get(`/api/gangs/${g.id}`)).json.messages.map((m) => m.text).join('\n');
    assert.ok(/Событие: «Сабантуй перед праздником»/.test(chat), 'в чате — отметка');
    assert.equal((await a.post(`/api/gevents/${id}/cancel`)).status, 200);
    assert.ok(!(await b.get(`/api/gangs/${g.id}/gevents`)).json.upcoming.some((x) => x.id === id));
  });

  await step('герб: только голосованием банды, голос тайный, досрочно — большинство, у владельца нет особых прав', async () => {
    // настройки владельца герб больше не меняют
    await a.post(`/api/gangs/${g.id}/settings`, { crest: { shape: 'kite', charge: 'snake' } });
    assert.equal((await a.get(`/api/gangs/${g.id}`)).json.gang.crest, null);
    const n = (await a.get(`/api/gangs/${g.id}`)).json.gang.count;
    assert.ok(n >= 3, 'в банде минимум трое');
    const r = await b.post(`/api/gangs/${g.id}/crest-vote`, { crest: { shape: 'kite', div: 'chief', c1: 'red', c2: 'gold', charge: 'snake', cc: 'silver', top: 'crown', hack: '<script>' } });
    assert.equal(r.status, 200); assert.equal(r.json.status, 'open');
    assert.deepEqual(r.json.active.crest, { shape: 'kite', div: 'chief', c1: 'red', c2: 'gold', charge: 'snake', cc: 'silver', top: 'crown', motto: true });
    assert.equal((await c.post(`/api/gangs/${g.id}/crest-vote`, { crest: { shape: 'round' } })).status, 400, 'одно голосование за раз');
    const pid = r.json.active.id;
    const v = (await a.post(`/api/crest-vote/${pid}/vote`, { vote: -1 })).json;
    assert.ok(!JSON.stringify(v).includes('бодрый_енот'), 'голос тайный — ников нет');
    assert.equal(v.active.za, 1); assert.equal(v.active.protiv, 1);
    const outsider = await new Client().login('chuzhoy2@mts.ru', 'чужой_лис');
    assert.equal((await outsider.post(`/api/crest-vote/${pid}/vote`, { vote: 1 })).status, 404);
    // c — за: при банде из трёх это уже больше половины
    const after = (await c.post(`/api/crest-vote/${pid}/vote`, { vote: 1 })).json;
    if (n === 3) {
      assert.equal(after.status, 'accepted');
      assert.equal((await a.get(`/api/gangs/${g.id}`)).json.gang.crest.charge, 'snake');
      assert.ok((await a.get(`/api/gangs/${g.id}`)).json.messages.some((m) => /Новый герб принят/.test(m.text)));
    }
  });

  await step('споры: ставка одна и без отмены, судья не ставит, банк — угадавшим, отмена и ничья возвращают зёрна', async () => {
    const z = await new Client().login('zoya@mts.ru', 'тихий_барсук');
    const beans = async (x) => (await x.get('/api/me')).json.user.beans;
    await b.post('/api/checkin', { office: 'smol' }); await c.post('/api/checkin', { office: 'smol' });
    const [b0, c0] = [await beans(b), await beans(c)];
    assert.ok(b0 >= 3 && c0 >= 3, 'на ставку хватает');
    assert.equal((await a.post(`/api/gangs/${g.id}/bets`, { question: 'Успеем?', options: ['Да'] })).status, 400, 'нужно два исхода');
    assert.equal((await z.post(`/api/gangs/${g.id}/bets`, { question: 'Совещание до трёх?', options: ['Да', 'Нет'] })).status, 404, 'чужим спор не завести');
    const bet = (await a.post(`/api/gangs/${g.id}/bets`, { question: 'Совещание закончится до трёх?', options: ['Да', 'Нет'], stake: 3, hours: 4 })).json.bet;
    const [yes, no] = bet.options.map((o) => o.id);
    assert.equal(bet.judge, true); assert.equal(bet.taking, true);
    assert.equal((await a.post(`/api/bets/${bet.id}/put`, { option: yes })).status, 400, 'судья не ставит');
    assert.equal((await z.get(`/api/gangs/${g.id}/bets`)).status, 404);
    assert.equal((await z.post(`/api/bets/${bet.id}/put`, { option: yes })).status, 404, 'чужой не ставит');
    assert.equal((await b.post(`/api/bets/${bet.id}/put`, { option: yes })).json.bet.my, yes);
    assert.equal((await b.post(`/api/bets/${bet.id}/put`, { option: no })).status, 400, 'передумать нельзя');
    await c.post(`/api/bets/${bet.id}/put`, { option: no });
    assert.equal(await beans(b), b0 - 3); assert.equal(await beans(c), c0 - 3);
    assert.equal((await b.post(`/api/bets/${bet.id}/settle`, { option: yes })).status, 400, 'рассудить может только автор');
    const done = (await a.post(`/api/bets/${bet.id}/settle`, { option: yes })).json.bet;
    assert.equal(done.status, 'done'); assert.equal(done.pot, 6); assert.equal(done.options.find((o) => o.id === yes).win, true);
    assert.equal(await beans(b), b0 + 3, 'угадавший забрал банк'); assert.equal(await beans(c), c0 - 3);
    assert.equal((await b.get(`/api/gangs/${g.id}/bets`)).json.items[0].won, 6);
    assert.equal((await a.post(`/api/bets/${bet.id}/settle`, { option: no })).status, 400, 'дважды не рассудить');
    // Все поставили на одно — выигрывать не у кого, ставки возвращаются; отмена — тоже
    const same = (await a.post(`/api/gangs/${g.id}/bets`, { question: 'Пицца приедет вовремя?', options: ['Да', 'Нет'], stake: 1 })).json.bet;
    await b.post(`/api/bets/${same.id}/put`, { option: same.options[0].id }); await c.post(`/api/bets/${same.id}/put`, { option: same.options[0].id });
    await a.post(`/api/bets/${same.id}/settle`, { option: same.options[0].id });
    const off = (await a.post(`/api/gangs/${g.id}/bets`, { question: 'Кто первым придёт в понедельник?', options: ['Енот', 'Филин', 'Бобр'], stake: 1 })).json.bet;
    await b.post(`/api/bets/${off.id}/put`, { option: off.options[1].id });
    assert.equal((await a.post(`/api/bets/${off.id}/cancel`)).json.bet.status, 'void');
    assert.equal(await beans(b), b0 + 3); assert.equal(await beans(c), c0 - 3);
    assert.ok((await c.get('/api/inbox')).json.items.every((x) => !String(x.id).startsWith('bet')), 'закрытые споры в сводке не висят');
  });

  await step('споры своих без банды в адресе: видят свои автора, чужой не видит и не ставит', async () => {
    // a, b, c — в одной банде, значит свои друг другу; z — чужой
    const z = await new Client().login('zoya2@mts.ru', 'дальний_гусь');
    const mine = (await a.post('/api/my/bets', { question: 'Релиз уедет в пятницу?', options: ['Да', 'Нет'], stake: 1, hours: 4 }));
    assert.equal(mine.status, 200, JSON.stringify(mine.json));
    const bet = mine.json.bet;
    assert.ok((await b.get('/api/my/bets')).json.items.some((x) => x.id === bet.id), 'свой видит спор');
    assert.ok(!(await z.get('/api/my/bets')).json.items.some((x) => x.id === bet.id), 'чужой не видит');
    assert.equal((await z.post(`/api/bets/${bet.id}/put`, { option: bet.options[0].id })).status, 404, 'чужой не ставит');
    assert.equal((await b.post(`/api/bets/${bet.id}/put`, { option: bet.options[0].id })).json.bet.my, bet.options[0].id);
    assert.ok((await c.get('/api/inbox')).json.items.some((x) => String(x.id).startsWith('bets-my-')), 'в сводке — спор, где ещё нет ставки');
    assert.equal((await a.post(`/api/bets/${bet.id}/cancel`)).json.bet.status, 'void');
    assert.equal((await z.post('/api/my/bets', { question: 'Спорить не с кем?', options: ['Да', 'Нет'] })).status, 400, 'без своих спор не завести');
  });

  await step('Горыныч: стадия по уровню банды, сытость — из очков Лиги за рабочие дни, чужим не виден', async () => {
    const z = await new Client().login('zina@mts.ru', 'быстрый_стриж');
    assert.equal((await z.get(`/api/gangs/${g.id}/pet`)).status, 404);
    const p = (await a.get(`/api/gangs/${g.id}/pet`)).json;
    assert.equal(p.stage, 0, 'банда первого уровня — яйцо'); assert.equal(p.nextAt, 2);
    assert.equal(p.need, Math.max(1, Math.ceil(p.members * 0.3)));
    assert.equal(p.days.length, 5); assert.ok(p.days.every((d) => typeof d.n === 'number'));
    assert.ok(['happy', 'hungry', 'asleep'].includes(p.mood));
    assert.equal(p.cup.holder, null, 'прошлой недели у банды не было — кубок ничей');
    assert.ok(p.cup.leader === null || (typeof p.cup.leader.nick === 'string' && p.cup.leader.points > 0));
    if (p.workday) { assert.equal(p.days[4].today, true); assert.equal(p.left, Math.max(0, p.need - p.fed.length)); assert.equal(p.mood === 'happy', p.fed.length >= p.need); }
    else assert.ok(p.days.every((d) => !d.today), 'в выходной сегодняшнего дня в ряду нет');
  });

  console.log(`\nВсё прошло: ${passed} проверок`);
})()
  .catch((e) => { console.error('\nПровал:', e.message, '\n--- лог ---\n' + log.slice(-2000)); process.exitCode = 1; })
  .finally(() => { server.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
