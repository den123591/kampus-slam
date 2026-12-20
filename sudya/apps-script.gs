/**
 * Пульт судьи — серверная часть (Google Apps Script).
 * Куда вставить: Google Таблица лиги → Расширения → Apps Script → заменить всё этим текстом → Сохранить.
 * Затем: Начать развёртывание → Новое развёртывание → тип «Веб-приложение»,
 *   «Запуск от имени»: я, «У кого есть доступ»: все → Развернуть → скопировать ссылку (…/exec).
 *
 * Пульт (studenttennisleague.ru/sudya/) присылает сюда PIN судьи и геймы матча.
 * PIN-коды судей — на листе «Судьи» (столбцы «Имя», «PIN»).
 * Перед встречей судья отмечает состав (3 парня + 3 девушки каждого вуза) — лист «Составы» создается сам.
 * По составу приложение игрока (studenttennisleague.ru/igrok/) раздает геймы матчей игрокам.
 *
 * Telegram-бот @studenttennisleague_bot (DT 10.12) тоже живет здесь: три кнопки — «Мой профиль»,
 * «Таблица», «Пульт судьи». Токен бота: Настройки проекта (шестеренка) → Свойства скрипта →
 * свойство TG_BOT_TOKEN. В код токен не писать.
 *
 * Безопасность (DT 14.12), свойства скрипта (там же, где TG_BOT_TOKEN):
 *   TG_WEBHOOK_SECRET — любая длинная случайная строка; ссылка webhook бота должна кончаться на …/exec?s=<эта строка>.
 *     Без нее кто угодно может слать скрипту «сообщения от Telegram». Пока свойства нет, проверка выключена.
 *   TG_ADMIN_CHAT — id чата DT с ботом: туда придет тревога, если кто-то подбирает PIN.
 *   PIN судей на листе «Судьи» — не короче 8 цифр (лучше 10 случайных), иначе вход не пустит.
 *   Лист «Журнал» создается сам: каждая правка счета (кто, когда, было → стало). Наружу не отдается.
 */
var LIST_MATCHI = 'Матчи';
var LIST_SUDYI = 'Судьи';
var LIST_SOSTAV = 'Составы';
var LIST_IGROKI = 'Игроки';
var TZ = 'Europe/Moscow';

function renewTest_() {
  var day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var cache = CacheService.getScriptCache();
  if (cache.get('test-day') === day) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Тест');
    if (!sh || sh.getSheetId() !== 771203) return;
    if (sh.getRange('B3').getDisplayValue() !== day) {
      var code = Utilities.getUuid().replace(/-/g,'').slice(0,20).toUpperCase();
      sh.getRange('B2:B3').setNumberFormat('@').setValues([[code],[day]]);
      SpreadsheetApp.flush();
    }
    cache.put('test-day',day,14400);
  } finally { lock.releaseLock(); }
}

function onOpen() { renewTest_(); }

function sandbox_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Тест');
  var denied = {ok:false,error:'Проверьте код или войдите заново'};
  if (!sh || sh.getSheetId() !== 771203) return denied;
  var cache = CacheService.getScriptCache();
  var day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  if (req.op === 'login') {
    renewTest_();
    var code = String(req.code || '').trim().toUpperCase();
    if (!/^[A-F0-9]{20}$/.test(code) || code !== sh.getRange('B2').getDisplayValue()) return denied;
    var token = Utilities.getUuid();
    cache.put('sandbox:' + token, day, 14400);
    return {ok:true,session:token};
  }
  var key = 'sandbox:' + String(req.session || '');
  if (key.length !== 44 || cache.get(key) !== day) return denied;
  if (req.op === 'logout') { cache.remove(key); return {ok:true}; }
  if (req.op === 'mixWrite') {
    var clear = req.ga === '' && req.gb === '' && req.final === false;
    var valid = function(n) { return Number.isInteger(n) && n >= 0 && n <= 40; };
    if (req.row !== -1 || typeof req.final !== 'boolean' || (!clear && (!valid(req.ga) || !valid(req.gb))) ||
        (req.final && req.ga + req.gb === 0)) return {ok:false,error:'Проверьте счёт'};
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      sh.getRange('B5:D5').setValues([[req.ga,req.gb,clear ? '' : req.final ? 'Подтверждён' : 'Идёт']]);
      SpreadsheetApp.flush();
    } finally { lock.releaseLock(); }
    return {ok:true,practice:true,confirmed:req.final,saved:{row:-1,ga:req.ga,gb:req.gb}};
  }
  if (req.op !== 'mixOpen') return denied;
  var row = sh.getRange('B5:D5').getValues()[0];
  var mix = row[0] === '' || row[1] === '' ? null : {ga:Number(row[0]),gb:Number(row[1]),confirmed:row[2] === 'Подтверждён'};
  return {ok:true,practice:true,mix:mix,igroki:readIgroki_(ss).filter(function(p) {
    return p.vuz === 6 && p.nomer >= 1 && p.nomer <= 4;
  })};
}

