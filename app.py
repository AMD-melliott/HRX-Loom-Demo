#!/usr/bin/env python3
"""
HRX Loom capability demo - backend.

The catalog is always published data. Reachability, model readiness and
local process identity are checked independently. Simulation is explicitly
marked in the UI and measurement history.

Env vars:
  LOOM_SERVE_URL   default http://127.0.0.1:8080   (loom-serve's documented port)
  LOOM_MODEL       model id to exercise; default = first id the server lists
  DEMO_MAX_WORKERS default 8    hard cap on concurrent probe requests
  DEMO_PORT        default 5000
  DEMO_HOST        default 127.0.0.1 (set 0.0.0.0 only on a trusted network)
"""

import json
import os
import pathlib
import queue
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from host_info import hardware, local_loom
from inference import chat, content, tokens
from flask import Response, Flask, jsonify, request, send_from_directory

ROOT = pathlib.Path(__file__).parent
FRONTEND = ROOT / "frontend"
DATA = ROOT / "data"

LOOM_SERVE_URL = os.environ.get("LOOM_SERVE_URL", "http://127.0.0.1:8080").rstrip("/")
LOOM_MODEL = os.environ.get("LOOM_MODEL") or None
MAX_WORKERS = max(1, int(os.environ.get("DEMO_MAX_WORKERS", "8")))
DEMO_PORT = int(os.environ.get("DEMO_PORT", "5000"))
# Loopback by default: /api/probe drives real GPU load and has no auth.
DEMO_HOST = os.environ.get("DEMO_HOST", "127.0.0.1")

# Separate connect and read timeouts: a stalled server must free the worker
# rather than pin it for the whole read budget.
CONNECT_TIMEOUT = 3.0
READ_TIMEOUT = 60.0

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 128 * 1024

# requests' default connection pool is 10; size it to the worker cap so a
# burst does not silently serialise behind the pool.
_session = requests.Session()
_adapter = requests.adapters.HTTPAdapter(
    pool_connections=MAX_WORKERS + 4, pool_maxsize=MAX_WORKERS + 4
)
_session.mount("http://", _adapter)
_session.mount("https://", _adapter)

_lock = threading.Lock()
_busy = threading.Lock()
_state = {
    "probe": None,           # last completed burst, including simulation
    "history": [],           # excludes warmups
}


def load_catalog() -> dict:
    path = DATA / "catalog.json"
    if not path.exists():
        return {"error": "data/catalog.json missing - run scripts/build_catalog.py",
                "models": [], "model_count": 0}
    catalog = json.loads(path.read_text(encoding="utf-8"))
    catalog["recordings"] = json.loads((DATA / "recordings.json").read_text())
    return catalog


CATALOG = load_catalog()


# --------------------------------------------------------------------------
# live-mode probing
# --------------------------------------------------------------------------

def discover_server():
    """Ask loom-serve what it is hosting.

    loom-serve is documented as an OpenAI-compatible server on :8080, so
    GET /v1/models is the readiness probe. Returns (ok, info_dict).
    """
    try:
        r = _session.get(f"{LOOM_SERVE_URL}/v1/models",
                         timeout=(CONNECT_TIMEOUT, 5.0))
        if r.status_code != 200:
            return False, {"reason": f"/v1/models returned HTTP {r.status_code}"}
        payload = r.json()
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, list):
            return False, {"reason": "invalid model list"}
        ids = [m["id"] for m in data if isinstance(m, dict)
               and isinstance(m.get("id"), str) and m["id"].strip()]
        if not ids:
            return False, {"reason": "waiting for a model"}
        if LOOM_MODEL and LOOM_MODEL not in ids:
            return False, {"reason": "configured model unavailable"}
        simulated = r.headers.get("X-Demo-Simulation") == "1"
        if os.getenv("DEMO_SIMULATE") == "1" and not simulated:
            return False, {"reason": "expected the simulation server"}
        local = {} if simulated else local_loom(LOOM_SERVE_URL)
        backend = "simulation" if simulated else ("local Loom" if local else "compatible API")
        return True, {"models": ids, "model": LOOM_MODEL or ids[0],
                      "backend": backend, **local}
    except requests.RequestException as e:
        return False, {"reason": type(e).__name__}
    except ValueError:
        return False, {"reason": "/v1/models did not return JSON"}


