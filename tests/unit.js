// Проверка шифрования пушей и SMTP-клиента без внешних сервисов: node tests/unit.js
process.env.EMAIL_PEPPER = 'x'.repeat(40);
process.env.BASE_URL = 'https://etazh.example.ru';
const crypto = require('node:crypto');
const net = require('node:net');
const assert = require('node:assert/strict');
const { generateVapidKeys, vapidHeader, encryptPayload, decryptPayload } = require('../server/webpush');
const { sendSmtp } = require('../server/mailer');
const { b64url, fromB64url, moderationProblem, emailDomainAllowed } = require('../server/util');

(async () => {
  // 1. Пуш: шифруем как сервер, расшифровываем как браузер
  const ua = crypto.createECDH('prime256v1');
  const uaPub = ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: b64url(uaPub), auth: b64url(auth) };
  const text = JSON.stringify({ title: 'Пятничный кофе', body: '@бодрый_енот зовёт на кофе' });
  const body = encryptPayload(sub, text);
  assert.equal(decryptPayload(body, ua.getPrivateKey(), uaPub, auth), text);
  console.log('  ✓ пуш: шифрование aes128gcm туда-обратно');

  // 2. VAPID: подпись проверяется публичным ключом
  const keys = generateVapidKeys();
  const hdr = vapidHeader(sub.endpoint, { ...keys, subject: 'mailto:a@b.ru' });
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr);
  const raw = fromB64url(m[4]);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, fromB64url(m[3])));
  assert.equal(JSON.parse(fromB64url(m[2])).aud, 'https://fcm.googleapis.com');
  console.log('  ✓ пуш: подпись VAPID');

  // 3. SMTP против локального фейкового сервера
  const got = [];
  const srv = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = '';
    let inData = false;
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        got.push(line);
        if (inData) { if (line === '.') { inData = false; sock.write('250 queued\r\n'); } continue; }
        if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') sock.write('334 VXNlcm5hbWU6\r\n');
        else if (got.length && got[got.length - 2] === 'AUTH LOGIN') sock.write('334 UGFzc3dvcmQ6\r\n');
        else if (Buffer.from(line, 'base64').toString() === 'secret') sock.write('235 ok\r\n');
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => srv.listen(0, r));
  await sendSmtp({ to: 'anna@mts.ru', subject: 'Вход в Этаж', text: 'Ссылка: https://x/y\n.точка в начале' },
    { host: '127.0.0.1', port: srv.address().port, secure: 'none', user: 'bot', pass: 'secret', from: 'Этаж <no-reply@etazh.example.ru>' });
  srv.close();
  assert.ok(got.includes('RCPT TO:<anna@mts.ru>'));
  assert.ok(got.some((l) => l.startsWith('Subject: =?UTF-8?B?')));
  console.log('  ✓ SMTP: AUTH LOGIN, письмо в UTF-8');

  // 4. Фильтры
  assert.ok(moderationProblem('Банда прoтив отдела')); // латинская «o»
  assert.ok(moderationProblem('Ду.р.ак'));
  assert.equal(moderationProblem('Пятничный кофе'), null);
  for (const ok of ['хитрый барсук', 'Плохо слышно', 'процедура', 'ступор', 'Голосуем: кто за, кто нет', 'мах уехал', 'хлебать суп']) assert.equal(moderationProblem(ok), null, ok);
  for (const no of ['ты сука', 'х у й', 'Тупой дурачок', 'кретины']) assert.ok(moderationProblem(no), no);
  assert.ok(moderationProblem('привет @коллега'));
  assert.ok(emailDomainAllowed('a@mts.ru'));
  assert.ok(!emailDomainAllowed('a@mts.ru.evil.com'));
  assert.ok(!emailDomainAllowed('a@sub.mts.ru'));
  console.log('  ✓ модерация и домены');
  {
    // Блицы: наборы не пересекаются с соседями, правильный ответ первым и без дублей вариантов, итог — в пятницу
    const { SETS, summaryDay, summaryText } = require('../server/blitz');
    const weekly = SETS.filter((x) => x.id.startsWith('w_'));
    assert.equal(weekly.length, 7);
    for (const st of SETS) for (const [text, opts] of st.questions) { assert.ok(text.length > 5 && opts.length === 4 && new Set(opts).size === 4, st.id + ': ' + text); }
    for (const st of weekly) {
      assert.equal(new Date(st.from + 'T12:00:00Z').getUTCDay(), 1, st.id + ' начинается в понедельник');
      assert.equal(new Date(summaryDay(st) + 'T12:00:00Z').getUTCDay(), 5, st.id + ': итог в пятницу');
      assert.ok(st.questions.length >= 18 && st.secs <= 300 && st.questions.length * 9 >= st.secs, st.id + ': вопросов хватает на всё время');
      assert.ok(!SETS.some((o) => o !== st && o.from <= st.to && st.from <= o.to), st.id + ' пересекается с другим набором');
    }
    assert.equal(summaryDay(SETS.find((x) => x.id === 'ba2')), '2026-11-20');
    // С 23 ноября до 24 января сетка без дыр: на каждый день есть набор
    for (let t = Date.parse('2026-11-23T12:00:00Z'); t <= Date.parse('2027-01-24T12:00:00Z'); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10); assert.equal(SETS.filter((x) => x.from <= d && d <= x.to).length, 1, d + ': ровно один блиц'); }
    const st = SETS.find((x) => x.id === 'w_ppt1');
    assert.match(summaryText(st, { top: [], place: null, players: 0 }, '2027-01-15'), /первое место свободно/);
    assert.match(summaryText(st, { top: [{ nick: 'лидер' }], place: 3, players: 7 }, '2027-01-15'), /Ты 3-й из 7, впереди — лидер\. Закрывается 17\.01/);
    assert.match(summaryText(st, { top: [{ nick: 'лидер' }], place: null, players: 4 }, '2027-01-17'), /Сегодня последний день\. Сыграли уже 4/);
  }
  {
    // Вечерний пуш «Завтра в офисе»: молчит без плана и без людей, не перечисляет больше трёх ников
    const { eveText } = require('../server/features');
    const o = (n) => Array.from({ length: n }, (_, i) => ({ nick: 'ник' + (i + 1) }));
    assert.equal(eveText({ noGang: true, office: [] }), null);
    assert.equal(eveText({ locked: true, office: [] }), null);
    assert.equal(eveText({ mine: 'office', office: [] }), null);
    assert.equal(eveText({ mine: 'office', office: o(2) }), 'С тобой будут: ник1, ник2');
    assert.equal(eveText({ mine: 'home', office: o(5) }), 'Будут: ник1, ник2, ник3 и ещё 2. Ты по плану дома');
    assert.equal(eveText({ mine: 'unknown', office: o(1) }), 'Будут: ник1. А ты?');
  }
  {
    const H = require('../server/holidays');
    const dow = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
    for (const d of Object.keys(H.OFF)) assert.ok(dow(d) >= 1 && dow(d) <= 5, 'в OFF только будни: ' + d);
    // 2026: 14 праздничных будней (с переносами), 2027: 15 — сверено с постановлениями № 1466 и № 1187
    assert.equal(Object.keys(H.OFF).filter((d) => d.startsWith('2026')).length, 14);
    assert.equal(Object.keys(H.OFF).filter((d) => d.startsWith('2027')).length, 15);
    assert.equal(H.workdayName('2026-11-04'), null);
    assert.equal(H.workdayName('2026-11-03'), 'Вт');
    assert.equal(H.workdayName('2027-02-20'), 'Пн', 'рабочая суббота');
    assert.ok(H.isShort('2026-11-03'));
    console.log('  ✓ производственный календарь 2026–2027');
  }
  // go.sh качает только файлы из files.txt — забытый файл роняет сервер после обновления (502)
  {
    const fsx = require('node:fs'); const px = require('node:path');
    const root = px.join(__dirname, '..');
    const listed = new Set(fsx.readFileSync(px.join(root, 'files.txt'), 'utf8').split('\n').filter(Boolean));
    const walk = (d) => fsx.readdirSync(px.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]);
    const missing = ['server', 'public', 'scripts'].flatMap(walk).filter((f) => !listed.has(f));
    assert.deepEqual(missing, [], 'нет в files.txt: ' + missing.join(', '));
    console.log('  ✓ files.txt содержит все файлы сервера и клиента');
    // Сервис-воркер кладёт в кэш весь список разом: один несуществующий файл — и новая версия не ставится вовсе
    const shell = [...fsx.readFileSync(px.join(root, 'public/sw.js'), 'utf8').match(/const SHELL = \[(.*?)\];/s)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const gone = shell.filter((f) => f !== '/' && !fsx.existsSync(px.join(root, 'public', f)));
    assert.deepEqual(gone, [], 'в sw.js указаны файлы, которых нет: ' + gone.join(', '));
    console.log('  ✓ все файлы из списка кэша существуют');
  }
  // Клиент: в шаблонах `${...}` не вызываются несуществующие функции. Такая опечатка не видна, пока экран не дойдёт
  // до нужной ветки: блиц молча вставал на серии из трёх верных ответов
  {
    const fs = require('node:fs'), path = require('node:path');
    const dir = path.join(__dirname, '..', 'public', 'js');
    const srcs = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
    const decl = new Set(Object.getOwnPropertyNames(globalThis));
    for (const [, src] of srcs) {
      for (const m of src.matchAll(/\b(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) decl.add(m[1]);
      for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) decl.add(m[1]);
      for (const m of src.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) for (const p of m[1].split(',')) { const n = p.replace(/[{}[\].]/g, ' ').split('=')[0].trim().split(/\s+/).pop(); if (n) decl.add(n); }
      for (const m of src.matchAll(/,\s*([A-Za-z_$][\w$]*)\s*=\s*[^=>]/g)) decl.add(m[1]);
    }
    const bad = new Set();
    for (const [f, src] of srcs) for (const m of src.replace(/\/\/[^\n]*/g, '').matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\(/g)) if (!decl.has(m[1])) bad.add(`${f}: ${m[1]}()`);
    assert.deepEqual([...bad], [], 'вызов необъявленной функции в шаблоне: ' + [...bad].join(', '));
    console.log('  ✓ в шаблонах клиента нет вызовов необъявленных функций');
  }
  // Клиент: у каждой кнопки есть обработчик, у каждого окна — отрисовка. Кнопка без обработчика молчит:
  // так «Ещё» в «Моих событиях» и строка адвента (вела на вкладку, где уже стоишь) ничего не делали
  {
    const fs = require('node:fs'), path = require('node:path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const from = src.indexOf('\nconst actions = {'), to = src.indexOf('\n};', from);
    assert.ok(from > 0 && to > from, 'таблица действий на месте');
    const handlers = new Set([...src.slice(from, to).matchAll(/\n  (?:async )?'?([\w-]+)'?\s*(?:\(|:)/g)].map((m) => m[1]));
    const own = new Set(['streak-close']);   // закрывается своим слушателем
    const orphan = [...new Set([...src.matchAll(/data-act="([\w-]+)"/g)].map((m) => m[1]))].filter((a) => !handlers.has(a) && !own.has(a));
    assert.deepEqual(orphan, [], 'кнопки без обработчика: ' + orphan.join(', '));
    const sf = src.indexOf('function renderSheet'), st = src.indexOf('\nfunction ', sf + 10);
    const cases = new Set([...src.slice(sf, st).matchAll(/case '([\w-]+)'/g)].map((m) => m[1]));
    const noSheet = [...new Set([...src.matchAll(/data-act="open" data-v="([\w-]+)"/g)].map((m) => m[1]))].filter((v) => !cases.has(v));
    assert.deepEqual(noSheet, [], 'окна без отрисовки: ' + noSheet.join(', '));
    assert.ok(cases.has('advent') && /class="adv-strip" data-act="open" data-v="advent"/.test(src), 'строка адвента открывает календарь');
    console.log('  ✓ у каждой кнопки есть обработчик, у каждого окна — отрисовка');
  }
  // Пуши про убранное: столовая, Лига, турнир, битвы, казна, герб, Доска, дела дня, волна. Модули остались ради данных,
  // но слать пуши им нечем — иначе человеку приходит «Как обед?» про столовую, которой в приложении нет
  {
    const fs = require('node:fs'), path = require('node:path');
    const rd = (f) => fs.readFileSync(path.join(__dirname, '..', 'server', f), 'utf8');
    const api = rd('api.js');
    for (const m of ['treasury', 'crestvote', 'gangwar', 'league', 'tourney', 'board', 'todos', 'wave']) {
      const line = api.split('\n').find((l) => l.includes(`${m} = require('./${m}').register({`));
      assert.ok(line && /notify: mute,/.test(line) && !/ notify,/.test(line), `модуль ${m} получает немой notify`);
    }
    assert.ok(!/title: 'Как обед|lunch-rate|Оцени столовую/.test(rd('inbox.js')), 'пуша про столовую нет');
    assert.ok(/^\s*\/\/ setInterval/m.test(rd('league.js')) && /^\s*\/\/ setInterval/m.test(rd('tourney.js')), 'Лига и турнир итоги не подводят');
    const sched = rd('inbox.js') + rd('features.js').slice(rd('features.js').indexOf('  function tick() {'));
    assert.ok(!/title: '[^']*банд/i.test(sched), 'в заголовках пушей по расписанию нет слова «банда»');
    console.log('  ✓ убранные функции не шлют пуши');
  }
  // Журнал изменений: валидный JSON, один день — одна запись, свежие сверху
  {
    const log = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'changelog.json'), 'utf8'));
    const days = log.map((d) => d.day);
    assert.ok(days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
    assert.deepEqual(days, [...new Set(days)].sort().reverse(), 'дни без повторов, свежие сверху');
    assert.ok(log.every((d) => ['new', 'better', 'fix'].every((k) => Array.isArray(d[k])) && d.new.length + d.better.length + d.fix.length > 0));
    // С 9 ноября пишем коротко: строка до 100 знаков, не больше шести строк в списке
    for (const d of log.filter((x) => x.day >= '2026-11-09')) for (const k of ['new', 'better', 'fix']) {
      assert.ok(d[k].length <= 6, `${d.day}: в «${k}» больше шести строк`);
      for (const t of d[k]) assert.ok(t.length <= 100, `${d.day}: длинная строка — ${t.slice(0, 40)}…`);
    }
    console.log('  ✓ журнал изменений');
  }
  // Объёмные аватары: свой PNG туда-обратно, сборка из слоёв, окраска кожи, размеры, мусор во входе
  {
    const ava = require('../server/ava');
    const px = new Uint8ClampedArray(7 * 5 * 4).map((_, i) => (i * 37 + (i >> 3) * 11) & 255);
    const back = ava.decodePng(ava.encodePng(7, 5, px));
    assert.equal(back.w, 7); assert.equal(back.ch, 4);
    assert.deepEqual([...back.data], [...px]);
    assert.ok(ava.available(), 'слои аватаров на месте');
    const look = { skin: '#8D5A3B', hair: '#F4C430', hairStyle: 'bald', hoodie: 'red', outfit: 'tee', eyes: '#3A7BD5' };
    const img = ava.decodePng(ava.render(look, 192));
    assert.equal(img.w, 192); assert.equal(img.h, 192);
    const at = (x, y) => [...img.data.subarray((y * 192 + x) * 4, (y * 192 + x) * 4 + 4)];
    const forehead = at(96, 48);
    assert.equal(forehead[3], 255);
    assert.ok(Math.abs(forehead[0] - 0x8D) < 40 && Math.abs(forehead[2] - 0x3B) < 40 && forehead[0] > forehead[2] + 40, 'лоб в тоне кожи: ' + forehead);
    const chest = at(96, 180);
    assert.ok(chest[0] > chest[1] + 60 && chest[0] > chest[2] + 60, 'футболка красная: ' + chest);
    assert.equal(at(2, 2)[3], 0, 'угол прозрачный');
    assert.equal(ava.decodePng(ava.render(look, 40)).w, 96);
    assert.equal(ava.decodePng(ava.render(look, 9999)).w, 400);
    assert.equal(ava.render(look, 192), ava.render({ ...look }, 192), 'одинаковый образ — из памяти');
    // чужие значения не роняют сборку и не попадают в имена слоёв
    const spec = ava.lookToSpec({ hairStyle: '../../etc', outfit: { a: 1 }, skin: 'red', hat: '__proto__', prop: 'constructor', eyes: '#12' });
    assert.ok(spec.names.every((n) => /^[a-z]+_?[a-z0-9_]*$/.test(n)), spec.names.join());
    assert.ok(ava.render({ hairStyle: '../../etc', hat: '__proto__', prop: 'constructor', pet: 'toString' }, 96).length > 500);
    // рыцарский шлем прячет волосы, бороду, маску и серьги; маска аквалангиста — очки
    const kn = ava.lookToSpec({ hat: 'knight', hairStyle: 'long', beard: 'beard', mask: 'medical', earrings: 'hoops', glasses: true }).names;
    assert.ok(!kn.some((n) => /^(h|bd|mk|er|g)_/.test(n)), kn.join());
    assert.ok(!ava.lookToSpec({ mask: 'scuba', glasses: true }).names.some((n) => n.startsWith('g_')));
    assert.ok(ava.lookToSpec({ preset: 'f', prop: 'sign_lunch' }).names.includes('p_sign_lunch_f'));
    // каждый слой, который может назвать сборщик, есть в наборе
    const parts = ava.parts();
    const L = require('../server/api').LOOK;
    const miss = new Set();
    for (const [k, vals] of Object.entries({ hairStyle: L.hairStyle, eyeShape: L.eyeShape, mouth: L.mouth, beard: L.beard, browShape: L.browShape, nose: L.nose, outfit: L.outfit, neck: L.neck, hat: L.hat, mask: L.mask, prop: L.prop, pet: L.pet, earrings: L.earrings, glassesStyle: L.glassesStyle })) {
      for (const v of vals) for (const preset of ['m', 'f']) for (const n of ava.lookToSpec({ preset, glasses: true, [k]: v }).names) if (!parts[n] && !n.endsWith('_hand')) miss.add(n);
    }
    assert.deepEqual([...miss], [], 'нет слоёв: ' + [...miss].join(', '));
    // тонкая настройка меняет картинку: посадка и размер глаз, губы, пробор, макияж, родинка, возраст, золото
    const base = { hairStyle: 'side', neck: 'tie', preset: 'f' };
    const b0 = ava.render(base, 96);
    for (const ch of [{ eyeGap: 'wide' }, { eyeSize: 'l' }, { lips: 'full' }, { part: 'right' }, { makeup: 'evening' }, { makeup: 'lips' }, { mole: 'chin' }, { age: '1' }, { neck: 'tie_gold' }, { neck: 'tie_crooked' }]) {
      assert.ok(!ava.render({ ...base, ...ch }, 96).equals(b0), 'не влияет на картинку: ' + JSON.stringify(ch));
    }
    console.log('  ✓ объёмные аватары: PNG, сборка, окраска, размеры, защита от мусора, полнота набора');
  }
  {
    // Адвент без банд: с 11 декабря нет заданий про чат банды, до 11-го расписание прежнее
    const { taskOf } = require('../server/advent.js');
    assert.equal(taskOf('2026-12-03', true).kind, 'gang_msg');
    assert.equal(taskOf('2026-12-10', true).kind, 'call');
    assert.equal(taskOf('2026-12-11', true).kind, 'thanks');
    for (let n = 11; n <= 31; n++) {
      const t = taskOf(`2026-12-${n}`, true);
      assert.ok(t.kind !== 'gang_msg' && !/банд/i.test(t.title + t.text), `день ${n}: ${t.title} — ${t.text}`);
      assert.ok(!/банд/i.test(taskOf(`2026-12-${n}`, false).text));
    }
    // Дуэлей больше нет: ни одно задание с 16-го числа на них не ссылается
    for (let n = 16; n <= 31; n++) for (const w of [true, false]) {
      const t = taskOf(`2026-12-${n}`, w);
      assert.ok(t.kind !== 'duel' && !/дуэл|крестики|кости/i.test(t.title + t.text), `день ${n}: ${t.title}`);
    }
    assert.equal(taskOf('2026-12-16', true).kind, 'play');
    assert.equal(taskOf('2026-12-19', false).kind, 'open');
    console.log('  ✓ адвент: с 11 декабря задания без банд, прежние дни не тронуты');
  }
  console.log('\nВсё прошло');
})().catch((e) => { console.error('Провал:', e); process.exitCode = 1; });