/* Временный публичный виджет. Фиксированный микст, только чтение. */
function demoRating_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Тест');
  if (!sh || sh.getSheetId() !== 771203) return {ok:false};
  var row = sh.getRange('B5:D5').getValues()[0];
  var empty = row.every(function(x) { return x === ''; });
  if (!empty && (['Идёт','Подтверждён'].indexOf(row[2]) < 0 ||
      !row.slice(0,2).every(function(x) { return Number.isInteger(x) && x >= 0 && x <= 40; }))) return {ok:false};
  var list = readIgroki_(ss);
  var names = [1,3,2,4].map(function(n) {
    var found = list.filter(function(p) { return p.vuz === 6 && p.nomer === n; });
    if (found.length !== 1) return '';
    var fio = found[0].fio.trim().split(/\s+/);
    return fio[0] + (fio[1] ? ' ' + fio[1][0] + '.' : '');
  });
  if (names.indexOf('') >= 0) return {ok:false};
  return {ok:true, demo:true, names:names, score:empty ? null : row.slice(0,2), final:row[2] === 'Подтверждён'};
}

function doPost(e) {
  var req = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {}
  if (req.action === 'demoRating') return json_(demoRating_());
  if (req.action === 'sandbox') return json_(sandbox_(req));
  if (req.action === 'kod') return json_(loginKod_(req.kod)); // профиль игрока: код в теле запроса, не в адресе
  if (req.update_id) {
    // защита от поддельных сообщений «от Telegram»: в ссылке webhook стоит секрет ?s=… (свойство TG_WEBHOOK_SECRET)
    var sec = PropertiesService.getScriptProperties().getProperty('TG_WEBHOOK_SECRET');
    if (sec && (!e.parameter || e.parameter.s !== sec)) return HtmlService.createHtmlOutput('ok');
    try { bot_(req); } catch (err) { console.error(err); }
    // HtmlService отвечает Telegram сразу кодом 200 (ContentService дает 302, и Telegram шлет повторы)
    return HtmlService.createHtmlOutput('ok');
  }
  return json_(handle_(req));
}

function doGet(e) {
  var q = (e && e.parameter && e.parameter.q) || '{}';
  var req = {};
  try { req = JSON.parse(q); } catch (err) {}
  var cb = e && e.parameter && e.parameter.cb;
  if (req.action === 'sheet' && req.list === 'Вузы') { try { renewTest_(); } catch (_) {} }
  if (req.action === 'sheet') return jsonp_(publicSheet_(req.list), cb);
  if (req.action === 'kod') return jsonp_(loginKod_(req.kod), cb);
  // PIN только через POST: в адресе (GET) он попадает в журналы и историю браузера
  return json_({ ok: false, error: 'Только POST' });
}

/* ---------- открытые данные для сайта и приложения (DT 10.12: сама таблица закрыта) ----------
   Сайт, /vstrechi/ и /igrok/ читают листы через скрипт, а не напрямую из таблицы.
   Отдаются только листы из PUBLIC_LISTS и только открытые столбцы: коды, PIN, телефоны,
   почта, даты рождения и размеры не уходят никогда. */
var PUBLIC_LISTS = ['Вузы', 'Матчи', 'Игроки', 'Составы'];
var HIDDEN_COLS = /^(код|pin|пин|телеф|почт|e-?mail|дата рожд|др$|размер|паспорт|справк)/i;
// Лист «Игроки» — личные данные: наружу только эти столбцы (белый список). Новый столбец
// (Telegram, адрес, студбилет…) сам НЕ откроется, пока его не впишут сюда.
var IGROKI_OPEN = /^(вуз|№|номер|фио|фамил|имя|пол|курс|разряд|ракетка|факультет|рост|рука|фото|игровой|пример)/i;

