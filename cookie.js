/* Уведомление о cookie (DT 14.12). Сайт не ставит рекламных и аналитических cookie: в браузере хранятся
   только настройки и вход (PIN судьи, личный профиль игрока). Плашка показывается один раз. */
(function () {
  var KEY = 'stl-cookie-ok';
  try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
  var css = '.stl-ck{position:fixed;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9999;width:min(420px,calc(100% - 24px));box-sizing:border-box;text-align:left;' +
    'display:flex;gap:14px;align-items:center;padding:14px 16px;background:#111;color:#efebe0;border:1px solid #2a2a2a;border-radius:12px;' +
    'font:400 14px/1.45 Rubik,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45)}' +
    '.stl-ck a{color:#ff994e;text-decoration:underline;text-underline-offset:2px}' +
    '.stl-ck button{flex:none;border:0;background:#ff6a00;color:#111;border-radius:7px;min-height:44px;font:700 14px Rubik,system-ui,sans-serif;padding:10px 16px;cursor:pointer}' +
    '.stl-ck button:hover{background:#ff934a}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var box = document.createElement('div');
  box.className = 'stl-ck'; box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Cookie');
  box.innerHTML = '<p style="margin:0">Cookie и память браузера нужны для входа и настроек. Без рекламы и слежки. ' +
    '<a href="/politika.html#cookie">Подробнее</a></p><button type="button">Понятно</button>';
  box.querySelector('button').addEventListener('click', function () {
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
    box.remove();
  });
  document.body.appendChild(box);
})();
