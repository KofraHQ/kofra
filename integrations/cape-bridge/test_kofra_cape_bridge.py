"""Tests for the Kofra ↔ CAPE bridge, against fake Kofra and CAPE servers. Run: python3 -m unittest -v"""

import email.parser
import email.policy
import hashlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kofra_cape_bridge as b  # noqa: E402

SAMPLE = b"MZ fake installer bytes"
SAMPLE_SHA = hashlib.sha256(SAMPLE).hexdigest()
FILE_ID = "11111111-2222-3333-4444-555555555555"

REPORT = {
    "info": {"duration": 120, "machine": {"name": "win10-1"}},
    "network": {
        "dns": [
            {"request": "telemetry.vendor.com", "type": "A", "answers": [{"type": "A", "data": "203.0.113.10"}]},
            {"request": "nothing.vendor.com", "type": "A", "answers": [{"type": "NXDOMAIN", "data": ""}]},
            {"request": "ctldl.windowsupdate.com", "type": "A", "answers": [{"type": "A", "data": "198.51.100.200"}]},
        ],
        "hosts": [
            {"ip": "203.0.113.10", "hostname": "telemetry.vendor.com", "ports": [443], "country_name": "unknown"},
            {"ip": "45.33.32.156", "hostname": "", "ports": [9999]},
        ],
        "domains": [{"domain": "telemetry.vendor.com", "ip": ""}],
        # CAPE keeps flows as tuples (src, sport, dst, dport, offset, time); some versions write dicts.
        "tcp": [["192.168.56.101", 49700, "203.0.113.10", 443, 0, 1.0], ["192.168.56.101", 49701, "192.168.56.1", 2042, 0, 1.0]],
        "udp": [{"src": "192.168.56.101", "sport": 5353, "dst": "224.0.0.251", "dport": 5353}, {"src": "192.168.56.101", "sport": 50000, "dst": "45.33.32.156", "dport": 9999}],
        "http": [{"host": "updates.vendor.com", "port": 80, "uri": "/check", "method": "GET"}],
        "dead_hosts": [["198.18.0.9", 8443]],
    },
}


class Fake:
    """One HTTP server playing both Kofra and CAPE, recording what it was sent."""

    def __init__(self):
        self.queue = [{"id": FILE_ID, "fileName": "vpn.exe", "sha256": SAMPLE_SHA, "size": len(SAMPLE), "os": "windows", "arch": "x64",
                       "app": "vpn", "version": "1.0.0", "download": f"/download/{FILE_ID}", "report": f"/api/v1/artifacts/{FILE_ID}/network-report"}]
        self.content = SAMPLE
        self.statuses = ["pending", "reported"]
        self.submissions = []
        self.reports = []
        self.auth = []
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def send(self, code, body, ctype="application/json"):
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                fake.auth.append((self.path, self.headers.get("Authorization")))
                if self.path == "/store/api/v1/network-checks/queue":
                    return self.send(200, {"items": fake.queue})
                if self.path == f"/store/download/{FILE_ID}":
                    return self.send(200, fake.content, "application/octet-stream")
                if self.path.startswith("/apiv2/tasks/status/"):
                    s = fake.statuses.pop(0) if len(fake.statuses) > 1 else fake.statuses[0]
                    return self.send(200, {"error": False, "data": s})
                if self.path.startswith("/apiv2/tasks/get/report/"):
                    return self.send(200, REPORT)
                self.send(404, {"title": "nope"})

            def do_POST(self):
                fake.auth.append((self.path, self.headers.get("Authorization")))
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if self.path == "/apiv2/tasks/create/file/":
                    msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(
                        b"Content-Type: " + self.headers["Content-Type"].encode() + b"\r\n\r\n" + body)
                    parts = {p.get_param("name", header="content-disposition"): p for p in msg.iter_parts()}
                    fake.submissions.append({k: (p.get_filename(), p.get_payload(decode=True)) for k, p in parts.items()})
                    return self.send(200, {"error": [], "data": {"task_ids": [40 + len(fake.submissions)], "message": "ok"}})
                self.send(404, {})

            def do_PUT(self):
                fake.auth.append((self.path, self.headers.get("Authorization")))
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == f"/store/api/v1/artifacts/{FILE_ID}/network-report":
                    fake.reports.append(body)
                    return self.send(200, {"status": "done"})
                self.send(404, {})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


class ReadingReports(unittest.TestCase):
    def test_every_address_named_where_it_can_be(self):
        conns = b.connections_from_report(REPORT)
        by = {(c.get("host"), c.get("ip"), c.get("port"), c.get("protocol")) for c in conns}
        # The IP the guest looked up by name is reported under that name.
        self.assertIn(("telemetry.vendor.com", "203.0.113.10", 443, "tcp"), by)
        self.assertIn((None, "45.33.32.156", 9999, "udp"), by)
        self.assertIn(("updates.vendor.com", None, 80, "http"), by)
        self.assertIn((None, "198.18.0.9", 8443, "tcp"), by)
        # Names looked up but never connected to still count: the attempt is what matters.
        self.assertIn(("nothing.vendor.com", None, None, "dns"), by)
        hosts = {c.get("host") or c.get("ip") for c in conns}
        # Multicast and the guest's own network (the result server) are left out.
        self.assertNotIn("224.0.0.251", hosts)
        self.assertNotIn("192.168.56.1", hosts)

    def test_ignore_list_and_private_addresses(self):
        conns = b.connections_from_report(REPORT, {"windowsupdate.com", "45.33.32.0/24"})
        hosts = {c.get("host") or c.get("ip") for c in conns}
        self.assertNotIn("ctldl.windowsupdate.com", hosts)
        self.assertNotIn("45.33.32.156", hosts)
        self.assertIn("telemetry.vendor.com", hosts)
        kept = {c.get("host") or c.get("ip") for c in b.connections_from_report(REPORT, keep_private=True)}
        self.assertIn("192.168.56.1", kept)

    def test_an_empty_report_has_no_connections(self):
        self.assertEqual(b.connections_from_report({}), [])
        self.assertEqual(b.connections_from_report({"network": {}}), [])


