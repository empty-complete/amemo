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

# --- токены и кто приглашает («Доступ», «Токены», «Кто приглашает») ---
AGENT_TOKENS = 10               # действующих токенов агента у одного человека
OPEN_INVITATIONS = 20           # неиспользованных приглашений у участника, не администратора («Приглашают: все»)
JOINS_A_DAY = 5                 # вошедших по приглашениям одного не-администратора за 24 часа; шестому 429, код цел
CHAIN_DAYS = 7                  # «Вошли за 7 дней»: исключение берёт вошедших через человека за столько дней
CHAIN_NAMES = 5                 # имён за значком «i», дальше «и ещё N»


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
