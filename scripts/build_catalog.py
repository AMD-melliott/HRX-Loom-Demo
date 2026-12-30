#!/usr/bin/env python3
"""
Convert the published loom-fun catalog (assets/loom-data.js) into the compact
JSON the demo serves.

Run:
    curl -fsSL -o /tmp/loom-data.js https://loom-fun.dev/assets/loom-data.js
    python3 scripts/build_catalog.py --input /tmp/loom-data.js --output data/catalog.json

(loom-fun.github.io/loom-dev now 301-redirects to loom-fun.dev; without -L,
curl saves the redirect page and this script stops at "no window.LOOM_DATA".)

WHY THIS SCRIPT EXISTS (read before changing the extraction):

The upstream record carries benchmark numbers in TWO places:

    model.performance.metrics            <- often entirely null
    model.performance.devlab.metrics     <- the populated one, with provenance

Measured on the 2026-11-13 snapshot of the published catalog:

    top-level populated only ....  0 / 51
    devlab populated only ....... 28 / 51
    both populated .............. 23 / 51
    neither ......................  0 / 51

So reading `performance.metrics` alone silently drops 28 of 51 models (55%) to
"no data" while looking perfectly healthy. Where BOTH are populated the values
agree exactly (0 differing fields across all 9 workloads x 23 models), so
`devlab` is a strict superset and is the correct canonical read.

`devlab` additionally carries `date` and `source.url` (a GitHub Actions run),
which is the only per-number provenance available. That is why the demo reads
devlab first and falls back to top level, and why it records where each number
came from instead of flattening them together.

Second rule, inherited from how the upstream card generator behaves: a missing
number is NOT zero and NOT parity. It stays None and renders as "no evidence".
Never substitute 1.0 for a missing speedup - that invents parity with llama.cpp
that nobody measured.

Rules added for the 2026-12 catalog (schema loom-summary/1):

* ONE DEVICE PER CATALOG. The published data now covers more than one GPU
  (Strix Halo and Radeon AI PRO R9700). A model's top-level `performance` is
  measured on its `primary_device`, so only models whose primary device is
  --device (default strix-halo) are kept; the rest are listed under
  `excluded_other_device`, never mixed into the Strix Halo figures. Older
  snapshots have no `primary_device`; they were Strix Halo only, so a missing
  field means strix-halo.

* AN EXPLICIT GATE LIST. Gate records now include hundreds of per-kernel
  results (`kernel:<name>`). Those are the detail behind the `kernel_tests`
  gate, so they are summarised per model (`kernel_detail`) and NOT counted in
  the gate tally - counting them would inflate "pass" by thousands and
  double-count the same failure. Only keys in GATE_LABELS are tallied; any
  other key is reported in `gate_keys_unlisted` and printed, so a new gate is
  noticed rather than silently dropped or silently counted. Every failing
  result is listed in `gate_failures`.

* VULKAN BASELINE, CLEARLY DERIVED. `performance.baselines.vulkan` carries
  llama.cpp Vulkan throughput from its own published runs. The catalog does
  not publish a Loom-vs-Vulkan speedup, so this script computes
  loom / llamacpp_vulkan per workload (only when both are present) and keeps
  the Vulkan build, date and run URL next to it. ROCm stays the primary
  comparison (it is the one the catalog itself publishes).

* CI-LINKED MODELS ONLY. Some models carry numbers only at the top level,
  from a "local" run with no GitHub Actions URL. They are left out of the
  catalog entirely (leaderboard, chart, tiles and gate tally) until they have
  a CI-linked run, and listed by name in `excluded_no_ci` and printed, the
  same way other-device models are. Models with no numbers at all stay (shown
  as "no data yet"). Within the kept models the roll-ups in `spread` /
  `spread_vulkan` still use only devlab-origin values, so every charted
  number links to a CI run.
"""

import argparse
import json
import pathlib
import statistics
import sys

