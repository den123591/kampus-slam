#!/usr/bin/env python3
"""Картинка таблицы после тура для соцсетей.

Запускается вместе с обновлением таблицы (раз в 15 минут, GitHub Actions).
1. Когда все матчи тура внесены судьями и встречи закончились, рисует картинку
   1080×1350 (страница kartinka/?tur=N, снимок через Chrome) и присылает ее DT
   в личку бота с кнопками «Опубликовать в канал» и «Не публиковать».
2. Смотрит, что DT нажал. «Опубликовать» — бот выкладывает картинку в канал.
   Без нажатия DT ничего не публикуется.

Секреты окружения (Settings → Secrets and variables → Actions):
  TG_BOT_TOKEN — токен @studenttennisleague_bot;
  TG_DT_CHAT   — id чата DT с ботом (куда слать на «ок»).
Состояние (какие туры уже отправлены) — data/kartinki.json.

Проверка без Telegram: python3 scripts/kartinka.py --tur 4 --primer --out /tmp/t.png
Отправить тур заново: python3 scripts/kartinka.py --tur 4 --force
Работает только на стандартной библиотеке Python + Google Chrome.
"""
import argparse
import datetime as dt
import functools
import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
STATE = os.path.join(DATA, 'kartinki.json')
CHANNEL = os.environ.get('TG_CHANNEL', '-1004373993362')  # t.me/studenttennisleague
MSK = dt.timezone(dt.timedelta(hours=3))
MEET_LEN = dt.timedelta(hours=3, minutes=30)


# ---------------------------------------------------------- данные

def pick(r, *keys):
    for k in keys:
        for h in r:
            if h.startswith(k):
                return r[h]
    return ''


def num(v):
    m = re.search(r'\d+', str(v or ''))
    return int(m.group()) if m else None


def parse_dt(d, t):
    m = re.match(r'^(\d{1,2})[./](\d{1,2})[./](\d{2,4})', str(d or '').strip()) \
        or re.match(r'^(\d{4})-(\d{1,2})-(\d{1,2})', str(d or '').strip())
    if not m:
        return None
    a, b, c = m.groups()
    y, mo, da = (int(a), int(b), int(c)) if len(a) == 4 else (int(c) + (2000 if len(c) == 2 else 0), int(b), int(a))
    tm = re.search(r'(\d{1,2})[:.](\d{2})', str(t or ''))
    hh, mm = (int(tm.group(1)), int(tm.group(2))) if tm else (15, 0)
    return dt.datetime(y, mo, da, hh, mm, tzinfo=MSK)


def tours(liga):
    """{тур: {'done': bool, 'end': datetime, 'date': datetime}} по листу «Матчи»."""
    out = {}
    for r in liga.get('matchi', []):
        t, a, b = num(pick(r, 'тур')), num(pick(r, 'вуз а')), num(pick(r, 'вуз б'))
        start = parse_dt(pick(r, 'дата'), pick(r, 'время'))
        if not (t and a and b and start):
            continue
        x = out.setdefault(t, {'done': True, 'end': start + MEET_LEN, 'date': start, 'n': 0})
        x['end'] = max(x['end'], start + MEET_LEN)
        x['date'] = min(x['date'], start)
        filled = num(pick(r, 'геймы а')) is not None and num(pick(r, 'геймы б')) is not None
        x['done'] = x['done'] and filled
        x['n'] += 1
    return out


