#!/usr/bin/env python3
"""
Kofra ↔ CAPE bridge: runs the files waiting for approval in a Kofra store through a CAPE sandbox, and reports back
every internet address each one contacted.

    1. Ask Kofra for files of releases waiting for approval that have no sandbox report yet.
    2. Download each one, check its SHA-256, and submit it to CAPE.
    3. When CAPE has finished, read the network part of its report and send the connections to Kofra.

Standard library only (Python 3.8+), so it runs on the CAPE server as it is. Configuration comes from environment
variables; see README.md. Run it as a service (it polls), or with --once from cron.

Commands:
    kofra_cape_bridge.py                 poll forever
    kofra_cape_bridge.py --once          one round, then exit
    kofra_cape_bridge.py --dry-run       print the reports instead of sending them to Kofra
    kofra_cape_bridge.py baseline TASK   save the addresses a clean CAPE task contacted, to leave out of reports
    kofra_cape_bridge.py show TASK       print what would be reported for a finished CAPE task
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import logging
import os
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, Iterator, List, Optional, Set, Tuple

VERSION = "1.0.0"
log = logging.getLogger("kofra-cape")

# CAPE task states (lib/cuckoo/core/data/task.py). "reported" is the one with a report to read.
DONE = {"reported"}
FAILED = {"failed_analysis", "failed_processing", "failed_reporting", "banned"}

# Never worth reporting: multicast, broadcast and the like, which every guest sends on its own.
NOISE_NETS = [ipaddress.ip_network(n) for n in ("224.0.0.0/4", "255.255.255.255/32", "0.0.0.0/8", "ff00::/8", "fe80::/10")]
# The sandbox's own network (the guest, CAPE's result server, InetSim). Named explicitly: Python's is_private also
# covers documentation and benchmark ranges, which a sample may well contact. Same ranges Kofra treats as yours.
OWN_NETS = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16",
                                                "100.64.0.0/10", "::1/128", "fc00::/7")]


# ---------------------------------------------------------------- configuration

@dataclass
class Config:
    kofra_url: str
    kofra_token: str
    cape_url: str
    cape_token: str = ""
    machine: str = ""
    package: str = ""
    options: str = ""
    tags: str = ""
    timeout: int = 0
    poll_seconds: int = 60
    max_bytes: int = 256 * 1024 * 1024
    give_up_hours: float = 6.0
    retries: int = 1
    state_file: str = "kofra-cape-state.json"
    work_dir: str = ""
    ignore_file: str = ""
    ignore: Set[str] = field(default_factory=set)
    keep_private: bool = False
    verify_tls: bool = True

    @staticmethod
    def from_env(env: Dict[str, str] = os.environ) -> "Config":  # type: ignore[assignment]
        def need(name: str) -> str:
            v = env.get(name, "").strip()
            if not v:
                raise SystemExit(f"Set {name} (see README.md)")
            return v

        c = Config(
            kofra_url=need("KOFRA_URL").rstrip("/"),
            kofra_token=need("KOFRA_SANDBOX_TOKEN"),
            cape_url=need("CAPE_URL").rstrip("/"),
            cape_token=env.get("CAPE_TOKEN", "").strip(),
            machine=env.get("CAPE_MACHINE", "").strip(),
            package=env.get("CAPE_PACKAGE", "").strip(),
            options=env.get("CAPE_OPTIONS", "").strip(),
            tags=env.get("CAPE_TAGS", "").strip(),
            timeout=int(env.get("CAPE_TIMEOUT", "0") or 0),
            poll_seconds=int(env.get("BRIDGE_POLL_SECONDS", "60") or 60),
            max_bytes=int(float(env.get("BRIDGE_MAX_MB", "256") or 256) * 1024 * 1024),
            give_up_hours=float(env.get("BRIDGE_GIVE_UP_HOURS", "6") or 6),
            retries=int(env.get("BRIDGE_RETRIES", "1") or 1),
            state_file=env.get("BRIDGE_STATE_FILE", "kofra-cape-state.json"),
            work_dir=env.get("BRIDGE_WORK_DIR", ""),
            ignore_file=env.get("BRIDGE_IGNORE_FILE", "").strip(),
            keep_private=env.get("BRIDGE_KEEP_PRIVATE", "") in ("1", "true", "yes"),
            verify_tls=env.get("BRIDGE_INSECURE_TLS", "") not in ("1", "true", "yes"),
        )
        c.ignore = {x.lower() for x in env.get("BRIDGE_IGNORE", "").replace(",", " ").split() if x}
        if c.ignore_file and os.path.exists(c.ignore_file):
            c.ignore |= read_ignore_file(c.ignore_file)
        return c


def read_ignore_file(path: str) -> Set[str]:
    out: Set[str] = set()
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.split("#", 1)[0].strip().lower()
            if line:
                out.add(line)
    return out


# ---------------------------------------------------------------- HTTP

class HttpError(Exception):
    def __init__(self, status: int, body: str, url: str):
        super().__init__(f"HTTP {status} from {url}: {body[:300]}")
        self.status = status


def _ssl_context(verify: bool):
    if verify:
        return None
    import ssl
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


class Http:
    def __init__(self, verify_tls: bool = True, user_agent: str = f"kofra-cape-bridge/{VERSION}"):
        self.ctx = _ssl_context(verify_tls)
        self.ua = user_agent

    def open(self, method: str, url: str, headers: Optional[Dict[str, str]] = None, body: Any = None, timeout: int = 120):
        h = {"User-Agent": self.ua, **(headers or {})}
        req = urllib.request.Request(url, data=body, method=method, headers=h)
        try:
            return urllib.request.urlopen(req, timeout=timeout, context=self.ctx)
        except urllib.error.HTTPError as e:
            raise HttpError(e.code, e.read().decode("utf-8", "replace"), url) from None

    def json(self, method: str, url: str, headers: Optional[Dict[str, str]] = None, payload: Any = None, timeout: int = 120) -> Any:
        h = dict(headers or {})
        body = None
        if payload is not None:
            body = json.dumps(payload).encode()
            h["Content-Type"] = "application/json"
        with self.open(method, url, h, body, timeout) as r:
            return json.loads(r.read().decode("utf-8") or "null")


def multipart_file(fields: Dict[str, str], file_field: str, file_name: str, path: str) -> Tuple[Iterable[bytes], Dict[str, str]]:
    """A multipart body streamed from disk, so large installers aren't held in memory."""
    boundary = uuid.uuid4().hex
    head = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields.items() if v != ""
    )
    safe = file_name.replace('"', "").replace("\r", "").replace("\n", "")
    head += f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{safe}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode()
    tail = f"\r\n--{boundary}--\r\n".encode()
    size = len(head) + os.path.getsize(path) + len(tail)

    def chunks() -> Iterator[bytes]:
        yield head
        with open(path, "rb") as f:
            while True:
                b = f.read(1024 * 1024)
                if not b:
                    break
                yield b
        yield tail

    return chunks(), {"Content-Type": f"multipart/form-data; boundary={boundary}", "Content-Length": str(size)}


