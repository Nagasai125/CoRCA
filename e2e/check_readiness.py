"""Rehearse single-workspace production operations on a disposable Docker project."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import secrets
import subprocess
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import requests

from backend.access import COOKIE
from backend.pilot import preflight


ROOT = Path(__file__).resolve().parents[1]
PROXY = "caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
DB = "/var/lib/corca/corca.db"
RESTORED_DB = "/var/lib/corca/restored.db"
BACKUP = "/var/lib/corca/readiness-backup.db"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def read_load(url, cookie, job_id, duration, workers=6):
    """Pace a read-only workload against the private rehearsal proxy."""
    deadline = time.monotonic() + duration

    def reader(index):
        path = "/readyz" if index == 0 else f"/v1/diagnoses/{job_id}"
        samples = []
        with requests.Session() as session:
            session.cookies.set(COOKIE, cookie, domain="localhost.local", secure=True)
            while time.monotonic() < deadline:
                start = time.monotonic()
                try:
                    status = session.get(url + path, timeout=4, allow_redirects=False).status_code
                except requests.RequestException:
                    status = 0
                samples.append((time.monotonic() - start, status))
                time.sleep(max(0, 0.5 - (time.monotonic() - start)))
        return samples

    with ThreadPoolExecutor(max_workers=workers) as executor:
        samples = [sample for results in executor.map(reader, range(workers)) for sample in results]
    latencies = sorted(seconds for seconds, _ in samples)
    return {"seconds": duration, "concurrent_readers": workers, "requests": len(samples),
            "errors": sum(status != 200 for _, status in samples),
            "p95_ms": round(latencies[math.ceil(0.95 * len(samples)) - 1] * 1000, 1)}


def rehearse(image, duration, temporary, report):
    incident = int(time.time()) - 600
    env = {**os.environ, "CORCA_IMAGE": image, "CORCA_REQUIRE_ACCOUNTS": "0",
           "READINESS_PROXY_IP": "127.0.0.1", "READINESS_DB": DB,
           "READINESS_ALERT_TOKEN": secrets.token_urlsafe(32)}
    override = temporary / "compose.yaml"
    caddy = temporary / "Caddyfile"
    caddy.write_text("https://localhost {\n  tls internal\n  reverse_proxy corca:8000\n}\n")
    override.write_text(f"""
services:
  corca:
    ports: !reset []
    environment:
      CORCA_DB: ${{READINESS_DB}}
      CORCA_ALLOWED_SOURCE_HOSTS: telemetry
      CORCA_API_TOKEN: ${{READINESS_ALERT_TOKEN}}
      FORWARDED_ALLOW_IPS: ${{READINESS_PROXY_IP}}
    healthcheck:
      interval: 2s
  gateway:
    image: {PROXY}
    ports:
      - "127.0.0.1::443"
    volumes:
      - "{caddy}:/etc/caddy/Caddyfile:ro"
    healthcheck:
      test: ["CMD", "test", "-s", "/data/caddy/pki/authorities/local/root.crt"]
      interval: 2s
      timeout: 2s
      retries: 20
  telemetry:
    image: {json.dumps(image)}
    command: ["python", "/fixtures/metrics.py", "9090", "{incident}", "0.0.0.0"]
    environment:
      PYTHONHASHSEED: "0"
    volumes:
      - "./e2e/fake_prometheus.py:/fixtures/metrics.py:ro"
