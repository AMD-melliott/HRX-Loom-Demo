/* HRX Loom capability demo - frontend.
   No external libraries and no CDN: this has to render in a meeting room with
   no network. The strip chart is hand-rolled SVG.

   Rendering rule that matters: a missing number renders as an em-dash, never as
   0 and never as 1.0. "No evidence" and "parity with llama.cpp" are different
   claims and the UI must not conflate them. */

const SKILLS = [
  ["loom",           "choose the workflow, apply shared operating rules"],
  ["loom-setup",     "install Loom, fetch catalog models, manage GPU or NPU servers"],
  ["loom-demo-ui",   "browser playground for chat, audio, images and embeddings"],
  ["loom-port-llm",  "turn a GGUF model into a runnable Loom package"],
  ["loom-port-image","port a diffusers text-to-image model, check it against diffusers"],
  ["loom-roofline",  "estimate the limit, choose targets and a budget"],
  ["loom-optimize",  "improve a port's speed while checking correctness"],
  ["loom-benchmark", "validate, measure against llama.cpp, generate reports"],
  ["loom-fleet",     "fixes, campaigns, publishing, evaluating the skills themselves"],
  ["loom-migrate",   "move packages, cards and skills to a new hrx-loom SDK"],
  ["loom-kb",        "find the knowledge for a model, GPU and task"],
];
let CATALOG = null;
let STATUS = null;

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

/* em-dash for anything absent - see rendering rule above. */
const fmt = (v, digits = 2, suffix = "") =>
  (v === null || v === undefined || Number.isNaN(v)) ? "—" : v.toFixed(digits) + suffix;

const gb = (bytes) =>
  (bytes === null || bytes === undefined) ? "—" : (bytes / 1e9).toFixed(1) + " GB";

const num = (v) =>
  (v === null || v === undefined) ? "—" : v.toLocaleString();

/* Workloads with a published speedup. A geomean over fewer than all of them
   is not comparable with a full one, so partial rows are listed but not ranked. */
const coverage = (m) =>
  CATALOG.workloads.filter((w) => m.metrics[w].speedup !== null && m.metrics[w].speedup !== undefined).length;
const isFull = (m) => m.geomean_speedup !== null && coverage(m) === CATALOG.workloads.length;

/* Same rule as Python's statistics.median, so chart and tiles agree. */
function median(sorted) {
  const n = sorted.length, h = Math.floor(n / 2);
  return n % 2 ? sorted[h] : (sorted[h - 1] + sorted[h]) / 2;
}

/* ---------------- tabs ---------------- */
let show;
function navigate(screen) {
  const tab = $$(".tab").find(t => t.dataset.screen === screen);
  if (!tab || tab.hidden) return;
  for (const item of $$(".tab")) {
    item.classList.toggle("is-active", item === tab);
    item.setAttribute("aria-current", item === tab ? "page" : "false");
  }
  for (const el of $$(".screen")) el.classList.toggle("is-active", el.id === "screen-" + screen);
  if (screen !== "compare") comparison?.pause();
  if (screen === "evidence" && $("#bench").open) { drawStrip(); sizeBoard(); }
  show?.pageChanged(screen);
  if (STATUS) renderStatus();
  window.scrollTo(0, 0);
}

/* ---------------- boot ---------------- */
async function boot() {
  try {
    const [cRes, sRes] = await Promise.all([
      fetch("/api/catalog"),
      fetch("/api/status"),
    ]);
    CATALOG = await cRes.json();
    STATUS = await sRes.json();
  } catch (e) {
    $("#provText").textContent = "Could not reach the demo backend: " + e.message;
    return;
  }

  if (CATALOG.error) {
    $("#provText").textContent = CATALOG.error;
    return;
  }

  $("[data-screen=multi]").hidden = standalone;
  resetMulti();
  renderSkills();
  renderDescriptor();
  renderStats();
  renderBoard();
  renderGates();
  comparison = createComparison(CATALOG);
  show = setupShow();
  startConsole();

  $("#footMeta").textContent =
    `catalog published ${CATALOG.generated} · ${CATALOG.model_count} models · ` +
    `llama.cpp ROCm baseline`;
}

/* ---------------- 01 descriptor ---------------- */
function renderDescriptor() {
  const sel = $("#descSelect");
  CATALOG.models.forEach((m, i) => {
    const o = document.createElement("option");
    o.value = i;
    o.textContent = m.name;
    sel.appendChild(o);
  });
  sel.addEventListener("change", () => paintDescriptor(CATALOG.models[sel.value]));
  paintDescriptor(CATALOG.models[0]);
}

