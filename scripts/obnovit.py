#!/usr/bin/env python3
"""Запасная копия онлайн-таблицы лиги.

Сайт читает Google Таблицу сам, каждые 30 секунд. Этот скрипт раз в 15 минут
сохраняет копию листов «Вузы» и «Матчи» в data/liga.json: если Google
недоступен, сайт покажет последнюю копию. Считает таблицу сам сайт.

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


def update_liga(cfg, csv_vuzy=None, csv_matchi=None):
    url = cfg.get('google_tablica', '').strip()
    if not (url or csv_matchi):
        print('Таблица: ссылка на Google Таблицу не указана, пропускаю')
        return False
    lv, lm = cfg.get('list_vuzy', 'Вузы'), cfg.get('list_matchi', 'Матчи')
    vz = open(csv_vuzy, encoding='utf-8').read() if csv_vuzy else sheet_csv(url, lv)
    mt = open(csv_matchi, encoding='utf-8').read() if csv_matchi else sheet_csv(url, lm)
    liga = {'vuzy': rows(vz), 'matchi': rows(mt)}
    if not liga['matchi']:
        print('Таблица: лист «%s» пустой, файл не трогаю' % lm)
        return False
    changed = write_json(os.path.join(DATA, 'liga.json'), liga)
    print('Таблица: %d строк матчей, %s' % (len(liga['matchi']), 'обновлено' if changed else 'без изменений'))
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