function jsonp_(obj, cb) {
  if (cb && /^[\w$.]{1,60}$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + JSON.stringify(obj) + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return json_(obj);
}

function publicCell_(v) {
  if (v instanceof Date) return v.getFullYear() < 1950 ? Utilities.formatDate(v, TZ, 'HH:mm') : Utilities.formatDate(v, TZ, 'dd.MM.yyyy');
  return v === null || v === undefined ? '' : v;
}

/* ответ в том же виде, что у Google (gviz): { status, table: { cols: [{label}], rows: [{c: [{v}]}] } } */
function publicSheet_(list) {
  list = String(list || '');
  if (PUBLIC_LISTS.indexOf(list) < 0) return { status: 'error', error: 'Лист закрыт' };
  var cache = CacheService.getScriptCache(), key = 'sheet:' + list, hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(list);
  if (!sh || sh.getLastRow() < 1) return { status: 'ok', table: { cols: [], rows: [] } };
  var vals = sh.getDataRange().getValues(), head = vals[0].map(function (x) { return String(x).trim(); });
  var keep = [];
  head.forEach(function (h, i) { if (h && !HIDDEN_COLS.test(h) && (list !== LIST_IGROKI || IGROKI_OPEN.test(h))) keep.push(i); });
  var out = {
    status: 'ok',
    table: {
      cols: keep.map(function (i) { return { label: head[i] }; }),
      rows: vals.slice(1).map(function (r) { return { c: keep.map(function (i) { return { v: publicCell_(r[i]) }; }) }; })
    }
  };
  try { cache.put(key, JSON.stringify(out), 15); } catch (err) {}
  return out;
}

/* ---------- личные коды игроков (DT 10.12) ----------
   Лист «Игроки», столбец «Код». Код вводится один раз в приложении — и профиль становится «моим».
   Коды выдает функция vydatKody (выбрать ее рядом с «Выполнить»): заполняет пустые клетки «Код». */
function igrokiSheet_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LIST_IGROKI);
  if (!sh) return null;
  var vals = sh.getDataRange().getValues(), h = vals[0].map(function (x) { return String(x).trim().toLowerCase(); });
  function col(names) { for (var i = 0; i < h.length; i++) for (var j = 0; j < names.length; j++) if (h[i].indexOf(names[j]) === 0) return i; return -1; }
  return { sh: sh, vals: vals, kod: col(['код']), vuz: col(['вуз']), nomer: col(['№', 'номер']) };
}

function normKod_(k) { return String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function loginKod_(kod) {
  kod = normKod_(kod);
  if (kod.length < 6) return { ok: false, error: 'Код из 6 знаков' };
  var t = igrokiSheet_();
  if (!t || t.kod < 0) return { ok: false, error: 'Коды еще не выданы' };
  for (var r = 1; r < t.vals.length; r++) {
    if (normKod_(t.vals[r][t.kod]) === kod) {
      var v = Number(String(t.vals[r][t.vuz]).replace(/\D/g, '')), n = Number(String(t.vals[r][t.nomer]).replace(/\D/g, ''));
      if (v && n) return { ok: true, id: v + '-' + n };
    }
  }
  Utilities.sleep(800); // медленно на ошибке — подбирать коды бессмысленно
  return { ok: false, error: 'Такого кода нет. Проверьте или спросите у ответственного вуза' };
}

function vydatKody() {
  var t = igrokiSheet_();
  if (!t) { console.log('Нет листа «' + LIST_IGROKI + '»'); return; }
  if (t.kod < 0) { t.kod = t.vals[0].length; t.sh.getRange(1, t.kod + 1).setValue('Код'); }
  var abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', used = {}, n = 0;
  for (var r = 1; r < t.vals.length; r++) used[normKod_(t.vals[r][t.kod])] = 1;
  for (var r2 = 1; r2 < t.vals.length; r2++) {
    if (normKod_(t.vals[r2][t.kod]) || !String(t.vals[r2][t.nomer]).trim()) continue;
    var k;
    do { k = ''; for (var i = 0; i < 6; i++) k += abc.charAt(Math.floor(Math.random() * abc.length)); } while (used[k]);
    used[k] = 1;
    t.sh.getRange(r2 + 1, t.kod + 1).setValue(k.slice(0, 3) + '-' + k.slice(3));
    n++;
  }
  console.log('Выдано новых кодов: ' + n);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function cellText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'dd.MM.yyyy');
  return String(v === null || v === undefined ? '' : v).trim();
}

function timeText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  return String(v || '').trim();
}

function judges_(ss) {
  var sh = ss.getSheetByName(LIST_SUDYI);
  var map = {};
  if (!sh) return map;
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    var name = cellText_(vals[i][0]), pin = cellText_(vals[i][1]);
    if (name && pin) map[pin] = name;
  }
  return map;
}

function head_(sh) {
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim().toLowerCase(); });
  function col(name) {
    for (var i = 0; i < h.length; i++) if (h[i].indexOf(name) === 0) return i;
    return -1;
  }
  return {
    tur: col('тур'), data: col('дата'), vremya: col('время'), blok: col('блок'), kort: col('корт'), match: col('матч'),
    a: col('вуз а'), b: col('вуз б'), ga: col('геймы а'), gb: col('геймы б'), sudya: col('судья'), obn: col('обновл'), final: col('статус матча'), first: col('первое подтверждение'),
    width: h.length
  };
}

