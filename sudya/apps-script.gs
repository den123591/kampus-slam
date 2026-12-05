/**
 * Пульт судьи — серверная часть (Google Apps Script).
 * Куда вставить: Google Таблица лиги → Расширения → Apps Script → заменить всё этим текстом → Сохранить.
 * Затем: Начать развёртывание → Новое развёртывание → тип «Веб-приложение»,
 *   «Запуск от имени»: я, «У кого есть доступ»: все → Развернуть → скопировать ссылку (…/exec).
 *
 * Пульт (studenttennisleague.ru/sudya/) присылает сюда PIN судьи и геймы матча.
 * PIN-коды судей — на листе «Судьи» (столбцы «Имя», «PIN»).
 */
var LIST_MATCHI = 'Матчи';
var LIST_SUDYI = 'Судьи';
var TZ = 'Europe/Moscow';

function doPost(e) {
  var req = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {}
  return json_(handle_(req));
}

function doGet(e) {
  var q = (e && e.parameter && e.parameter.q) || '{}';
  var req = {};
  try { req = JSON.parse(q); } catch (err) {}
  if (req.action !== 'list' && req.action !== 'save' && req.action !== undefined) return json_({ok:false});
  return json_(handle_(req));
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
  var map = Object.create(null);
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
    a: col('вуз а'), b: col('вуз б'), ga: col('геймы а'), gb: col('геймы б'), sudya: col('судья'), obn: col('обновл'),
    width: h.length
  };
}

function handle_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (req.action === 'captainList' || req.action === 'captainSubmit') return captain_(ss, req);
  var book = privateBook_(), pin = String(req.pin || '').trim();
  var privateJudge = book && judges_(book)[pin];
  var name = privateJudge || judges_(ss)[pin];
  if (!name) return { ok: false, error: 'Неверный PIN' };
  var sh = ss.getSheetByName(LIST_MATCHI);
  if (!sh) return { ok: false, error: 'Нет листа «' + LIST_MATCHI + '»' };
  var H = head_(sh);

  if (req.action === 'save') {
    var row = Number(req.row);
    var ga = req.ga === '' || req.ga === null ? '' : Number(req.ga);
    var gb = req.gb === '' || req.gb === null ? '' : Number(req.gb);
    if (!(row >= 2 && row <= sh.getLastRow())) return { ok: false, error: 'Нет такой строки' };
    if ((ga !== '' && !(ga >= 0 && ga <= 40)) || (gb !== '' && !(gb >= 0 && gb <= 40))) return { ok: false, error: 'Геймы от 0 до 40' };
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var cur = sh.getRange(row, 1, 1, H.width).getValues()[0];
      // защита от сдвига строк: проверяем, что это тот же матч
      if (req.key && req.key !== cellText_(cur[H.data]) + ' ' + timeText_(cur[H.vremya]) + ' ' + cellText_(cur[H.blok]) + '/' + cellText_(cur[H.kort])) {
        return { ok: false, error: 'Таблица изменилась, обновите пульт' };
      }
      sh.getRange(row, H.ga + 1).setValue(ga);
      sh.getRange(row, H.gb + 1).setValue(gb);
      if (H.sudya >= 0) sh.getRange(row, H.sudya + 1).setValue(name);
      if (H.obn >= 0) sh.getRange(row, H.obn + 1).setValue(Utilities.formatDate(new Date(), TZ, 'dd.MM.yyyy HH:mm:ss'));
    } finally {
      lock.releaseLock();
    }
    return { ok: true, name: name, saved: { row: row, ga: ga, gb: gb } };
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
      sudya: H.sudya >= 0 ? cellText_(v[H.sudya]) : ''
    });
  }
  return { ok: true, name: name, rows: rows, entries: privateJudge ? entries_(book) : [] };
}

