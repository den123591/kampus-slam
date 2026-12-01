#!/usr/bin/env python3
"""Обновляет данные сайта лиги.

1. Новости: последние посты публичного Telegram-канала (t.me/s/<канал>)
   -> data/novosti.json и картинки в data/novosti-img/.
2. Таблица и расписание: Google Таблица (доступ «все, у кого есть ссылка»)
   -> data/liga.json.

Настройки — data/istochniki.json. Только стандартная библиотека Python.
Запуск: python3 scripts/obnovit.py  (так делает GitHub Actions каждые 15 минут).
Для проверки без сети: --tg-file страница.html, --csv-vuzy файл.csv, --csv-matchi файл.csv
"""
import argparse
import csv
import html
import io
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
IMG_DIR = os.path.join(DATA, 'novosti-img')
UA = 'Mozilla/5.0 (compatible; liga-site-updater/1.0)'


def fetch(url, binary=False):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
    return body if binary else body.decode('utf-8', 'replace')


def write_json(path, obj):
    """Пишет файл только если содержимое изменилось. Возвращает True при изменении."""
    text = json.dumps(obj, ensure_ascii=False, indent=1) + '\n'
    old = None
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            old = f.read()
    if old == text:
        return False
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)
    return True


# ---------------------------------------------------------------- Telegram