/* защита PIN от подбора. Apps Script не видит адрес (IP) того, кто стучится, поэтому закрывать вход
   по счетчику нельзя: злоумышленник закрыл бы его и настоящим судьям в день игры. Поэтому:
   1) PIN длинный — не короче PIN_MIN цифр (DT: 10 случайных цифр на листе «Судьи»), подбор займет годы;
   2) каждая ошибка медленная (1,5 с);
   3) больше 20 ошибок за 10 минут — DT получает сообщение в Telegram (свойство скрипта TG_ADMIN_CHAT = id чата DT). */
var PIN_MIN = 8;

function pinFail_() {
  var c = CacheService.getScriptCache(), n = Number(c.get('pin:fails') || 0) + 1;
  c.put('pin:fails', String(n), 600);
  if (n >= 20 && !c.get('pin:alert')) {
    c.put('pin:alert', '1', 3600);
    var admin = PropertiesService.getScriptProperties().getProperty('TG_ADMIN_CHAT');
    if (admin) try { tg_('sendMessage', { chat_id: admin, text: '⚠️ Пульт судьи: ' + n + ' неверных PIN за 10 минут. Похоже на подбор. Если это не судьи — смените PIN на листе «Судьи».' }); } catch (err) {}
  }
  Utilities.sleep(1500);
}

function audit_(ss, row, H, cur, ga, gb, name) {
  // журнал правок: кто, когда, какой матч, было → стало (лист «Журнал» создается сам; наружу не отдается)
  var sh = ss.getSheetByName('Журнал');
  if (!sh) { sh = ss.insertSheet('Журнал'); sh.appendRow(['Когда', 'Судья', 'Строка', 'Матч', 'Было', 'Стало']); sh.setFrozenRows(1); }
  sh.appendRow([Utilities.formatDate(new Date(), TZ, 'dd.MM.yyyy HH:mm:ss'), name, row,
    cellText_(cur[H.data]) + ' ' + timeText_(cur[H.vremya]) + ' корт ' + cellText_(cur[H.kort]) + ' ' + cellText_(cur[H.match]),
    cellText_(cur[H.ga]) + ':' + cellText_(cur[H.gb]), ga + ':' + gb]);
}

/* ключи входа судей (DT 14.12): после верного PIN судья получает случайный ключ на TOK_HOURS часов.
   В телефоне хранится ключ, а не PIN. Ключ умирает сам, по кнопке «Выйти» и сразу, если строку судьи
   убрали с листа «Судьи» или сменили ему PIN. */
var TOK_HOURS = 16;

function tokGet_(tok) {
  if (!/^[a-f0-9]{64}$/.test(String(tok || ''))) return null;
  var v = PropertiesService.getScriptProperties().getProperty('tok:' + tok);
  if (!v) return null;
  try { v = JSON.parse(v); } catch (e) { return null; }
  return v.exp > Date.now() ? v : null;
}

function tokNew_(pin) {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  var live = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('tok:') !== 0) return;
    var exp = 0; try { exp = JSON.parse(all[k]).exp; } catch (e) {}
    if (exp < now) props.deleteProperty(k); else live.push([exp, k]);
  });
  // не больше 40 живых ключей: старые удаляются (судей 6, хватит на все телефоны)
  live.sort(function (x, y) { return x[0] - y[0]; }).slice(0, Math.max(0, live.length - 39)).forEach(function (x) { props.deleteProperty(x[1]); });
  var tok = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('tok:' + tok, JSON.stringify({ pin: pin, exp: now + TOK_HOURS * 3600 * 1000 }));
  return tok;
}

// Только уникальная запись с явной ролью на закрытом листе судей.
function seasonAdmin_(ss, pin) {
  var rows = ss.getSheetByName(LIST_SUDYI).getDataRange().getValues();
  var role = rows.shift().map(function(x){return String(x).trim().toLowerCase();}).indexOf('роль');
  if (role < 2 || !pin || String(pin).length < PIN_MIN) return false;
  var found = rows.filter(function(r){return cellText_(r[1]) === pin;});
  return found.length === 1 && cellText_(found[0][role]) === 'Администратор сезона';
}
function pastDay_(d) {
  var date = String(d).split('.').reverse().join('-');
  return date < Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}
