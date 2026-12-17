# HRX Loom capability demo

Use the browser to send a prompt to a local inference server, watch the demo
host's sensors and measure how response time and throughput change with
concurrency. The other screens explain HRX Loom's compiler, model packages
and agent workflow. The published benchmark catalog is available offline.

## Quick start

From the repository root, set up the UI environment once.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
./demo.sh simulate
```

Open http://127.0.0.1:5000. **Simulation** uses the included CPU-only stub.
Responses and timing are synthetic. The demo host's sensor readings are real.
Stop the launcher with Ctrl+C. If you use uv, the equivalent one-command rehearsal is
`uv run --no-project --with-requirements requirements.txt ./demo.sh simulate`.

For a zero-dependency rehearsal, open [the standalone file](dist/hrx-loom-demo.html).
It starts on Performance in permanent replay mode. Rebuild with
`python3 scripts/build_standalone.py` after editing the UI or catalog.

### Live on Strix Halo

These commands download weights and start GPU inference. Use them when the GPU
is free. In terminal one, starting at the repository root, run

```bash
cd strix-halo
./01_install_loom.sh
source ~/loom/.venv/bin/activate
./02_fetch_and_serve.sh loom-fun/bartowski-Qwen2.5-0.5B-Instruct-loom
```

In terminal two, from the repository root with the UI environment installed, run

```bash
./strix-halo/03_measure.sh
./demo.sh connect
```

To reuse a fetched package later, run **only** the following command from the
repository root. This launcher starts both services and stops its child server on exit.

```bash
./demo.sh serve "$PWD/strix-halo/loom-models/bartowski-Qwen2.5-0.5B-Instruct-loom/model.json"
```

### Presenting the demo

Select **Presenter mode** for larger type, fullscreen controls and left/right
arrow navigation. **Technical detail** opens the current page’s engineering
material. **Reset** clears the visitor’s prompt, answer, chart and selections
and returns to Live AI. It preserves the shared run history. In presenter mode
this happens after two minutes without interaction, once the app is idle.

**Auto tour** repeats a 56-second sequence. It uses scripted text and catalog
data even if a live server is connected. It never submits a prompt or a probe.
Choose **Stop tour** to take over. For unattended use on a shared network,
launch with `./demo.sh simulate` or use the standalone file. Presenter mode
is a display preference and does not restrict access to the backend.

1. **Live AI** accepts one prompt at a time. Try the presets or type your own.
   The app requests streaming with usage, retries without usage options on HTTP
   400/422, then falls back to a regular completion if streaming is rejected.
   First content measures time until the first nonempty text chunk arrives at
   Flask. End-to-end rate divides reported output tokens by total elapsed time.
   Stop closes the browser stream. The server may continue processing until it
   detects the disconnect. Prompts and answers are not saved in run history.
2. **[Side by side](http://127.0.0.1:5000/#compare)** plays two scripted
   responses in the browser. Pick a catalog model and sample, then choose
   **Start comparison**. Pause, resume, reset or replay the same comparison.
   The sample text is revealed proportionally to a fixed simulated token budget.
   Each projected duration is that budget divided by the published decode rate.
   Prompt processing and first-token latency are excluded. This view stays
   simulated in every mode, including the standalone file. It sends no
   inference requests and writes no measurements to history.
3. **Performance** compares published generation, long-prompt and four-request
   workloads. Select a bar to follow a model through the other pages. This
   choice never changes the model running on the server. Expand **Try it**
   for one non-streamed burst or one excluded warmup followed
   by 1, 2, 4 and 8 simultaneous requests up to the worker cap. The input and
   output counts are totals over successful requests. Missing output counts
   suppress both rates. Export the last 20 bursts as JSON or CSV before exiting.
   History is shared across tabs and resets when the app stops. The separate
   catalog covers 51 models and nine workloads, with links to CI runs.
4. **Why AMD + Loom** illustrates the demo PC’s 128 GB shared memory and
   compares weight file sizes with installed capacity. Select the CPU, GPU
   or memory pool to show its role. Expand the technical section for the
   compiler diagram, published settings and commands.
5. **Build with Loom** links to the public model catalog, documentation and
   skills. The illustrated agent walkthrough ends with the selected model’s
   published validation results. QR codes are bundled locally and their
   destinations require internet access.

The backend checks for a nonempty model list and honors `LOOM_MODEL`. The UI
checks again every three seconds while idle. A Linux IPv4 loopback listener
owned by a `loom-serve` executable is labeled **local Loom**. Other reachable
servers are labeled **compatible API**. That label alone cannot establish the
engine, location or accelerator. The stub declares itself with a simulation header.
Only connect trusted endpoints. The UI has no authentication.

The sensor panel samples Linux procfs and the first AMD DRM device every
1.5 seconds while the page is visible. System memory is OS-visible total
minus available memory. On Barlow the CPU and GPU share that memory.
PPT is a host sensor reading, not an energy estimate for a request.
GPU device flags, venv version, mapped GGUF file sizes and filename-derived
quantization are best effort. Ambiguous or unavailable readings show —.

### Choosing a matched llama.cpp comparison

The following are **published candidates** from the bundled 2026-11-13
catalog. All three packages include a drafter. The baseline is llama.cpp
ROCm build b1374. Validate the result on Barlow before presenting a speedup.

| Model · Q4_K_M | Weights | Loom decode tok/s | llama.cpp decode tok/s | Ratio |
|---|---:|---:|---:|---:|
| [Gemma 4 12B](https://github.com/loom-fun/loom-skills/actions/runs/43376548212/job/131724300399) | 7.1 GB | 52.3 | 29.7 | 1.76× |
| [Qwen3-Coder-30B-A3B-Instruct](https://github.com/loom-fun/loom-skills/actions/runs/43390795404/job/131769975653) | 18.0 GB | 68.0 | 28.9 | 2.35× |
| [Ornith 1.5 122B](https://github.com/loom-fun/loom-skills/actions/runs/43392400146/job/131775276661) | 78.9 GB | 27.7 | 10.2 | 2.72× |

Start with `loom-fun/ggml-org-Qwen3-Coder-30B-A3B-Instruct-loom` and the
same `Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf` in stock llama.cpp.
Record the file hash, server versions, accelerator backend, context, chat
template, sampling settings and draft settings. Check both ROCm and Vulkan
when available. Warm both engines, then alternate isolated runs of the same
prompt. Use the same output cap and report actual token counts. Concurrent
execution on one shared GPU would confound the comparison. A future live comparison
can replay the isolated streams with their original timings. Disclose
any speculative decoding advantage and retain losses as well as wins.

## Configuration

| Env var | Default | Meaning |
|---|---|---|
| `LOOM_SERVE_URL` | `http://127.0.0.1:8080` | where to look for a `loom-serve` |
| `LOOM_MODEL` | first id the server lists | model to exercise in live mode |
| `DEMO_MAX_WORKERS` | `8` | hard cap on concurrent probe requests |
| `DEMO_PYTHON` | .venv/bin/python or python3 | UI interpreter for demo.sh |
| `LOOM_PORT` | 8080 | launcher-managed Loom port in serve mode |
| `DEMO_STUB_PORT` | 8099 | isolated simulation port |
| `DEMO_PORT` | `5000` | port for the demo itself |
| `DEMO_HOST` | `127.0.0.1` | interface the demo listens on; `0.0.0.0` exposes the probe button (real GPU load) to the network |