function paintDescriptor(m) {
  $("#descModelName").textContent = m.name;
  const s = m.serve, c = m.source_checkpoint;
  const rows = [
    ["device", s.device || "—"],
    ["memory_bytes", s.memory_bytes ? `${num(s.memory_bytes)}  (${gb(s.memory_bytes)})` : "—"],
    ["context_tokens", num(s.context_tokens)],
    ["rows", num(s.rows)],
    ["max_tokens", num(s.max_tokens)],
    ["source GGUF", c.repo ? `${c.repo}` : "—"],
    ["quantization", c.quant || "—"],
    ["weights on disk", gb(c.size)],
    ["speculative drafter", m.has_drafter ? "yes" : "no"],
    ["vision projector", m.has_projector ? "yes" : "no"],
    ["endpoint", m.service.endpoint || "—"],
  ];
  $("#descTable").innerHTML = rows
    .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`)
    .join("");
}

/* ---------------- 02 skills ---------------- */
function renderSkills() {
  $("#skillList").innerHTML = SKILLS
    .map(([n, d]) => `<li><b>${n}</b><span>${d}</span></li>`)
    .join("");
}

/* ---------------- 03 stats ---------------- */
function renderStats() {
  const dec = CATALOG.spread.decode;
  const p32 = CATALOG.spread.prefill_32k;
  const full = CATALOG.models.filter(isFull);
  const partial = CATALOG.models.length - full.length;
  const nW = CATALOG.workloads.length;
  const anySlow = CATALOG.models.filter((m) => m.regressions.length > 0).length;

  $("#speedIntro").textContent = `Published Strix Halo results · ${CATALOG.generated} · Compared with llama.cpp ROCm. Loom trailed on at least one workload for ${anySlow} models.`;
  const stats = [
    [CATALOG.model_count, "Models in the catalog"],
    [fmt(p32?.median, 2, "×"), "Median speedup reading a long prompt"],
    [fmt(dec?.median, 2, "×"), "Median generation speedup"],
    [fmt(dec?.max, 2, "×"), "Best generation speedup"],
  ];
  $("#statRow").innerHTML = stats
    .map(([v, l]) => `<div class="stat"><div class="stat-v">${v}</div><div class="stat-l">${l}</div></div>`)
    .join("");

  $("#evidenceLede").innerHTML =
    `Published results from the loom-fun catalog (${CATALOG.generated}), measured on Strix Halo ` +
    `against llama.cpp ROCm. ${full.length} of ${CATALOG.model_count} ports have results for all ` +
    `${nW} workloads` +
    (partial ? `; the other ${partial} ${partial === 1 ? "is" : "are"} listed unranked with their coverage` : "") +
    `. Speedups above 1.0 favour Loom; below 1.0 llama.cpp is still faster — ` +
    `the chart includes both outcomes. Prefill measures prompt processing. Decode measures text generation.`;
}

/* ---------------- 03 strip chart ---------------- */
function drawStrip() {
  if (!CATALOG) return;
  const host = $("#stripChart");
  // Fit the container (minus its padding) so the whole published range is visible on a phone.
  const cs = getComputedStyle(host);
  const inner = (host.clientWidth || 892) - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const W = Math.max(inner, 300);
  const narrow = W < 560;
  const rows = CATALOG.workloads;
  const rowH = 34, padT = 24, padB = 30, padL = narrow ? 84 : 96, padR = narrow ? 14 : 24;
  const H = padT + rows.length * rowH + padB;
  const plotW = W - padL - padR;

  // Include every published point, even after catalog refreshes.
  const upper = Math.max(4, ...rows.map(w => Math.ceil(CATALOG.spread[w]?.max || 0)));
  const LO = Math.log(0.5), HI = Math.log(upper);
  const x = (v) => {
    const t = (Math.log(v) - LO) / (HI - LO);
    return padL + t * plotW;
  };

  let svg = `<svg class="${narrow ? "narrow" : ""}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Speedup by workload">`;
  // Region where llama.cpp is faster.
  svg += `<rect class="band" x="${padL}" y="${padT - 8}" width="${x(1) - padL}" height="${rows.length * rowH + 8}"/>`;

  (narrow ? [0.5, 1, 2, 4, upper] : [0.5, 0.75, 1, 1.5, 2, 3, 4, upper]).filter((t,i,a) => a.indexOf(t) === i).forEach((t) => {
    const px = x(t);
    svg += `<line class="${t === 1 ? "ax-par" : "ax-line"}" x1="${px}" y1="${padT - 8}" x2="${px}" y2="${padT + rows.length * rowH}"/>`;
    svg += `<text class="ax-txt" x="${px}" y="${H - 12}" text-anchor="middle">${t}×</text>`;
  });

  rows.forEach((w, i) => {
    const y = padT + i * rowH + rowH / 2;
    svg += `<text class="row-lbl" x="${padL - 10}" y="${y + 4}" text-anchor="end">${CATALOG.workload_labels[w]}</text>`;

    const vals = [];
    CATALOG.models.forEach((m) => {
      const sp = m.metrics[w].speedup;
      if (sp === null || sp === undefined) return;   // absent stays absent
      vals.push(sp);
      const slow = sp < 1.0;
      const jitter = ((m.name.length * 7 + i * 13) % 11) - 5;   // deterministic
      svg += `<circle class="dot${slow ? " slow" : ""}" cx="${x(sp).toFixed(1)}" cy="${(y + jitter * 0.9).toFixed(1)}" r="3.4"><title>${m.name} — ${sp}×</title></circle>`;
    });

    if (vals.length) {
      vals.sort((a, b) => a - b);
      const med = median(vals);
      svg += `<line class="med-tick" x1="${x(med).toFixed(1)}" y1="${y - 13}" x2="${x(med).toFixed(1)}" y2="${y + 13}"><title>median ${fmt(med, 2, "×")} (n=${vals.length})</title></line>`;
    }
  });

  svg += `</svg>`;
  host.innerHTML = svg;
}

window.addEventListener("resize", () => {
  if ($("#screen-evidence").classList.contains("is-active")) { drawStrip(); sizeBoard(); }
});

/* ---------------- 03 leaderboard ---------------- */
function renderBoard() {
  const head = `<tr><th class="rk">#</th><th>model</th><th style="text-align:right">geomean</th>` +
               `<th style="text-align:right">p32k</th><th style="text-align:right">decode</th>` +
               `<th style="text-align:right" title="workloads where llama.cpp ROCm is still faster">slower</th>` +
               `<th>evidence</th></tr>`;

  // Full-coverage rows keep the catalog's order and get a rank; partial rows follow, unranked.
  const ordered = CATALOG.models.filter(isFull).concat(CATALOG.models.filter((m) => !isFull(m)));
  let rank = 0;
  const nW = CATALOG.workloads.length;
  const rows = ordered.map((m) => {
    const full = isFull(m);
    const cov = coverage(m);
    const geo = full ? m.geomean_speedup : null;
    const p32 = m.metrics.prefill_32k.speedup;
    const dec = m.metrics.decode.speedup;
    const ev = m.evidence.url
      ? `<a href="${m.evidence.url}" target="_blank" rel="noopener">run ↗</a>`
      : "—";
    return `<tr>
      <td class="rk">${full ? ++rank : "—"}</td>
      <td class="nm">${m.name}${full ? "" : ` <span class="cov" title="results for ${cov} of ${nW} workloads; not ranked">${cov}/${nW}</span>`}</td>
      <td class="sp${geo !== null && geo < 1 ? " slow" : ""}">${fmt(geo, 2, "×")}</td>
      <td class="sp${p32 !== null && p32 < 1 ? " slow" : ""}">${fmt(p32, 2, "×")}</td>
      <td class="sp${dec !== null && dec < 1 ? " slow" : ""}">${fmt(dec, 2, "×")}</td>
      <td class="rg" title="${m.regressions.join(", ")}">${m.regressions.length || ""}</td>
      <td class="ev">${ev}</td>
    </tr>`;
  }).join("");

  $("#board").innerHTML = head + rows;
  sizeBoard();
}