function handle_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), name = '', newTok = '';
  if (req.tok) {
    var t = tokGet_(req.tok);
    name = t ? judges_(ss)[t.pin] : '';
    if (!name) { if (t) PropertiesService.getScriptProperties().deleteProperty('tok:' + req.tok); return { ok: false, relogin: true, error: 'Вход истек. Введите PIN заново' }; }
    if (req.action === 'logout') { PropertiesService.getScriptProperties().deleteProperty('tok:' + req.tok); return { ok: true }; }
  } else {
    var pin = String(req.pin || '').trim();
    name = pin.length >= PIN_MIN ? judges_(ss)[pin] : '';
    if (!name) { pinFail_(); return { ok: false, error: 'Неверный PIN' }; }
    newTok = tokNew_(pin);
  }
  var admin = seasonAdmin_(ss, req.tok ? t.pin : pin);
  var res = handleJudge_(ss, req, name, admin);
  if (res.ok && res.rows) res.seasonAdmin = admin;
  if (newTok && res.ok) res.tok = newTok;
  return res;
}

function handleJudge_(ss, req, name, admin) {
  var sh = ss.getSheetByName(LIST_MATCHI);
  if (!sh) return { ok: false, error: 'Нет листа «' + LIST_MATCHI + '»' };
  var H = head_(sh);

  if (req.action === 'sostav') {
    if (!admin && pastDay_(req.data)) return {ok:false,error:'Прошедший тур исправляет администратор сезона'};
    return saveSostav_(ss, req, name);
  }

  if (req.action === 'save') {
    var row = Number(req.row);
    var ga = req.ga === '' || req.ga === null ? '' : Number(req.ga);
    var gb = req.gb === '' || req.gb === null ? '' : Number(req.gb);
    if (!(row >= 2 && row <= sh.getLastRow())) return { ok: false, error: 'Нет такой строки' };
    if ((ga !== '' && !(ga >= 0 && ga <= 40)) || (gb !== '' && !(gb >= 0 && gb <= 40))) return { ok: false, error: 'Геймы от 0 до 40' };
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      H = head_(sh);
      var final = req.final === true;
      if (final && (!Number.isInteger(ga) || !Number.isInteger(gb))) return {ok:false,error:'Проверьте счёт'};
      if (final && H.final < 0) {
        H.final = H.width++;
        sh.getRange(1,H.final+1).setValue('Статус матча');
      }
      if (final && H.first < 0) {
        H.first = H.width++;
        sh.getRange(1,H.first+1).setValue('Первое подтверждение');
      }
      var cur = sh.getRange(row, 1, 1, H.width).getValues()[0];
      if (!admin && pastDay_(cellText_(cur[H.data]))) return {ok:false,error:'Прошедший тур исправляет администратор сезона'};
      if (H.final >= 0 && cur[H.final] === 'Подтверждён') {
        if (!final) return {ok:false,error:'Итог уже подтверждён. Обновите список матчей.'};
        if (String(cur[H.ga]) !== req.beforeA || String(cur[H.gb]) !== req.beforeB) {
          if (String(cur[H.ga]) === String(ga) && String(cur[H.gb]) === String(gb))
            return {ok:true,confirmed:true,name:name,saved:{row:row,ga:ga,gb:gb}};
          return {ok:false,error:'Счёт уже изменился. Обновите список и проверьте матч.'};
        }
      }
      // защита от сдвига строк: проверяем, что это тот же матч
      if (req.key && req.key !== cellText_(cur[H.data]) + ' ' + timeText_(cur[H.vremya]) + ' ' + cellText_(cur[H.blok]) + '/' + cellText_(cur[H.kort])) {
        return { ok: false, error: 'Таблица изменилась, обновите пульт' };
      }
      if (admin && final) audit_(ss, row, H, cur, ga, gb, 'Администратор · ' + name);
      else try { audit_(ss, row, H, cur, ga, gb, name); } catch (err) { console.error(err); }
      // Правка приостанавливает публикацию до нового подтверждения. Срок не сдвигается.
      if (!final && H.final >= 0) sh.getRange(row,H.final+1).clearContent();
      sh.getRange(row, H.ga + 1).setValue(ga);
      sh.getRange(row, H.gb + 1).setValue(gb);
      if (H.sudya >= 0) sh.getRange(row, H.sudya + 1).setValue(name);
      if (H.obn >= 0) sh.getRange(row, H.obn + 1).setValue(Utilities.formatDate(new Date(), TZ, 'dd.MM.yyyy HH:mm:ss'));
      if (final) {
        if (!cur[H.first]) sh.getRange(row,H.first+1).setNumberFormat('@').setValue(Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd HH:mm:ss'));
        sh.getRange(row,H.final+1).setValue('Подтверждён');
      }
      SpreadsheetApp.flush();
      CacheService.getScriptCache().remove('sheet:' + LIST_MATCHI);
    } finally {
      lock.releaseLock();
    }
    return { ok: true, name: name, confirmed:final, saved: { row: row, ga: ga, gb: gb } };
  }

  // action: list — все матчи для пульта
  var vals = sh.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < vals.length; i++) {
    var v = vals[i];
    if (!cellText_(v[H.a]) || !cellText_(v[H.b])) continue;
    rows.push({
      row: i + 1, tur: cellText_(v[H.tur]), data: cellText_(v[H.data]), vremya: timeText_(v[H.vremya]),
      blok: cellText_(v[H.blok]), kort: cellText_(v[H.kort]), match: cellText_(v[H.match]),
      a: cellText_(v[H.a]), b: cellText_(v[H.b]), ga: cellText_(v[H.ga]), gb: cellText_(v[H.gb]),
      confirmed: H.final >= 0 && v[H.final] === 'Подтверждён',
      sudya: H.sudya >= 0 ? cellText_(v[H.sudya]) : ''
    });
  }
  return { ok: true, name: name, rows: rows, sostav: readSostav_(ss), igroki: readIgroki_(ss) };
}