def one_request(model: str, prompt: str, max_tokens: int):
    """Send one non-streamed completion and measure it.

    Non-streamed, so this measures end-to-end latency and an AVERAGE output
    rate over the whole response. It is deliberately NOT reported as a
    time-to-first-token or a steady-state decode rate: separating those
    needs token-level streaming timestamps, which this demo does not do.
    Keeping the weaker claim honest matters more than a nicer-looking number.
    """
    started = time.perf_counter()
    try:
        r = _session.post(
            f"{LOOM_SERVE_URL}/v1/chat/completions",
            json={
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "max_tokens": max_tokens,
                "temperature": 0,
            },
            timeout=(CONNECT_TIMEOUT, READ_TIMEOUT),
        )
        elapsed = time.perf_counter() - started
        if r.status_code != 200:
            return {"ok": False, "error": f"HTTP {r.status_code}", "elapsed": elapsed}
        body = r.json()
        content(body)
        completion_tokens = tokens(body, "completion_tokens")
        prompt_tokens = tokens(body, "prompt_tokens")
        return {
            "ok": True,
            "elapsed": elapsed,
            "completion_tokens": completion_tokens,
            "prompt_tokens": prompt_tokens,
            # None, not 0, when the server did not report usage - an absent
            # token count must not read as a measured zero rate.
            "output_tok_s": (completion_tokens / elapsed
                             if completion_tokens is not None and elapsed > 0 else None),
        }
    except (requests.RequestException, ValueError) as e:
        return {"ok": False, "error": type(e).__name__,
                "elapsed": time.perf_counter() - started}


