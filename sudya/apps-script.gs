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
var LIST_YAVKA = 'Явка';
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
    a: col('вуз а'), b: col('вуз б'), ga: col('геймы а'), gb: col('геймы б'), sudya: col('судья'), obn: col('обновл'),
    width: h.length
  };
}

function handle_(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (req.action === 'yavka') return yavka_(ss, req);
  var name = judges_(ss)[String(req.pin || '').trim()];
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
  return { ok: true, name: name, rows: rows };
}

/**
 * Явка на встречу из приложения игрока (studenttennisleague.ru/igrok/): «Я буду» / «Не смогу».
 * Пишет на лист «Явка» (создается сам): одна строка = игрок + встреча, повторный ответ перезаписывает.
 * PIN не нужен: ответ только видит капитан, на счет не влияет.
 */
function yavka_(ss, req) {
  var ans = String(req.ans || '').trim().toLowerCase();
  if (ans !== 'буду' && ans !== 'не смогу') return { ok: false, error: 'Ответ: буду или не смогу' };
  var d = String(req.d || ''), t = String(req.time || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return { ok: false, error: 'Нет встречи' };
  var vuz = Number(req.vuz), nomer = Number(req.nomer);
  if (!(vuz >= 1 && vuz <= 6) || !(nomer >= 1 && nomer <= 30)) return { ok: false, error: 'Нет игрока' };
  var fio = String(req.fio || '').replace(/[=+@]/g, '').slice(0, 60);
  var dd = d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = ss.getSheetByName(LIST_YAVKA);
    if (!sh) { sh = ss.insertSheet(LIST_YAVKA); sh.appendRow(['Дата', 'Время', 'Вуз', '№', 'Игрок', 'Ответ', 'Обновлено']); sh.getRange('A:B').setNumberFormat('@'); }
    var vals = sh.getDataRange().getValues(), row = 0;
    for (var i = 1; i < vals.length; i++) {
      if (cellText_(vals[i][0]) === dd && timeText_(vals[i][1]) === t && Number(vals[i][2]) === vuz && Number(vals[i][3]) === nomer) { row = i + 1; break; }
    }
    var line = [dd, t, vuz, nomer, fio, ans, Utilities.formatDate(new Date(), TZ, 'dd.MM.yyyy HH:mm:ss')];
    if (row) sh.getRange(row, 1, 1, line.length).setValues([line]); else sh.appendRow(line);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}