/* ---------- состав на встречу (DT 07.12) ---------- */
var SOSTAV_HEAD = ['Дата', 'Время', 'Вуз', 'Пол', 'Ракетка', '№', 'Игрок', 'Судья', 'Обновлено'];

function readSostav_(ss) {
  var sh = ss.getSheetByName(LIST_SOSTAV);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().map(function (v) {
    return { data: cellText_(v[0]), vremya: timeText_(v[1]), vuz: Number(v[2]), pol: cellText_(v[3]), rk: Number(v[4]), nomer: cellText_(v[5]), fio: cellText_(v[6]) };
  });
}

/* игроки из заявок (лист «Игроки», если он есть): вуз, №, ФИО, пол */
function readIgroki_(ss) {
  var sh = ss.getSheetByName(LIST_IGROKI);
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getDataRange().getValues(), h = vals[0].map(function (x) { return String(x).trim().toLowerCase(); });
  function col(names) { for (var i = 0; i < h.length; i++) for (var j = 0; j < names.length; j++) if (h[i].indexOf(names[j]) === 0) return i; return -1; }
  var cV = col(['вуз']), cN = col(['№', 'номер']), cF = col(['фио']), cL = col(['фамил']), cI = col(['имя']), cP = col(['пол']);
  var out = [];
  for (var r = 1; r < vals.length; r++) {
    var v = vals[r], fio = cF >= 0 ? cellText_(v[cF]) : (cellText_(v[cL]) + ' ' + (cI >= 0 ? cellText_(v[cI]) : '')).trim();
    var vuz = Number(String(v[cV]).replace(/\D/g, '')), nomer = Number(String(v[cN]).replace(/\D/g, ''));
    if (vuz && nomer && fio) out.push({ vuz: vuz, nomer: nomer, fio: fio, pol: /^ж/i.test(cellText_(v[cP])) ? 'ж' : 'м' });
  }
  return out;
}

/* req: { data: 'дд.мм.гггг', vremya: 'чч:мм', vuz: 1..6, slots: [{ pol: 'м'|'ж', rk: 1..3, nomer: '' (не вышел) | число, fio }] } */
function saveSostav_(ss, req, name) {
  var d = String(req.data || ''), t = String(req.vremya || ''), vuz = Number(req.vuz), slots = req.slots || [];
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return { ok: false, error: 'Нет встречи' };
  if (!(vuz >= 1 && vuz <= 6) || slots.length !== 6) return { ok: false, error: 'Нужно 6 мест: 3 парня и 3 девушки' };
  var seen = {};
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if ((s.pol !== 'м' && s.pol !== 'ж') || !(s.rk >= 1 && s.rk <= 3)) return { ok: false, error: 'Неверное место в составе' };
    if (s.nomer !== '' && s.nomer !== null) {
      if (!(Number(s.nomer) >= 1 && Number(s.nomer) <= 30)) return { ok: false, error: 'Неверный номер игрока' };
      if (seen[s.nomer]) return { ok: false, error: 'Один игрок стоит на двух местах' };
      seen[s.nomer] = 1;
    }
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = ss.getSheetByName(LIST_SOSTAV);
    if (!sh) { sh = ss.insertSheet(LIST_SOSTAV); sh.appendRow(SOSTAV_HEAD); sh.getRange('A:B').setNumberFormat('@'); sh.setFrozenRows(1); }
    var vals = sh.getDataRange().getValues();
    for (var r = vals.length - 1; r >= 1; r--) {
      if (cellText_(vals[r][0]) === d && timeText_(vals[r][1]) === t && Number(vals[r][2]) === vuz) sh.deleteRow(r + 1);
    }
    var now = Utilities.formatDate(new Date(), TZ, 'dd.MM.yyyy HH:mm:ss');
    var lines = slots.map(function (s) {
      var no = s.nomer === '' || s.nomer === null ? '' : Number(s.nomer);
      return [d, t, vuz, s.pol, Number(s.rk), no, no === '' ? 'не вышел' : String(s.fio || '').replace(/^[=+@-]+/, '').slice(0, 60), name, now];
    });
    sh.getRange(sh.getLastRow() + 1, 1, lines.length, SOSTAV_HEAD.length).setValues(lines);
  } finally {
    lock.releaseLock();
  }
  return { ok: true, sostav: readSostav_(ss) };
}