/* Show whole rows only, and say that the table scrolls. Runs when the
   Evidence screen is visible, because hidden rows measure as zero height. */
function sizeBoard() {
  const wrap = $("#boardWrap");
  const trs = $$("#board tr");
  if (!wrap || trs.length < 2 || !trs[1].offsetHeight) return;
  const VISIBLE = 11;
  const headH = trs[0].offsetHeight, rowH = trs[1].offsetHeight;
  const body = trs.length - 1;
  wrap.style.maxHeight = body > VISIBLE ? `${headH + rowH * VISIBLE}px` : "";
  const update = () => {
    const atEnd = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 2;
    wrap.classList.toggle("has-more", body > VISIBLE && !atEnd);
  };
  wrap.onscroll = update;
  update();
  $("#boardHint").textContent = body > VISIBLE ? `${body} rows · scroll for more` : "";
}

/* ---------------- 04 gates ---------------- */
function renderGates() {
  const names = Object.keys(CATALOG.gate_labels);
  const counts = {};
  names.forEach((g) => (counts[g] = { pass: 0, "n/a": 0, unknown: 0, fail: 0, total: 0 }));

  CATALOG.models.forEach((m) => {
    Object.entries(m.gates.status || {}).forEach(([g, s]) => {
      if (!counts[g]) counts[g] = { pass: 0, "n/a": 0, unknown: 0, fail: 0, total: 0 };
      counts[g][s] = (counts[g][s] || 0) + 1;
      counts[g].total += 1;
    });
  });

  // Bars are scaled to the whole catalog: a gate recorded for 2 models must not
  // look like a full pass. Gates with no pass/fail/unknown anywhere are omitted.
  const N = CATALOG.model_count;
  const ran = (c) => c.pass + c.unknown + (c.fail || 0);
  const omitted = names.filter((g) => ran(counts[g]) === 0).map((g) => CATALOG.gate_labels[g]);
  $("#gateGrid").innerHTML = names
    .filter((g) => ran(counts[g]) > 0)
    .map((g) => {
      const c = counts[g], t = N;
      const notRun = Math.max(0, N - c.total);
      const pc = (n) => ((n / t) * 100).toFixed(1) + "%";
      return `<div class="gate">
        <div class="gate-nm">${CATALOG.gate_labels[g]}</div>
        <div class="gate-bar">
          <i class="g-pass" style="width:${pc(c.pass)}"></i>
          <i class="g-unk"  style="width:${pc(c.unknown + (c.fail || 0))}"></i>
          <i class="g-na"   style="width:${pc(c["n/a"])}"></i>
        </div>
        <div class="gate-ct">${c.pass} pass${c["n/a"] ? ` · ${c["n/a"]} n/a` : ""}${c.unknown ? ` · ${c.unknown} unknown` : ""}${c.fail ? ` · ${c.fail} fail` : ""}${notRun ? ` · ${notRun} not run` : ""}</div>
      </div>`;
    }).join("");

  $("#gateFailures").textContent = (CATALOG.gate_failures || []).map(f =>
    f.model + " · " + (CATALOG.gate_labels[f.gate] || f.gate)).join("\n");
  const t = CATALOG.gate_tally;
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  $("#gateMeta").textContent = `${CATALOG.model_count} models · ${total} gate results`;
  $("#gateTally").innerHTML =
    `Across the catalog: <b>${t.pass || 0} pass</b>, ${t["n/a"] || 0} not applicable, ` +
    `${t.unknown || 0} unknown, <b>${t.fail || 0} fail</b>. ` +
    `"Not applicable" dominates where a model has no vision, no drafter or no thinking mode — ` +
    `it is not a silent failure, but it is also not evidence of correctness for a feature the ` +
    `model does not have. Bars are out of all ${N} models; "not run" means no result was published.` +
    (omitted.length ? ` Omitted (no model has a pass, fail or unknown result): ${omitted.join(", ")}.` : "");
}