# The nine benchmark workloads, in the order the demo displays them.
WORKLOADS = [
    "decode",
    "decode_2k",
    "decode_32k",
    "prefill_1k",
    "prefill_2k",
    "prefill_8k",
    "prefill_16k",
    "prefill_32k",
    "streams4",
]

WORKLOAD_LABELS = {
    "decode": "decode",
    "decode_2k": "decode @2k",
    "decode_32k": "decode @32k",
    "prefill_1k": "prefill 1k",
    "prefill_2k": "prefill 2k",
    "prefill_8k": "prefill 8k",
    "prefill_16k": "prefill 16k",
    "prefill_32k": "prefill 32k",
    "streams4": "4 streams",
}

# Validation gates. EXPLICIT on purpose: only these keys are tallied.
# "documented" = the gates the loom-skills README lists (golden and compare
# share one row there, so 8 keys = 7 README rows). "additional" = further
# checks the published catalog records. Order is display order.
DOCUMENTED_GATES = {
    "golden": "golden (reference tokens)",
    "compare": "reference compare",
    "agent": "tool loop",
    "agent_think_off": "tool loop, thinking off",
    "consistency": "concurrency",
    "sampling": "sampling",
    "vision": "vision",
    "spec": "speculative drafting",
}
ADDITIONAL_GATES = {
    "kernel_tests": "kernel tests",
    "logits": "logits vs llama.cpp",
    "kl": "KL divergence",
    "build": "build",
    "compile": "compile",
    "context_admit": "context admission",
    "functional:chat": "chat smoke test",
    "functional:image_input": "image-input smoke test",
    "functional:tool_calling": "tool-calling smoke test",
    "final_cross_mode_determinism": "cross-mode determinism",
    "feature_smoke": "feature smoke test",
    "over_capacity": "over capacity",
    "cold_capacity": "cold start: capacity",
    "cold_fixed_storage": "cold start: fixed storage",
    "cold_gpu_samples": "cold start: GPU samples",
    "cold_host_samples": "cold start: host samples",
    "decision": "decision",
    # present in the 2026-11-13 snapshot, absent from 2026-12 data
    "needle": "long context",
    "needle_full": "context limit",
}
GATE_LABELS = {**DOCUMENTED_GATES, **ADDITIONAL_GATES}
KERNEL_PREFIX = "kernel:"   # per-kernel detail behind kernel_tests

DEFAULT_DEVICE = "strix-halo"
# Older snapshots carry no primary_device; they were all Strix Halo.
LEGACY_DEVICE = "strix-halo"


def parse_loom_data(path: pathlib.Path) -> dict:
    """Pull the JSON object out of `window.LOOM_DATA = {...};`.

    The upstream file is JS, not JSON, and the fetched copy may carry HTTP
    headers ahead of the body, so we locate the assignment rather than
    assuming the file starts with it.
    """
    raw = path.read_text(encoding="utf-8")
    marker = "window.LOOM_DATA"
    if marker not in raw:
        raise SystemExit(
            f"{path}: no `window.LOOM_DATA` assignment found. "
            "Is this really the catalog asset from loom-dev/assets/loom-data.js?"
        )
    body = raw[raw.index(marker):]
    body = body[body.index("=") + 1:].strip()
    # Trim a trailing semicolon and anything after the closing brace.
    depth = 0
    end = None
    for i, ch in enumerate(body):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if end is None:
        raise SystemExit(f"{path}: unbalanced braces in LOOM_DATA object")
    return json.loads(body[:end])


