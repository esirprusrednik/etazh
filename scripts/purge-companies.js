// Удаляет всё, что не относится к оставляемой компании (по умолчанию — МТС): людей, банды, офисы, заявки и добавленные компании.
// Запуск на сервере, из /opt/etazh:
//   docker compose exec app node --no-warnings scripts/purge-companies.js          — только показать, что будет удалено
//   docker compose exec app node --no-warnings scripts/purge-companies.js --yes    — удалить
// Перед удалением делается копия базы рядом с ней. Удаление необратимо: вернуть можно только из этой копии.
const path = require('path');
const { config } = require('../server/config');
const { openDb } = require('../server/db');

const KEEP = 'mts';
const yes = process.argv.includes('--yes');
const db = openDb(config.dbPath);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

const users = all('SELECT id, company FROM users WHERE company != ?', KEEP);
const gangs = all('SELECT id, name, company FROM gangs WHERE company != ?', KEEP);
const offices = all('SELECT id, name, company FROM offices WHERE company != ?', KEEP);
const extra = has('companies') ? all('SELECT id, name, domains FROM companies') : [];
const domains = has('access_domains') ? all('SELECT domain, status FROM access_domains') : [];
const names = Object.fromEntries(extra.map((c) => [c.id, c.name]));
const by = {};
for (const u of users) (by[u.company] = by[u.company] || { users: 0, gangs: [], offices: [] }).users++;
for (const g of gangs) (by[g.company] = by[g.company] || { users: 0, gangs: [], offices: [] }).gangs.push(g.name);
for (const o of offices) (by[o.company] = by[o.company] || { users: 0, gangs: [], offices: [] }).offices.push(o.name);

const keepN = db.prepare('SELECT COUNT(*) AS n FROM users WHERE company = ?').get(KEEP).n;
console.log(`Остаётся: МТС — людей ${keepN}, офисов ${db.prepare('SELECT COUNT(*) AS n FROM offices WHERE company = ?').get(KEEP).n}.`);
console.log(Object.keys(by).length || extra.length || domains.length ? '\nБудет удалено:' : '\nУдалять нечего: кроме МТС, в базе никого нет.');
for (const [id, c] of Object.entries(by)) {
  console.log(`  ${names[id] || id}: людей ${c.users}, банд ${c.gangs.length}, офисов ${c.offices.length}${c.offices.length ? ' (' + c.offices.join(', ') + ')' : ''}`);
}
if (extra.length) console.log(`  добавленные компании: ${extra.map((c) => `${c.name} [${c.domains}]`).join('; ')}`);
if (domains.length) console.log(`  заявки и открытые домены: ${domains.map((d) => `${d.domain} (${d.status})`).join(', ')}`);
if (!Object.keys(by).length && !extra.length && !domains.length) process.exit(0);
if (!yes) { console.log('\nЭто только просмотр, ничего не тронуто. Чтобы удалить, запусти ту же команду с --yes. Удаление необратимо.'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const copy = path.join(path.dirname(config.dbPath), `before-purge-${stamp}.sqlite`);
db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
console.log(`\nКопия базы: ${copy}`);

db.exec('BEGIN');
try {
  const del = (sql, ...a) => db.prepare(sql).run(...a).changes;
  let n = 0;
  for (const u of users) {
    try { del('DELETE FROM ach_pairs WHERE other_id = ?', u.id); } catch {}
    n += del('DELETE FROM users WHERE id = ?', u.id); // остальное уходит по связям, как при удалении аккаунта самим человеком
  }
  const ng = del('DELETE FROM gangs WHERE company != ?', KEEP);
  // Всё, что привязано к удаляемым офисам: отметки, сигналы, оценки и прочее — по названию колонки
  const ids = offices.map((o) => o.id);
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    for (const t of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('offices', 'users')")) {
      for (const c of all(`PRAGMA table_info(${JSON.stringify(t.name)})`)) {
        if (c.name === 'office_id' || c.name === 'office') del(`DELETE FROM ${JSON.stringify(t.name)} WHERE ${JSON.stringify(c.name)} IN (${marks})`, ...ids);
      }
    }
  }
  const no = del('DELETE FROM offices WHERE company != ?', KEEP);
  try { del('DELETE FROM login_tokens WHERE company != ?', KEEP); } catch {}
  for (const t of ['companies', 'access_domains', 'access_tokens', 'access_requests']) if (has(t)) del(`DELETE FROM ${t}`);
  const bad = all('PRAGMA foreign_key_check');
  if (bad.length) throw new Error(`остались ссылки на удалённое в таблицах: ${[...new Set(bad.map((b) => b.table))].join(', ')}`);
  db.exec('COMMIT');
  console.log(`Удалено: людей ${n}, банд ${ng}, офисов ${no}. Заявки и добавленные компании очищены.`);
  console.log('Перезапусти приложение, чтобы оно забыло удалённые компании: docker compose restart app');
  console.log(`В копии базы остались удалённые данные. Когда убедишься, что всё в порядке, сотри её: rm ${copy}`);
} catch (e) {
  db.exec('ROLLBACK');
  console.error(`Ничего не удалено, база без изменений: ${e.message}`);
  process.exit(1);
}
