// Optional browser regression check. Requires Playwright and Chromium.
// node tests/test_comparison.cjs [http://host:5000/]
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ["--disable-gpu", "--disable-background-networking"],
  });
  try {
    const page = await browser.newPage({viewport: {width: 1300, height: 880}});
    const offline = pathToFileURL(path.resolve(__dirname, "../dist/hrx-loom-demo.html"));
    const errors = [], posts = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", r => { if (r.method() === "POST") posts.push(r.url()); });
    await page.goto(new URL("#compare", process.argv[2] || offline).href);
    await page.waitForSelector("#playComparison:enabled");
    const values = selector => page.locator(selector).allTextContents();
    assert.equal((await page.innerText("#provMode")).toLowerCase(),"recorded");
    assert.equal(await page.innerText("#compareRatio"), "2.04×");
    assert.ok(await page.isHidden("#compareSample"));
    const ratio = await page.locator("#compareRatio").boundingBox();
    assert.ok(ratio.y + ratio.height <= (await page.locator("#compareSource").boundingBox()).y);
    await page.click("#playComparison");
    await page.waitForSelector(".llamacpp.finished");
    assert.match(await page.innerText("#compareState"), /Identical answers/);
    await page.click("#expandAnswers");
    assert.equal(await page.locator("#lanes.expanded").count(), 1);
    await page.click("#expandAnswers");
    assert.equal(await page.locator("#lanes.expanded").count(), 0);
    const groups = await page.locator("#compareSource optgroup").evaluateAll(items =>
      items.map(group => [group.label, group.children.length]));
    assert.deepEqual(groups, [["Writing and summarization",2], ["Code generation",2],
      ["Planning",1], ["Decode simulation",2]]);
    await page.selectOption("#compareSource", "recorded2");
    assert.match(await page.innerText("#comparePrompt"), /six emails/);
    await page.click("#taskInput summary");
    assert.match(await page.innerText("#taskText"), /West Hall/);
    await page.click("#playComparison");
    assert.equal(await page.isVisible("#taskText"), false);
    await page.waitForSelector(".loom .sample-output:not(:empty)");
    await page.selectOption("#compareSource", "recorded3");
    assert.deepEqual(await values("#lanes .sample-output"), ["", ""]);
    assert.ok(await page.isHidden("#compareSample"));
    assert.equal(await page.innerText("#compareRatio"), "2.40×");
    assert.match(await page.innerText("#comparePrompt"), /four Python tests/);
    await page.selectOption("#compareSource", "recorded4");
    assert.match(await page.innerText("#comparePrompt"), /photography/);
    assert.equal(await page.innerText("#compareRatio"), "1.79×");
    await page.selectOption("#compareSource", "rocm");
    assert.ok(await page.isVisible("#compareSample"));
    assert.equal(await page.inputValue("#compareSample"), "0");
    await page.selectOption("#compareModel", {label:"Qwen3-Coder-30B-A3B-Instruct · Q4_K_M"});
    assert.deepEqual(await values(".decode"), ["67.1", "28.9"]);
    await page.click("#playComparison");
    await page.waitForSelector(".llamacpp .sample-output:not(:empty)");
    await page.click("#playComparison");
    assert.equal(await page.innerText("#playComparison"), "Resume");
    await page.click("#playComparison");
    await page.waitForSelector(".loom.finished");
    assert.equal(await page.locator(".llamacpp.finished").count(), 0);
    await page.waitForSelector(".llamacpp.finished");
    const answers = await values("#lanes .sample-output");
    assert.ok(answers[0].length > 0);
    assert.equal(answers[0], answers[1]);
    assert.deepEqual(await values(".elapsed"), ["3.81 s", "8.86 s"]);
    await page.click("#playComparison");
    await page.click("#resetComparison");
    assert.deepEqual(await values("#lanes .sample-output"), ["", ""]);
    await page.selectOption("#compareSample", "1");
    await page.selectOption("#compareModel", "0");
    await page.click("#playComparison");
    await page.waitForSelector(".sample-output:not(:empty)");
    await page.click("[data-screen=inference]");
    await page.click("[data-screen=compare]");
    assert.equal(await page.innerText("#playComparison"), "Resume");
    await page.setViewportSize({width: 390, height: 840});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.setViewportSize({width:1366, height:768});
    await page.selectOption("#compareModel", {label:"Qwen3-Coder-30B-A3B-Instruct · Q4_K_M"});
    await page.selectOption("#compareSource", "vulkan");
    assert.deepEqual(await values(".decode"), ["67.1", "17.7"]);
    const upload = data => page.setInputFiles("#pairFile", { name:"example.json",
      mimeType:"application/json", buffer: Buffer.from(JSON.stringify(data)) });
    const run = {seconds:0.5,tokens:10,chunks:[[0.1,"A"],[0.4,"B"]]};
    const pair = {schema:1, weight:"fixture.gguf", sha256:"a".repeat(64), prompt:"Example",
      captured:"fixture", loom_build:"test", cpp_build:"test", limit:16,
      loom:[run], llamacpp:[{seconds:0.25,tokens:8,chunks:[[0.01,"C"],[0.2,"D"]]}]};
    await upload({...pair, loom:[{...run, seconds:0.1}]});
    await page.waitForFunction(() => document.querySelector("#pairError").textContent);
    assert.match(await page.textContent("#pairError"), /Cannot load/);
    await upload(pair);
    await page.waitForFunction(() => document.querySelector("#compareSource").value === "recorded");
    assert.equal((await page.innerText("#provMode")).toLowerCase(),"recorded");
    assert.deepEqual(await values(".decode"), ["20.0","32.0"]);
    assert.equal(await page.innerText("#compareRatio"), "0.63×");
    for (let i=0;i<2;i++) {
      await page.click("#playComparison");
      await page.waitForFunction(() => document.querySelector("#playComparison").textContent === "Replay");
      assert.deepEqual(await values("#lanes .sample-output"), ["AB","CD"]);
    }
    await page.selectOption("#compareSource","rocm");
    assert.equal((await page.innerText("#provMode")).toLowerCase(),"simulation");
    await page.selectOption("#compareSource","recorded");
    assert.equal(await page.innerText("#comparePrompt"), "Example");
    await page.goto(offline.href + "?task=code#compare");
    await page.waitForSelector("#playComparison:enabled");
    assert.equal(await page.inputValue("#compareSource"),"recorded3");
    await page.click("#playComparison");
    await page.waitForSelector(".sample-output:not(:empty)");
    await page.click("[data-screen=evidence]");
    await page.click("#bench > summary");
    await page.waitForSelector("#board tr");
    assert.deepEqual(posts, []);
    assert.deepEqual(errors, []);
    console.log("Side-by-side playback passed");
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