/* Interactive console. Dynamic server data always goes through textContent. */
const standalone = typeof __STATUS__ !== "undefined";
let running = false, cancelScale = false, controller, historyRows = [];
const levels = () => [1, 2, 4, 8].filter(n => n <= STATUS.max_workers);
const target = () => [STATUS.model, STATUS.backend];
const source = d => [d.backend, d.model].filter(Boolean).join(" · ");
function node(tag, value, cls) {
  const el = document.createElement(tag);
  if (value != null) el.textContent = value;
  if (cls) el.className = cls;
  return el;
}
function fact(name, value) {
  const row = node("div", null, "fact");
  row.append(node("span", name), node("strong", value ?? "—"));
  return row;
}
function meter(name, value, ratio, alt = false) {
  const box = node("div"), label = node("div", null, "track-label");
  label.append(node("span", name), node("strong", value));
  const track = node("div", null, alt ? "track alt" : "track");
  const fill = node("div");
  fill.style.width = Math.min(100, Math.max(0, ratio || 0) * 100) + "%";
  track.append(fill);
  box.append(label, track);
  return box;
}
function controls() {
  $("#visitorReset").disabled = $("#tour").disabled = running || !!comparison?.busy();
  const disabled = running || comparison?.busy() || show?.touring() || STATUS.mode !== "live" || STATUS.probe_running;
  for (const id of ["generate", "probeBtn", "scale"]) $("#" + id).disabled = disabled;
  for (const id of ["json", "csv", "clear"]) $("#" + id).disabled = running || !historyRows.length;
  $("#scale").disabled ||= levels().length < 2;
  $("#multiStart").disabled = disabled || STATUS.max_workers < 4;
  if (comparison?.live() && !comparison.fresh() && !comparison.busy())
    $("#playComparison").disabled = running || show?.touring() ||
      (!$("#customPrompt").hidden && !$("#customPrompt").value.trim());
  $("#multiIntro").textContent = STATUS.mode !== "live" ? "Connect a backend to try four tasks." :
    STATUS.max_workers < 4 ? "This demo requires at least four workers." :
    (STATUS.backend === "simulation" ? "Simulated streams" : STATUS.model) + " · Email, code, summarization and travel planning in parallel.";
}
let comparison;
function renderStatus() {
  const ready = STATUS.mode === "live", local = STATUS.backend === "local Loom";
  const label = STATUS.backend || "replay";
  const reason = standalone ? "Standalone replay · Open Performance for published results." :
    "Inference unavailable · " + STATUS.reason + ".";
  const page = $(".tab.is-active").dataset.screen;
  const comparing = page === "compare";
  const teaching = page === "stack" || page === "loop" || (page === "evidence" && !$("#bursts").open);
  const touring = show?.touring();
  const replaying = comparing && comparison?.fresh();
  const racing = comparing && comparison?.live() && !replaying;
  $("#provMode").textContent = racing ? "live" : replaying ? "replay" : comparing && comparison?.recorded() ? "recorded" : touring || comparing ? "simulation" : teaching ? "published" : label;
  $("#provenanceBar").classList.toggle("is-live", racing || local && !teaching && !comparing && !touring);
  $("#provText").textContent = replaying ? "Just measured · Synchronized replay of separate runs" : racing ? (comparison.isolated() ? "Sequential inference · " : "Concurrent inference · ") +
    (CATALOG.live_pair.separate ? "Separate GPUs" : "One shared GPU") + " · End-to-end timings" :
    comparing && comparison?.recorded() ? "Recorded requests · End-to-end timings · No inference during playback" :
    touring ? "Automatic tour · Scripted examples and published data · No inference" :
    comparing ? "Scripted answer at published speeds · No local measurements" :
    teaching ? "Strix Halo · Loom catalog " + CATALOG.generated + " · Technology overview" :
    !ready ? reason : (label === "simulation" ? "Synthetic responses and timings · No inference" :
    local ? "Local loom-serve" : "Server identity and hardware unverified") + " · " + STATUS.model;
  $("#liveIntro").textContent = touring ? "A scripted example of a local AI task. Stop the tour to try your own prompt." :
    !ready ? "Explore a simulated comparison or browse the published results." :
    label === "simulation" ? "Try the controls with a simulated answer. The system readings come from the demo PC." :
    local ? "Ask the local model a question and watch the PC work." : "Prompts go to the configured server. Check the endpoint before sending.";
  $("#model").textContent = STATUS.model || "No model connected";
  $("#kind").textContent = touring ? "idle" : label;
  $("#kind").classList.toggle("live", local && !touring);
  $("#modelInfo").replaceChildren(
    fact("Endpoint", standalone ? "Offline" : STATUS.loom_serve_url),
    fact("Loom version", STATUS.version), fact("Device", STATUS.device),
    fact("GGUF quant", STATUS.quant), fact("Weights", gb(STATUS.weight_bytes)));
  $("#bursts").hidden = standalone;
  $("#runSource").textContent = ready ? source(STATUS) : reason;
  $("#plan").textContent = ready ?
    "Run once at your chosen concurrency, or warm up once and test " + levels().join(" → ") +
    " concurrent requests. Warmup is excluded. " + (label === "simulation" ? "All results are simulated." : "This sends real requests.") :
    "Connect a backend to measure scaling. Published results are available below.";
  if (ready) {
    $("#pConc").max = STATUS.max_workers;
    if (+$("#pConc").value > STATUS.max_workers) $("#pConc").value = STATUS.max_workers;
  }
  if (!running && !$("#answerSource").textContent)
    $("#chatState").textContent = ready ? (STATUS.probe_running ? "Another run is in progress." : "Choose a prompt or write your own.") : reason;
  if (!running && JSON.stringify(historyRows) !== JSON.stringify(STATUS.history || []))
    renderHistory(STATUS.history || []);
  controls();
}
async function refresh() {
  try {
    const r = await fetch("/api/status", {cache:"no-store"});
    if (!r.ok) throw Error();
    STATUS = await r.json();
  } catch {
    STATUS = {mode:"replay", reason:"demo backend disconnected", history:historyRows};
  }
  renderStatus();
}
function telemetry(h, title) {
  const row = node("div", null, "sensor-row");
  if (!h) {
    row.append(node("span", title + " · Readings unavailable"));
    return row;
  }
  const identity = node("div");
  identity.append(node("strong", h.host || title), node("small", [title,h.gpu].filter(Boolean).join(" · ")));
  const metric = (name, value) => {
    const item = node("div");
    item.append(node("small", name), node("strong", value));
    return item;
  };
  const f = (value, digits, unit) => Number.isFinite(value) ? fmt(value,digits,unit) : "—";
  row.append(identity, meter("Host GPU busy", f(h.busy,0,"%"), h.busy / 100),
    meter("System memory", h.total_gib && Number.isFinite(h.used_gib) ?
      h.used_gib + " / " + h.total_gib + " GiB" : "—", h.used_gib / h.total_gib, true),
    metric("GPU clock", f(h.mhz,0," MHz")), metric(h.power_label || "Power", f(h.watts,1," W")),
    metric("GPU temp", f(h.temp,1," °C")));
  return row;
}
function displaySensors(h) {
  const separate = CATALOG.live_pair?.separate;
  const rows = [telemetry(h, separate ? "Loom" : "Demo host")];
  if (separate || h && "remote" in h) rows.push(telemetry(h?.remote, separate ? "llama.cpp" : "Second host"));
  $("#raceSensors").replaceChildren(...rows);
  $("#multiSensors").replaceChildren(telemetry(h, "Demo host"));
}

