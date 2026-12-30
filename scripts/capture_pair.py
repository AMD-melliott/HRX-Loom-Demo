#!/usr/bin/env python3
"""Capture two sequential, warmed local chat streams from a shared GGUF."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from inference import chat


def checkpoint(document):
    card = json.loads(document.read_text())
    preset = card["presets"]["chat"]
    params = card["variants"][preset["variant"]]["services"][preset["service"]]["parameters"]
    files = params["model"]["files"]
    if len(files) != 1 or files[0]["format"] != "gguf":
        raise ValueError("Expected a single GGUF in the chat preset")
    weight = document.parent / files[0]["path"]
    if not weight.is_file():
        raise FileNotFoundError(weight)
    return weight, preset["execution"], "draft" in params


def verify_weights(document, weight):
    lock = json.loads(document.with_suffix(".json.lock").read_text())
    hashes = {Path(f["origin"]).name: f["sha256"] for f in lock["files"]}
    verified = {}
    for path in weight.parent.glob("*.gguf"):
        with path.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        if hashes.get(path.name) != digest:
            raise ValueError(f"GGUF does not match model.json.lock: {path.name}")
        verified[path.name] = digest
    return verified


def record(session, base, payload):
    chunks = []
    start = time.perf_counter()
    for line in chat(session, base + "/v1/chat/completions", payload, (3, 120)):
        event = json.loads(line)
        if "error" in event:
            raise ValueError(event["error"])
        if "text" in event:
            chunks.append([time.perf_counter() - start, event["text"]])
        if event.get("done"):
            if not event["first"] or not event["completion_tokens"] or len(chunks) < 2:
                raise ValueError("Need streamed text and usage from both servers")
            text = "".join(chunk[1] for chunk in chunks).strip()
            if not text or (len(text) > 12 and len(set(text)) < 3):
                raise ValueError("Degenerate model output")
            return dict(seconds=time.perf_counter() - start, chunks=chunks,
                        tokens=event["completion_tokens"], prompt_tokens=event["prompt_tokens"])
    raise ValueError("No completion")


def engine_commands(document, weight, execution, loom, cpp):
    context = execution["context_capacity"]
    return {
        "loom": [loom, f"--model={document.resolve()}", "--device=amdgpu",
                 "--listen=127.0.0.1:{port}"],
        "llamacpp": [cpp, "-m", str(weight.absolute()), "--host", "127.0.0.1",
                      "--port", "{port}", "-lv", "3", "-ngl", "999", "-np", "1", "-c", str(context)]
    }

@contextmanager
def serve(session, command):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    command = [arg.replace("{port}", str(port)) for arg in command]
    executable = Path(shutil.which(command[0]) or command[0]).resolve()
    env = os.environ.copy()
    env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, [
        str(executable.parent), env.get("LD_LIBRARY_PATH")]))
    with subprocess.Popen(command, env=env, stdout=sys.stderr) as process:
        try:
            deadline = time.monotonic() + 240
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f"{command[0]} exited during startup")
                try:
                    response = session.get(base + "/v1/models", timeout=2)
                    if response.ok and response.json().get("data"):
                        break
                except requests.RequestException:
                    pass
                time.sleep(.5)
            else:
                raise TimeoutError(command[0])
            yield base
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()


def warm(session, base):
    response = session.get(base + "/v1/models", timeout=5)
    response.raise_for_status()
    models = response.json()["data"]
    if response.headers.get("X-Demo-Simulation") or len(models) != 1:
        raise ValueError("Expected one real model")
    model = models[0]["id"]
    record(session, base, dict(model=model, temperature=0, max_tokens=16,
           chat_template_kwargs={"enable_thinking": False},
           messages=[dict(role="user", content="Count from one to twenty.")]))
    return model


def run(session, command, payload, trials):
    with serve(session, command) as base:
        request = dict(payload, model=warm(session, base))
        return [record(session, base, request) for _ in range(trials)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("document", type=Path)
    parser.add_argument("--loom", default="loom-serve")
    parser.add_argument("--cpp", default="llama-server")
    parser.add_argument("--loom-build", required=True)
    parser.add_argument("--cpp-build", required=True, help="Include ROCm or Vulkan and build")
    parser.add_argument("--prompt", default="Write a Python function that merges overlapping intervals. Explain the algorithm and include a test.")
    parser.add_argument("--tokens", type=int, default=256, choices=range(16, 1025), metavar="16..1024")
    parser.add_argument("--trials", type=int, default=3, choices=range(1, 10))
    parser.add_argument("--output", type=Path, default=Path("comparison.json"))
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output exists. Choose a new --output path.")
    weight, execution, draft = checkpoint(args.document)
    verified = verify_weights(args.document, weight)
    digest = verified[weight.name]
    context = execution["context_capacity"]
    commands = engine_commands(args.document, weight, execution, args.loom, args.cpp)
    payload = dict(messages=[dict(role="user", content=args.prompt)],
                   temperature=0, max_tokens=args.tokens, chat_template_kwargs={"enable_thinking": False})
    result = dict(schema=1, weight=weight.name, sha256=digest, verified=verified, prompt=args.prompt,
                  limit=args.tokens, temperature=0, enable_thinking=False, context=context, draft=draft,
                  draft_depth=execution.get("draft_depth"), loom_build=args.loom_build,
                  cpp_build=args.cpp_build, captured=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    with requests.Session() as session:
        session.trust_env = False
        for key, command in commands.items():
            result[key] = run(session, command, payload, args.trials)
            print(key, [round(r["tokens"]/r["seconds"], 2) for r in result[key]], "tok/s")
    with args.output.open("x") as f:
        json.dump(result, f, ensure_ascii=False)
    print("Saved", args.output)


if __name__ == "__main__":
    main()