class TheLoop(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.dir = tempfile.mkdtemp()
        env = {"KOFRA_URL": self.fake.url + "/store/", "KOFRA_SANDBOX_TOKEN": "kfr_sandbox", "CAPE_URL": self.fake.url, "CAPE_TOKEN": "capetok",
               "CAPE_MACHINE": "win10-1", "CAPE_TIMEOUT": "180", "BRIDGE_STATE_FILE": os.path.join(self.dir, "state.json"), "BRIDGE_IGNORE": "windowsupdate.com"}
        self.cfg = b.Config.from_env(env)

    def tearDown(self):
        self.fake.close()

    def test_submits_waits_and_reports(self):
        bridge = b.Bridge(self.cfg)
        bridge.round()  # downloads and submits; CAPE says pending
        self.assertEqual(len(self.fake.submissions), 1)
        sub = self.fake.submissions[0]
        self.assertEqual(sub["file"], ("vpn.exe", SAMPLE))
        self.assertEqual(sub["machine"][1], b"win10-1")
        self.assertEqual(sub["timeout"][1], b"180")
        self.assertNotIn("package", sub)  # empty settings aren't sent
        self.assertEqual(self.fake.reports, [])

        bridge.round()  # still in Kofra's queue, already submitted: not again; CAPE has reported
        self.assertEqual(len(self.fake.submissions), 1)
        self.assertEqual(len(self.fake.reports), 1)
        rep = self.fake.reports[0]
        self.assertEqual(rep["tool"], "CAPE (task 41)")
        self.assertIn("win10-1", rep["notes"])
        hosts = {c.get("host") or c.get("ip") for c in rep["connections"]}
        self.assertIn("telemetry.vendor.com", hosts)
        self.assertNotIn("ctldl.windowsupdate.com", hosts)
        self.assertEqual(b.State(self.cfg.state_file).items, {})

        # Tokens go to the right places.
        self.assertTrue(all(a == "Bearer kfr_sandbox" for p, a in self.fake.auth if p.startswith("/store/")))
        self.assertTrue(all(a == "Token capetok" for p, a in self.fake.auth if p.startswith("/apiv2/")))

    def test_survives_a_restart_without_submitting_twice(self):
        b.Bridge(self.cfg).round()
        b.Bridge(self.cfg).round()
        self.assertEqual(len(self.fake.submissions), 1)
        self.assertEqual(len(self.fake.reports), 1)

    def test_refuses_a_file_whose_checksum_differs(self):
        self.fake.content = b"something else"
        b.Bridge(self.cfg).round()
        self.assertEqual(self.fake.submissions, [])

    def test_skips_files_over_the_size_limit(self):
        self.cfg.max_bytes = 4
        b.Bridge(self.cfg).round()
        self.assertEqual(self.fake.submissions, [])

    def test_retries_a_failed_analysis_once_then_gives_up(self):
        self.fake.statuses = ["failed_analysis"]
        bridge = b.Bridge(self.cfg)
        bridge.round()  # submit, fails
        bridge.round()  # submit again, fails
        bridge.round()  # gave up: not again
        self.assertEqual(len(self.fake.submissions), 2)
        self.assertEqual(self.fake.reports, [])
        self.assertEqual(b.State(self.cfg.state_file).items[FILE_ID]["status"], "gave_up")

    def test_dry_run_prints_instead_of_reporting(self):
        bridge = b.Bridge(self.cfg, dry_run=True)
        out = io.StringIO()
        with redirect_stdout(out):
            bridge.round()
            bridge.round()
        self.assertEqual(self.fake.reports, [])
        self.assertIn("telemetry.vendor.com", out.getvalue())

    def test_baseline_writes_an_ignore_file(self):
        target = os.path.join(self.dir, "ignore.txt")
        env = {"CAPE_URL": self.fake.url, "BRIDGE_IGNORE_FILE": target}
        old = dict(os.environ)
        os.environ.update(env)
        try:
            with redirect_stdout(io.StringIO()):
                self.assertEqual(b.main(["baseline", "41"]), 0)
                b.main(["baseline", "41"])  # nothing added twice
        finally:
            os.environ.clear()
            os.environ.update(old)
        lines = [l for l in open(target).read().splitlines() if l and not l.startswith("#")]
        self.assertIn("ctldl.windowsupdate.com", lines)
        self.assertEqual(len(lines), len(set(lines)))


if __name__ == "__main__":
    unittest.main()
