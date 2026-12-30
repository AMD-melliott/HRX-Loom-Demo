#!/usr/bin/env python3
"""Read-only loopback sensor endpoint for a second Linux system."""
from pathlib import Path
import sys

from flask import Flask, jsonify

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from host_info import hardware

app = Flask(__name__)


@app.get("/api/hardware")
def readings():
    return jsonify(hardware()), {"Cache-Control": "no-store"}


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8192)