def metric(model: dict, workload: str) -> dict:
    """Read one workload for one model, devlab first, top level as fallback.

    Returns loom / llamacpp / speedup plus the source the numbers came from.
    Missing stays None - never coerced to 0 or 1.0.
    """
    perf = model.get("performance") or {}
    devlab = perf.get("devlab") or {}
    dev_metrics = (devlab.get("metrics") or {}).get(workload) or {}
    top_metrics = (perf.get("metrics") or {}).get(workload) or {}

    if dev_metrics.get("loom") is not None or dev_metrics.get("speedup") is not None:
        chosen, origin = dev_metrics, "devlab"
    else:
        chosen, origin = top_metrics, "summary"

    has_any = any(chosen.get(k) is not None for k in ("loom", "llamacpp", "speedup"))
    return {
        "loom": chosen.get("loom"),
        "llamacpp": chosen.get("llamacpp"),
        "speedup": chosen.get("speedup"),
        "origin": origin if has_any else None,
    }


def geomean(values):
    vals = [v for v in values if v and v > 0]
    if not vals:
        return None
    return round(statistics.geometric_mean(vals), 3)


def primary_device(model: dict) -> str:
    return model.get("primary_device") or LEGACY_DEVICE


def split_gates(status: dict):
    """Separate tallied gates from per-kernel detail and unknown keys.

    Returns (listed, kernel_detail, unlisted_keys).
    """
    listed, unlisted = {}, []
    kd = {"pass": 0, "fail": 0, "other": 0, "failed": []}
    for g, st in (status or {}).items():
        if g.startswith(KERNEL_PREFIX):
            if st == "pass":
                kd["pass"] += 1
            elif st == "fail":
                kd["fail"] += 1
                kd["failed"].append(g[len(KERNEL_PREFIX):])
            else:
                kd["other"] += 1
        elif g in GATE_LABELS:
            listed[g] = st
        else:
            unlisted.append(g)
    kd["failed"].sort()
    total = kd["pass"] + kd["fail"] + kd["other"]
    return listed, (kd if total else None), unlisted


def vulkan_baseline(model: dict, metrics: dict):
    """llama.cpp Vulkan figures from the model's own published baseline.

    The speedup is DERIVED here (loom / llamacpp_vulkan); the catalog does not
    publish it. Missing on either side stays None.
    """
    vk = ((model.get("performance") or {}).get("baselines") or {}).get("vulkan") or {}
    vm = vk.get("metrics") or {}
    if not vm:
        return None
    per = {}
    for w in WORKLOADS:
        base = (vm.get(w) or {}).get("llamacpp")
        loom = metrics[w]["loom"]
        per[w] = {
            "llamacpp": base,
            "speedup": (round(loom / base, 2)
                        if loom is not None and base and loom > 0 else None),
        }
    src = vk.get("source") or {}
    return {"version": vk.get("version"), "date": vk.get("date"),
            "url": src.get("url"), "metrics": per}


