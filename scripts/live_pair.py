#!/usr/bin/env python3
"""Serve concurrent comparisons on one GPU or with a second llama.cpp host."""
import argparse
from contextlib import ExitStack
from pathlib import Path

import requests
from capture_pair import checkpoint, engine_commands, serve, verify_weights, warm
import app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("document", type=Path)
    parser.add_argument("--loom", default="loom-serve")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--cpp", default="llama-server")
    group.add_argument("--remote-cpp", help="URL of a dedicated llama-server on a second GPU")
    parser.add_argument("--remote-sha256", help="Base GGUF digest checked on the second host")
    args = parser.parse_args()
    weight, execution, draft = checkpoint(args.document)
    digest = verify_weights(args.document, weight)[weight.name]
    if args.remote_cpp and args.remote_sha256 != digest:
        parser.error("Supply the matching --remote-sha256 from the other system")
    commands = engine_commands(args.document, weight, execution, args.loom, args.cpp)
    with ExitStack() as stack:
        session = stack.enter_context(requests.Session())
        session.trust_env = False
        app._session.trust_env = False
        for key, command in commands.items():
            if key == "llamacpp" and args.remote_cpp:
                base = args.remote_cpp.rstrip("/")
            else:
                base = stack.enter_context(serve(session, command))
            model = warm(session, base)
            app.PAIR[key] = (base, model)
            if key == "loom":
                app.LOOM_SERVE_URL = base
                app.LOOM_MODEL = model
        app.CATALOG["live_pair"] = dict(weight=weight.name, sha256=digest, draft=draft,
                                        separate=bool(args.remote_cpp))
        app.app.run(host=app.DEMO_HOST, port=app.DEMO_PORT, debug=False)


if __name__ == "__main__":
    main()