class TgParser(HTMLParser):
    """Разбирает страницу t.me/s/<канал>: посты, их текст, дату и первую картинку."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.posts = []
        self.cur = None
        self.depth = 0          # глубина div внутри текущего поста
        self.text_depth = None  # глубина div с текстом поста
        self.skip_depth = None  # глубина div-цитаты (ответ на пост) — пропускаем

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = (a.get('class') or '').split()
        if tag == 'div' and 'tgme_widget_message' in cls and a.get('data-post'):
            self.cur = {'post': a['data-post'], 'service': 'service_message' in cls,
                        'parts': [], 'img': None, 'date': None, 'video': False}
            self.posts.append(self.cur)
            self.depth = 1
            self.text_depth = self.skip_depth = None
            return
        if self.cur is None:
            return
        if tag == 'div':
            self.depth += 1
            if self.skip_depth is None and ('tgme_widget_message_reply' in cls or 'link_preview_description' in cls
                                            or 'tgme_widget_message_link_preview' in cls):
                self.skip_depth = self.depth
            elif (self.text_depth is None and self.skip_depth is None and 'tgme_widget_message_text' in cls):
                self.text_depth = self.depth
        if tag == 'a' and 'tgme_widget_message_reply' in cls and self.skip_depth is None:
            self.skip_depth = -1  # цитата бывает ссылкой: закрываем на </a>
        if tag == 'br' and self.text_depth is not None:
            self.cur['parts'].append('\n')
        style = a.get('style') or ''
        if self.cur['img'] is None and ('tgme_widget_message_photo_wrap' in cls or 'tgme_widget_message_video_thumb' in cls):
            m = re.search(r"background-image:url\('([^']+)'\)", style)
            if m:
                url = m.group(1)
                self.cur['img'] = 'https:' + url if url.startswith('//') else url
            if 'tgme_widget_message_video_thumb' in cls:
                self.cur['video'] = True
        if tag == 'time' and a.get('datetime') and self.cur['date'] is None:
            self.cur['date'] = a['datetime']

    def handle_endtag(self, tag):
        if self.cur is None:
            return
        if tag == 'a' and self.skip_depth == -1:
            self.skip_depth = None
        if tag != 'div':
            return
        if self.text_depth == self.depth:
            self.text_depth = -999  # текст закончился, второй раз не берём
        if self.skip_depth == self.depth:
            self.skip_depth = None
        self.depth -= 1
        if self.depth == 0:
            self.cur = None

    def handle_data(self, data):
        if self.cur is not None and self.text_depth is not None and self.text_depth > 0 \
                and self.skip_depth is None:
            self.cur['parts'].append(data)


def clean_text(parts):
    t = ''.join(parts).replace('\xa0', ' ')
    t = re.sub(r'[ \t]+\n', '\n', t)
    t = re.sub(r'\n{3,}', '\n\n', t)
    return t.strip()


def update_news(cfg, tg_file=None):
    channel = cfg.get('telegram_kanal', '').strip().lstrip('@')
    if not channel:
        print('Новости: канал не указан, пропускаю')
        return False
    page = open(tg_file, encoding='utf-8').read() if tg_file else fetch('https://t.me/s/' + channel)
    p = TgParser()
    p.feed(page)
    skip = set(str(x) for x in cfg.get('skryt_posty', []))
    items = []
    for post in p.posts:
        if post['service']:
            continue
        pid = post['post'].split('/')[-1]
        if pid in skip:
            continue
        text = clean_text(post['parts'])
        if not text and not post['img']:
            continue
        items.append({'id': int(pid) if pid.isdigit() else pid, 'url': 'https://t.me/' + post['post'],
                      'date': post['date'], 'text': text, 'img_src': post['img'], 'video': post['video']})
    items.sort(key=lambda x: x['date'] or '', reverse=True)
    items = items[:int(cfg.get('novostej_na_sajte', 6))]
    if not items:
        print('Новости: постов не нашёл, файл не трогаю')
        return False

    os.makedirs(IMG_DIR, exist_ok=True)
    keep = set()
    out = []
    for it in items:
        img = None
        if it['img_src']:
            name = '%s.jpg' % it['id']
            path = os.path.join(IMG_DIR, name)
            if not os.path.exists(path) and not tg_file:
                try:
                    data = fetch(it['img_src'], binary=True)
                    with open(path, 'wb') as f:
                        f.write(data)
                except Exception as e:  # картинка не скачалась — пост всё равно покажем
                    print('Картинка поста %s: %s' % (it['id'], e))
            if os.path.exists(path):
                img = 'data/novosti-img/' + name
                keep.add(name)
        out.append({'id': it['id'], 'url': it['url'], 'date': it['date'], 'text': it['text'],
                    'img': img, 'video': it['video']})
    for name in os.listdir(IMG_DIR):
        if name not in keep:
            os.remove(os.path.join(IMG_DIR, name))
    changed = write_json(os.path.join(DATA, 'novosti.json'),
                         {'kanal': 'https://t.me/' + channel, 'posty': out})
    print('Новости: %d постов, %s' % (len(out), 'обновлено' if changed else 'без изменений'))
    return changed


# ---------------------------------------------------------- Google Таблица

def sheet_csv(sheet_url, sheet_name):
    m = re.search(r'/spreadsheets/d/([A-Za-z0-9_-]+)', sheet_url)
    if not m:
        raise ValueError('Не похоже на ссылку Google Таблицы: ' + sheet_url)
    url = ('https://docs.google.com/spreadsheets/d/%s/gviz/tq?tqx=out:csv&sheet=%s'
           % (m.group(1), urllib.parse.quote(sheet_name)))
    return fetch(url)


def rows(csv_text):
    r = list(csv.reader(io.StringIO(csv_text)))
    if not r:
        return []
    head = [h.strip().lower() for h in r[0]]
    return [{head[i]: (row[i].strip() if i < len(row) else '') for i in range(len(head))}
            for row in r[1:] if any(c.strip() for c in row)]


def col(row, *names):
    for n in names:
        for k, v in row.items():
            if k.startswith(n):
                return v
    return ''


def to_int(s):
    s = re.sub(r'[^\d-]', '', s or '')
    return int(s) if s not in ('', '-') else None


def norm_date(s):
    s = (s or '').strip()
    m = re.match(r'(\d{4})-(\d{1,2})-(\d{1,2})', s)
    if m:
        y, mo, d = m.groups()
    else:
        m = re.match(r'(\d{1,2})[./](\d{1,2})[./](\d{2,4})', s)
        if not m:
            return None
        d, mo, y = m.groups()
        if len(y) == 2:
            y = '20' + y
    return '%04d-%02d-%02d' % (int(y), int(mo), int(d))


def norm_time(s):
    m = re.match(r'(\d{1,2})[:.](\d{2})', (s or '').strip())
    return '%02d:%s' % (int(m.group(1)), m.group(2)) if m else (s or '').strip()


def vuz_key(s):
    """«3», «Вуз 3», «вуз3» -> «Вуз 3»; иначе как есть."""
    m = re.fullmatch(r'(?:вуз\s*)?(\d+)', (s or '').strip(), re.I)
    return 'Вуз %d' % int(m.group(1)) if m else (s or '').strip()


def build_liga(vuzy_rows, match_rows):
    names = {}
    for r in vuzy_rows:
        k = vuz_key(col(r, '№', 'номер', 'n'))
        v = col(r, 'вуз', 'назв')
        if k and v:
            names[k] = v
    days = {}
    for r in match_rows:
        d = norm_date(col(r, 'дата'))
        if not d:
            continue
        tour = col(r, 'тур') or ''
        if tour and re.fullmatch(r'\d+', tour):
            tour = 'Тур ' + tour
        a, b = vuz_key(col(r, 'вуз а', 'команда а', 'хозя')), vuz_key(col(r, 'вуз б', 'команда б', 'гост'))
        note = col(r, 'примеч', 'коммент')
        day = days.setdefault(d, {'d': d, 't': tour, 'g': []})
        if tour and not day['t']:
            day['t'] = tour
        g = {'time': norm_time(col(r, 'время')), 'a': a, 'b': b,
             'ga': to_int(col(r, 'геймы а', 'счёт а', 'счет а')),
             'gb': to_int(col(r, 'геймы б', 'счёт б', 'счет б'))}
        if note:
            g['note'] = note
        if not a and not b:
            g['res'] = True  # пустая строка с временем = резерв
        day['g'].append(g)
    days = sorted(days.values(), key=lambda x: x['d'])
    for day in days:
        day['g'].sort(key=lambda g: g['time'])

    # Таблица: И — сыграно встреч, В — побед, Очки — выигранные геймы.
    st = {}
    for k in sorted(set(list(names) + ['Вуз %d' % i for i in range(1, 7)]), key=lambda x: (len(x), x)):
        if k.startswith('Вуз '):
            st[k] = {'v': k, 'i': 0, 'w': 0, 'pts': 0, 'diff': 0}
    for day in days:
        if 'финал' in day['t'].lower() or 'полуфинал' in day['t'].lower():
            continue
        for g in day['g']:
            if g['ga'] is None or g['gb'] is None or not g['a'].startswith('Вуз ') or not g['b'].startswith('Вуз '):
                continue
            for me, op, my, their in ((g['a'], g['b'], g['ga'], g['gb']), (g['b'], g['a'], g['gb'], g['ga'])):
                s = st.setdefault(me, {'v': me, 'i': 0, 'w': 0, 'pts': 0, 'diff': 0})
                s['i'] += 1
                s['w'] += my > their
                s['pts'] += my
                s['diff'] += my - their
    table = sorted(st.values(), key=lambda s: (-s['pts'], -s['w'], -s['diff'], s['v']))
    return {'vuzy': names, 'days': days, 'tablica': table}


def update_liga(cfg, csv_vuzy=None, csv_matchi=None):
    url = cfg.get('google_tablica', '').strip()
    if not (url or csv_matchi):
        print('Таблица: ссылка на Google Таблицу не указана, пропускаю')
        return False
    lv, lm = cfg.get('list_vuzy', 'Вузы'), cfg.get('list_matchi', 'Матчи')
    vz = open(csv_vuzy, encoding='utf-8').read() if csv_vuzy else sheet_csv(url, lv)
    mt = open(csv_matchi, encoding='utf-8').read() if csv_matchi else sheet_csv(url, lm)
    liga = build_liga(rows(vz), rows(mt))
    if not liga['days']:
        print('Таблица: в листе «%s» нет строк с датой, файл не трогаю' % lm)
        return False
    changed = write_json(os.path.join(DATA, 'liga.json'), liga)
    print('Таблица: %d игровых дней, %s' % (len(liga['days']), 'обновлено' if changed else 'без изменений'))
    return changed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tg-file')
    ap.add_argument('--csv-vuzy')
    ap.add_argument('--csv-matchi')
    args = ap.parse_args()
    with open(os.path.join(DATA, 'istochniki.json'), encoding='utf-8') as f:
        cfg = json.load(f)
    ok = True
    for fn, kw in ((update_news, {'tg_file': args.tg_file}),
                   (update_liga, {'csv_vuzy': args.csv_vuzy, 'csv_matchi': args.csv_matchi})):
        try:
            fn(cfg, **kw)
        except Exception as e:  # одна часть сломалась — вторая всё равно обновится
            ok = False
            print('ОШИБКА в %s: %s' % (fn.__name__, e), file=sys.stderr)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
