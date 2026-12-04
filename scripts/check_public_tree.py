import ipaddress
import os
from pathlib import Path
import re
import subprocess
import sys


EXAMPLE_DOMAINS = ("example", "example.com", "example.net", "example.org", "invalid", "localhost", "test")
EXAMPLE_NETWORKS = tuple(map(ipaddress.ip_network, (
    "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32",
)))
ANDROID_EMULATOR_HOST = ipaddress.ip_address("10.0.2.2")

URL = re.compile(
    r"\b(?:https?|wss?|ssh|sftp|socks5h?|rediss?|mysql|smtps?)://"
    r"(?:(?P<userinfo>[^/\s\"'`?<>#\\{}]+)@)?"
    r"(?P<host>\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*)(?::[0-9]+)?"
    r"(?P<tail>[^\s\"'`<>\\]*)", re.ASCII | re.IGNORECASE,
)
IPV4 = re.compile(r"(?<![\w.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?!\w|\.[\w.])")
IPV6 = re.compile(r"(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])", re.IGNORECASE)
ENDPOINT_SETTING = re.compile(
    r"\b(?:GOODS_HUNTER_(?:PUBLIC_URL|SERVER_URL|REDIS_URL|MOBILE_ORIGIN|UPDATES_ORIGIN)|"
    r"YAHOO_(?:SSH_HOST|BROWSER_PROXY|FLEAMARKET_FC_URL)|XIANYU_FC_URL|ALICLOUD_FC_URL)"
    r"[\"']?\s*[:=]\s*[\"']?(?:[a-z][a-z0-9+.-]*://)?(?:[^/\s\"'`?<>#\\{}]+@)?"
    r"((?:[a-z0-9-]+\.)*[a-z][a-z0-9-]*)(?![a-z0-9.-]|://)",
    re.IGNORECASE,
)
FC_HOST = re.compile(r"\b(?:[a-z0-9-]+\.)+(?:fcapp\.run|fc\.aliyuncs\.com)\b", re.IGNORECASE)
PUBLIC_FC_API = "cn-hangzhou.fc.aliyuncs.com"
APP_PATH = re.compile(r"^/api/(?:mobile|config/proxy)(?:[/#?]|$)")
APK_GRANT = re.compile(
    r"/api/mobile/updates/apks/[0-9a-f]{64}\?(?:[^\s\"'`<>#]+&(?:amp;)?)?signature=[0-9a-f]{64}\b",
    re.IGNORECASE,
)
SIGNED_QUERY = re.compile(
    r"(?:[?&]|&amp;)(?:x-(?:amz|goog|oss)-signature|ossaccesskeyid|access_token|downloadToken|authToken)="
    r"[a-z0-9_%+/=-]+", re.IGNORECASE,
)
CREDENTIAL = re.compile(
    r"-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bLTAI[A-Za-z0-9]{12,28}\b|"
    r"\b(?:gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b|"
    r"\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{32,}\b",
)
SECRET_SETTING = re.compile(
    r"\b(?:[A-Z][A-Z0-9_]*_(?:PASSWORD|TOKEN|SECRET|PRIVATE_KEY)|GOODS_HUNTER_(?:COOKIE_KEY|MOBILE_CODE|MOBILE_SESSION))"
    r"[\"']?\s*[:=]\s*[\"']?([A-Za-z0-9_+/.%=-]+)",
)
SECRET_PLACEHOLDERS = frozenset({
    "example", "placeholder", "replace-me", "your-password", "your-token", "your-code", "your-session",
    "local-go-fixture-only",
})


def parse_ip(value):
    try:
        return ipaddress.ip_address(value)
    except ValueError:
        return None


def example_ip(address):
    return (address.is_loopback or address.is_unspecified or address == ANDROID_EMULATOR_HOST
            or any(address in network for network in EXAMPLE_NETWORKS))


def example_host(host):
    host = host.lower().rstrip(".").strip("[]")
    ip = parse_ip(host)
    if ip is not None:
        return example_ip(ip)
    return any(host == suffix or host.endswith("." + suffix) for suffix in EXAMPLE_DOMAINS)


def violations(line):
    if CREDENTIAL.search(line):
        yield "embedded credential"
    if any(value not in SECRET_PLACEHOLDERS for value in SECRET_SETTING.findall(line)):
        yield "literal credential setting"
    if APK_GRANT.search(line):
        yield "literal mobile APK grant URL"
    for pattern in (IPV4, IPV6):
        for candidate in pattern.findall(line):
            address = parse_ip(candidate)
            if address is not None and not example_ip(address):
                yield "non-example IP address"
    for match in URL.finditer(line):
        _, _, password = (match["userinfo"] or "").partition(":")
        if (password and not re.fullmatch(r"\$[A-Za-z_][A-Za-z0-9_]*", password)) or SIGNED_QUERY.search(match["tail"]):
            yield "credential or signed query in URL"
        if APP_PATH.match(match["tail"]) and not example_host(match["host"]):
            yield "non-example mobile or proxy endpoint host"
    if any(not example_host(host) for host in ENDPOINT_SETTING.findall(line)):
        yield "non-example deployment setting host"
    if any(host.lower() != PUBLIC_FC_API for host in FC_HOST.findall(line)):
        yield "literal FC service host"


def main():
    root = Path(__file__).resolve().parents[1]
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).split(b"\0")
    failed = False
    for raw_path in filter(None, paths):
        relative = os.fsdecode(raw_path)
        path = root / relative
        if path.is_symlink():
            lines = [os.readlink(path)]
        elif path.is_file():
            try:
                lines = path.read_text(encoding="utf-8").splitlines()
            except UnicodeDecodeError:
                continue
        else:
            continue
        for number, line in enumerate(lines, 1):
            for reason in dict.fromkeys(violations(line)):
                print(f"{relative}:{number}: {reason}", file=sys.stderr)
                failed = True
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