def load(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_state(st):
    with open(STATE, 'w', encoding='utf-8') as f:
        f.write(json.dumps(st, ensure_ascii=False, indent=1) + '\n')


# ---------------------------------------------------------- картинка

def find_chrome():
    for name in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'):
        p = shutil.which(name)
        if p:
            return p
    if os.path.exists('/opt/pw-browsers/chromium'):
        for dp, _, fs in os.walk('/opt/pw-browsers'):
            if 'chrome' in fs and 'chrome-linux' in dp:
                return os.path.join(dp, 'chrome')
    raise RuntimeError('Не найден Google Chrome')


def render(tur, out, primer=False):
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    handler = functools.partial(Quiet, directory=ROOT)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = 'http://127.0.0.1:%d/kartinka/?tur=%d%s' % (srv.server_port, tur, '&primer' if primer else '')
    prof = tempfile.mkdtemp()
    try:
        subprocess.run([find_chrome(), '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
                        '--user-data-dir=' + prof, '--window-size=1080,1350', '--virtual-time-budget=15000',
                        '--screenshot=' + out, url], check=True, timeout=120,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        srv.shutdown()
        shutil.rmtree(prof, ignore_errors=True)
    if not os.path.exists(out) or os.path.getsize(out) < 10000:
        raise RuntimeError('Картинка не получилась')
    return out


# ---------------------------------------------------------- Telegram

def tg(method, fields=None, photo=None):
    token = os.environ['TG_BOT_TOKEN']
    url = 'https://api.telegram.org/bot%s/%s' % (token, method)
    fields = {k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v))
              for k, v in (fields or {}).items()}
    if photo:
        bnd = uuid.uuid4().hex
        body = b''
        for k, v in fields.items():
            body += ('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (bnd, k, v)).encode()
        with open(photo, 'rb') as f:
            body += ('--%s\r\nContent-Disposition: form-data; name="photo"; filename="tablica.png"\r\n'
                     'Content-Type: image/png\r\n\r\n' % bnd).encode() + f.read() + b'\r\n'
        body += ('--%s--\r\n' % bnd).encode()
        req = urllib.request.Request(url, body, {'Content-Type': 'multipart/form-data; boundary=' + bnd})
    else:
        req = urllib.request.Request(url, urllib.parse.urlencode(fields).encode())
    with urllib.request.urlopen(req, timeout=60) as r:
        res = json.load(r)
    if not res.get('ok'):
        raise RuntimeError('Telegram %s: %s' % (method, res.get('description')))
    return res['result']


def caption(tur):
    return ('Таблица после %d тура\n\nМеста 1–4 выходят в плей-офф, финал 12 июня. '
            'Очки — выигранные геймы во всех матчах встреч.' % tur)


def send_to_dt(tur, png, st):
    keys = {'inline_keyboard': [[{'text': 'Опубликовать в канал', 'callback_data': 'pub:%d' % tur},
                                 {'text': 'Не публиковать', 'callback_data': 'no:%d' % tur}]]}
    msg = tg('sendPhoto', {'chat_id': os.environ['TG_DT_CHAT'], 'reply_markup': keys,
                           'caption': 'Картинка для соцсетей. Подпись для канала:\n\n' + caption(tur)}, photo=png)
    st['tury'][str(tur)] = {'status': 'sent', 'file_id': msg['photo'][-1]['file_id'],
                            'dt_msg': msg['message_id'], 'sent': dt.datetime.now(MSK).isoformat(timespec='minutes')}
    print('Тур %d: картинка отправлена DT на «ок»' % tur)


def check_answers(st):
    dt_chat = str(os.environ['TG_DT_CHAT'])
    ups = tg('getUpdates', {'offset': st.get('offset', 0), 'timeout': 0,
                            'allowed_updates': ['callback_query']})
    for u in ups:
        st['offset'] = u['update_id'] + 1
        q = u.get('callback_query')
        if not q:
            continue
        m = re.match(r'^(pub|no):(\d+)$', q.get('data', ''))
        if not m or str(q['from']['id']) != dt_chat:
            tg('answerCallbackQuery', {'callback_query_id': q['id']})
            continue
        act, tur = m.group(1), m.group(2)
        x = st['tury'].get(tur)
        if not x or x['status'] != 'sent':
            tg('answerCallbackQuery', {'callback_query_id': q['id'], 'text': 'Уже решено'})
            continue
        if act == 'pub':
            post = tg('sendPhoto', {'chat_id': CHANNEL, 'photo': x['file_id'], 'caption': caption(int(tur))})
            x.update(status='published', post=post['message_id'])
            note = 'Опубликовано в канале ✓'
        else:
            x['status'] = 'skipped'
            note = 'Не публикуем'
        tg('answerCallbackQuery', {'callback_query_id': q['id'], 'text': note})
        tg('editMessageCaption', {'chat_id': dt_chat, 'message_id': x['dt_msg'],
                                  'caption': note + '\n\n' + caption(int(tur))})
        print('Тур %s: %s' % (tur, note))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tur', type=int, help='только этот тур')
    ap.add_argument('--force', action='store_true', help='отправить DT заново, даже если уже отправляли')
    ap.add_argument('--out', help='только нарисовать картинку в этот файл, без Telegram')
    ap.add_argument('--primer', action='store_true', help='придуманный счет (для проверки)')
    a = ap.parse_args()

    if a.out:
        render(a.tur or 1, a.out, a.primer)
        print('Картинка:', a.out)
        return
    if not (os.environ.get('TG_BOT_TOKEN') and os.environ.get('TG_DT_CHAT')):
        print('Картинка таблицы: нет секретов TG_BOT_TOKEN / TG_DT_CHAT, пропускаю')
        return

    st = load(STATE, {})
    st.setdefault('offset', 0)
    st.setdefault('tury', {})
    before = json.dumps(st, sort_keys=True)
    try:
        check_answers(st)
        liga = load(os.path.join(DATA, 'liga.json'), {})
        now = dt.datetime.now(MSK)
        for t, x in sorted(tours(liga).items()):
            if a.tur and t != a.tur:
                continue
            ready = x['done'] and now >= x['end']
            if a.force and a.tur:
                ready = True
            if ready and (str(t) not in st['tury'] or a.force):
                with tempfile.TemporaryDirectory() as tmp:
                    send_to_dt(t, render(t, os.path.join(tmp, 'tablica.png')), st)
    finally:
        if json.dumps(st, sort_keys=True) != before:
            save_state(st)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:  # не роняем обновление таблицы
        print('ОШИБКА картинки: %s' % e, file=sys.stderr)
        sys.exit(1)
