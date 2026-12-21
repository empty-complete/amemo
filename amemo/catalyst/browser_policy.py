"""Public HTTP origins for the credential-free document reader."""

import ipaddress
import re
from urllib.parse import urlsplit

from .dispatch import Refused


def domain(value):
    try:
        host = value.rstrip(".").encode("idna").decode("ascii").lower()
        if "%" in host:
            raise ValueError
        if ":" in host:
            return str(ipaddress.IPv6Address(host))
        if len(host) > 253 or not all(
            re.fullmatch(r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?", part) for part in host.split(".")
        ):
            raise ValueError
        return host
    except (ValueError, AttributeError, UnicodeError):
        raise Refused("invalid_domain") from None


def site_allowed(host, denied, allowed=()):
    key = domain(host)

    def matches(entries):
        return any(key == d or key.endswith("." + d) for d in map(domain, entries))

    return not matches(denied) and (not allowed or matches(allowed))


def public_ip(value):
    ip = ipaddress.ip_address(value)
    if ip.version == 6 and (ip.ipv4_mapped or ip.sixtofour or ip.teredo or ip not in ipaddress.ip_network("2000::/3")):
        return False
    if str(ip) == "168.63.129.16":  # Azure platform virtual address
        return False
    return ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local)


def origin(url, rules):
    if (
        not isinstance(url, str)
        or len(url) > 2048
        or not url.isascii()
        or "\\" in url
        or any(ord(c) <= 32 or ord(c) == 127 for c in url)
    ):
        raise Refused("invalid_url")
    try:
        p = urlsplit(url)
        port = {"https": 443, "http": 80}.get(p.scheme)
        if not port or p.username is not None or p.password is not None or p.port not in (port, None):
            raise ValueError
        host = domain(p.hostname)
    except ValueError:
        raise Refused("invalid_url") from None
    if (
        ("." not in host and ":" not in host)
        or host.endswith((".localhost", ".local", ".internal", ".home.arpa"))
        or host == "localhost"
    ):
        raise Refused("site_blocked", 403)
    if not rules["enabled"] or not site_allowed(host, rules["denied"], rules.get("allowed", ())):
        raise Refused("site_blocked", 403)
    return p, host, port
