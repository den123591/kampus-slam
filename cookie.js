/* Уведомление о cookie (DT 14.12). Сайт не ставит рекламных и аналитических cookie: в браузере хранятся
   только настройки и вход (PIN судьи, личный профиль игрока). Плашка показывается один раз. */
(function () {
  var KEY = 'stl-cookie-ok';
  try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
  var css = '.stl-ck{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9999;max-width:560px;margin:0 auto;' +
    'display:flex;gap:14px;align-items:center;padding:14px 16px;background:#111;color:#efebe0;border:1px solid #2a2a2a;border-left:4px solid #ff6a00;' +
    'font:400 13px/1.45 Rubik,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45)}' +
    '.stl-ck a{color:#efebe0;text-decoration:underline;text-underline-offset:2px}' +
    '.stl-ck button{flex:none;border:0;background:#ff6a00;color:#fff;font:600 14px Rubik,system-ui,sans-serif;padding:10px 16px;cursor:pointer}' +
    '.stl-ck button:hover{background:#c81f26}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var box = document.createElement('div');
  box.className = 'stl-ck'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Cookie');
  box.innerHTML = '<p style="margin:0">Мы используем cookie и память браузера только для работы сайта: настройки и вход. Рекламы и слежки нет. ' +
    '<a href="/politika.html#cookie">Подробнее</a></p><button type="button">Понятно</button>';
  box.querySelector('button').addEventListener('click', function () {
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
    box.remove();
  });
  document.body.appendChild(box);
})();
