'use strict';
const el = id => document.getElementById(id);
let data, api, code, version;
const requested = new URLSearchParams(location.search).get('meet');
function status(message) { el('status').textContent = message; }
async function call(action, fields = {}) {
  if (!api) {
    const config = await fetch('../data/istochniki.json', {cache:'no-cache'});
    api = (await config.json()).pult_api;
  }
  const response = await fetch(api, {method:'POST',body:JSON.stringify({action,code,...fields})});
  if (!response.ok) throw Error('Нет связи. Попробуйте ещё раз.');
  const result = await response.json();
  if (!result.ok) throw Error(result.error || 'Не удалось загрузить заявку.');
  return result;
}
function draftKey() { return JSON.stringify(['stl-roster',data.team,el('fixture').value]); }
function selected() { return Array.from(el('players').querySelectorAll('input:checked'), c => c.value); }
function remember(value) {
  try {
    if (value) localStorage.setItem(draftKey(),JSON.stringify(value));
    else localStorage.removeItem(draftKey());
  } catch {}
}
function updateButton() {
  const count = selected().length;
  el('count').textContent = 'Выбрано ' + count + ' · На игру от 8 до 15';
  for (const box of el('players').querySelectorAll('input')) box.disabled = !box.checked && count >= 15;
  el('submit').disabled = !el('fixture').value || count < 8 || count > 15;
}
function showMatch() {
  const index = el('fixture').selectedIndex;
  const fixture = data.fixtures[index];
  el('match').hidden = !fixture;
  if (!fixture) return;
  const [round, when, opponent] = fixture.label.split(' · ');
  el('round').textContent = round;
  el('pair').textContent = data.team + ' — ' + opponent;
  el('when').textContent = when;
  el('dates').replaceChildren(...data.fixtures.map((item, i) => {
    const button = document.createElement('button');
    const [, date] = item.label.split(' · ');
    button.type = 'button';
    button.textContent = date.split(/[ ,]+(?=\d{1,2}:)/)[0];
    button.setAttribute('aria-label', item.label);
    button.setAttribute('aria-pressed', String(i === index));
    button.onclick = () => {
      el('fixture').selectedIndex = i;
      render();
      el('dates').children[i].focus({preventScroll:true});
    };
    return button;
  }));
}
function render() {
  showMatch();
  const entry = data.entries.find(e => e.fixture === el('fixture').value);
  version = entry?.version || '';
  let draft;
  try { draft = JSON.parse(localStorage.getItem(draftKey())); } catch {}
  const restored = draft && draft.version === version;
  const ids = restored ? draft.ids : (entry?.players || []).map(p => p.id);
  el('players').replaceChildren();
  for (const player of data.players) {
    const label = document.createElement('label'), box = document.createElement('input');
    label.className = 'player'; box.type = 'checkbox'; box.value = player.id;
    box.checked = ids.includes(player.id); label.append(box, player.name); el('players').append(label);
  }
  updateButton();
  status(!data.fixtures.length ? 'В расписании пока нет встреч вашего вуза.' :
    !data.players.length ? 'Организатор ещё не добавил игроков вашего вуза.' :
    restored ? 'Открыт черновик на этом устройстве.' : entry ? 'Заявка принята.' : '');
}
el('login').onsubmit = async event => {
  event.preventDefault();
  const button = el('login').querySelector('button');
  button.disabled = true; code = el('code').value.trim(); status('Загружаем встречи…');
  try {
    data = await call('captainList');
    if (!Array.isArray(data.fixtures)) throw Error('Кабинет ещё не подключён.');
    el('fixture').replaceChildren(...data.fixtures.map(f => new Option(f.label,f.key)));
    if (data.fixtures.some(f => f.key === requested)) el('fixture').value = requested;
    el('team').textContent = 'Общая заявка · ' + data.team;
    el('code').value = ''; el('login').hidden = true; el('application').hidden = false; render();
  } catch (err) { status(err.message); } finally { button.disabled = false; }
};
el('players').onchange = () => { remember({version,ids:selected()}); updateButton(); status('Изменения ещё не отправлены.'); };
el('application').onsubmit = async event => {
  event.preventDefault();
  const fixture = el('fixture').value, ids = selected();
  el('fields').disabled = true; el('exit').disabled = true; status('Отправляем заявку…');
  try {
    const result = await call('captainSubmit',{fixture,ids,version});
    data.entries = data.entries.filter(e => e.fixture !== fixture);
    data.entries.push({fixture,version:result.version,players:data.players.filter(p => ids.includes(p.id))});
    remember(null); render();
  } catch (err) { status(err.message); } finally { el('fields').disabled = false; el('exit').disabled = false; }
};
el('exit').onclick = () => { code = ''; data = null; location.reload(); };
