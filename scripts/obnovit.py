#!/usr/bin/env python3
"""Обновляет таблицу и расписание сайта лиги.

Google Таблица (доступ «все, у кого есть ссылка», листы «Вузы» и «Матчи»)
-> data/liga.json.

Настройки — data/istochniki.json. Только стандартная библиотека Python.
Запуск: python3 scripts/obnovit.py  (так делает GitHub Actions каждые 15 минут).
Для проверки без сети: --csv-vuzy файл.csv, --csv-matchi файл.csv
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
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
    ap.add_argument('--csv-vuzy')
    ap.add_argument('--csv-matchi')
    args = ap.parse_args()
    with open(os.path.join(DATA, 'istochniki.json'), encoding='utf-8') as f:
        cfg = json.load(f)
    try:
        update_liga(cfg, csv_vuzy=args.csv_vuzy, csv_matchi=args.csv_matchi)
    except Exception as e:
        print('ОШИБКА: %s' % e, file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