const multiTasks = {email:"Draft a pickup email", code:"Write a Python function",
  summary:"Summarize a project report", travel:"Plan an afternoon trip"};
let multiController;
function resetMulti() {
  $("#multiCards").replaceChildren(...Object.entries(multiTasks).map(([key,title]) => {
    const card = node("article", null, "panel");
    card.id = "multi-" + key;
    const head = node("div", null, "panel-head");
    head.append(node("span", title), node("span","Ready","multi-status"));
    const output = node("pre","","sample-output");
    output.tabIndex = 0;
    card.append(head, output);
    return card;
  }));
  $("#multiRate").textContent = "—";
  $("#multiState").textContent = "Ready to send four requests together.";
}
async function* readEvents(response) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      const lines = (buffer + value).split("\n");
      buffer = lines.pop();
      for (const line of lines) yield JSON.parse(line);
    }
    if (buffer.trim()) throw Error("Incomplete stream");
  } finally { await reader.cancel().catch(() => {}); }
}
$("#multiStop").onclick = () => multiController?.abort();
$("#multiStart").onclick = async () => {
  if (running || comparison?.busy() || show.touring()) return;
  resetMulti();
  running = true;
  controls();
  multiController = new AbortController();
  $("#multiStop").hidden = false;
  $("#multiStart").hidden = true;
  const state = $("#multiState");
  state.textContent = "Sending four requests…";
  let count = 0;
  try {
    const response = await post("multitask", {target:target()}, multiController.signal);
    for await (const d of readEvents(response)) {
      if (d.error) throw Error(d.error);
      if (d.aggregate) {
        if (count !== 4) throw Error("Incomplete results");
        $("#multiRate").textContent = d.aggregate.toFixed(1);
        state.textContent = "4 of 4 finished in " + d.elapsed.toFixed(2) + " s · " + d.tokens + " output tokens";
        continue;
      }
      const card = $("#multi-" + d.lane);
      const status = card.querySelector(".multi-status");
      if (d.started) status.textContent = "Waiting";
      if (d.text) {
        status.textContent = "Generating";
        const output = card.querySelector("pre");
        const follow = output.scrollHeight - output.clientHeight - output.scrollTop < 30;
        output.append(document.createTextNode(d.text));
        if (follow) output.scrollTop = output.scrollHeight;
      }
      if (d.done) {
        status.textContent = d.rate.toFixed(1) + " tok/s · " + d.seconds.toFixed(2) + " s";
        card.classList.add("finished");
        state.textContent = ++count + " of 4 finished";
      }
    }
    if ($("#multiRate").textContent === "—") throw Error("Incomplete results");
  } catch (error) {
    state.textContent = multiController.signal.aborted ? "Stopped" : error.message;
    $$("#multiCards article:not(.finished) .multi-status").forEach(el => el.textContent = "Incomplete");
  } finally {
    running = false;
    multiController = null;
    $("#multiStop").hidden = true;
    $("#multiStart").hidden = false;
    await refresh();
  }
};

