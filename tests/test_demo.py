#!/usr/bin/env python3
"""
Regression checks for the HRX Loom demo.

Covers the two things most likely to go quietly wrong:
  1. the catalog extraction (devlab vs summary) silently losing models
  2. the demo presenting an unmeasured number as if it were measured

Run from the project root:
    python3 tests/test_demo.py
"""

import json
import os
import pathlib
import subprocess
import sys
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Overridable for shared machines where these ports are taken.
DEMO_PORT = int(os.environ.get("DEMO_TEST_PORT", "5099"))
STUB_PORT = int(os.environ.get("DEMO_TEST_STUB_PORT", "8099"))


def http_json(url, payload=None, timeout=30):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        url, data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def wait_for(url, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            http_json(url, timeout=2)
            return True
        except Exception:
            time.sleep(0.3)
    return False


class TestCatalog(unittest.TestCase):
    """The extraction itself - no server involved."""

    @classmethod
    def setUpClass(cls):
        path = ROOT / "data" / "catalog.json"
        if not path.exists():
            raise unittest.SkipTest("data/catalog.json not built")
        cls.cat = json.loads(path.read_text(encoding="utf-8"))

    def test_all_models_present(self):
        self.assertEqual(self.cat["model_count"], len(self.cat["models"]))
        self.assertGreaterEqual(self.cat["model_count"], 50)

    def test_devlab_is_the_real_source(self):
        """The whole reason build_catalog prefers devlab.

        If a future change reads performance.metrics first, this count
        collapses and the leaderboard empties out.
        """
        self.assertGreater(self.cat["origin_tally"].get("devlab", 0), 400)

    def test_most_models_have_measurements(self):
        measured = [m for m in self.cat["models"] if m["measured_workloads"] > 0]
        self.assertGreaterEqual(len(measured), 49,
                                "models lost their metrics - check the devlab fallback")

    def test_missing_speedup_is_none_not_parity(self):
        """A gap must never be backfilled with 1.0 or 0."""
        for m in self.cat["models"]:
            for w, v in m["metrics"].items():
                if v["origin"] is None:
                    self.assertIsNone(v["speedup"],
                                      f"{m['name']}/{w}: no origin but a speedup present")

    def test_regressions_are_retained(self):
        """Ports slower than llama.cpp must survive into the output.

        A benchmark view showing only wins is not evidence; if this hits
        zero, someone has filtered the losses out.
        """
        slow = [m for m in self.cat["models"] if m["regressions"]]
        self.assertGreater(len(slow), 0)

    def test_geomean_ignores_missing(self):
        for m in self.cat["models"]:
            if m["measured_workloads"] == 0:
                self.assertIsNone(m["geomean_speedup"])
            else:
                self.assertIsNotNone(m["geomean_speedup"])

    def test_evidence_urls_present(self):
        with_url = [m for m in self.cat["models"] if m["evidence"]["url"]]
        self.assertGreaterEqual(len(with_url), 50,
                                "per-number provenance lost")


class TestServerModes(unittest.TestCase):
    """Mode detection and the live path, against the stub."""

    demo = None
    stub = None

    @classmethod
    def setUpClass(cls):
        env_port = str(DEMO_PORT)
        cls.demo = subprocess.Popen(
            [sys.executable, str(ROOT / "app.py")],
            cwd=str(ROOT),
            env={**__import__("os").environ,
                 "DEMO_PORT": env_port, "LOOM_MODEL": "", "DEMO_HOST": "127.0.0.1",
                 "DEMO_MAX_WORKERS": "8", "DEMO_SIMULATE": "0",
                 "LOOM_SERVE_URL": f"http://127.0.0.1:{STUB_PORT}"},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if not wait_for(f"http://127.0.0.1:{DEMO_PORT}/api/status"):
            cls.tearDownClass()
            raise AssertionError("demo backend did not start")

    @classmethod
    def tearDownClass(cls):
        for p in (cls.demo, cls.stub):
            if p and p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()

    def _start_stub(self, *extra):
        """Start a stub, and prove it is OURS.

        Without the port-free check below, a stub that fails to bind (because
        the previous one has not released the port yet) exits silently while
        wait_for happily succeeds against the OLD server - so a test asking
        for --no-usage would quietly be answered by a stub that still sends
        usage, and pass or fail for the wrong reason.
        """
        self._stop_stub()   # always start from a known-clean port
        proc = subprocess.Popen(
            [sys.executable, str(ROOT / "tests" / "fake_loom_serve.py"),
             "--port", str(STUB_PORT), *extra],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.__class__.stub = proc
        self.assertTrue(wait_for(f"http://127.0.0.1:{STUB_PORT}/v1/models"),
                        "stub did not start")
        self.assertIsNone(proc.poll(), "stub exited immediately (bind failure?)")

    @staticmethod
    def _port_free(port, timeout=10):
        """True once nothing answers /v1/models on this port."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                http_json(f"http://127.0.0.1:{port}/v1/models", timeout=1)
                time.sleep(0.2)
            except Exception:
                return True
        return False

    def _stop_stub(self):
        proc = self.__class__.stub
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        self.__class__.stub = None
        # Do not return until the port has actually gone quiet.
        self.assertTrue(self._port_free(STUB_PORT),
                        "stub port still answering after shutdown")

    def test_01_replay_when_no_server(self):
        self._stop_stub()
        s = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/status")
        self.assertEqual(s["mode"], "replay")
        self.assertIsNone(s["server_models"])

    def test_02_probe_in_replay_does_not_fabricate(self):
        self._stop_stub()
        d = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe", {"concurrency": 2})
        self.assertEqual(d["mode"], "replay")
        # Crucially: no latency or throughput keys at all.
        for k in ("latency_p50", "latency_p99", "mean_output_tok_s"):
            self.assertNotIn(k, d, f"replay response leaked a {k} field")

    def test_03_goes_live_when_server_appears(self):
        self._start_stub()
        s = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/status")
        self.assertEqual(s["mode"], "live")
        self.assertIn("Qwen/Qwen2.5-0.5B-Instruct", s["server_models"])

    def test_04_live_probe_measures(self):
        self._start_stub()
        d = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe",
                      {"concurrency": 3, "prompt_tokens": 100, "max_tokens": 32})
        self.assertEqual(d["mode"], "live")
        self.assertEqual(d["failed"], 0)
        self.assertEqual(d["requests"], 3)
        self.assertIsNotNone(d["latency_p50"])
        self.assertIsNotNone(d["mean_output_tok_s"])
        self.assertGreater(d["mean_output_tok_s"], 0)

    def test_05_concurrency_is_capped(self):
        self._start_stub()
        d = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe",
                      {"concurrency": 999, "prompt_tokens": 50, "max_tokens": 16})
        self.assertLessEqual(d["concurrency"], d["max_workers"],
                             "worker cap not enforced")

    def test_06_absent_usage_yields_none_not_zero(self):
        """A server that reports no token counts must give '—', not 0 tok/s."""
        self._stop_stub()
        self._start_stub("--no-usage")
        d = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe",
                      {"concurrency": 2, "prompt_tokens": 50, "max_tokens": 16})
        self.assertEqual(d["mode"], "live")
        self.assertIsNone(d["mean_output_tok_s"],
                          "missing usage was turned into a measured-looking number")
        self.assertIsNone(d["aggregate_output_tok_s"])
        self.assertIsNotNone(d["latency_p50"], "latency is still measurable")
        self._stop_stub()

    def test_07_failures_are_counted_not_hidden(self):
        self._stop_stub()
        self._start_stub("--fail-rate", "1.0")
        d = http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe",
                      {"concurrency": 3, "prompt_tokens": 50, "max_tokens": 16})
        self.assertEqual(d["failed"], 3)
        self.assertIsNone(d["latency_p50"], "no successes, so no latency to report")
        self._stop_stub()

    def test_08_bad_probe_input_is_a_400(self):
        """Malformed input is the caller's error, not a server crash."""
        with self.assertRaises(urllib.error.HTTPError) as cm:
            http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe",
                      {"concurrency": "lots"})
        self.assertEqual(cm.exception.code, 400)

    def test_09_non_object_probe_body_is_a_400(self):
        """A JSON array or string body is the caller's error too, not a 500."""
        for body in ([1], "x"):
            with self.assertRaises(urllib.error.HTTPError) as cm:
                http_json(f"http://127.0.0.1:{DEMO_PORT}/api/probe", body)
            self.assertEqual(cm.exception.code, 400, body)


    def _chat(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{DEMO_PORT}/api/chat",
            data=json.dumps({"prompt": "Hello", "max_tokens": 8}).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return [json.loads(line) for line in r]

    def test_stream_simulation_and_warmup(self):
        self._start_stub()
        root = f"http://127.0.0.1:{DEMO_PORT}/api"
        self.assertEqual(http_json(root + "/status")["backend"], "simulation")
        events = self._chat()
        self.assertTrue(events[-1]["done"])
        self.assertGreater(events[-1]["first"], 0)
        self.assertIn("Simulated", "".join(e.get("text", "") for e in events))
        http_json(root + "/reset", {})
        args = {"concurrency": 1, "max_tokens": 8}
        http_json(root + "/probe", dict(args, warmup=True))
        self.assertEqual(http_json(root + "/status")["history"], [])
        http_json(root + "/probe", args)
        history = http_json(root + "/status")["history"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["backend"], "simulation")

    def test_capture_timestamps_and_missing_usage(self):
        import requests
        from scripts.capture_pair import record
        payload = {"model": "fixture", "messages": [], "max_tokens": 16}
        base = f"http://127.0.0.1:{STUB_PORT}"
        with requests.Session() as session:
            session.trust_env = False
            self._start_stub()
            result = record(session, base, payload)
            self.assertEqual(result["tokens"], 10)
            times = [t for t, text in result["chunks"]]
            self.assertEqual(times, sorted(times))
            self.assertGreater(result["seconds"], times[-1])
            self._start_stub("--no-usage")
            with self.assertRaisesRegex(ValueError, "usage"):
                record(session, base, payload)

    def test_failed_measurement_exits_nonzero(self):
        import tempfile
        self._start_stub("--fail-rate", "1")
        with tempfile.TemporaryDirectory() as folder:
            out = pathlib.Path(folder) / "failed.json"
            p = subprocess.run([str(ROOT / "strix-halo/03_measure.sh")], timeout=10,
                               env={**os.environ, "LOOM_SERVE_URL": f"http://127.0.0.1:{STUB_PORT}",
                                    "OUT": str(out), "REQUESTS": "1"}, capture_output=True)
            self.assertNotEqual(p.returncode, 0)
            self.assertEqual(json.loads(out.read_text())["failed"], 1)

    def test_nonstream_fallback(self):
        self._start_stub("--no-stream", "--no-usage")
        events = self._chat()
        self.assertIn("stub output", events[0]["text"])
        self.assertIsNone(events[-1]["first"])
        self.assertIsNone(events[-1]["rate"])


class TestLiveRace(unittest.TestCase):
    def test_concurrent_streams_and_limits(self):
        import app
        import threading
        client = app.app.test_client()
        self.assertEqual(client.post("/api/compare", json={}).status_code, 404)
        pair = {"loom": ("http://one", "a"), "llamacpp": ("http://two", "b")}
        barrier = threading.Barrier(2)
        calls = []

        def stream(session, url, payload, timeout):
            calls.append(payload)
            barrier.wait(timeout=3)
            yield json.dumps(dict(text="text", first=.2))
            yield json.dumps(dict(done=True, first=.2, rate=4, seconds=1, completion_tokens=4))

        with patch.object(app, "PAIR", pair), patch.object(app, "chat", stream):
            self.assertEqual(client.post("/api/compare", json={"task":"other"}).status_code, 400)
            with client.post("/api/compare", json={"task":"email", "max_tokens":9999}) as r:
                self.assertEqual(client.post("/api/compare", json={"task":"email"}).status_code, 409)
                events = [json.loads(line) for line in r.data.splitlines()]
            self.assertEqual({d["lane"] for d in events if d.get("done")}, set(pair))
            self.assertEqual(calls[0]["messages"], calls[1]["messages"])
            self.assertEqual([c["max_tokens"] for c in calls], [256, 256])
            self.assertFalse(app._busy.locked())

    def test_missing_usage_disallows_live_result(self):
        import app
        pair = {"loom": ("http://one", "a"), "llamacpp": ("http://two", "b")}
        with patch.object(app, "PAIR", pair), patch.object(app, "chat", return_value=[
                json.dumps(dict(done=True, first=.2, rate=None))]):
            with app.app.test_client().post("/api/compare", json={"task":"email"}) as r:
                self.assertIn("error", json.loads(r.data.splitlines()[-1]))
            self.assertFalse(app._busy.locked())


    def test_isolated_custom_prompt(self):
        import app
        pair = {"loom": ("http://one", "a"), "llamacpp": ("http://two", "b")}
        calls = []

        def stream(session, url, payload, timeout):
            calls.append(payload)
            yield json.dumps(dict(text="hello", at=.1, first=.1))
            yield json.dumps(dict(done=True, first=.1, seconds=1, completion_tokens=3, rate=3))

        client = app.app.test_client()
        with patch.object(app, "PAIR", pair), patch.object(app, "chat", stream):
            body = dict(task="custom", mode="isolated")
            for prompt in ("", " ", "x"*8193, 123):
                self.assertEqual(client.post("/api/compare", json=dict(body, prompt=prompt)).status_code, 400)
            with client.post("/api/compare", json=dict(body, prompt="A test")) as r:
                events = [json.loads(line) for line in r.data.splitlines()]
            self.assertEqual([e["lane"] for e in events], ["loom"]*3 + ["llamacpp"]*3)
            self.assertEqual([c["messages"][0]["content"] for c in calls], ["A test"]*2)
            self.assertEqual([c["max_tokens"] for c in calls], [512]*2)

    def test_four_tasks(self):
        import app
        import threading
        barrier = threading.Barrier(4)

        def stream(*args):
            barrier.wait(timeout=3)
            yield json.dumps(dict(done=True, first=.1, seconds=1, completion_tokens=3, rate=3))

        info = dict(model="fixture", backend="simulation")
        with patch.object(app, "discover_server", return_value=(True, info)), patch.object(app, "chat", stream):
            client = app.app.test_client()
            self.assertEqual(client.post("/api/multitask", json={}).status_code, 409)
            with client.post("/api/multitask", json=dict(target=["fixture","simulation"])) as r:
                events = [json.loads(line) for line in r.data.splitlines()]
            self.assertEqual({e["lane"] for e in events if e.get("done")}, set(app.MULTI))
            self.assertEqual(events[-1]["tokens"], 12)
            self.assertEqual(events[-1]["aggregate"], 12 / events[-1]["elapsed"])

    def test_remote_sensor_failure_keeps_local_readings(self):
        import app
        with patch.dict(os.environ, DEMO_REMOTE_HARDWARE="http://localhost:8192/api/hardware"), \
             patch.object(app._session, "get", side_effect=app.requests.Timeout), \
             patch.object(app, "hardware", return_value={"host": "here", "busy": 0}):
            self.assertEqual(app.app.test_client().get("/api/hardware").json,
                             dict(host="here", busy=0, remote=None))


class TestContracts(unittest.TestCase):
    def setUp(self):
        import app
        self.demo = app
        self.client = app.app.test_client()
        self.session = self.enterContext(patch.object(app, "_session"))
        self.session.get.return_value.status_code = 200
        self.session.get.return_value.headers = {}
        self.session.get.return_value.json.return_value = {"data": [{"id": "model"}]}
        self.enterContext(patch.object(app, "local_loom", return_value={}))
        self.enterContext(patch.object(app, "LOOM_MODEL", None))

    def test_unavailable_models(self):
        for body in (None, [], {"data": []}, {"data": [1, {}, {"id": "   "}]}):
            self.session.get.return_value.json.return_value = body
            self.assertEqual(self.client.get("/api/status").json["mode"], "replay")
            self.assertEqual(self.client.post("/api/probe", json={}).json["mode"], "replay")
        self.session.post.assert_not_called()

    def test_missing_requested_model(self):
        with patch.object(self.demo, "LOOM_MODEL", "missing"):
            self.assertEqual(self.client.get("/api/status").json["mode"], "replay")

    def test_invalid_json_never_starts_work(self):
        for body in ("bad", "null", "[]", "0", "false", '{"concurrency":true}', '{"max_tokens":1.5}'):
            self.assertEqual(self.client.post("/api/probe", data=body,
                                              content_type="application/json").status_code, 400)
        self.session.post.assert_not_called()

    def test_invalid_completion(self):
        self.session.post.return_value.status_code = 200
        for body in (None, {}, {"error": "failed"}, {"choices": []}):
            self.session.post.return_value.json.return_value = body
            self.assertFalse(self.demo.one_request("model", "hi", 8)["ok"])

    def test_median_and_partial_usage(self):
        records = [dict(ok=True, elapsed=i, output_tok_s=10 if i > 1 else None,
                        prompt_tokens=4, completion_tokens=10 if i > 1 else None)
                   for i in range(1, 5)]
        with patch.object(self.demo, "one_request", side_effect=records):
            d = self.demo.run_probe(4, 20, 16)
        self.assertEqual(d["latency_p50"], 2.5)
        self.assertEqual(d["latency_max"], 4)
        self.assertEqual(d["usage_samples"], 3)
        self.assertIsNone(d["aggregate_output_tok_s"])
        self.assertIsNone(d["mean_output_tok_s"])

    def test_changed_target_and_busy(self):
        self.assertEqual(self.client.post("/api/chat", json={
            "target": ["old", "simulation"], "prompt": "hi"}).status_code, 409)
        with self.demo._busy:
            self.assertEqual(self.client.post("/api/probe", json={}).status_code, 409)
            self.assertEqual(self.client.post("/api/chat", json={"prompt": "hi"}).status_code, 409)
        self.session.post.assert_not_called()

    def test_split_weight_metadata(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            from host_info import weight_info
            part = pathlib.Path(folder) / "model-Q4_K_M-00001-of-00002.gguf"
            part.write_bytes(b"sample")
            self.assertEqual(weight_info([part]), {})
            other = part.with_name("model-Q4_K_M-00002-of-00002.gguf")
            other.write_bytes(b"abcd")
            self.assertEqual(weight_info([part, other]), {"quant": "Q4_K_M", "weight_bytes": 10})

    def test_capture_refuses_wrong_weights(self):
        from scripts.capture_pair import verify_weights
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            directory = pathlib.Path(tmp)
            weight = directory / "test.gguf"
            weight.write_bytes(b"placeholder")
            (directory / "model.json.lock").write_text(json.dumps({
                "files": [{"origin": "@checkpoint/test.gguf", "sha256": "0" * 64}]}))
            with self.assertRaisesRegex(ValueError, "does not match"):
                verify_weights(directory / "model.json", weight)

    def test_bundled_recordings_match_report(self):
        import statistics
        pairs = json.loads((ROOT / "data" / "recordings.json").read_text())
        self.assertCountEqual([p["task"] for p in pairs], ["email", "python", "brief", "code", "plan"])
        report = (ROOT / "README.md").read_text()
        for pair in pairs:
            with self.subTest(task=pair["task"]):
                self.assertTrue(pair["category"] and pair["description"])
                self.assertEqual(pair["verified"][pair["weight"]], pair["sha256"])
                self.assertEqual(pair["sha256"], pairs[0]["sha256"])
                inputs = set()
                medians = []
                for key in ("loom", "llamacpp"):
                    runs = pair[key]
                    self.assertEqual(len(runs), 3)
                    medians.append(statistics.median(r["seconds"] for r in runs))
                    for r in runs:
                        inputs.add(r["prompt_tokens"])
                        self.assertTrue(0 < r["tokens"] < pair["limit"])
                        times = [t for t, _ in r["chunks"]]
                        self.assertEqual(times, sorted(times))
                        self.assertTrue(0 < times[0] <= times[-1] <= r["seconds"])
                self.assertEqual(len(inputs), 1)
                self.assertIn(f'| {pair["label"]} | {medians[0]:.2f} s | {medians[1]:.2f} s |', report)
                if pair["task"] in ("brief", "plan", "code"):
                    self.assertGreater(max(medians), 9)

    def test_standalone_in_sync(self):
        from scripts.build_standalone import build
        self.assertEqual(build(), (ROOT / "dist/hrx-loom-demo.html").read_text())

if __name__ == "__main__":
    unittest.main(verbosity=2)