# ---------------------------------------------------------------- Kofra and CAPE

class Kofra:
    def __init__(self, cfg: Config, http: Http):
        self.base, self.http = cfg.kofra_url, http
        self.auth = {"Authorization": f"Bearer {cfg.kofra_token}"}

    def url(self, path: str) -> str:
        return self.base + (path if path.startswith("/") else "/" + path)

    def queue(self) -> List[Dict[str, Any]]:
        return self.http.json("GET", self.url("/api/v1/network-checks/queue"), self.auth)["items"]

    def download(self, item: Dict[str, Any], dest: str) -> str:
        """Saves the file and returns its SHA-256."""
        h = hashlib.sha256()
        with self.http.open("GET", self.url(item["download"]), self.auth, timeout=600) as r, open(dest, "wb") as f:
            while True:
                b = r.read(1024 * 1024)
                if not b:
                    break
                h.update(b)
                f.write(b)
        return h.hexdigest()

    def report(self, item_report_path: str, payload: Dict[str, Any]) -> Any:
        return self.http.json("PUT", self.url(item_report_path), self.auth, payload)


class Cape:
    def __init__(self, cfg: Config, http: Http):
        self.base, self.http, self.cfg = cfg.cape_url, http, cfg
        self.auth = {"Authorization": f"Token {cfg.cape_token}"} if cfg.cape_token else {}

    def url(self, path: str) -> str:
        return f"{self.base}/apiv2/{path.lstrip('/')}"

    def submit(self, path: str, file_name: str) -> int:
        fields = {"machine": self.cfg.machine, "package": self.cfg.package, "options": self.cfg.options, "tags": self.cfg.tags,
                  "timeout": str(self.cfg.timeout) if self.cfg.timeout else ""}
        body, headers = multipart_file(fields, "file", file_name, path)
        with self.http.open("POST", self.url("tasks/create/file/"), {**self.auth, **headers}, body, timeout=600) as r:
            res = json.loads(r.read().decode("utf-8"))
        ids = (res.get("data") or {}).get("task_ids") if isinstance(res.get("data"), dict) else None
        # A CAPE error is {"error": true, "error_value": "…"}; success has "error": [] and data.task_ids.
        if res.get("error") is True or not ids:
            raise RuntimeError(f"CAPE refused the file: {res.get('error_value') or res.get('errors') or res}")
        return int(ids[0])

    def status(self, task: int) -> str:
        res = self.http.json("GET", self.url(f"tasks/status/{task}/"), self.auth)
        if res.get("error") is True:
            raise RuntimeError(f"CAPE status for task {task}: {res.get('error_value')}")
        return str(res.get("data"))

    def report(self, task: int) -> Dict[str, Any]:
        res = self.http.json("GET", self.url(f"tasks/get/report/{task}/json/"), self.auth, timeout=600)
        if isinstance(res, dict) and res.get("error") is True:
            raise RuntimeError(f"CAPE report for task {task}: {res.get('error_value')}")
        return res


