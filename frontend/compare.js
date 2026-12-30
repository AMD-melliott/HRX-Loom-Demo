/* Live races, local recording playback and published decode simulations. */
function createComparison(catalog) {
  const samples = [
    {
      name: "Python · 256 tokens", budget: 256,
      prompt: "Write a Python function that merges overlapping intervals. Explain the algorithm and include a test.",
      answer: `def merge_intervals(intervals):
    merged = []
    for start, end in sorted(intervals):
        if merged and start <= merged[-1][1]:
            left, right = merged[-1]
            merged[-1] = (left, max(right, end))
        else:
            merged.append((start, end))
    return merged


assert merge_intervals([(8, 10), (1, 4), (3, 6)]) == [(1, 6), (8, 10)]

Sorting puts the intervals in order by start time. Each interval can overlap only the last merged interval. Extend that interval when the ranges touch or overlap. Otherwise, start a new one.

Sorting takes O(n log n) time. The scan takes O(n) time.`
    },
    {
      name: "Unified memory · 128 tokens", budget: 128,
      prompt: "Explain why unified memory is useful for running large models on a laptop.",
      answer: `The CPU and GPU share one pool of memory. That lets the GPU work with model weights that might exceed the capacity of a separate graphics card.

For example, a model with 18 GB of weights can fit comfortably in a 128 GB shared pool alongside its working memory. You still need room for the operating system, the conversation history and other applications.`
    },
    {
      name: "Short story · 192 tokens", budget: 192,
      prompt: "Write a short story about a robot that discovers a garden on Mars. End with a surprise.",
      answer: `On the hundredth morning, the rover found a green leaf tucked beneath a stone. It followed a line of damp sand into a lava tube, where tomatoes climbed a ladder of copper wire.

Every plant had a label. Every label carried a date. The oldest was stamped two hundred years before the first human landing.

The rover unfolded its antenna to tell Earth.

A watering can rolled out from behind the beans and nudged its wheel. On the handle, in the rover’s own unmistakable handwriting, were three words.

“Welcome back, gardener.”`
    }
  ];
  const select = document.querySelector("#compareModel");
  const sampleSelect = document.querySelector("#compareSample");
  const play = document.querySelector("#playComparison");
  const reset = document.querySelector("#resetComparison");
  const state = document.querySelector("#compareState");
  const models = catalog.models.filter(m => m.source_checkpoint?.quant &&
    ["loom", "llamacpp"].every(key => Number.isFinite(m.metrics.decode?.[key]) && m.metrics.decode[key] > 0))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!models.length) {
    state.textContent = "No paired decode rates in this catalog.";
    return;
  }
  models.forEach((m, i) => select.add(new Option(m.name + " · " + m.source_checkpoint.quant, i)));
  select.selectedIndex = Math.max(0, models.findIndex(m => m.name === "Qwen3-Coder-30B-A3B-Instruct"));
  samples.forEach((s, i) => sampleSelect.add(new Option(s.name, i)));

  const source = document.querySelector("#compareSource");
  const intro = document.querySelector("#screen-compare .race-intro");
  const originalIntro = intro.textContent;
  const recordings = (catalog.recordings || []).filter(validPair);
  if (validPair(catalog.recording)) recordings.unshift({...catalog.recording, label:"Demo host"});
  const recorded = () => source.value.startsWith("recorded");
  const live = () => source.value.startsWith("live:");
  const tasks = catalog.live_pair ? catalog.recordings : [];
  let pair, imported, fresh = false, mode = "race";
  const isolated = () => live() && mode === "isolated";
  const custom = document.querySelector("#customPrompt");
  const saved = document.querySelector("#timeSaved");
  const execution = document.querySelector("#execution");
  const remeasure = document.querySelector("#remeasure");
  const published = document.querySelector("#publishedMode");
  published.hidden = execution.hidden = !tasks.length;
  function switchMode(next) {
    mode = next;
    const key = pair?.task;
    if (mode === "recorded") {
      source.value = "recorded" + Math.max(0, recordings.findIndex(r => r.task === key));
    } else {
      source.value = "live:" + (key === "custom" || tasks.some(t => t.task === key) ? key : tasks[0].task);
    }
    changeSource();
  }
  for (const button of execution.children) button.onclick = () => switchMode(button.dataset.mode);
  published.onclick = () => {
    source.value = "rocm";
    changeSource();
    execution.scrollIntoView({block:"center"});
  };

  const initialIndex = select.selectedIndex;
  const taskInput = document.querySelector("#taskInput");
  const vulkan = new Option("Published · Vulkan", "vulkan");
  function defaults(task = null) {
    imported = null;
    mode = "race";
    custom.value = "";
    source.replaceChildren();
    const groups = new Map();
    function add(group, option) {
      if (!groups.has(group)) {
        const section = document.createElement("optgroup");
        section.label = group;
        groups.set(group, section);
        source.append(section);
      }
      groups.get(group).append(option);
    }
    if (tasks.length) add("Your prompt", new Option("Write your own prompt", "live:custom"));
    tasks.forEach(t => add(t.category, new Option(t.label, "live:" + t.task)));
    recordings.forEach((r,i) => {
      const seconds = Math.ceil(Math.max(...r.loom.concat(r.llamacpp).map(run => run.seconds)));
      add((tasks.length ? "Replay · " : "") + (r.category || "Other recordings"), new Option(r.label + " · ~" + seconds + " s", "recorded" + i));
    });
    add("Decode simulation", new Option("Published · ROCm", "rocm"));
    add("Decode simulation", vulkan);
    const index = task ? recordings.findIndex(r => r.task === task) : -1;
    source.value = recordings.length ? "recorded" + Math.max(0, index) : "rocm";
    if (tasks.length && task !== null) source.value = "live:" + (tasks.find(t => t.task === task) || tasks[0]).task;
    select.selectedIndex = initialIndex;
    changeSource(false);
  }
  const lanes = ["loom", "llamacpp"].map(key => {
    const card = document.querySelector("#lane").content.firstElementChild.cloneNode(true);
    const el = selector => card.querySelector(selector);
    card.classList.add(key);
    document.querySelector("#lanes").append(card);
    return {key, card, engine:el(".engine"), status:el(".lane-state"), rate:el(".decode"),
      time:el(".elapsed"), bar:el("progress"), count:el(".produced"), estimate:el(".duration"),
      output:el(".sample-output")};
  });
  let sample, elapsed, start, frame, total, summary;
  const expand = document.querySelector("#expandAnswers");
  function expandAnswers(open) {
    document.querySelector("#lanes").classList.toggle("expanded", open);
    expand.setAttribute("aria-expanded", String(open));
    expand.textContent = open ? "Collapse answers" : "Read full answers";
  }
  expand.onclick = () => {
    expandAnswers(expand.getAttribute("aria-expanded") !== "true");
    document.querySelector("#lanes").scrollIntoView({block:"start"});
  };
  function render() {
    for (const lane of lanes) {
      const finished = elapsed >= lane.duration;
      const run = lane.run;

      lane.status.textContent = finished ? "Finished" : frame ? "Decoding" : elapsed ? "Paused" : "Ready";
      lane.card.classList.toggle("finished", finished);
      lane.time.textContent = Math.min(elapsed, lane.duration).toFixed(2) + " s";
      let text;
      if (run) {
        while (lane.cursor < run.chunks.length && run.chunks[lane.cursor][0] <= elapsed)
          lane.text += run.chunks[lane.cursor++][1];
        text = lane.text;
        lane.bar.value = Math.min(elapsed, lane.duration);
        lane.count.textContent = run.tokens + " tokens · first text " + run.chunks[0][0].toFixed(2) + " s";
      } else {
        const count = finished ? sample.budget : Math.floor(elapsed * lane.speed);
        lane.bar.value = count;
        lane.count.textContent = count + " / " + sample.budget + " simulated tokens";
        text = sample.answer.slice(0, Math.floor(sample.answer.length * count / sample.budget));
      }
      if (text !== lane.output.textContent) {
        const follow = lane.output.scrollHeight - lane.output.clientHeight - lane.output.scrollTop < 30;
        lane.output.textContent = text;
        if (follow) lane.output.scrollTop = lane.output.scrollHeight;
      }
    }
    play.textContent = frame ? "Pause" : elapsed >= total ? "Replay" : elapsed ? "Resume" : "Start comparison";
    reset.disabled = !frame && !elapsed;
    expand.hidden = elapsed < total || !(recorded() || fresh);
  }
  // Keep the text, timing and rates from one actual pair, including for imports.
  function representativeTrial(pair) {
    const ratios = pair.loom.map((run, index) => {
      const cpp = pair.llamacpp[index];
      return {index, ratio: (run.tokens / run.seconds) / (cpp.tokens / cpp.seconds)};
    });
    ratios.sort((a,b) => a.ratio - b.ratio);
    return ratios[Math.floor((ratios.length - 1) / 2)].index;
  }
  let activeRace;
  const headline = document.querySelector(".race-title h2");
  const ratio = document.querySelector("#compareRatio");
  function result(loom, cpp, seconds) {
    saved.hidden = false;
    saved.textContent = Math.abs(seconds) < .005 ? "Same finish time" :
      (seconds > 0 ? "Loom" : "llama.cpp") + " · " + Math.abs(seconds).toFixed(2) + " s earlier";
    ratio.textContent = (loom / cpp).toFixed(2) + "×";
    headline.replaceChildren("HRX Loom delivers ", ratio, " the output rate of llama.cpp");
  }
  function prepareRace() {
    const config = catalog.live_pair;
    headline.textContent = "HRX Loom vs. llama.cpp";
    document.querySelector(".race-title .badge").textContent = isolated() ? "Live · Sequential" : config.separate ? "Live · Separate GPUs" : "Live · Shared GPU";
    intro.textContent = config.weight + " · " + (isolated() ? "One engine at a time, then both measurements play back together." : config.separate ?
      "Both systems start together. Timing includes network latency." :
      "Both engines run together on one GPU and share memory bandwidth.");
    document.querySelector("#compareEvidence").hidden = true;
    document.querySelector("#compareNote").textContent = pair.limit +
      " token cap · Rates include prompt processing. Host sensors include other activity. Each engine may produce a different answer.";
    document.querySelector("#compareDetails").textContent = "Base GGUF SHA-256 " + config.sha256 +
      (config.separate ? " (second digest supplied by operator)." : ".") +
      " Same user message, temperature zero, thinking disabled. Engine chat templates and caches can differ.";
    for (const lane of lanes) {
      lane.engine.textContent = lane.key === "loom" ? (config.draft ? "HRX Loom + drafter" : "HRX Loom") : "llama.cpp";
      lane.card.classList.remove("finished");
      lane.status.textContent = "Ready";
      lane.output.textContent = lane.count.textContent = lane.estimate.textContent = "";
      lane.rate.textContent = "—";
      lane.time.textContent = "0.00 s";
      lane.bar.max = 1;
      lane.bar.value = 0;
      lane.done = lane.started = null;
      lane.chunks = [];
    }
    state.textContent = isolated() ? "Measure Loom first and llama.cpp second." : "Start both engines to measure the output rate.";
    play.textContent = isolated() ? "Benchmark" : "Start live race";
    play.disabled = !custom.hidden && !custom.value.trim();
    expand.hidden = reset.disabled = true;
  }
  async function runRace() {
    if (activeRace) return activeRace.abort();
    if (show?.touring() || running) return;
    configure();
    const controller = activeRace = new AbortController();
    controls();
    play.textContent = "Stop";
    state.textContent = isolated() ? "Starting the first engine…" : "Sending the same prompt to both engines…";
    custom.disabled = true;
    let firstFinish;
    const timer = setInterval(() => {
      if (activeRace !== controller) return;
      for (const lane of lanes) if (lane.started && !lane.done)
        lane.time.textContent = ((performance.now() - lane.started) / 1000).toFixed(2) + " s";
      if (firstFinish) saved.textContent = "Waiting " + ((performance.now() - firstFinish) / 1000).toFixed(1) + " s";
    }, 50);
    try {
      const body = {task:pair.task, mode};
      if (!custom.hidden) body.prompt = custom.value;
      const response = await post("compare", body, controller.signal);
      for await (const d of readEvents(response)) {
        if (activeRace !== controller) return;
        const lane = lanes.find(l => l.key === d.lane);
        if (d.started) {
          lane.started = performance.now();
          lane.status.textContent = "Waiting for text";
          lane.bar.removeAttribute("value");
          if (isolated()) state.textContent = "Measuring " + lane.engine.textContent + "…";
        }
        if (d.error) throw Error(lane.engine.textContent + " · " + d.error);
        if (d.text) {
          if (isolated()) lane.chunks.push([d.at, d.text]);
          lane.status.textContent = "Generating";
          lane.count.textContent = "First text " + d.first.toFixed(2) + " s";
          const follow = lane.output.scrollHeight - lane.output.clientHeight - lane.output.scrollTop < 30;
          lane.output.append(document.createTextNode(d.text));
          if (follow) lane.output.scrollTop = lane.output.scrollHeight;
          if (!isolated() && !lanes.some(l => l.done)) state.textContent = "Measuring both streams…";
        }
        if (d.done) {
          lane.done = d;
          lane.card.classList.add("finished");
          lane.status.textContent = "Finished";
          lane.time.textContent = d.seconds.toFixed(2) + " s";
          lane.rate.textContent = d.rate.toFixed(1);
          lane.estimate.textContent = d.completion_tokens + " tokens";
          lane.bar.value = 1;
          if (!isolated() && !lanes.every(l => l.done)) {
            firstFinish = performance.now();
            saved.hidden = false;
            headline.textContent = lane.engine.textContent + " finished first";
            state.textContent = "Waiting for the other engine to calculate the output-rate ratio…";
          }
        }
      }
      if (activeRace !== controller) return;
      clearInterval(timer);
      if (!lanes.every(l => l.done)) throw Error("Comparison interrupted");
      const [loom, cpp] = lanes.map(l => l.done);
      result(loom.rate, cpp.rate, cpp.seconds - loom.seconds);
      const gap = Math.abs(loom.seconds - cpp.seconds);
      state.textContent = gap < .005 ? "Both finished together." :
        (loom.seconds < cpp.seconds ? "Loom" : "llama.cpp") + " finished " + gap.toFixed(2) + " s earlier.";
      expand.hidden = false;
      if (isolated()) {
        fresh = true;
        remeasure.hidden = false;
        document.querySelector("#raceSensors").hidden = true;
        document.querySelector(".race-title .badge").textContent = "Fresh replay";
        intro.textContent = catalog.live_pair.weight + " · Just measured separately. Playing both streams from request time.";
        for (const lane of lanes) {
          lane.duration = lane.done.seconds;
          lane.run = {chunks:lane.chunks, seconds:lane.duration, tokens:lane.done.completion_tokens};
          lane.bar.max = lane.duration;
        }
        total = Math.max(...lanes.map(l => l.duration));
        summary = state.textContent;
        renderStatus();
        startReplay();
      }
    } catch (error) {
      if (controller !== activeRace) return;
      saved.hidden = true;
      headline.textContent = "Comparison incomplete";
      state.textContent = controller.signal.aborted ? "Stopped. Engines may still be winding down." : error.message;
      for (const lane of lanes) if (!lane.done) {
        lane.status.textContent = "Incomplete";
        lane.bar.value = 0;
      }
    } finally {
      clearInterval(timer);
      if (controller === activeRace) {
        activeRace = null;
        custom.disabled = false;
        controls();
        if (!fresh) {
          play.textContent = "Run again";
          reset.disabled = false;
        }
      }
    }
  }
  function configure() {
    activeRace?.abort();
    fresh = false;
    custom.disabled = false;
    custom.hidden = !live() || pair.task !== "custom";
    remeasure.hidden = saved.hidden = true;
    document.querySelector("#raceSensors").hidden = !live();
    if (live() && mode === "recorded") mode = "race";
    for (const button of execution.children)
      button.setAttribute("aria-pressed", String(button.dataset.mode === (live() ? mode : recorded() ? "recorded" : "")));
    if (tasks.length) for (const group of source.querySelectorAll("optgroup")) {
      const value = group.firstElementChild.value;
      group.hidden = live() ? !value.startsWith("live:") : recorded() ? !value.startsWith("recorded") : value !== "rocm";
    }
    activeRace = null;
    cancelAnimationFrame(frame);
    frame = null;
    elapsed = 0;
    expandAnswers(false);
    const m = models[select.selectedIndex];
    const available = m.vulkan?.metrics?.decode?.llamacpp > 0;
    vulkan.disabled = !available;
    if (!available && source.value === "vulkan") source.value = "rocm";
    const vk = source.value === "vulkan";
    const local = recorded() || live();
    select.parentElement.hidden = local;
    sampleSelect.parentElement.hidden = local;
    const trial = recorded() ? representativeTrial(pair) : null;
    document.querySelector(".race-title .badge").textContent = local ? "Recorded replay" : "Decode simulation";
    intro.textContent = local ? pair.weight + " · " + (pair.hardware ? pair.hardware + " · " : "") +
      "One GPU, separate runs. Playback starts at request time." : originalIntro;
    sample = local ? pair : samples[sampleSelect.selectedIndex];
    const description = local && pair.category && pair.description;
    const prompt = document.querySelector("#comparePrompt");
    prompt.replaceChildren();
    if (description) {
      const category = document.createElement("strong");
      category.textContent = pair.category + " · ";
      prompt.append(category, description);
    } else {
      prompt.textContent = sample.prompt;
    }
    taskInput.hidden = !description || !custom.hidden;
    if (!custom.hidden) prompt.textContent = "Both engines receive your prompt. 512 output tokens maximum. Avoid sensitive information.";
    taskInput.open = false;
    document.querySelector("#taskText").textContent = description ? sample.prompt : "";
    if (live()) return prepareRace();
    lanes.forEach(lane => {
      lane.engine.textContent = lane.key === "loom" ? (local && pair.draft ? "HRX Loom + drafter" : "HRX Loom") :
        local ? "llama.cpp" : vk ? "llama.cpp · Vulkan" : "llama.cpp · ROCm";
      lane.run = local ? pair[lane.key][trial] : null;
      if (local) {
        lane.cursor = 0;
        lane.text = "";
        lane.duration = lane.run.seconds;
        lane.speed = lane.run.tokens / lane.duration;
        lane.rate.textContent = lane.speed.toFixed(1);
        lane.bar.max = lane.duration;
        lane.estimate.textContent = "Recorded " + lane.duration.toFixed(2) + " s";
        return;
      }
      lane.speed = vk && lane.key === "llamacpp" ? m.vulkan.metrics.decode.llamacpp : m.metrics.decode[lane.key];
      lane.duration = sample.budget / lane.speed;
      lane.rate.textContent = lane.speed.toFixed(1);
      lane.bar.max = sample.budget;
      lane.estimate.textContent = "Projected " + lane.duration.toFixed(2) + " s";
    });
    total = Math.max(...lanes.map(l => l.duration));
    const [loom, cpp] = lanes;
    const gap = Math.abs(loom.duration - cpp.duration);
    const leader = loom.speed > cpp.speed ? "Loom" : "llama.cpp";
    summary = gap ? leader + " finishes " + gap.toFixed(2) + " s earlier in this simulation." : "Both finish together.";
    result(loom.speed, cpp.speed, cpp.duration - loom.duration);
    state.textContent = "Start both streams together to compare decode speed.";
    const link = document.querySelector("#compareEvidence");
    const url = vk ? m.vulkan.url : m.evidence.url;
    link.hidden = local || !url?.startsWith("https://github.com/");
    if (!link.hidden) link.href = url;
    if (local) {
      const answer = lane => lane.run.chunks.map(c => c[1]).join("");
      const same = answer(loom) === answer(cpp);
      summary = (same ? "Identical answers. " : "Different answers. ") +
        (gap < 0.005 ? "Both finished together." :
          (loom.duration < cpp.duration ? "Loom" : "llama.cpp") + " finished " + gap.toFixed(2) + " s earlier.");
      const middle = runs => median(runs.map(r => r.seconds).sort((a,b) => a-b)).toFixed(2);
      state.textContent = "Median completion time over " + pair.loom.length + " trials · Loom " +
        middle(pair.loom) + " s · llama.cpp " + middle(pair.llamacpp) + " s";
    }
    document.querySelector("#compareDetails").textContent = local ?
      "Playback uses trial " + (trial + 1) + " of " + pair.loom.length +
      ", ranked by output-rate ratio (middle pair, lower middle for even counts). " +
      "Base GGUF SHA-256 " + pair.sha256 + ". Same user message, engine defaults for chat formatting. " +
      "Build labels supplied by operator." : "";
    document.querySelector("#compareNote").textContent =
      local ? pair.captured + " · Loom " + pair.loom_build + (pair.draft ? " with draft weights" : "") +
        " · llama.cpp " + pair.cpp_build + " · " + pair.limit + " token cap · End-to-end rates include prompt processing." :
      "Catalog " + catalog.generated + " · llama.cpp " + (vk ? m.vulkan.version : m.llamacpp_build || "build unknown") +
      (m.has_drafter ? " · Loom package includes a drafter" : "") +
      ". Times use the simulated token budget divided by each published rate. Text is revealed proportionally, without tokenizing the sample.";
    play.disabled = false;
    render();
  }
  function tick(now) {
    elapsed = Math.min(total, Math.max(0, (now - start) / 1000));
    if (elapsed >= total) {
      frame = null;
      state.textContent = summary;
    } else {
      frame = requestAnimationFrame(tick);
      const first = lanes.find(l => elapsed >= l.duration);
      if (first) state.textContent = first.engine.textContent + " finished. The other stream is still decoding.";
    }
    render();
  }
  function pause() {
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = null;
    state.textContent = recorded() || fresh ? "Recording paused." : "Simulation paused.";
    render();
  }
  function startReplay() {
    elapsed = 0;
    for (const lane of lanes) {
      lane.cursor = 0;
      lane.text = "";
      lane.output.scrollTop = 0;
    }
    start = performance.now();
    state.textContent = "Replaying this benchmark…";
    frame = requestAnimationFrame(tick);
    render();
  }
  remeasure.onclick = () => { configure(); renderStatus(); runRace(); };
  play.onclick = () => {
    if (live() && !fresh) return runRace();
    if (fresh && elapsed >= total) return startReplay();
    if (frame) return pause();
    if (elapsed >= total) configure();
    taskInput.open = false;
    start = performance.now() - elapsed * 1000;
    state.textContent = recorded() || fresh ? "Replaying recorded streams…" : "Simulating both streams at published rates…";
    frame = requestAnimationFrame(tick);
    render();
  };
  function changeSource(notify = true) {
    if (source.value !== "live:custom") custom.value = "";
    if (live()) pair = source.value === "live:custom" ? {task:"custom",limit:512} : tasks.find(t => "live:" + t.task === source.value);
    if (recorded()) pair = source.value === "recorded" ? imported : recordings[Number(source.value.slice(8))];
    if (recorded() || live()) {
      const index = models.findIndex(m => m.source_checkpoint.file === (live() ? catalog.live_pair.weight : pair.weight));
      if (index >= 0) select.selectedIndex = index;
    }
    sampleSelect.selectedIndex = 0;
    configure();
    if (notify) {
      select.dispatchEvent(new Event("change"));
      renderStatus();
    }
  }
  source.onchange = () => changeSource();
  document.querySelector("#pairFile").onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const error = document.querySelector("#pairError");
    try {
      if (file.size > 4e6) throw Error();
      const data = JSON.parse(await file.text());
      if (!validPair(data)) throw Error();
      imported = data;
      if (!source.querySelector('[value="recorded"]')) source.add(new Option("Recorded · local file", "recorded"));
      source.value = "recorded";
      changeSource();
      error.textContent = "";
      e.target.closest("details").open = false;
    } catch {
      error.textContent = "Cannot load this file. Choose a complete capture_pair.py recording under 4 MB.";
    }
    e.target.value = "";
  };
  select.onchange = sampleSelect.onchange = configure;
  reset.onclick = () => { custom.value = ""; configure(); renderStatus(); };
  custom.oninput = () => { if (!activeRace) { configure(); renderStatus(); } };
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  defaults(new URLSearchParams(location.search).get("task") || "email");
  return {
    pause, recorded, live, isolated, busy: () => !!activeRace, fresh: () => fresh, current: () => models[select.selectedIndex],
    selectModel(model) {
      const index = models.indexOf(model);
      if (index < 0) return;
      select.selectedIndex = index;
      if (recorded() || live()) {
        source.value = "rocm";
        return changeSource();
      }
      configure();
    },
    reset() {
      document.querySelector("#pairError").textContent = "";
      defaults();
      renderStatus();
    }
  };
}

function validPair(p) {
  const validRun = r => r && Number.isFinite(r.seconds) && r.seconds > 0 &&
    Number.isInteger(r.tokens) && r.tokens > 0 && r.tokens <= p.limit &&
    Array.isArray(r.chunks) && r.chunks.length >= 2 &&
    r.chunks.every((c,i) => Array.isArray(c) && Number.isFinite(c[0]) && c[0] >= 0 && c[0] <= r.seconds &&
      (!i || c[0] >= r.chunks[i-1][0]) && typeof c[1] === "string" && c[1].length);
  return p?.schema === 1 && /^[a-f0-9]{64}$/.test(p.sha256) &&
    ["weight","prompt","loom_build","cpp_build","captured"].every(k => typeof p[k] === "string" && p[k]) &&
    Number.isInteger(p.limit) && p.limit > 0 && p.limit <= 1024 &&
    Array.isArray(p.loom) && Array.isArray(p.llamacpp) && p.loom.length > 0 &&
    p.loom.length === p.llamacpp.length && p.loom.every(validRun) && p.llamacpp.every(validRun);
}