---

## Layout

```
demo.sh                       connect, simulate or serve a fetched package
app.py                        Flask routes, readiness and burst measurements
inference.py                  completion validation and streaming relay
host_info.py                  Linux host readings and local process identification
data/catalog.json             extracted published catalog (built, not hand-written)
frontend/                     index.html, styles.css, app.js — no CDN, no build step
scripts/build_catalog.py      loom-data.js -> catalog.json  (read its docstring)
scripts/build_standalone.py   inline everything into one HTML file
strix-halo/01_install_loom.sh install the SDK, with preflight checks
strix-halo/02_fetch_and_serve.sh  fetch a package and serve it
strix-halo/03_measure.sh      sanity check + small end-to-end measurement
tests/fake_loom_serve.py      protocol-accurate stub — no real inference
tests/test_demo.py            catalog, API, streaming and replay checks
```

Rebuild the catalog from a fresh upstream snapshot:

```bash
curl -o /tmp/loom-data.js https://loom-fun.github.io/loom-dev/assets/loom-data.js
python3 scripts/build_catalog.py --input /tmp/loom-data.js --output data/catalog.json
python3 tests/test_demo.py
```

---

## Honesty notes

**Read this before presenting any number from this demo.**

### What is verified

Confirmed against the HRX Loom quickstart, the loom-dev site and the
`loom-skills` README:

- `pip install 'hrx-loom[hf]'`; Python ≥ 3.12; Linux x86-64 glibc ≥ 2.39
  (Ubuntu 24.04+) or Windows 11 Git Bash; developed on gfx1151.
- `loom-fetch --preset=chat --output=<dir> https://huggingface.co/<org>/<pkg>/resolve/main/model.json`
  — pulls the package and the upstream GGUF from its original repo, checking
  sha256. The GGUF is not re-hosted. Cards declare several presets (`chat` is
  the Strix Halo one), and without `--preset` a non-interactive fetch stops
  with `preset: select explicitly (N choices)`. hrx-loom 0.2.0+ also accepts
  `huggingface:<org>/<pkg>:chat`; 0.1.0 needs `--output` and an HTTP(S) URL.
- `loom-serve --model=<dir>/model.json --device=amdgpu`, an OpenAI-style chat
  API on **127.0.0.1:8080** by default, emitting
  `{"event":"ready","address":"127.0.0.1:8080","models":1}`.
- `--listen=127.0.0.1:<port>` changes the address (repeatable).
- `--memory_bytes=<n>` is an optional elastic cap; the default is no limit.
- Not every OpenAI field is honored: 0.1.0 returns HTTP 400 for `stop` and
  `user`, among others; 0.2.0 and 0.3.0 accept `stop`, penalties, `n` and
  `logprobs` but do not apply them. 0.3.0 returns HTTP 400 when a request has
  no `model`. The burst test sends `model`, `messages`, `max_tokens` and
  `temperature`. Interactive prompts also try streaming options.
- `POST /v1/chat/completions`, `GET /v1/models`.
- Stage scripts `loom-port-llm/port.sh`, `qualify.sh`, `finalize.sh`; nine
  skills; thirteen validation gates.
- The benchmark catalog in `data/catalog.json` is a mechanical extraction of
  the published `loom-data.js` (generated 2026-11-13). Nothing in it was
  authored by hand.

### What is NOT verified — check before relying on it

- **The full `model.json` schema.** A real 0.1.0 package's top-level keys are
  `schema_version`, `model`, `origins`, `programs`, `services`, `variants` and
  `presets`. There is **no** `serve` block in the package: the `serve` values
  on the descriptor screen (device, `memory_bytes`, context) come from the
  loom-dev catalog and the cards' quick starts. Do not quote the rest of the
  schema from this demo.
- **Version pinning.** `01_install_loom.sh` pins `hrx-loom[hf]==0.3.0`, the
  release tested in December 2026. The loom-fun cards refreshed on `main` from 2026-12-01
  target 0.3.0, and the demo's default card serves on both 0.2.0 and 0.3.0. A
  few cards' quick starts still say 0.2.0 and `--parameter_mode=preload`: on
  0.3.0 drop that flag, because with it `loom-serve` prints `ready` but serves
  no model (`/v1/models` is empty). After upgrading, a package fetched by an
  older version still serves, but loom-fetch will not refresh it in place
  (`conflicting installation document`), so fetch into a new directory or
  delete the old `loom-models/` entry. 0.2.0 cannot serve 0.1.0 packages
  (`unknown model field 'pool_capacity'`). To stay on an older release:
  `LOOM_VERSION=0.2.0 ./01_install_loom.sh`, or `LOOM_VERSION=0.1.0` with
  `REVISION=v0.1.0 ./02_fetch_and_serve.sh <pkg>`.

### Tested on real hardware

On 2026-11-13 the scripts and live mode were run on a Strix Halo
(Ryzen AI Max+ PRO 395, Radeon 8060S, 128 GB) with hrx-loom 0.1.0 and
`loom-fun/bartowski-Qwen2.5-0.5B-Instruct-loom`: install, fetch, serve,
`03_measure.sh`, and `/api/probe` at concurrency 1, 4 and 8 with no failures.
Re-run on 2026-11-19 with hrx-loom 0.2.0 (cards at `main`, preset `chat`) and
with 0.1.0 (cards at `v0.1.0`): same steps, no failures. Re-run on 2026-12-03
with hrx-loom 0.3.0 and 0.2.0 (card at `main`, preset `chat`): same steps, no
failures.