# ---------------------------------------------------------------- reading CAPE's network results

def _ip(value: Any) -> Optional[ipaddress._BaseAddress]:  # type: ignore[name-defined]
    try:
        return ipaddress.ip_address(str(value).strip("[]"))
    except ValueError:
        return None


def _skip_ip(ip: ipaddress._BaseAddress, keep_private: bool) -> bool:  # type: ignore[name-defined]
    if any(ip in n for n in NOISE_NETS if n.version == ip.version):
        return True
    return not keep_private and any(ip in n for n in OWN_NETS if n.version == ip.version)


def _ignored(name: str, ignore: Set[str]) -> bool:
    """Ignore entries: exact IPs, CIDR ranges, domains (with their subdomains)."""
    name = name.lower().rstrip(".")
    ip = _ip(name)
    for entry in ignore:
        if "/" in entry and ip is not None:
            try:
                if ip in ipaddress.ip_network(entry, strict=False):
                    return True
            except ValueError:
                pass
        elif name == entry or (ip is None and name.endswith("." + entry)):
            return True
    return False


def _flow(entry: Any) -> Tuple[Any, Any]:
    """A tcp/udp flow: a dict with dst/dport, or CAPE's tuple (src, sport, dst, dport, …)."""
    if isinstance(entry, dict):
        return entry.get("dst"), entry.get("dport")
    if isinstance(entry, (list, tuple)) and len(entry) >= 4:
        return entry[2], entry[3]
    return None, None


