#!/usr/bin/env python3
"""Публикация результатов игрового дня через час после последнего подтверждения.
Расписание и реестр доступны до первого матча. Время московское.
"""
from datetime import datetime, timezone, timedelta
from collections import defaultdict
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


def sheet_api(api, name):
    """Лист через скрипт pult_api (DT 10.12: таблица закрыта, скрипт отдает только открытые столбцы)."""
    q = urllib.parse.quote(json.dumps({'action': 'sheet', 'list': name}, ensure_ascii=False))
    res = json.loads(fetch(api + '?q=' + q))
    if res.get('status') != 'ok':
        raise ValueError('скрипт: ' + str(res.get('error') or res))
    head = [str(c.get('label', '')).strip().lower() for c in res['table']['cols']]
    out = []
    for r in res['table']['rows']:
        vals = [('' if c is None or c.get('v') is None else str(c.get('v'))).strip() for c in r['c']]
        if any(vals):
            out.append({head[i]: (vals[i] if i < len(vals) else '') for i in range(len(head))})
    return out


def read_list(cfg, name):
    api = cfg.get('pult_api', '').strip()
    if api:
        try:
            return sheet_api(api, name)
        except Exception as e:  # старый скрипт или сбой — пробуем открытую ссылку на таблицу
            print('Скрипт не отдал «%s» (%s), пробую таблицу напрямую' % (name, e))
    return rows(sheet_csv(cfg.get('google_tablica', '').strip(), name))


def snapshot(vz, mt, players, lineups, now):
    """Проверяем все назначенные корты каждого дня, пропускаем пустой резерв."""
    days = defaultdict(list)
    for r in mt:
        if r.get('вуз а') and r.get('вуз б') and r.get('дата'):
            days[r['дата']].append(r)

    def complete(day, games):
        by_meet = defaultdict(set)
        times = []
        for r in games:
            if r.get('статус матча') != 'Подтверждён':
                return False
            if not all(r.get(k, '').isdigit() and 0 <= int(r[k]) <= 40 for k in ('геймы а', 'геймы б')):
                return False
            try:
                first = datetime.strptime(r['первое подтверждение'], '%Y-%m-%d %H:%M:%S')
                start = datetime.strptime(day + ' ' + r['время'], '%d.%m.%Y %H:%M')
            except (KeyError, ValueError):
                return False
            if first < start:
                return False
            times.append(first)
            by_meet[r['время'], r['вуз а'], r['вуз б']].add((r['блок'], r['корт']))
        if any(len(slots) != 12 for slots in by_meet.values()):
            return False
        return now >= max(times) + timedelta(hours=1)

    ready = {d for d, games in days.items() if complete(d, games)}
    def fields(r, keys):
        return {k: r[k] for k in keys if k in r}
    matches = []
    for r in mt:
        row = fields(r, ('тур','дата','время','блок','корт','матч','вуз а','вуз б'))
        visible = r.get('дата') in ready and r.get('вуз а') and r.get('вуз б')
        for k in ('геймы а','геймы б'):
            row[k] = r.get(k, '') if visible else ''
        matches.append(row)
    return {
        'vuzy': vz, 'matchi': matches,
        'igroki': [fields(p, ('вуз','№','фио','пол','ракетка','фото','№ ссылки'))
                   for p in players if p.get('фио') and not p.get('пример')],
        'sostav': [fields(p, ('дата','время','вуз','пол','ракетка','№'))
                   for p in lineups if p.get('дата') in ready],
    }


def update_liga(cfg, csv_vuzy=None, csv_matchi=None):
    url = cfg.get('google_tablica', '').strip() or cfg.get('pult_api', '').strip()
    if not (url or csv_matchi):
        print('Таблица: ссылка на Google Таблицу не указана, пропускаю')
        return False
    lv, lm = cfg.get('list_vuzy', 'Вузы'), cfg.get('list_matchi', 'Матчи')
    vz = rows(open(csv_vuzy, encoding='utf-8').read()) if csv_vuzy else read_list(cfg, lv)
    mt = rows(open(csv_matchi, encoding='utf-8').read()) if csv_matchi else read_list(cfg, lm)
    players, lineups = [], []
    if not csv_matchi:
        api = cfg['pult_api']
        players = sheet_api(api, cfg.get('list_igroki','Игроки'))
        lineups = sheet_api(api, 'Составы')
    if not mt or not vz or (not csv_matchi and not players):
        raise ValueError('Неполные данные для публикации')
    now = datetime.now(timezone(timedelta(hours=3))).replace(tzinfo=None)
    liga = snapshot(vz, mt, players, lineups, now)
    if not liga['matchi']:
        print('Таблица: лист «%s» пустой, файл не трогаю' % lm)
        return False
    changed = write_json(os.path.join(DATA, 'liga.json'), liga)
    print('Таблица: %d строк матчей, %s' % (len(liga['matchi']), 'обновлено' if changed else 'без изменений'))
    return changed


def stamp_profiles():
    """Пишем версию только при сборке сайта, независимо от доступности таблицы."""
    import hashlib
    from pathlib import Path
    marker = b'__STL_PROFILE_BUILD__'
    for page in Path(ROOT).glob('*/index.html'):
        src = page.read_bytes()
        if marker not in src:
            continue
        version = hashlib.sha256(src).hexdigest()[:16]
        page.write_bytes(src.replace(marker, version.encode('ascii')))
        page.with_name('profile-version.txt').write_text(version, encoding='ascii')


def main():
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        stamp_profiles()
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