def run_probe(concurrency: int, prompt_tokens_approx: int, max_tokens: int, expected=None):
    """Drive a bounded burst of real requests and summarise what came back."""
    ok, info = discover_server()
    if not ok:
        return {"mode": "replay", "reason": info.get("reason")}

    model = info["model"]
    if expected and expected != [model, info["backend"]]:
        return {"mode": "replay", "reason": "backend changed during experiment"}

    concurrency = max(1, min(concurrency, MAX_WORKERS))
    # A crude but honest way to vary prompt length: repeat a filler sentence.
    filler = ("The quick brown fox jumps over the lazy dog. " *
              max(1, prompt_tokens_approx // 10))
    prompt = filler + "\n\nIn one sentence, summarise the text above."

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=concurrency) as pool:
        results = list(pool.map(
            lambda _: one_request(model, prompt, max_tokens),
            range(concurrency)))
    wall = time.perf_counter() - started

    good = [r for r in results if r.get("ok")]
    failed = len(results) - len(good)
    latencies = sorted(r["elapsed"] for r in good)
    rates = [r["output_tok_s"] for r in good if r["output_tok_s"] is not None]

    def total(field):
        values = [r[field] for r in good]
        return sum(values) if values and None not in values else None

    total_completion = total("completion_tokens")
    return {
        "mode": "live",
        "server": LOOM_SERVE_URL,
        "model": model,
        "backend": info["backend"],
        "version": info.get("version"),
        "prompt_tokens_approx": prompt_tokens_approx,
        "max_tokens": max_tokens,
        "prompt_tokens": total("prompt_tokens"),
        "completion_tokens": total_completion,
        "usage_samples": len(rates),
        "concurrency": concurrency,
        "max_workers": MAX_WORKERS,
        "requests": len(results),
        "failed": failed,
        "wall_seconds": round(wall, 3),
        "latency_p50": round(statistics.median(latencies), 3) if latencies else None,
        "latency_max": round(max(latencies), 3) if latencies else None,
        "mean_output_tok_s": round(statistics.mean(rates), 1) if rates and len(rates) == len(good) else None,
        "aggregate_output_tok_s": (round(total_completion / wall, 1)
                                   if total_completion is not None and wall > 0 else None),
        "measurement_note": (
            "End-to-end, non-streamed. Average output rate over the whole "
            "response; not a TTFT or steady-state decode figure."
        ),
        "timestamp": time.time(),
    }


# --------------------------------------------------------------------------
# routes
# --------------------------------------------------------------------------

@app.get("/api/status")
def api_status():
    ok, info = discover_server()
    with _lock:
        last, history = _state["probe"], _state["history"]
    return jsonify({
        "mode": "live" if ok else "replay",
        "loom_serve_url": LOOM_SERVE_URL,
        "server_models": info.get("models") if ok else None,
        "reason": None if ok else info.get("reason"),
        "max_workers": MAX_WORKERS,
        "catalog_generated": CATALOG.get("generated"),
        "catalog_models": CATALOG.get("model_count"),
        "last_probe": last,
        "probe_running": _busy.locked(),
        "backend": info.get("backend"),
        "model": info.get("model"),
        "version": info.get("version"),
        "device": info.get("device"),
        "quant": info.get("quant") if len(info.get("models", [])) == 1 else None,
        "weight_bytes": info.get("weight_bytes") if len(info.get("models", [])) == 1 else None,
        "history": history,
    })


@app.get("/api/catalog")
def api_catalog():
    # Only expose an explicitly selected operator recording to LAN visitors.
    recording = os.environ.get("DEMO_RECORDING")
    if recording:
        try:
            with open(recording, "rb") as f:
                data = f.read(4_000_001)
            if len(data) <= 4_000_000:
                return jsonify({**CATALOG, "recording": json.loads(data)})
        except (OSError, ValueError):
            app.logger.warning("Cannot load DEMO_RECORDING")
    return jsonify(CATALOG)


@app.get("/api/hardware")
def api_hardware():
    local = hardware()
    remote = os.environ.get("DEMO_REMOTE_HARDWARE")
    if remote:
        local["remote"] = None
        try:
            r = _session.get(remote, timeout=(.4, .6), allow_redirects=False)
            if r.status_code == 200:
                data = r.json()
                if isinstance(data, dict) and isinstance(data.get("host"), str):
                    local["remote"] = {k: data[k] for k in (
                        "host", "gpu", "power_label", "busy", "watts", "temp", "mhz", "used_gib", "total_gib")
                        if k in data and isinstance(data[k], (str, int, float))}
        except (ValueError, requests.RequestException):
            pass
    return jsonify(local), {"Cache-Control": "no-store"}


def valid_target(body):
    target = body.get("target")
    return target is None or (isinstance(target, list) and len(target) == 2
                              and all(isinstance(x, str) for x in target))


# Endpoints are supplied by the operator, never by visitors.
PAIR = {}
MULTI = {
    "email": "Write a friendly customer email in 120 words. Their bicycle repair is ready Friday at 3 pm. Mention pickup, the free safety check and what to bring.",
    "code": "Write a concise Python function to remove duplicate email addresses while preserving order, ignoring case and surrounding spaces. Include three assert tests.",
    "summary": "Summarize this project report in three bullets and identify the main risk. We have 86 signups for 100 seats. Room and speakers are confirmed. Catering needs the final headcount by Friday. The AV equipment shipment is delayed until Monday, the day before the event. Morgan will arrange backup equipment by Thursday.",
    "travel": "Plan a car-free afternoon in San Francisco starting at the Ferry Building. Include a waterfront walk, a snack and an indoor alternative if it rains. Keep it under 150 words."
}


def streams(jobs, sequential=False):
    events = queue.Queue()
    stop = threading.Event()
    start = threading.Barrier(1 if sequential else len(jobs))

    def worker(key, base, model, task):
        try:
            payload = dict(model=model, messages=[dict(role="user", content=task["prompt"])],
                           max_tokens=task["limit"], temperature=0,
                           chat_template_kwargs={"enable_thinking": False})
            start.wait(timeout=5)
            if stop.is_set():
                return
            events.put((key, {"started": True, "_time": time.perf_counter()}))
            for line in chat(_session, base + "/v1/chat/completions", payload, (3, 120)):
                if stop.is_set():
                    break
                data = json.loads(line)
                if data.get("done") and (not data["first"] or not data["rate"]):
                    data = {"error": "Missing streamed output or token counts"}
                if data.get("done"):
                    data["_time"] = time.perf_counter()
                events.put((key, data))
                if "error" in data:
                    stop.set()
                    break
        except Exception:
            events.put((key, {"error": "Stream interrupted"}))
            stop.set()
        finally:
            events.put((key, None))

    with ThreadPoolExecutor(max_workers=start.parties) as pool:
        for job in jobs:
            pool.submit(worker, *job)
        remaining = len(jobs)
        starts, ends, counts = [], [], []
        try:
            while remaining:
                key, data = events.get()
                if data is None:
                    remaining -= 1
                    continue
                if data.get("started"):
                    starts.append(data.pop("_time"))
                if data.get("done"):
                    ends.append(data.pop("_time"))
                    counts.append(data["completion_tokens"])
                yield json.dumps(dict(data, lane=key)) + "\n"
                if "error" in data:
                    break
            if len(jobs) == len(counts) == 4:
                elapsed = max(ends) - min(starts)
                yield json.dumps(dict(aggregate=sum(counts) / elapsed, elapsed=elapsed,
                                      tokens=sum(counts))) + "\n"
        finally:
            stop.set()


def stream_response(jobs, sequential=False):
    if not _busy.acquire(blocking=False):
        return jsonify(error="Another run is in progress"), 409
    response = Response(streams(jobs, sequential), mimetype="application/x-ndjson",
                        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
    response.call_on_close(_busy.release)
    return response


@app.post("/api/compare")
def api_compare():
    if not PAIR:
        return jsonify(error="Live comparison is disabled"), 404
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or body.get("mode", "race") not in ("race", "isolated"):
        return jsonify(error="Choose a comparison mode"), 400
    if body.get("task") == "custom":
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 8192:
            return jsonify(error="Enter a prompt of up to 8192 characters"), 400
        task = dict(prompt=prompt, limit=512)
    else:
        task = next((t for t in CATALOG["recordings"] if t["task"] == body.get("task")), None)
    if not task:
        return jsonify(error="Choose a task"), 400
    jobs = [(key, base, model, task) for key, (base, model) in PAIR.items()]
    return stream_response(jobs, body.get("mode") == "isolated")


@app.post("/api/multitask")
def api_multitask():
    body = request.get_json(silent=True)
    if MAX_WORKERS < len(MULTI):
        return jsonify(error="This demo requires four workers"), 409
    ok, info = discover_server()
    if not ok:
        return jsonify(error=info["reason"]), 503
    if not isinstance(body, dict) or body.get("target") != [info["model"], info["backend"]]:
        return jsonify(error="Backend changed. Refresh and try again."), 409
    return stream_response([(key, LOOM_SERVE_URL, info["model"], dict(prompt=prompt, limit=384))
                            for key, prompt in MULTI.items()])


@app.post("/api/chat")
def api_chat():
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not valid_target(body):
        return jsonify(error="Expected a JSON object"), 400
    prompt = body.get("prompt")
    limit = body.get("max_tokens", 256)
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 8192:
        return jsonify(error="Enter a prompt of up to 8192 characters"), 400
    if type(limit) is not int or not 1 <= limit <= 2048:
        return jsonify(error="Invalid output limit"), 400
    ok, info = discover_server()
    if not ok:
        return jsonify(error=info["reason"]), 503
    if body.get("target") and body["target"] != [info["model"], info["backend"]]:
        return jsonify(error="Backend changed. Check the model and try again."), 409
    if not _busy.acquire(blocking=False):
        return jsonify(error="Another run is in progress"), 409
    payload = {"model": info["model"], "messages": [{"role": "user", "content": prompt}],
               "temperature": 0, "max_tokens": limit}
    response = Response(chat(_session, LOOM_SERVE_URL + "/v1/chat/completions",
                             payload, (CONNECT_TIMEOUT, READ_TIMEOUT)),
                        mimetype="application/x-ndjson", headers={"Cache-Control": "no-store"})
    response.call_on_close(_busy.release)
    return response


@app.post("/api/probe")
def api_probe():
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not valid_target(body):
        return jsonify(error="Expected a JSON object"), 400
    values = [body.get("concurrency", 4), body.get("prompt_tokens", 200),
              body.get("max_tokens", 128)]
    if any(type(v) is not int or v < 1 for v in values):
        return jsonify(error="Probe parameters must be positive integers"), 400
    if type(body.get("warmup", False)) is not bool:
        return jsonify(error="Invalid warmup flag"), 400
    if not _busy.acquire(blocking=False):
        return jsonify(error="Another run is in progress"), 409
    try:
        result = run_probe(values[0], min(values[1], 32768), min(values[2], 4096),
                           body.get("target"))
        if result["mode"] == "live" and not body.get("warmup"):
            with _lock:
                _state["probe"] = result
                _state["history"] = (_state["history"] + [result])[-20:]
        return jsonify(result)
    finally:
        _busy.release()


@app.post("/api/reset")
def api_reset():
    if not isinstance(request.get_json(silent=True), dict):
        return jsonify(error="Expected a JSON object"), 400
    with _lock:
        _state["probe"] = None
        _state["history"] = []
    return jsonify({"ok": True})


@app.get("/")
def index():
    return send_from_directory(FRONTEND, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    return send_from_directory(FRONTEND, filename)


if __name__ == "__main__":
    ok, info = discover_server()
    print("=" * 68)
    print("  HRX Loom capability demo")
    print("=" * 68)
    print(f"  catalog      : {CATALOG.get('model_count')} models, "
          f"published {CATALOG.get('generated')}")
    print(f"  loom-serve   : {LOOM_SERVE_URL}")
    if ok:
        print(f"  mode         : {info['backend']} - hosting {info.get('models')}")
    else:
        print(f"  mode         : REPLAY - no server ({info.get('reason')})")
        print("                 Catalog benchmarks are published. Host readings are separate.")
    print(f"  open         : http://{'127.0.0.1' if DEMO_HOST in ('0.0.0.0', '::') else DEMO_HOST}:{DEMO_PORT}")
    if DEMO_HOST not in ("127.0.0.1", "localhost", "::1"):
        print(f"  WARNING      : listening on {DEMO_HOST}; /api/probe is reachable from the network")
    print("=" * 68)
    app.run(host=DEMO_HOST, port=DEMO_PORT, debug=False)