def connections_from_report(report: Dict[str, Any], ignore: Set[str] = frozenset(), keep_private: bool = False) -> List[Dict[str, Any]]:  # type: ignore[assignment]
    """
    Every address the sample contacted or looked up, as Kofra's report wants it: [{host, ip, port, protocol}].
    A connection to an IP the guest looked up by name is reported under that name.
    """
    net = report.get("network") or {}
    names: Dict[str, str] = {}  # ip -> the name it was looked up as

    for d in net.get("dns") or []:
        req = str(d.get("request") or "").lower().rstrip(".")
        for a in d.get("answers") or []:
            if a.get("type") in ("A", "AAAA") and req and _ip(a.get("data")):
                names.setdefault(str(_ip(a.get("data"))), req)
    for h in net.get("hosts") or []:
        if isinstance(h, dict) and h.get("hostname") and _ip(h.get("ip")):
            names.setdefault(str(_ip(h["ip"])), str(h["hostname"]).lower().rstrip("."))

    seen: Dict[Tuple[str, str, Optional[int], str], Dict[str, Any]] = {}

    def add(ip_value: Any = None, host: Any = None, port: Any = None, protocol: str = "") -> None:
        ip = _ip(ip_value) if ip_value not in (None, "") else None
        if ip is not None and _skip_ip(ip, keep_private):
            return
        name = str(host).lower().rstrip(".") if host else ""
        if name and _ip(name) is not None:
            ip, name = ip or _ip(name), ""
        if not name and ip is not None:
            name = names.get(str(ip), "")
        if not name and ip is None:
            return
        if (name and _ignored(name, ignore)) or (ip is not None and _ignored(str(ip), ignore)):
            return
        try:
            p = int(port) if port not in (None, "") else None
        except (TypeError, ValueError):
            p = None
        if p is not None and not 0 <= p <= 65535:
            p = None
        key = (name, str(ip) if ip else "", p, protocol)
        if key in seen:
            return
        c: Dict[str, Any] = {}
        if name:
            c["host"] = name
        if ip is not None:
            c["ip"] = str(ip)
        if p is not None:
            c["port"] = p
        if protocol:
            c["protocol"] = protocol
        seen[key] = c

    for proto in ("tcp", "udp"):
        for e in net.get(proto) or []:
            dst, dport = _flow(e)
            add(dst, None, dport, proto)
    for h in net.get("hosts") or []:
        if isinstance(h, dict):
            ports = h.get("ports") or [None]
            for p in ports:
                add(h.get("ip"), h.get("hostname"), p, "")
    for d in net.get("domains") or []:
        if isinstance(d, dict) and d.get("domain"):
            add(d.get("ip") or None, d["domain"], None, "dns")
    for d in net.get("dns") or []:
        if d.get("request"):
            add(None, d["request"], None, "dns")
    for key, proto in (("http", "http"), ("http_ex", "http"), ("https_ex", "https")):
        for e in net.get(key) or []:
            if isinstance(e, dict):
                add(e.get("dst"), e.get("host"), e.get("port") or e.get("dport"), proto)
    for e in net.get("dead_hosts") or []:
        if isinstance(e, (list, tuple)) and len(e) >= 2:
            add(e[0], None, e[1], "tcp")

    # A bare entry (no port, no protocol) adds nothing when the same address appears with more detail.
    out = list(seen.values())
    detailed = {(c.get("host"), c.get("ip")) for c in out if "port" in c or c.get("protocol") not in (None, "", "dns")}
    out = [c for c in out if "port" in c or c.get("protocol") not in (None, "", "dns") or (c.get("host"), c.get("ip")) not in detailed]
    out.sort(key=lambda c: (c.get("host") or "", c.get("ip") or "", c.get("port") or 0, c.get("protocol") or ""))
    return out[:5000]


# ---------------------------------------------------------------- the loop