### Two traps worth knowing about

**1. The benchmark data hides in `devlab`.** Each upstream model record carries
metrics in two places: `performance.metrics` and `performance.devlab.metrics`.
On the 2026-11-13 snapshot, **all 457 populated metric values come from
`devlab`; zero come from the top level.** Twenty-eight of fifty-one models have
*only* devlab metrics. A reader that uses `performance.metrics` renders an empty
leaderboard while looking perfectly healthy. Where both are populated they agree
exactly (0 differing fields), so `devlab` is a strict superset and the correct
canonical read — and it is the only one carrying provenance (`date` and a
GitHub Actions `source.url`). `scripts/build_catalog.py` reads devlab first and
records which source each number came from.

**2. Missing is not zero, and not parity.** A gap in the data renders as an
em-dash everywhere, never as `0` and never as `1.0`. "We have no evidence" and
"it matched llama.cpp" are different claims, and conflating them manufactures a
result. `test_missing_speedup_is_none_not_parity` and
`test_06_absent_usage_yields_none_not_zero` exist to keep that true — the latter
catches a `loom-serve` that answers without a `usage` block, which would
otherwise show as a confident `0 tok/s`.

### How to read the live numbers

Performance bursts are **end-to-end and non-streamed**: an average output rate
over the whole response. They are *not* time-to-first-token, *not* a
steady-state decode rate, and *not* comparable to the catalog's prefill/decode
split. The interactive screen times first content separately when streaming is available. For a real comparison against llama.cpp ROCm, use the
`loom-benchmark` skill, which takes a proper baseline and runs the gates.

### Framing caveats

- HRX Loom is labelled a **tech preview** by AMD. Nothing here is a product
  commitment.
- Attribution differs slightly between sources: Phoronix credits AMD engineers
  Jeremy Fowers and Ben Vanik with a 50-model, 18-architecture experiment in
  three to four days; the hrx-system docs describe "a community contributor"
  porting fifty models over a weekend with a Claude subscription. Both are
  cited; pick the framing your audience needs and attribute it.
- Comparisons use the llama.cpp **ROCm** backend at the build recorded per
  model, because that is all `loom-data.js` carries. The model cards also
  publish a same-runner llama.cpp **Vulkan** column. Vulkan is not uniformly
  slower: across the cards it is usually the faster llama.cpp backend for
  decode and the slower one for prefill. A ROCm-only decode speedup can
  therefore overstate Loom's lead over the best llama.cpp configuration.
- The catalog's own ranking is a geometric mean across decode, prefill and
  4-stream workloads. This demo reproduces that method over the nine published
  workloads; expect small ordering differences from the loom-dev leaderboard.

### Known gap

There is still no AMD **web** design-system skill (only `amd-pptx-template`,
which is PowerPoint-only), so `frontend/styles.css` is a one-off approximation
of the AMD look, leaning on the loom-dev site's typographic feel. Swap in real
tokens if such a skill lands.

---

## Tests

```bash
python3 tests/test_demo.py
```

Run with the UI dependencies installed. Tests use loopback servers on 5099 and
8099. Override `DEMO_TEST_PORT` and `DEMO_TEST_STUB_PORT` if needed. Stop any
simulation on 8099 before testing. No GPU or external endpoint is needed.

For an optional browser check, with Playwright and Chromium installed, run
`node tests/test_comparison.cjs`. Pass a demo URL as the first argument to test
the hosted page as well as the standalone file. Set `CHROME_BIN` to use an
existing Chrome executable. Run `node tests/test_presenter.cjs` with the same
options for the presenter controls, model selection, idle reset and auto tour.

## Sources

- [loom-dev](https://loom-fun.github.io/loom-dev/) — leaderboard and catalog
- [loom-fun/loom-skills](https://github.com/loom-fun/loom-skills) — the agent skills
- [ROCm/hrx-system](https://github.com/ROCm/hrx-system) — compiler and server
- [HRX Loom docs](https://rocm.github.io/hrx-system/loom/)
- [Phoronix coverage](https://www.phoronix.com/news/AMD-HRX-Loom-Experiment)