/* ---------- Telegram-бот (DT 10.12): Мой профиль, Таблица, Пульт судьи ---------- */
var SITE = 'https://studenttennisleague.ru';
var VUZ_NAMES = { 'Вуз 1': 'МГТУ им. Н. Э. Баумана', 'Вуз 2': 'МГИМО', 'Вуз 3': 'Губкинский университет', 'Вуз 4': 'РЭУ им. Г. В. Плеханова', 'Вуз 5': 'Вуз определяется', 'Вуз 6': 'Финансовый университет' };

function tg_(method, payload) {
  var token = PropertiesService.getScriptProperties().getProperty('TG_BOT_TOKEN');
  if (!token) throw new Error('Нет TG_BOT_TOKEN в свойствах скрипта');
  return UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true
  });
}

function botKeyboard_() {
  // кнопки под сообщением бота (их видно на любом телефоне); «Мой профиль» — первая кнопка и синяя кнопка меню слева (DT 10.12)
  return {
    inline_keyboard: [
      [{ text: '👤 Открыть мой профиль', web_app: { url: SITE + '/igrok/' } }],
      [{ text: '🏆 Таблица', callback_data: 'tab' }],
      [{ text: '🎾 Пульт судьи', web_app: { url: SITE + '/sudya/' } }]
    ]
  };
}

function sendTable_(chatId) {
  tg_('sendMessage', {
    chat_id: chatId, parse_mode: 'HTML', text: standingsText_(), disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: 'Все встречи и шахматка', url: SITE + '/vstrechi/' }], [{ text: '↩︎ Меню', callback_data: 'menu' }]] }
  });
}

function sendMenu_(chatId) {
  tg_('sendMessage', {
    chat_id: chatId, parse_mode: 'HTML', reply_markup: botKeyboard_(),
    text: '<b>Студенческая теннисная лига</b>\n\n' +
      '👤 <b>Мой профиль</b> — статистика, матчи, рейтинг. Всегда открывается синей кнопкой слева внизу.\n' +
      '🏆 <b>Таблица</b> — места вузов, счет сразу после матчей.\n' +
      '🎾 <b>Пульт судьи</b> — для судей, вход по PIN.'
  });
}

function bot_(upd) {
  // Telegram может прислать одно обновление дважды — отвечаем один раз
  var cache = CacheService.getScriptCache(), key = 'u' + upd.update_id;
  if (cache.get(key)) return;
  cache.put(key, '1', 21600);
  var q = upd.callback_query;
  if (q && q.message && q.message.chat.type === 'private') {
    tg_('answerCallbackQuery', { callback_query_id: q.id });
    if (q.data === 'tab') sendTable_(q.message.chat.id); else sendMenu_(q.message.chat.id);
    return;
  }
  var m = upd.message;
  if (!m || !m.chat || m.chat.type !== 'private') return;
  var text = String(m.text || '').trim().toLowerCase();
  if (text === '/id') { tg_('sendMessage', { chat_id: m.chat.id, text: 'Ваш id чата: ' + m.chat.id + '\nВпишите его в свойство скрипта TG_ADMIN_CHAT, чтобы получать тревоги.' }); return; }
  if (text.indexOf('табл') === 0 || text === '/tablica') sendTable_(m.chat.id); else sendMenu_(m.chat.id);
}

function esc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function parseStart_(d, t) {
  var dd = d instanceof Date ? Utilities.formatDate(d, TZ, 'dd.MM.yyyy') : String(d || '').trim();
  var m = dd.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})/);
  if (!m) return null;
  var tt = t instanceof Date ? Utilities.formatDate(t, TZ, 'HH:mm') : String(t || '15:00');
  var h = tt.match(/(\d{1,2})[:.](\d{2})/) || [0, 15, 0];
  return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) + 'T' + ('0' + h[1]).slice(-2) + ':' + h[2];
}

