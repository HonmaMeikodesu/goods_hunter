import hashlib
import json
from pathlib import Path
import unittest

from check_public_tree import violations


class PublicTreeTest(unittest.TestCase):
    def test_examples_and_public_endpoints(self):
        samples = [
            "https://api.github.com/repos/actions/setup-node",
            "https://docs.python.org/3/library/ipaddress.html",
            "https://mirror.example.org/path",
            "socks5://proxy.example.net:1080",
            "http://[2001:db8::1]:8080 https://127.0.0.1 https://10.0.2.2",
            "--publish 127.0.0.1::8080",
            "URL=https://<collector-host>/search YAHOO_PROXY_PASSWORD=$PROXY_PASSWORD",
            "GOODS_HUNTER_MOBILE_ORIGIN=https://<public-origin>",
            "GOODS_HUNTER_MOBILE_ORIGIN=https://server.example.net",
            "GOODS_HUNTER_MOBILE_CODE=$MOBILE_CODE GOODS_HUNTER_MOBILE_SESSION=${MOBILE_SESSION}",
            "https://server.example.net/api/mobile/updates/apks/example?signature=fixture",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertEqual(list(violations(sample)), [])

    def test_detects_deployment_addresses_without_echoing_them(self):
        host = "deploy" + ".internal"
        ipv4 = ".".join(("172", "18", "20", "42"))
        ipv6 = "::".join(("fd00", "42"))
        samples = {
            f"https://{host}/api/mobile/updates/manifest": "non-example mobile endpoint host",
            f"YAHOO_SSH_HOST={host}": "non-example deployment setting host",
            f"GOODS_HUNTER_MOBILE_ORIGIN={host}": "non-example deployment setting host",
            "GOODS_HUNTER_MOBILE_ORIGIN=" + "private-service": "non-example deployment setting host",
            f'"GOODS_HUNTER_MOBILE_ORIGIN": "https://{host}"': "non-example deployment setting host",
            f"GOODS_HUNTER_COLLECTOR_PAGE_URL=https://{host}/": "non-example deployment setting host",
            f"origin={ipv4}.": "non-example IP address",
            f"https://[{ipv6}]/release": "non-example IP address",
        }
        for sample, reason in samples.items():
            with self.subTest(reason=reason):
                findings = list(violations(sample))
                self.assertIn(reason, findings)
                self.assertTrue(all(sample not in finding for finding in findings))

    def test_detects_recognizable_credentials_and_signed_urls(self):
        samples = {
            "-----BEGIN RSA " + "PRIVATE KEY-----": "embedded credential",
            "ghp_" + "a" * 36: "embedded credential",
            "YAHOO_PROXY_PASSWORD=" + "demo-value": "literal credential setting",
            "GOODS_HUNTER_MOBILE_CODE=" + "654321": "literal credential setting",
            '"GOODS_HUNTER_MOBILE_SESSION": "' + 'fixture-session-literal"': "literal credential setting",
            "https://proxy.example.net/" + "?X-Amz-Signature=demo-value": "credential or signed query in URL",
            "https://" + "fake:demo-value@proxy.example.net/": "credential or signed query in URL",
            f"/api/mobile/updates/apks/{'a' * 64}?signature={'b' * 64}": "literal mobile APK grant URL",
            f"https://server.example.net/api/mobile/updates/apks/{'a' * 64}?expires=999&amp;signature={'b' * 64}":
                "literal mobile APK grant URL",
        }
        for sample, reason in samples.items():
            with self.subTest(reason=reason):
                self.assertIn(reason, list(violations(sample)))

    def test_archive_checksums_match_tracked_content(self):
        root = Path(__file__).resolve().parents[1]
        manifest = root / "ops/deployment-history/manifest.json"
        for entry in json.loads(manifest.read_text(encoding="utf-8")):
            with self.subTest(path=entry["path"]):
                actual = hashlib.sha256((root / entry["path"]).read_bytes()).hexdigest()
                self.assertEqual(actual, entry["sha256"])


if __name__ == "__main__":
    unittest.main()
