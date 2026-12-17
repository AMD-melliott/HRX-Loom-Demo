#!/usr/bin/env bash
# Launch the UI alone, with an isolated rehearsal stub, or with a fetched model.
set -euo pipefail
cd "$(dirname "$0")"
python_bin=python3
if [[ -x .venv/bin/python ]]; then python_bin=.venv/bin/python; fi
python_bin="${DEMO_PYTHON:-$python_bin}"
port="${DEMO_PORT:-5000}"
url="${LOOM_SERVE_URL:-http://127.0.0.1:8080}"
"$python_bin" -c 'import flask, requests' || {
  echo "Install the demo requirements with $python_bin -m pip install -r requirements.txt" >&2
  exit 1
}
check_port() {
  "$python_bin" - "$1" "$2" <<'PY'
import socket, sys
with socket.socket() as s:
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((sys.argv[1], int(sys.argv[2])))
PY
}
check_port "${DEMO_HOST:-127.0.0.1}" "$port"
child=""
cleanup() {
  if [[ -n "$child" ]]; then
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
}
trap cleanup EXIT
case "${1:-connect}" in
  simulate)
    export DEMO_SIMULATE=1
    stub_port="${DEMO_STUB_PORT:-8099}"
    check_port 127.0.0.1 "$stub_port"
    url="http://127.0.0.1:$stub_port"
    "$python_bin" tests/fake_loom_serve.py --port "$stub_port" &
    child=$!
    ;;
  serve)
    model="${2:?Pass an absolute path to a fetched model.json}"
    [[ -f "$model" ]] || { echo "Missing $model" >&2; exit 1; }
    serve="${LOOM_HOME:-$HOME/loom}/.venv/bin/loom-serve"
    [[ -x "$serve" ]] || { echo "Missing $serve. Run strix-halo/01_install_loom.sh first." >&2; exit 1; }
    backend_port="${LOOM_PORT:-8080}"
    check_port 127.0.0.1 "$backend_port"
    url="http://127.0.0.1:$backend_port"
    args=(--model="$model" --device=amdgpu --listen="127.0.0.1:$backend_port")
    if [[ -n "${MEMORY_BYTES:-}" ]]; then args+=(--memory_bytes="$MEMORY_BYTES"); fi
    "$serve" "${args[@]}" &
    child=$!
    ;;
  connect) ;;
  *) echo "Usage: ./demo.sh [connect|simulate|serve /path/to/model.json]" >&2; exit 2 ;;
esac
if [[ -n "$child" ]]; then
  for _ in {1..120}; do
    kill -0 "$child" || exit 1
    if curl -fsS --max-time 2 "$url/v1/models" 2>/dev/null |
      "$python_bin" -c 'import sys,json; sys.exit(not any(m.get("id") for m in json.load(sys.stdin)["data"]))' 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  kill -0 "$child" || exit 1
fi
LOOM_SERVE_URL="$url" "$python_bin" app.py