class State:
    """Files sent to CAPE and not reported yet, kept on disk so a restart doesn't submit them again."""

    def __init__(self, path: str):
        self.path = path
        self.items: Dict[str, Dict[str, Any]] = {}
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                self.items = json.load(f)

    def save(self) -> None:
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.items, f, indent=1, sort_keys=True)
        os.replace(tmp, self.path)


class Bridge:
    def __init__(self, cfg: Config, kofra: Optional[Kofra] = None, cape: Optional[Cape] = None, dry_run: bool = False):
        http = Http(cfg.verify_tls)
        self.cfg, self.dry_run = cfg, dry_run
        self.kofra = kofra or Kofra(cfg, http)
        self.cape = cape or Cape(cfg, http)
        self.state = State(cfg.state_file)

    def round(self) -> None:
        self.submit_waiting()
        self.collect_finished()

    def submit_waiting(self) -> None:
        for item in self.kofra.queue():
            fid = item["id"]
            st = self.state.items.get(fid)
            if st and st.get("status") in ("submitted", "gave_up"):
                continue
            if item.get("size", 0) > self.cfg.max_bytes:
                log.warning("%s %s@%s is %d MB, over BRIDGE_MAX_MB; skipped", item["fileName"], item["app"], item["version"], item["size"] // 2**20)
                self.state.items[fid] = {"status": "gave_up", "reason": "too large", "file": item["fileName"]}
                self.state.save()
                continue
            tries = (st or {}).get("tries", 0)
            with tempfile.TemporaryDirectory(dir=self.cfg.work_dir or None) as tmp:
                path = os.path.join(tmp, "sample")
                try:
                    sha = self.kofra.download(item, path)
                    if sha != item["sha256"]:
                        raise RuntimeError(f"SHA-256 mismatch: Kofra says {item['sha256']}, downloaded {sha}")
                    task = self.cape.submit(path, item["fileName"])
                except Exception as e:  # noqa: BLE001 - one bad file mustn't stop the others
                    log.error("Couldn't submit %s %s@%s: %s", item["fileName"], item["app"], item["version"], e)
                    continue
            log.info("Submitted %s %s@%s to CAPE as task %d", item["fileName"], item["app"], item["version"], task)
            self.state.items[fid] = {"status": "submitted", "task": task, "since": time.time(), "tries": tries + 1,
                                     "file": item["fileName"], "app": item["app"], "version": item["version"], "report": item["report"]}
            self.state.save()

    def collect_finished(self) -> None:
        for fid, st in list(self.state.items.items()):
            if st.get("status") != "submitted":
                continue
            task = st["task"]
            label = f"{st.get('file')} {st.get('app')}@{st.get('version')} (task {task})"
            try:
                status = self.cape.status(task)
            except Exception as e:  # noqa: BLE001
                log.warning("Couldn't read the status of %s: %s", label, e)
                continue
            if status in DONE:
                try:
                    report = self.cape.report(task)
                    conns = connections_from_report(report, self.cfg.ignore, self.cfg.keep_private)
                    payload = {"tool": f"CAPE (task {task})", "connections": conns, "notes": notes_for(report, task, len(conns))}
                    if self.dry_run:
                        print(json.dumps({"file": st.get("file"), "report": st.get("report"), **payload}, indent=1))
                    else:
                        self.kofra.report(st["report"], payload)
                    log.info("Reported %s: %d connection(s)", label, len(conns))
                    del self.state.items[fid]
                except HttpError as e:
                    if e.status == 404:  # the file or its release is gone from Kofra
                        log.warning("Kofra no longer has %s; dropped", label)
                        del self.state.items[fid]
                    else:
                        log.error("Couldn't report %s: %s", label, e)
                except Exception as e:  # noqa: BLE001
                    log.error("Couldn't report %s: %s", label, e)
            elif status in FAILED or time.time() - st.get("since", 0) > self.cfg.give_up_hours * 3600:
                why = status if status in FAILED else f"not finished after {self.cfg.give_up_hours:g} hours (still {status})"
                if st.get("tries", 1) <= self.cfg.retries:
                    log.warning("%s: %s; will submit again", label, why)
                    st["status"] = "retry"
                else:
                    log.error("%s: %s; giving up. Approvers see no sandbox result for it.", label, why)
                    st["status"] = "gave_up"
                    st["reason"] = why
                self.state.save()
        self.state.save()

    def forget_gone(self) -> None:
        """Files that left the queue (approved or sent back) and were never submitted aren't worth keeping."""
        waiting = {i["id"] for i in self.kofra.queue()}
        for fid, st in list(self.state.items.items()):
            if st.get("status") in ("gave_up", "retry") and fid not in waiting:
                del self.state.items[fid]
        self.state.save()


def notes_for(report: Dict[str, Any], task: int, n: int) -> str:
    info = report.get("info") or {}
    machine = (info.get("machine") or {}).get("name") if isinstance(info.get("machine"), dict) else info.get("machine")
    parts = [f"CAPE task {task}"]
    if machine:
        parts.append(f"on {machine}")
    if info.get("duration"):
        parts.append(f"ran {info['duration']} s")
    parts.append(f"{n} connection{'s' if n != 1 else ''} or lookup{'s' if n != 1 else ''} reported (the bridge's ignore list left out)")
    return ", ".join(parts)[:2000]


# ---------------------------------------------------------------- commands

def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Run files waiting for approval in Kofra through CAPE and report what they contacted.")
    ap.add_argument("command", nargs="?", choices=["run", "baseline", "show"], default="run")
    ap.add_argument("task", nargs="?", type=int, help="CAPE task id, for baseline and show")
    ap.add_argument("--once", action="store_true", help="one round, then exit (for cron)")
    ap.add_argument("--dry-run", action="store_true", help="print reports instead of sending them to Kofra")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    if a.command in ("baseline", "show"):
        if not a.task:
            ap.error(f"{a.command} needs a CAPE task id")
        env = dict(os.environ)
        env.setdefault("KOFRA_URL", "unused")
        env.setdefault("KOFRA_SANDBOX_TOKEN", "unused")
        cfg = Config.from_env(env)
        cape = Cape(cfg, Http(cfg.verify_tls))
        report = cape.report(a.task)
        if a.command == "show":
            print(json.dumps(connections_from_report(report, cfg.ignore, cfg.keep_private), indent=1))
            return 0
        target = cfg.ignore_file or "kofra-cape-ignore.txt"
        found = connections_from_report(report, set(), cfg.keep_private)
        names = sorted({c.get("host") or c.get("ip") for c in found})
        existing = read_ignore_file(target) if os.path.exists(target) else set()
        new = [n for n in names if n not in existing]
        with open(target, "a", encoding="utf-8") as f:
            if new:
                f.write(f"# From clean CAPE task {a.task}, {time.strftime('%Y-%m-%d')}\n")
                f.writelines(n + "\n" for n in new)
        print(f"Added {len(new)} address(es) to {target}. Read it through: anything there is left out of every report.")
        return 0

    cfg = Config.from_env()
    bridge = Bridge(cfg, dry_run=a.dry_run)
    log.info("Kofra %s ↔ CAPE %s (ignoring %d address(es))", cfg.kofra_url, cfg.cape_url, len(cfg.ignore))
    rounds = 0
    while True:
        try:
            bridge.round()
            rounds += 1
            if rounds % 60 == 0:
                bridge.forget_gone()
        except HttpError as e:
            if e.status in (401, 403):
                log.error("%s. Check KOFRA_SANDBOX_TOKEN (an admin's Sandbox token) or CAPE_TOKEN.", e)
                if a.once:
                    return 1
            else:
                log.error("%s", e)
        except (urllib.error.URLError, OSError) as e:
            log.error("Network problem: %s", e)
        if a.once:
            return 0
        time.sleep(cfg.poll_seconds)


if __name__ == "__main__":
    sys.exit(main())