async function sensors() {
  if (!document.hidden) {
    try {
      const h = await (await fetch("/api/hardware", {cache:"no-store", signal:AbortSignal.timeout(3000)})).json();
      displaySensors(h);
      $("#hostname").textContent = h.host;
      $("#hardware").replaceChildren(fact("CPU", h.cpu), fact("GPU", h.gpu),
        meter("GPU busy", fmt(h.busy, 0, "%"), h.busy / 100),
        meter("System memory", h.total_gib ? h.used_gib + " / " + h.total_gib + " GiB" : "—", h.used_gib / h.total_gib, true),
        fact("GPU clock", fmt(h.mhz, 0, " MHz")), fact(h.power_label || "Power", fmt(h.watts, 1, " W")),
        fact("GPU temperature", fmt(h.temp, 1, " °C")));
    } catch { displaySensors(null); $("#hardware").textContent = "Host readings unavailable."; }
  }
  setTimeout(sensors, $(".screen.is-active .telemetry:not([hidden])") ? 750 : 1500);
}
function metrics(d = {}) {
  $("#chatMetrics").replaceChildren(...[
    ["First text", fmt(d.first, 2, " s")], ["Elapsed", fmt(d.seconds, 2, " s")],
    ["Input / output", num(d.prompt_tokens) + " / " + num(d.completion_tokens)],
    ["End-to-end", fmt(d.rate, 1, " tok/s")]
  ].map(([name, value]) => {
    const item = node("div");
    item.append(node("span", name), node("strong", value));
    return item;
  }));
}
function startConsole() {
  metrics();
  renderHistory(STATUS.history || []);
  renderStatus();
  if (standalone) {
    $("#hardware").textContent = "Standalone replay has no host connection.";
    $("#hardwareNote").hidden = true;
  } else {
    sensors();
    setTimeout(async function poll() {
      if (!document.hidden && !running) await refresh();
      setTimeout(poll, 3000);
    }, 3000);
  }
  const initial = location.hash.slice(1);
  navigate($$(".tab").some(t => !t.hidden && t.dataset.screen === initial) ? initial :
    STATUS.mode === "live" ? "inference" : "evidence");
  window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
}
const presets = [$("#prompt").value,
  "Write a Python function to merge overlapping time intervals. Include two small tests.",
  "Write a 120-word story about a robot that discovers a garden on Mars. End with a surprise."];