function standingsText_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(LIST_MATCHI);
  var names = {}, vz = ss.getSheetByName('Вузы');
  if (vz) vz.getDataRange().getValues().slice(1).forEach(function (r) {
    var k = String(r[0] || '').match(/\d+/), nm = String(r[2] || '').trim();
    if (k && nm && !/^вуз\s*\d/i.test(nm)) names['Вуз ' + k[0]] = nm;
  });
  var nameOf = function (v) { return names[v] || VUZ_NAMES[v] || v; };
  var st = {}, now = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm"), tours = {};
  for (var i = 1; i <= 6; i++) st['Вуз ' + i] = { v: 'Вуз ' + i, w: 0, meets: {} };
  var H = head_(sh), vals = sh.getDataRange().getValues();
  for (var r = 1; r < vals.length; r++) {
    var v = vals[r], a = cellText_(v[H.a]), b = cellText_(v[H.b]);
    var start = parseStart_(v[H.data], v[H.vremya]);
    if (!a || !b || !start || now < start) continue;
    var ga = v[H.ga], gb = v[H.gb];
    if (ga === '' || gb === '' || ga === null || gb === null) continue;
    [[a, Number(ga)], [b, Number(gb)]].forEach(function (x) {
      var s = st[x[0]] || (st[x[0]] = { v: x[0], w: 0, meets: {} });
      s.w += x[1]; s.meets[start] = 1;
    });
    tours[cellText_(v[H.tur])] = 1;
  }
  var order = Object.keys(st).map(function (k) { return st[k]; }).sort(function (p, q) {
    var np = /определя/i.test(nameOf(p.v)) ? 'яяя' : nameOf(p.v), nq = /определя/i.test(nameOf(q.v)) ? 'яяя' : nameOf(q.v);
    return q.w - p.w || np.localeCompare(nq, 'ru');
  });
  var played = Object.keys(tours).length;
  var lines = order.map(function (s, i) {
    var n = Object.keys(s.meets).length;
    return (i < 4 && played ? '🔴 ' : '▫️ ') + '<b>' + (i + 1) + '.</b> ' + esc_(nameOf(s.v)) + ' — <b>' + s.w + '</b>' + (n ? ' <i>(' + n + ' встр.)</i>' : '');
  });
  return '<b>Таблица СТЛ · сезон 2027</b>\n' +
    (played ? 'Сыграно туров: ' + played + '. Очки = выигранные геймы.' : 'Сезон стартует 30 января 2027.') + '\n\n' +
    lines.join('\n') + (played ? '\n\n🔴 Места 1–4 — плей-офф, финал 12 июня.' : '');
}

/* Проверка бота: выбрать «proverkaBota» в списке рядом с «Выполнить» и нажать «Выполнить».
   В журнале будет видно, есть ли токен и отвечает ли Telegram. */
function proverkaBota() {
  var token = PropertiesService.getScriptProperties().getProperty('TG_BOT_TOKEN');
  if (!token) { console.log('НЕТ токена: Настройки проекта → Свойства скрипта → TG_BOT_TOKEN'); return; }
  var r = tg_('getMe', {});
  console.log('Telegram ответил: ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
  var w = tg_('getWebhookInfo', {});
  console.log('Webhook: ' + w.getContentText().replace(/"url":"[^"]*"/, '"url":"…"').slice(0, 300));
}

/* Безопасность (DT 14.12): выбрать «ustanovitWebhook» рядом с «Выполнить» и нажать «Выполнить».
   Сам придумает секрет (если его нет), запишет в свойство TG_WEBHOOK_SECRET и переставит webhook бота
   на ссылку с этим секретом. Запускать после каждого «Новое развертывание», если ссылка …/exec поменялась. */
function ustanovitWebhook() {
  var props = PropertiesService.getScriptProperties(), sec = props.getProperty('TG_WEBHOOK_SECRET');
  if (!sec) { sec = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); props.setProperty('TG_WEBHOOK_SECRET', sec); }
  // ссылка веб-приложения, как в data/istochniki.json → pult_api (она не секретная)
  var url = ScriptApp.getService().getUrl();
  if (!/\/exec$/.test(url || '')) url = 'https://script.google.com/macros/s/AKfycbwd2QwqPAhYcINWqgePahtQIOIFAMPV2NX8jZ5B4nSU9bjYMhNzb3XN2AioHsoLI9wv/exec';
  if (!url || !/\/exec$/.test(url)) { console.log('Сначала разверните веб-приложение (нужна ссылка …/exec). Сейчас: ' + url); return; }
  var r = tg_('setWebhook', { url: url + '?s=' + sec, drop_pending_updates: true, allowed_updates: ['message', 'callback_query'] });
  console.log('Telegram: ' + r.getContentText().slice(0, 200));
}