def convert(data: dict, device: str = DEFAULT_DEVICE) -> dict:
    models_out = []
    excluded = []
    unlisted_keys = set()

    for m in data.get("models", []):
        if primary_device(m) != device:
            excluded.append({"name": m.get("name"), "repo": m.get("repo"),
                             "primary_device": primary_device(m)})
            continue
        perf = m.get("performance") or {}
        devlab = perf.get("devlab") or {}
        source = devlab.get("source") or {}

        metrics = {w: metric(m, w) for w in WORKLOADS}
        speedups = [metrics[w]["speedup"] for w in WORKLOADS]

        gates_status, kernel_detail, unlisted = split_gates(
            (m.get("gates") or {}).get("status") or {})
        unlisted_keys.update(unlisted)
        gates_summary = (m.get("gates") or {}).get("summary") or {}

        serve = m.get("serve") or {}
        weights = m.get("weights") or {}
        checkpoint = weights.get("checkpoint") or {}

        models_out.append({
            "name": m.get("name"),
            "checkpoint": m.get("checkpoint"),
            "repo": m.get("repo"),
            "license": m.get("license"),
            "service": m.get("service") or {},
            "serve": {
                "device": serve.get("device"),
                "memory_bytes": serve.get("memory_bytes"),
                "context_tokens": serve.get("context_tokens"),
                "rows": serve.get("rows"),
                "max_tokens": serve.get("max_tokens"),
            },
            "source_checkpoint": {
                "repo": checkpoint.get("repo"),
                "file": checkpoint.get("file"),
                "quant": checkpoint.get("quant"),
                "size": checkpoint.get("size"),
            },
            "has_drafter": bool(weights.get("drafter")),
            "has_projector": bool(weights.get("projector")),
            "features": m.get("features") or {},
            "metrics": metrics,
            "geomean_speedup": geomean(speedups),
            "measured_workloads": sum(1 for s in speedups if s is not None),
            "regressions": sorted(
                WORKLOAD_LABELS[w] for w in WORKLOADS
                if metrics[w]["speedup"] is not None and metrics[w]["speedup"] < 1.0
            ),
            "llamacpp_build": perf.get("llamacpp_build"),
            "gates": {"status": gates_status, "summary": gates_summary,
                      "kernel_detail": kernel_detail},
            "vulkan": vulkan_baseline(m, metrics),
            # devlab provenance first; else the top-level source (e.g. a
            # "local" run with no URL), so a gap is labelled, not blank.
            "evidence": ({
                "date": devlab.get("date"),
                "kind": source.get("kind"),
                "run": source.get("run"),
                "url": source.get("url"),
            } if source else {
                "date": perf.get("date"),
                "kind": (perf.get("source") or {}).get("kind"),
                "run": (perf.get("source") or {}).get("run"),
                "url": (perf.get("source") or {}).get("url"),
            }),
        })

    # Leave out models whose numbers have no CI link (e.g. a "local" run).
    def ci(m, workload):
        return m["metrics"][workload]["origin"] == "devlab"

    excluded_no_ci = []
    kept = []
    for m in models_out:
        if m["measured_workloads"] > 0 and not any(ci(m, w) for w in WORKLOADS):
            excluded_no_ci.append({"name": m["name"], "repo": m["repo"],
                                   "kind": m["evidence"]["kind"],
                                   "date": m["evidence"]["date"]})
        else:
            kept.append(m)
    models_out = kept

    # Rank by geometric-mean speedup, models with no evidence last.
    models_out.sort(key=lambda x: (x["geomean_speedup"] is None,
                                   -(x["geomean_speedup"] or 0)))

    # Catalog-wide roll-ups, computed over whatever is actually measured.
    # Roll-ups use CI-backed (devlab-origin) numbers only (ci() above).
    def spread(workload, baseline="rocm"):
        if baseline == "vulkan":
            vals = [m["vulkan"]["metrics"][workload]["speedup"]
                    for m in models_out if m["vulkan"] and ci(m, workload)]
        else:
            vals = [m["metrics"][workload]["speedup"]
                    for m in models_out if ci(m, workload)]
        vals = [v for v in vals if v is not None]
        if not vals:
            return None
        return {
            "n": len(vals),
            "min": round(min(vals), 2),
            "median": round(statistics.median(vals), 2),
            "max": round(max(vals), 2),
            "slower_than_llamacpp": sum(1 for v in vals if v < 1.0),
        }

    # Only listed gates are tallied (see split_gates); kernel detail is not.
    gate_tally = {}
    gate_failures = []
    for m in models_out:
        for g, status in m["gates"]["status"].items():
            gate_tally[status] = gate_tally.get(status, 0) + 1
            if status == "fail":
                kd = m["gates"]["kernel_detail"]
                gate_failures.append({
                    "model": m["name"], "gate": g,
                    "kernels": (kd["failed"] if g == "kernel_tests" and kd else []),
                })
    kernel_fail_models = [m["name"] for m in models_out
                          if (m["gates"]["kernel_detail"] or {}).get("fail")]
    dates = sorted(m["evidence"]["date"] for m in models_out if m["evidence"]["date"])
    vk_builds = {}
    for m in models_out:
        if m["vulkan"] and m["vulkan"]["version"]:
            vk_builds[m["vulkan"]["version"]] = vk_builds.get(m["vulkan"]["version"], 0) + 1
    device_info = next((g for g in data.get("gpus") or [] if g.get("id") == device), None)

    origin_tally = {}
    for m in models_out:
        for w in WORKLOADS:
            o = m["metrics"][w]["origin"]
            if o:
                origin_tally[o] = origin_tally.get(o, 0) + 1

    return {
        "generated": data.get("generated"),
        "device": {"id": device,
                   "name": (device_info or {}).get("name"),
                   "spec": (device_info or {}).get("spec")},
        "excluded_other_device": excluded,
        "excluded_no_ci": excluded_no_ci,
        "evidence_dates": {"min": dates[0], "max": dates[-1]} if dates else None,
        "model_count": len(models_out),
        "workloads": WORKLOADS,
        "workload_labels": WORKLOAD_LABELS,
        "gate_labels": GATE_LABELS,
        "gate_groups": {"documented": list(DOCUMENTED_GATES),
                        "additional": list(ADDITIONAL_GATES)},
        "spread": {w: spread(w) for w in WORKLOADS},
        "spread_vulkan": {w: spread(w, "vulkan") for w in WORKLOADS},
        "vulkan_builds": vk_builds,
        "gate_tally": gate_tally,
        "gate_failures": gate_failures,
        "kernel_fail_models": kernel_fail_models,
        "gate_keys_unlisted": sorted(unlisted_keys),
        "origin_tally": origin_tally,
        "models": models_out,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True, type=pathlib.Path,
                    help="path to loom-data.js from https://loom-fun.dev/assets/")
    ap.add_argument("--output", required=True, type=pathlib.Path)
    ap.add_argument("--device", default=DEFAULT_DEVICE,
                    help="keep only models measured on this primary device "
                         f"(default {DEFAULT_DEVICE})")
    args = ap.parse_args()

    out = convert(parse_loom_data(args.input), device=args.device)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(out, indent=1), encoding="utf-8")

    print(f"wrote {args.output}")
    print(f"  catalog generated : {out['generated']}")
    print(f"  device            : {out['device']['id']} ({out['device']['name']})")
    print(f"  models            : {out['model_count']}")
    if out["excluded_other_device"]:
        print("  excluded (other primary device): "
              + ", ".join(f"{e['name']} [{e['primary_device']}]"
                          for e in out["excluded_other_device"]))
    print(f"  metric origins    : {out['origin_tally']}")
    if out["excluded_no_ci"]:
        print("  excluded (no CI-linked run): "
              + ", ".join(f"{e['name']} [{e['kind'] or 'no source'}"
                          + (f", {e['repo'].split('/')[-1]}" if e['repo'] else "") + "]"
                          for e in out["excluded_no_ci"]))
    print(f"  gate tally        : {out['gate_tally']} (listed gates only)")
    for f in out["gate_failures"]:
        extra = f" (kernels: {', '.join(f['kernels'])})" if f["kernels"] else ""
        print(f"    FAIL {f['model']}: {f['gate']}{extra}")
    if out["gate_keys_unlisted"]:
        print(f"  WARNING unlisted gate keys, not tallied - add them to "
              f"GATE_LABELS if they should count: {out['gate_keys_unlisted']}")
    p32 = out["spread"]["prefill_32k"]
    if p32:
        print(f"  prefill_32k       : n={p32['n']} median={p32['median']}x "
              f"(min {p32['min']}x, max {p32['max']}x, "
              f"{p32['slower_than_llamacpp']} slower than llama.cpp)")
    for w in ("decode", "prefill_32k"):
        v = out["spread_vulkan"][w]
        if v:
            print(f"  {w:<17} vs Vulkan (derived): n={v['n']} median={v['median']}x")
    return 0


if __name__ == "__main__":
    sys.exit(main())