$$(".presets button").forEach((b, i) => b.onclick = () => {
  $("#prompt").value = presets[i];
  $("#prompt").focus();
});
async function post(path, body, signal) {
  const r = await fetch("/api/" + path, {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify(body), signal});
  if (!r.ok) throw Error((await r.json()).error || "Request failed");
  return r;
}
$("#stop").onclick = () => controller?.abort();
$("#ask").onsubmit = async e => {
  e.preventDefault();
  if (running || $("#generate").disabled) return;
  running = true;
  controls();
  controller = new AbortController();
  $("#stop").hidden = false;
  const answer = $("#answer"), state = $("#chatState");
  answer.textContent = "";
  $("#answerSource").textContent = source(STATUS);
  state.className = "";
  state.textContent = "Waiting for response…";
  metrics();
  try {
    const r = await post("chat", {prompt:$("#prompt").value, max_tokens:+$("#limit").value, target:target()}, controller.signal);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", complete = false;
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const d = JSON.parse(line);
        if (d.error) throw Error(d.error);
        if (d.text) {
          const bottom = answer.scrollHeight - answer.scrollTop - answer.clientHeight < 50;
          answer.append(document.createTextNode(d.text));
          if (bottom) answer.scrollTop = answer.scrollHeight;
          state.textContent = "Receiving response…";
          metrics(d);
        }
        if (d.done) {
          complete = true;
          metrics(d);
          state.textContent = (d.first == null ? "Complete · Non-streamed" : "Complete · Streamed") +
            (d.rate == null ? " · Token usage unavailable" : "");
        }
      }
    }
    if (!complete) throw Error("Response interrupted");
  } catch (err) {
    state.className = "error";
    state.textContent = controller.signal.aborted ? "Stream closed. The server may still be generating." : err.message;
  } finally {
    $("#stop").hidden = true;
    running = false;
    await refresh();
  }
};
function plot(rows) {
  const rate = Math.max(...rows.map(r => r.aggregate_output_tok_s || 0));
  const latency = Math.max(...rows.map(r => r.latency_p50 || 0));
  const chart = $("#chart");
  chart.replaceChildren();
  for (const r of rows) {
    chart.append(node("h3", r.concurrency + " concurrent · " + r.failed + "/" + r.requests + " failed · " +
      num(r.prompt_tokens) + " in / " + num(r.completion_tokens) + " out · " + fmt(r.wall_seconds, 3, " s wall")),
      meter("Aggregate", fmt(r.aggregate_output_tok_s, 1, " tok/s"), r.aggregate_output_tok_s / rate),
      meter("Median", fmt(r.latency_p50, 3, " s"), r.latency_p50 / latency, true));
  }
}
function renderHistory(rows) {
  historyRows = rows;
  const table = node("table");
  const head = table.insertRow();
  for (const h of ["Time","Source","N","Failed","In","Out","Median s","Max s","Mean tok/s","Total tok/s"])
    head.append(node("th", h));
  for (const r of [...rows].reverse()) {
    const tr = table.insertRow();
    for (const v of [new Date(r.timestamp*1000).toLocaleTimeString(), source(r), r.requests, r.failed,
      r.prompt_tokens, r.completion_tokens, r.latency_p50, r.latency_max, r.mean_output_tok_s, r.aggregate_output_tok_s])
      tr.insertCell().textContent = v ?? "—";
  }
  $("#runs").replaceChildren(rows.length ? table : node("p","No runs yet."));
}
$("#cancelScale").onclick = () => { cancelScale = true; $("#cancelScale").disabled = true; };
$("#experiment").onsubmit = async e => {
  e.preventDefault();
  if (running || $("#probeBtn").disabled) return;
  const scaling = e.submitter === $("#scale");
  const steps = scaling ? [0, ...levels()] : [+$("#pConc").value];
  const params = {prompt_tokens:+$("#pPrompt").value, max_tokens:+$("#pMax").value, target:target()};
  const rows = [], progress = $("#progress"), label = source(STATUS);
  running = true;
  cancelScale = false;
  $("#cancelScale").hidden = !scaling;
  $("#cancelScale").disabled = false;
  controls();
  plot(rows);
  progress.className = "panel-lede";
  try {
    for (const n of steps) {
      progress.textContent = label + (n ? " · Running " + n + " concurrent…" : " · Warming up…");
      const d = await (await post("probe", {...params, concurrency:n || 1, warmup:!n})).json();
      if (d.mode !== "live") throw Error(d.reason);
      if (n) { rows.push(d); plot(rows); }
      if (d.failed === d.requests) throw Error(n ? "All requests failed" : "Warmup failed");
      if (cancelScale) break;
    }
    progress.textContent = label + (cancelScale ? " · Stopped" : " · Complete") +
      " · ≈" + params.prompt_tokens + " prompt tokens · max " + params.max_tokens + " output";
  } catch (err) {
    progress.classList.add("error");
    progress.textContent = label + " · " + err.message;
  } finally {
    $("#cancelScale").hidden = true;
    running = false;
    await refresh();
  }
};
$("#clear").onclick = async () => {
  if (!confirm("Clear measurement history for every viewer?")) return;
  try {
    await post("reset", {});
    plot([]);
    $("#progress").textContent = "";
    await refresh();
  } catch (err) { $("#progress").textContent = err.message; }
};
function download(format) {
  const keys = Object.keys(historyRows[0]);
  const quote = v => {
    const text = String(v ?? "");
    return '"' + (/^[=+@\-\t\r]/.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
  };
  const csv = format === "csv";
  const data = csv ? [keys.join(","), ...historyRows.map(r => keys.map(k => quote(r[k])).join(","))].join("\r\n")
                   : JSON.stringify(historyRows, null, 2);
  const a = node("a");
  a.href = URL.createObjectURL(new Blob([data], {type:csv ? "text/csv" : "application/json"}));
  a.download = "inference-runs." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("#json").onclick = () => download("json");
$("#csv").onclick = () => download("csv");
boot();
