/* Booth interactions use only the bundled catalog. The tour never submits a form. */
function setupShow() {
  const pages = $$(".tab:not([hidden])").map(t => t.dataset.screen);
  const active = () => $(".tab.is-active").dataset.screen;
  const featured = ["Qwen3.5-9B", "gemma-4-12B-it", "Qwen3-Coder-30B-A3B-Instruct",
    "Ornith-1.5-35B-A3B", "Ornith-1.5-122B", "gemma-4-31B-it-qat"]
    .map(name => CATALOG.models.find(m => m.name === name)).filter(Boolean);
  const options = CATALOG.models.filter(m => m.source_checkpoint.quant && m.source_checkpoint.size &&
    m.metrics.decode.loom > 0 && m.metrics.decode.llamacpp > 0).sort((a,b) => a.name.localeCompare(b.name));
  let selected = comparison?.current() || featured[0];
  let walkTimer, tourTimer, sampleTimer, idleTimer, touring = false;
  const presenter = () => document.body.classList.contains("presenting");

  function bars() {
    const workload = $("#workload").value;
    // Keep the decode regression in view when adding a custom model.
    const models = featured.includes(selected) ? featured :
      [selected, ...featured.slice(0, 4), featured.at(-1)];
    const spread = CATALOG.spread[workload];
    const wins = CATALOG.models.filter(m => m.metrics[workload]?.speedup > 1).length;
    const task = {decode:"generated text faster", prefill_32k:"read long prompts faster", streams4:"delivered higher throughput with four requests"};
    $("#speedTitle").textContent = `Loom ${task[workload]} on ${wins} of ${spread.n} tested models.`;
    const value = m => m.metrics[workload]?.speedup;
    const max = Math.max(1, ...models.map(m => value(m) || 0));
    $("#speedRows").style.setProperty("--parity", (100 / max) + "%");
    $("#speedRows").replaceChildren(...models.map(m => {
      const speed = value(m);
      const item = node("button", null, "speed-row");
      item.setAttribute("aria-pressed", String(m === selected));
      const bar = node("span", null, "speed-track");
      const fill = node("span");
      if (speed != null) {
        fill.style.width = (100 * speed / max) + "%";
        if (speed < 1) fill.className = "trails";
      }
      bar.append(fill);
      item.append(node("span", m.name), bar, node("strong", fmt(speed, 2, "×")));
      item.onclick = () => {
        choose(m);
        $("#speedRows [aria-pressed=true]").focus({preventScroll:true});
      };
      return item;
    }));
  }
  $("#workload").onchange = bars;
  $("#seePair").onclick = () => go("compare");

  function part(name) {
    for (const b of $$("[data-part]")) b.setAttribute("aria-pressed", String(name === b.dataset.part));
    $("#chipNote").textContent = {
      cpu:"The CPU runs your application and coordinates the work sent to the GPU.",
      gpu:"For local inference, the Radeon GPU performs many model calculations in parallel.",
      pool:"A model with 18 GB of weights exceeds 16 GB of dedicated graphics memory. Here the GPU can draw from the larger shared pool."
    }[name];
  }
  for (const b of $$("[data-part]")) b.onclick = () => part(b.dataset.part);
  part("pool");

  function walk(step) {
    clearTimeout(walkTimer);
    const d = selected.metrics.decode, gates = selected.gates.summary;
    const text = [
      `Start with ${selected.name} in ${selected.source_checkpoint.quant}. The agent prepares a package that Loom can load.`,
      `Establish a reference point. In the published test, llama.cpp ROCm generated ${fmt(d.llamacpp, 1)} tokens per second.`,
      "The agent tries different ways to run the model on the GPU. It checks output quality after each change and keeps improvements that pass.",
      `Published result · Loom generated ${fmt(d.loom, 1)} tokens per second (${fmt(d.speedup, 2, "×")} relative to llama.cpp ROCm). ${gates.pass ?? "—"} checks passed, ${gates.fail ?? "—"} failed and ${gates["n/a"] ?? "—"} did not apply.`
    ];
    $$("#walkSteps button").forEach((b, i) => b.setAttribute("aria-pressed", String(i === step)));
    $("#walkText").textContent = text[step];
    $("#walkPlay").textContent = step === 3 ? "Replay walkthrough" : "Play walkthrough";
  }
  function playWalk(step = 0) {
    walk(step);
    if (step < 3) {
      $("#walkPlay").textContent = "Pause";
      walkTimer = setTimeout(() => playWalk(step + 1), 3200);
    }
  }
  let pausedStep = 0;
  $("#walkPlay").onclick = () => {
    if ($("#walkPlay").textContent === "Resume") return playWalk(pausedStep);
    if ($("#walkPlay").textContent !== "Pause") return playWalk();
    clearTimeout(walkTimer);
    pausedStep = $$("#walkSteps button").findIndex(b => b.getAttribute("aria-pressed") === "true");
    $("#walkPlay").textContent = "Resume";
  };
  $$("#walkSteps button").forEach((b,i) => b.onclick = () => walk(i));

  function choose(model) {
    selected = model;
    if (comparison?.current() !== model) comparison?.selectModel(model);
    $("#weightModel").selectedIndex = $("#walkModel").selectedIndex = options.indexOf(model);
    $("#descSelect").value = CATALOG.models.indexOf(model);
    paintDescriptor(model);
    const bytes = model.source_checkpoint.size;
    $("#weightSize").textContent = gb(bytes);
    $("#memoryTrack div").style.width = Math.min(100, bytes / 128e9 * 100) + "%";
    $("#weightNote").textContent = bytes ?
      `The ${model.source_checkpoint.quant} weight files are about ${(bytes / 128e9 * 100).toFixed(1)}% of the installed capacity.` :
      "The catalog has no file size for this model.";
    const link = $("#walkEvidence");
    link.hidden = !model.evidence.url?.startsWith("https://github.com/");
    if (!link.hidden) link.href = model.evidence.url;
    bars();
    walk(0);
  }
  for (const sel of [$("#weightModel"), $("#walkModel")]) {
    options.forEach(m => sel.add(new Option(m.name + " · " + m.source_checkpoint.quant)));
    sel.onchange = () => choose(options[sel.selectedIndex]);
  }
  $("#compareModel").addEventListener("change", () => choose(comparison.current()));
  $("#descSelect").addEventListener("change", e => {
    const model = CATALOG.models[e.target.value];
    if (options.includes(model)) choose(model);
  });
  choose(selected);
  $("#bench").ontoggle = () => {
    if ($("#bench").open) { drawStrip(); sizeBoard(); }
  };
  $("#bursts").ontoggle = renderStatus;

  function pageChanged(screen) {
    if (screen !== "loop") {
      clearTimeout(walkTimer);
      if ($("#walkPlay").textContent === "Pause") $("#walkPlay").textContent = "Play walkthrough";
    }
    const detail = $(".screen.is-active .deep:not(#bursts)");
    $("#more").hidden = !presenter() || !detail;
    $("#more").setAttribute("aria-pressed", String(!!detail?.open));
  }
  function go(page) {
    if (!touring) history.replaceState(null, "", "#" + page);
    navigate(page);
  }
  function move(delta) {
    go(pages[(pages.indexOf(active()) + delta + pages.length) % pages.length]);
  }
  $$(".tab").forEach(t => t.onclick = () => go(t.dataset.screen));
  $("#next").onclick = () => move(1);
  $("#prev").onclick = () => move(-1);
  $("#more").onclick = () => {
    const detail = $(".screen.is-active .deep:not(#bursts)");
    if (!detail) return;
    detail.open = !detail.open;
    if (detail.open) detail.scrollIntoView({block:"start"});
    else window.scrollTo(0,0);
  };
  $$(".deep:not(#bursts)").forEach(el => el.addEventListener("toggle", () => pageChanged(active())));

  function resetVisitor() {
    if (running) return;
    document.activeElement?.blur();
    for (const detail of $$("details")) detail.open = false;
    $("#ask").reset();
    $("#experiment").reset();
    $("#workload").selectedIndex = 0;
    $("#answer").textContent = $("#answerSource").textContent = $("#progress").textContent = "";
    $("#chatState").className = "";
    metrics();
    plot([]);
    part("pool");
    resetMulti();
    comparison?.reset();
    choose(comparison?.current() || featured[0]);
    go("inference");
  }
  function idle() {
    clearTimeout(idleTimer);
    if (presenter() && !touring) idleTimer = setTimeout(resetWhenIdle, 120000);
  }
  function resetWhenIdle() {
    if (running || comparison?.busy()) idleTimer = setTimeout(resetWhenIdle, 1000);
    else resetVisitor();
  }
  function tourPage(index) {
    navigate(["inference","compare","evidence","stack","loop"][index]);
    if (index === 0) {
      clearInterval(sampleTimer);
      $("#answer").textContent = "";
      const text = "The CPU and GPU can use the same memory. On this PC, an 18 GB model can share a 128 GB pool with your apps and conversation history.";
      $("#answerSource").textContent = "Scripted example";
      $("#chatState").textContent = "Tour simulation · No inference";
      let n = 0;
      sampleTimer = setInterval(() => {
        $("#answer").textContent = text.slice(0, ++n);
        if (n >= text.length) clearInterval(sampleTimer);
      }, 32);
    } else if (index === 1) {
      comparison?.reset();
      $("#playComparison").click();
    } else if (index === 4) playWalk();
    tourTimer = setTimeout(() => tourPage((index+1) % pages.length), [8000,12000,10000,10000,16000][index]);
  }
  function setTour(on) {
    clearTimeout(tourTimer);
    clearInterval(sampleTimer);
    clearTimeout(walkTimer);
    touring = on;
    $("#tour").textContent = on ? "Stop tour" : "Auto tour";
    $("#tour").setAttribute("aria-pressed", String(on));
    if (on) {
      resetVisitor();
      tourPage(0);
    } else {
      history.replaceState(null, "", "#" + active());
      comparison?.pause();
      $("#answer").textContent = $("#answerSource").textContent = "";
      if ($("#walkPlay").textContent === "Pause") $("#walkPlay").textContent = "Play walkthrough";
      renderStatus();
    }
    idle();
  }
  document.addEventListener("visibilitychange", () => {
    if (!touring) return;
    clearTimeout(tourTimer);
    clearInterval(sampleTimer);
    clearTimeout(walkTimer);
    if (!document.hidden) tourPage(0);
  });
  $("#tour").onclick = () => setTour(!touring);
  $("#visitorReset").onclick = resetVisitor;
  $("#present").onclick = () => {
    const on = document.body.classList.toggle("presenting");
    $("#present").setAttribute("aria-pressed", String(on));
    $("#present").textContent = on ? "Exit presenter" : "Presenter mode";
    for (const id of ["tour","visitorReset","fullscreen"]) $("#" + id).hidden = !on;
    if (!document.fullscreenEnabled) $("#fullscreen").hidden = true;
    if (!on && document.fullscreenElement) document.exitFullscreen();
    pageChanged(active());
    idle();
  };
  $("#fullscreen").onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { $("#fullscreen").textContent = "Use browser fullscreen"; }
  };
  document.addEventListener("fullscreenchange", () => {
    $("#fullscreen").textContent = document.fullscreenElement ? "Windowed" : "Fullscreen";
  });
  // Only an explicit stop or navigation ends playback. Never turn a tap on
  // a disabled Generate button into an inference request.
  for (const event of ["pointerdown","keydown","wheel"]) {
    document.addEventListener(event, idle, {capture:true, passive:true});
  }
  document.addEventListener("click", e => {
    if (touring && e.isTrusted && !e.target.closest("#tour,#fullscreen")) setTour(false);
  }, true);
  document.addEventListener("keydown", e => {
    if (!presenter() || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest("input,select,textarea,[contenteditable]")) return;
    if (["ArrowRight","ArrowLeft"].includes(e.key)) {
      e.preventDefault();
      if (touring) setTour(false);
      move(e.key === "ArrowRight" ? 1 : -1);
    }
  });
  return {pageChanged, touring: () => touring};
}
