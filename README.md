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

### Live side by side

Start the concurrent demo from the repository root with Python 3.11+
and the installed GPU binaries. For laptop access, set DEMO_HOST to the demo machine’s LAN address.
Only expose this unauthenticated demo to a trusted network. Anyone with access
can submit inference work.

```bash
DEMO_HOST=127.0.0.1 DEMO_PORT=5001 .venv/bin/python scripts/live_pair.py \
  /path/to/qwen35-9b/model.json \
  --loom /path/to/loom-serve \
  --cpp /path/to/llama-server
```

Open [the check-in report](http://127.0.0.1:5001/?task=code#compare)
and press **Start live race**. The launcher verifies the local GGUF files
against the package lock, warms both servers on private ports and keeps them
resident. Ctrl+C closes the foreground launcher and both local engines.
The **Live AI** tab also uses this Loom instance. The automatic tour uses playback.

Select a task or **Write your own prompt** (up to 8192 characters, 512 output
tokens). Use public examples only. The app sends prompts to both inference
endpoints. Visitor reset clears the custom input and answers. Live results
stay in this browser tab and are excluded from burst history.

- **Live race** starts both requests at a barrier. The first finisher is
  highlighted while the other engine is working.
- **Live benchmark** measures Loom, then llama.cpp, then automatically replays
  the two fresh streams together using server-side arrival times. Replay,
  pause and resume use these measurements. **Measure again** runs both engines
  again. Other GPU users and warm prompt caches can affect either mode.
- **Recorded** uses the bundled examples. Published simulations are available
  under **Measurement details and recording import**.

Both live modes use the selected task's exact prompt
and token cap, temperature zero and thinking disabled. The servers can apply
different chat templates and cache policies. The app divides reported completion
tokens by request duration at the demo host. Each clock stops when its stream
finishes. The headline compares those rates only after both streams succeed.
In a race the first finisher frees GPU resources for the other engine. Shared-GPU rates
describe this concurrent workload and can differ substantially from isolated
rates. The page retains separate replay and simulation choices.

For **two GPUs**, start llama-server on the second machine with the identical
base GGUF. For this Qwen package the context capacity is 262144. On that host run

```bash
sha256sum /path/to/Qwen3.5-9B-Q4_K_M.gguf
llama-server -m /path/to/Qwen3.5-9B-Q4_K_M.gguf --host 127.0.0.1 --port 8181 -ngl 999 -np 1 -c 262144
```

From the demo host, forward the private port using
`ssh -N -L 127.0.0.1:8181:127.0.0.1:8181 second-host`. Replace the
`--cpp` argument in the launcher command with
`--remote-cpp http://127.0.0.1:8181 --remote-sha256 DIGEST`, using the
digest from the second system. The operator is responsible for checking
the remote process, file and GPU. The launcher checks the supplied digest
against the local file and warms the remote endpoint. It leaves that server
running on exit. Verify both hardware configurations and record builds and
power settings before presenting. The remote timing includes network overhead.

With Playwright installed, `node tests/test_live_pair.cjs http://127.0.0.1:5001/`
runs a real Python race, custom sequential benchmark and four concurrent tasks.
It also checks reset, replay and a second sensor row using a browser fixture.

#### Second system telemetry

By default the comparison displays only the demo host. To add a second
Linux system, run `.venv/bin/python scripts/telemetry.py` on it. This read-only
Flask app binds to 127.0.0.1 port 8192. Forward the port to the demo host
with `ssh -N -L 127.0.0.1:8192:127.0.0.1:8192 second-host` or add the forwarding
option to the existing SSH tunnel. Set
`DEMO_REMOTE_HARDWARE=http://127.0.0.1:8192/api/hardware` in the environment
of the live launcher. If using a remote llama.cpp engine, point both forwards
at that same machine. The second row shows unavailable readings when the
remote feed drops. The browser never sets the sensor URL. The multi-task
view displays the local host only.

### Presenting the demo

Select **Presenter mode** for larger type, fullscreen controls and left/right
arrow navigation. **Technical detail** opens the current page’s engineering
material. **Reset** clears the visitor’s prompt, answer, chart and selections
and returns to Live AI. It preserves the shared run history. In presenter mode
this happens after two minutes without interaction, once the app is idle.

**Auto tour** repeats a 56-second sequence. It uses scripted text, recorded requests and catalog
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
2. **[Side by side](http://127.0.0.1:5000/#compare)** opens on a recorded
   team email by default. The live pair launcher opens on the live task instead. The **Task** menu groups recordings by writing and summarization,
   code generation, and planning. Each option shows the longest trial rounded
   up to a whole second. Open **Full prompt** to see the original input.
   Choose a task or a published simulation and press
   **Start comparison**. Pause, resume, reset or replay the same comparison.
   After a recording finishes, **Read full answers** expands both columns.
   In simulation, sample text is revealed proportionally to a fixed simulated token budget.
   Each projected duration is that budget divided by the published decode rate.
   Prompt processing and first-token latency are excluded. Select ROCm or Vulkan where available.
   **Recorded** playback uses real text chunks and arrival times, including
   prompt processing. Neither playback mode makes an inference request.
3. **Multitasking** sends four independent streaming requests to the selected
   Loom backend. **Start all four** runs email, coding, summary and travel
   planning prompts. The final combined rate divides all reported output
   tokens by wall time across the group. Missing usage or interrupted streams
   suppress the aggregate. Requires at least four workers. The rehearsal
   server supplies simulated answers. The offline build omits this page.
4. **Performance** compares published generation, long-prompt and four-request
   workloads. Select a bar to follow a model through the other pages. This
   choice never changes the model running on the server. Expand **Try it**
   for one non-streamed burst or one excluded warmup followed
   by 1, 2, 4 and 8 simultaneous requests up to the worker cap. The input and
   output counts are totals over successful requests. Missing output counts
   suppress both rates. Export the last 20 bursts as JSON or CSV before exiting.
   History is shared across tabs and resets when the app stops. The separate
   catalog covers 62 packages and nine workloads, with links to CI runs.
5. **Why AMD + Loom** illustrates the demo PC’s 128 GB shared memory and
   compares weight file sizes with installed capacity. Select the CPU, GPU
   or memory pool to show its role. Expand the technical section for the
   compiler diagram, published settings and commands.
6. **Build with Loom** links to the public model catalog, documentation and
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
1.5 seconds while visible, or about every 750 ms on live comparison and multitasking screens. System memory is OS-visible total
minus available memory. On Barlow the CPU and GPU share that memory.
PPT and GPU busy are host-wide readings. They can remain elevated between requests.
GPU device flags, venv version, mapped GGUF file sizes and filename-derived
quantization are best effort. Ambiguous or unavailable readings show —.

### Choosing a matched llama.cpp comparison

The following are **published candidates** from the bundled 2026-12-27
catalog. All three packages include a drafter. The baseline is llama.cpp
ROCm build b1374. Validate the result on Barlow before presenting a speedup.

| Model · Q4_K_M | Weights | Loom decode tok/s | llama.cpp decode tok/s | Ratio |
|---|---:|---:|---:|---:|
| [gemma-4-12B-it](https://github.com/loom-fun/loom-skills/actions/runs/46554609262) | 7.1 GB | 52.4 | 29.7 | 1.76× |
| [Qwen3-Coder-30B-A3B-Instruct](https://github.com/loom-fun/loom-skills/actions/runs/46586054050) | 18.0 GB | 67.12 | 28.9 | 2.32× |
| [Qwen3.5-9B](https://github.com/loom-fun/loom-skills/actions/runs/46508704887) | 5.7 GB | 62.0 | 36.5 | 1.7× |

### Measured on Barlow

The comparison includes [15 pairs of requests](data/recordings.json)
captured on December 29, 2026. Both engines used the same Qwen3.5-9B Q4_K_M
GGUF on the Radeon 8060S. Loom 0.3.0 used the package's DFlash Q8_0 drafter
(depth 3). Stock llama.cpp ROCm build 12900 (441d04598) ran without a drafter.
In rehearsal mode, use the URL suffixes below to open a specific recording, for example
`http://127.0.0.1:5000/?task=brief#compare`. The tour keeps the short email
example so playback finishes before the page changes.

| Task | Loom median | llama.cpp median | Time ratio | URL suffix |
|---|---:|---:|---:|---|
| Draft a team email | 1.66 s | 3.37 s | 2.03× | `?task=email#compare` |
| Merge time intervals | 1.71 s | 4.50 s | 2.63× | `?task=python#compare` |
| Summarize an email thread | 5.70 s | 11.32 s | 1.99× | `?task=brief#compare` |
| Build a check-in report | 5.96 s | 14.34 s | 2.40× | `?task=code#compare` |
| Plan a photo workshop | 10.64 s | 18.57 s | 1.75× | `?task=plan#compare` |

Both engines received the same input for each task. They can produce different
wording and output lengths. The table compares time to finish. The on-screen
rate compares tokens per second. The check-in programs differed in a docstring
and both passed their four generated unit tests. An earlier email summary
confused closing and cleanup times, so the final prompt explicitly separates
those deadlines for both engines.

Each row uses three warmed requests per engine. These end-to-end results
describe five prompts with repeated inputs and engine-specific caching.
Playback ranks paired trials by Loom / llama.cpp output rate and shows
the middle pair (lower middle for even counts). The headline and both lanes
use that same pair. All trials remain in the recording. The published catalog
measures decode separately. Results do not isolate the compiler's
contribution or establish a general advantage over other llama.cpp setups.

### Record on one GPU

Run from the repository root using Python 3.11+ with requests installed.
Use a trusted chat package with a single base GGUF. Keep other GPU work idle.

```bash
.venv/bin/python scripts/capture_pair.py /path/to/model.json \
  --loom /path/to/loom-serve --loom-build 0.3.0 \
  --cpp /path/to/llama-server --cpp-build "ROCm build 12900" \
  --trials 3 --tokens 256 --output comparison.json
DEMO_RECORDING="$PWD/comparison.json" ./demo.sh simulate
```

The script verifies the GGUF files against model.json.lock and passes the
same base GGUF to llama.cpp. It starts each server separately on loopback, excludes one warmup
per engine, records all Loom trials then all llama.cpp trials and stops its own
servers. Both get the same user message, context capacity, output limit,
temperature zero and thinking disabled. Engine chat templates and prompt caches
can differ. Verify the build labels, accelerator, draft settings, prompt counts
and answer quality before presenting. Rates are reported completion tokens
divided by wall time through the end of the stream. No token counts are inferred.
Startup, compilation during warmup and model loading are excluded.

Open **Side by side** and select **Demo host**. The configured
file is served to everyone with LAN access, including prompts and outputs.
For private review use **Measurement details and recording import** to open a file in
the browser without uploading it. Visitor reset clears browser imports.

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
curl -fsSL -o /tmp/loom-data.js https://loom-fun.dev/assets/loom-data.js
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
- Stage scripts `loom-port-llm/port.sh`, `qualify.sh`, `finalize.sh`; eleven
  skills and package-specific validation checks.
- The benchmark catalog in `data/catalog.json` is a mechanical extraction of
  the published `loom-data.js` (generated 2026-12-27). Nothing in it was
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
split. The interactive screen times first content separately when streaming is available. For broader workload coverage and validation gates, use the
`loom-benchmark` skill, which takes a proper baseline and runs the gates.

### Framing caveats

- HRX Loom is labelled a **tech preview** by AMD. Nothing here is a product
  commitment.
- Attribution differs slightly between sources: Phoronix credits AMD engineers
  Jeremy Fowers and Ben Vanik with a 50-model, 18-architecture experiment in
  three to four days; the hrx-system docs describe "a community contributor"
  porting fifty models over a weekend with a Claude subscription. Both are
  cited; pick the framing your audience needs and attribute it.
- Performance uses the published llama.cpp ROCm baseline. Side by side
  also offers published Vulkan rates when available. Baselines can come
  from different builds and dates.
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