// Однократная настройка владельцем в редакторе Apps Script.
function setupCaptainOffice() {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (props.getProperty('CAPTAIN_BOOK')) return;
    var book = SpreadsheetApp.create('СТЛ — заявки и составы');
    var captains = book.getSheets()[0].setName('Капитаны');
    captains.appendRow(['Вуз', 'Код капитана']);
    for (var i = 1; i <= 6; i++) captains.appendRow(['Вуз ' + i, Utilities.getUuid()]);
    book.insertSheet('Игроки').appendRow(['Вуз', 'ID игрока', 'Имя']);
    book.insertSheet('Заявки').appendRow(['Встреча', 'Вуз', 'Состав JSON', 'Версия']);
    var judges = book.insertSheet('Судьи');
    judges.appendRow(['Имя', 'Код судьи']);
    var source = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LIST_SUDYI);
    if (source) source.getDataRange().getDisplayValues().slice(1).forEach(function (r) {
      if (r[0]) judges.appendRow([r[0], Utilities.getUuid()]);
    });
    props.setProperty('CAPTAIN_BOOK', book.getId());
  } finally { lock.releaseLock(); }
}

function privateBook_() {
  var id = PropertiesService.getScriptProperties().getProperty('CAPTAIN_BOOK');
  return id ? SpreadsheetApp.openById(id) : null;
}

function fixture_(tour, a, b) {
  return JSON.stringify([tour].concat([a,b].sort()));
}

function entries_(book) {
  return book.getSheetByName('Заявки').getDataRange().getDisplayValues().slice(1)
    .map(function (r, i) {
      return {row:i+2, fixture:r[0], team:r[1], players:JSON.parse(r[2]), version:r[3]};
    });
}

function captain_(ss, req) {
  var book = privateBook_();
  if (!book) return {ok:false,error:'Приём заявок ещё не открыт'};
  var access = book.getSheetByName('Капитаны').getDataRange().getDisplayValues().slice(1)
    .find(function (r) { return r[1] && r[1] === req.code; });
  if (!access) return {ok:false,error:'Проверьте код капитана'};
  var team = access[0];
  var players = book.getSheetByName('Игроки').getDataRange().getDisplayValues().slice(1)
    .filter(function (r) { return r[0] === team && r[1] && r[2]; })
    .map(function (r) { return {id:r[1],name:r[2]}; });
  var sh = ss.getSheetByName(LIST_MATCHI), h = head_(sh), fixtures = new Map();
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    var a = cellText_(r[h.a]), b = cellText_(r[h.b]), tour = cellText_(r[h.tur]);
    if (!a || !b || (a !== team && b !== team)) return;
    var key = fixture_(tour,a,b);
    fixtures.set(key,{key:key,label:'Тур ' + tour + ' · ' + cellText_(r[h.data]) + ' ' + timeText_(r[h.vremya]) + ' · ' + (a === team ? b : a)});
  });
  if (req.action === 'captainList') {
    return {ok:true, team:team, players:players, fixtures:Array.from(fixtures.values()),
      entries:entries_(book).filter(function (e) {return e.team === team;})};
  }
  if (!fixtures.has(req.fixture) || !Array.isArray(req.ids) || !req.ids.length)
    return {ok:false,error:'Выберите встречу и игроков'};
  if (req.ids.length < 8 || req.ids.length > 15) return {ok:false,error:'На игру нужно выбрать от 8 до 15 участников'};
  var selected = players.filter(function (p) {return req.ids.indexOf(p.id) >= 0;});
  if (selected.length !== req.ids.length || new Set(selected.map(function (p) {return p.id;})).size !== selected.length)
    return {ok:false,error:'Список игроков изменился. Откройте заявку заново'};
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var current = entries_(book).find(function (e) {return e.team === team && e.fixture === req.fixture;});
    var payload = JSON.stringify(selected);
    if (current && JSON.stringify(current.players) === payload) return {ok:true,version:current.version};
    if ((current ? current.version : '') !== req.version) return {ok:false,error:'Есть более новая заявка. Откройте её заново'};
    var version = Utilities.getUuid(), sheet = book.getSheetByName('Заявки');
    sheet.getRange(current ? current.row : sheet.getLastRow()+1,1,1,4).setValues([[req.fixture,team,payload,version]]);
    return {ok:true,version:version};
  } finally {lock.releaseLock();}
}
