"""Общие пределы (спецификация 2026-12-24-amemo-people-network-shared, раздел 10; «Доступ», «Пределы» и «Адреса»).

Один файл на все части: каждая дописывает сюда свои строки, а не держит свои числа у себя. Отказ сверх предела —
429 too_many или 413 too_large.

address_key — одна функция группы адресов для всех пределов по адресу: IPv4 — адрес как есть, IPv4 внутри IPv6
(::ffff:a.b.c.d) — тот же IPv4, IPv6 — его сеть: /64 минутному пределу (у одного клиента их 2^64), /48 суточному.
"""
from __future__ import annotations

import ipaddress

# --- адреса ---
MINUTE_PREFIX = 64              # сеть IPv6 минутного предела запросов без входа
DAY_PREFIX = 48                 # сеть IPv6 суточного предела заявок

# --- сервер без подключения: remote.outside() ---
OUTSIDE_MAX = 64 << 10          # байт ответа (и тела отказа); больше — отказ, не дочитывая
OUTSIDE_DEADLINE = 20.0         # секунд на весь запрос: имя, соединение, TLS, заголовки и тело


def address_key(address: str, prefix: int = MINUTE_PREFIX) -> str:
    """Ключ предела по адресу: IPv4 (и IPv4 внутри IPv6) — адрес, IPv6 — сеть /prefix; не адрес — как есть."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if ip.version == 4:
        return str(ip)
    if ip.ipv4_mapped is not None:
        return str(ip.ipv4_mapped)
    return str(ipaddress.IPv6Network((int(ip), prefix), strict=False))   # без зоны %eth0
