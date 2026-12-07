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
 */
var LIST_MATCHI = 'Матчи';
var LIST_SUDYI = 'Судьи';
var LIST_SOSTAV = 'Составы';
var LIST_IGROKI = 'Игроки';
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
  var name = judges_(ss)[String(req.pin || '').trim()];
  if (!name) return { ok: false, error: 'Неверный PIN' };
  var sh = ss.getSheetByName(LIST_MATCHI);
  if (!sh) return { ok: false, error: 'Нет листа «' + LIST_MATCHI + '»' };
  var H = head_(sh);

  if (req.action === 'sostav') return saveSostav_(ss, req, name);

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
