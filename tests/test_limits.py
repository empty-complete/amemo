"""Общие пределы (amemo/limits.py; общая страница 2026-12-24-amemo-people-network-shared, раздел 10; «Доступ»,
«Пределы»): одна группа адресов для всех пределов по адресу и строки пределов."""
import pytest

from amemo import limits
from amemo.service import access


@pytest.mark.parametrize("address,prefix,key", [
    ("203.0.113.4", 64, "203.0.113.4"),
    ("203.0.113.4", 48, "203.0.113.4"),                       # IPv4 — адрес при любой сети
    ("::ffff:203.0.113.4", 64, "203.0.113.4"),                # IPv4 внутри IPv6 — тот же IPv4
    ("::ffff:203.0.113.4", 48, "203.0.113.4"),
    ("2001:db8:1:2::5", 64, "2001:db8:1:2::/64"),
    ("2001:db8:1:2:abcd::1", 64, "2001:db8:1:2::/64"),
    ("2001:db8:1:2::5", 48, "2001:db8:1::/48"),
    ("2001:db8:1:ffff::5", 48, "2001:db8:1::/48"),
    ("fe80::1%eth0", 64, "fe80::/64"),                         # зона адреса не мешает
    ("unknown", 64, "unknown"),                                # не адрес — как есть
])
def test_address_key_groups_ipv4_ipv6_and_mapped(address, prefix, key):
    assert limits.address_key(address, prefix) == key


def test_one_minute_group_is_not_one_day_group():
    a, b = "2001:db8:1:2::5", "2001:db8:1:3::5"
    assert limits.address_key(a, limits.MINUTE_PREFIX) != limits.address_key(b, limits.MINUTE_PREFIX)
    assert limits.address_key(a, limits.DAY_PREFIX) == limits.address_key(b, limits.DAY_PREFIX)


def test_the_rate_key_of_the_service_is_the_minute_group():
    for address in ("2001:db8:1:2::5", "::ffff:203.0.113.4", "203.0.113.4"):
        assert access.limit_key(address) == limits.address_key(address, limits.MINUTE_PREFIX)


def test_rows_of_the_limits():
    assert (limits.MINUTE_PREFIX, limits.DAY_PREFIX) == (64, 48)
    assert limits.OUTSIDE_MAX == 64 * 1024
    assert limits.OUTSIDE_DEADLINE == 20