""")
    prefix = ["docker", "compose", "-p", "corca-readiness-" + uuid4().hex[:10],
              "-f", str(ROOT / "compose.yaml"), "-f", str(override)]

    def compose(*args, **kwargs):
        return subprocess.run([*prefix, *args], env=env, check=True, capture_output=True, timeout=180, **kwargs).stdout

    def start():
        compose("up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "60", "corca")

    def request(session, method, path, *, status=200, **kwargs):
        response = session.request(method, url + path, timeout=20, allow_redirects=False, **kwargs)
        require(response.status_code == status, f"{method} {path} returned HTTP {response.status_code}, expected {status}")
        return response

    account = {"username": "readiness-operator", "password": secrets.token_urlsafe(32)}
    ca = temporary / "caddy-root.crt"
    prior_ca = os.environ.get("REQUESTS_CA_BUNDLE")
    try:
        compose("up", "-d", "--no-build", "--pull", "always", "--wait", "--wait-timeout", "60", "gateway")
        compose("up", "-d", "--no-build", "--pull", "never", "telemetry")
        gateway = compose("ps", "-q", "gateway").decode().strip()
        proxy_ip = subprocess.check_output(
            ["docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", gateway],
            env=env, text=True, timeout=20).strip()
        require(bool(proxy_ip), "Gateway did not receive a private network address")
        env["READINESS_PROXY_IP"] = proxy_ip
        port = compose("port", "gateway", "443").decode().strip().rsplit(":", 1)[-1]
        url = f"https://localhost:{port}"
        ca.write_bytes(compose("exec", "-T", "gateway", "cat", "/data/caddy/pki/authorities/local/root.crt"))
        os.environ["REQUESTS_CA_BUNDLE"] = str(ca)
        start()
        compose("exec", "-T", "corca", "python", "-m", "backend.access", "bootstrap-admin",
                "--db", DB, "--username", account["username"], input=(account["password"] + "\n").encode() * 2)
        env["CORCA_REQUIRE_ACCOUNTS"] = "1"
        start()

        with requests.Session() as operator, requests.Session() as anonymous:
            request(anonymous, "GET", "/v1/config", status=401)
            response = request(operator, "POST", "/v1/access/login", json=account)
            cookie_header = response.headers["Set-Cookie"].lower()
            require(all(flag in cookie_header for flag in ("secure", "httponly", "samesite=strict")),
                    "HTTPS sign-in did not receive the expected session cookie attributes")
            request(anonymous, "GET", "/v1/config", status=403, headers={"X-API-Key": env["READINESS_ALERT_TOKEN"]})
            report["checks"]["https_and_access"] = "pass"
            source = {"prometheus_url": "http://telemetry:9090", "step": 5, "service_label": "service",
                      "queries": {"cpu": "cpu", "mem": "container_memory_working_set_bytes"}}
            connection = request(operator, "POST", "/v1/connections", json={"source": source, "verify": True}).json()
            callers = ["frontend", "checkoutservice"]
            causes = ["cartservice", "currencyservice"]
            services = callers + causes
            edges = [[caller, cause] for caller in callers for cause in causes]
            topology = request(operator, "POST", "/v1/topology", json={"revision": connection["revision"],
                                                                      "services": services, "edges": edges}).json()
            request(operator, "POST", "/v1/sensitivity", json={"revision": topology["revision"], "tau": 6})
            evidence = preflight(url, verify_metrics=True, account=(account["username"], account["password"]))
            report["checks"]["preflight"] = evidence
            require(all(check["status"] == "pass" for check in evidence["checks"]), "Authenticated preflight did not pass")
            submitted = time.monotonic()
            job = request(operator, "POST", "/v1/diagnoses", status=202, json={"method": "baro",
                          "inject_time": incident, "normal_seconds": 300, "anomaly_seconds": 300}).json()
            path = "/v1/diagnoses/" + job["id"]
            deadline = submitted + 60
            while job["status"] in ("queued", "running") and time.monotonic() < deadline:
                time.sleep(0.5)
                job = request(operator, "GET", path).json()
            require(job["status"] == "done", "The synthetic diagnosis did not complete within 60 seconds")
            candidates = job["result"]["root_causes"]
            report["checks"]["synthetic_diagnosis"] = {
                "status": job["result"]["status"], "expected_causes": causes,
                "candidates": candidates, "seconds": round(time.monotonic() - submitted, 2),
            }
            require(set(causes) <= set(candidates), "A known synthetic cause was missing from the diagnosis")

            load = read_load(url, operator.cookies.get(COOKIE), job["id"], duration)
            report["checks"]["bounded_read_load"] = load
            require(load["errors"] == 0 and load["p95_ms"] < 1000, "The rehearsal read workload missed its local target")

            compose("exec", "-T", "corca", "python", "-m", "backend.admin", "backup", "--out", BACKUP)
            restarted = time.monotonic()
            compose("stop", "corca")
            start()
            require(request(operator, "GET", path).json()["result"] == job["result"], "Diagnosis changed after restart")
            report["restart_seconds"] = round(time.monotonic() - restarted, 2)
            report["checks"]["restart_preserves_history"] = "pass"

            restored = time.monotonic()
            compose("stop", "corca")
            compose("run", "--rm", "--no-deps", "-T", "corca", "python", "-m", "backend.admin", "restore",
                    "--backup", BACKUP, "--db", RESTORED_DB)
            env["READINESS_DB"] = RESTORED_DB
            start()
            request(operator, "GET", path, status=401)
            request(operator, "POST", "/v1/access/login", json=account)
            require(request(operator, "GET", path).json()["result"] == job["result"], "Diagnosis changed after restore")
            require(request(operator, "GET", "/v1/integrations").json()["revision"] == topology["revision"],
                    "Telemetry settings changed after restore")
            report["restore_seconds"] = round(time.monotonic() - restored, 2)
            report["checks"]["restore_preserves_history_and_revokes_sessions"] = "pass"
    finally:
        if prior_ca is None:
            os.environ.pop("REQUESTS_CA_BUNDLE", None)
        else:
            os.environ["REQUESTS_CA_BUNDLE"] = prior_ca
        compose("down", "--volumes", "--remove-orphans")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True, help="A locally available CoRCA container image")
    parser.add_argument("--out", required=True, type=Path, help="New JSON evidence path")
    parser.add_argument("--seconds", type=int, default=30, choices=range(5, 301), metavar="5–300",
                        help="Duration of the local read workload, default 30")
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    report = {"kind": "isolated_docker_readiness", "checked_at": datetime.now(timezone.utc).isoformat(),
              "image": args.image, "evidence_kind": "synthetic", "production_approved": False, "checks": {}}
    with args.out.open("x") as output, TemporaryDirectory(prefix="corca-readiness-") as tmp:
        try:
            report["image_id"] = subprocess.check_output(["docker", "image", "inspect", "--format", "{{.Id}}", args.image],
                                                        text=True, timeout=20).strip()
            rehearse(args.image, args.seconds, Path(tmp), report)
            report["status"] = "pass"
        except (RuntimeError, subprocess.SubprocessError, OSError, requests.RequestException) as exc:
            report["status"] = "fail"
            report["error"] = str(exc)
            if isinstance(exc, subprocess.CalledProcessError):
                print(exc.stderr.decode(errors="replace"), flush=True)
        finally:
            json.dump(report, output, indent=2)
            output.write("\n")
    print(f"{report['status']}: {args.out}")
    raise SystemExit(report["status"] != "pass")


if __name__ == "__main__":
    main()
