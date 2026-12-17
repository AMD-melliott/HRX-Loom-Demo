/* Catalog-paced playback only. No prompts or timings go to the inference API. */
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

  const initialIndex = select.selectedIndex;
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
  function render() {
    for (const lane of lanes) {
      const finished = elapsed >= lane.duration;
      const count = finished ? sample.budget : Math.floor(elapsed * lane.speed);
      lane.status.textContent = finished ? "Finished" : frame ? "Decoding" : elapsed ? "Paused" : "Ready";
      lane.card.classList.toggle("finished", finished);
      lane.time.textContent = Math.min(elapsed, lane.duration).toFixed(2) + " s";
      lane.bar.value = count;
      lane.count.textContent = count + " / " + sample.budget + " simulated tokens";
      // Both sides reveal the same fraction of the sample for the same token count.
      const text = sample.answer.slice(0, Math.floor(sample.answer.length * count / sample.budget));
      if (text !== lane.output.textContent) {
        const follow = lane.output.scrollHeight - lane.output.clientHeight - lane.output.scrollTop < 30;
        lane.output.textContent = text;
        if (follow) lane.output.scrollTop = lane.output.scrollHeight;
      }
    }
    play.textContent = frame ? "Pause" : elapsed >= total ? "Replay" : elapsed ? "Resume" : "Start comparison";
    reset.disabled = !frame && !elapsed;
  }
  function configure() {
    cancelAnimationFrame(frame);
    frame = null;
    elapsed = 0;
    const m = models[select.selectedIndex];
    sample = samples[sampleSelect.selectedIndex];
    document.querySelector("#comparePrompt").textContent = sample.prompt;
    lanes.forEach(lane => {
      lane.engine.textContent = lane.key === "loom" ? "HRX Loom" : "llama.cpp · ROCm";
      lane.speed = m.metrics.decode[lane.key];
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
    document.querySelector("#compareRatio").textContent = (loom.speed / cpp.speed).toFixed(2) + "× Loom / llama.cpp";
    state.textContent = "Start both streams together to compare decode speed.";
    const link = document.querySelector("#compareEvidence");
    link.hidden = !m.evidence.url?.startsWith("https://github.com/");
    if (!link.hidden) link.href = m.evidence.url;
    document.querySelector("#compareNote").textContent =
      "Catalog " + catalog.generated + " · llama.cpp " + (m.llamacpp_build || "build unknown") +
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
    state.textContent = "Simulation paused.";
    render();
  }
  play.onclick = () => {
    if (frame) return pause();
    if (elapsed >= total) elapsed = 0;
    start = performance.now() - elapsed * 1000;
    state.textContent = "Simulating both streams at published rates…";
    frame = requestAnimationFrame(tick);
    render();
  };
  select.onchange = sampleSelect.onchange = reset.onclick = configure;
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  configure();
  return {
    pause, current: () => models[select.selectedIndex],
    selectModel(model) {
      const index = models.indexOf(model);
      if (index < 0) return;
      select.selectedIndex = index;
      configure();
    },
    reset() {
      select.selectedIndex = initialIndex;
      sampleSelect.selectedIndex = 0;
      configure();
    }
  };
}
