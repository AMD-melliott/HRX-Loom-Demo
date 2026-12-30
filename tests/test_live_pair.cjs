// Runs a GPU race, custom benchmark and four concurrent tasks. Pass the URL of a scripts/live_pair.py instance.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");

async function main() {
  const url = new URL("?task=python#compare", process.argv[2]);
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, args:["--disable-gpu"]});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:768}});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url.href);
    await page.waitForSelector("#playComparison:enabled");
    assert.equal(await page.inputValue("#compareSource"), "live:python");
    assert.equal(await page.textContent("#provMode"), "live");
    assert.equal(await page.locator("#compareRatio").count(), 0);
    await page.click("#playComparison");
    await page.waitForSelector(".loom .sample-output:not(:empty)");
    await page.waitForSelector(".llamacpp .sample-output:not(:empty)");
    await page.waitForSelector("#compareRatio", {timeout:60000});
    assert.equal(await page.locator(".lane.finished").count(), 2);
    const rates = (await page.locator(".decode").allTextContents()).map(Number);
    const ratio = await page.textContent("#compareRatio");
    assert.ok(Math.abs(parseFloat(ratio) - rates[0]/rates[1]) < .02);
    console.log(rates, ratio, await page.textContent("#compareState"));
    await page.click("#resetComparison");
    assert.equal(await page.locator("#compareRatio").count(), 0);
    await page.click('[data-mode="recorded"]');
    assert.equal(await page.inputValue("#compareSource"), "recorded1");
    await page.selectOption("#compareSource", "recorded0");
    assert.equal(await page.textContent("#provMode"), "recorded");
    assert.equal(await page.textContent("#compareRatio"), "2.04×");
    await page.click('[data-mode="isolated"]');
    await page.selectOption("#compareSource", "live:custom");
    assert.ok(await page.isDisabled("#playComparison"));
    await page.fill("#customPrompt", "Write three short sentences explaining why the sky is blue.");
    await page.click("#playComparison");
    await page.waitForFunction(() => document.querySelector("#provMode").textContent === "replay");
    await page.waitForFunction(() => document.querySelector("#playComparison").textContent === "Replay");
    assert.ok(await page.isVisible("#remeasure"));
    assert.ok(await page.isHidden("#raceSensors"));
    assert.ok(await page.isVisible("#timeSaved"));
    assert.equal(await page.locator("#lanes pre:not(:empty)").count(),2);
    await page.click('[data-mode="race"]');
    await page.selectOption("#compareSource", "live:code");
    assert.ok(await page.isVisible("#raceSensors .sensor-row"));
    assert.equal(await page.locator("#compareRatio").count(), 0);
    await page.click('[data-screen="multi"]');
    await page.click("#multiStart");
    await page.waitForFunction(() => document.querySelector("#multiRate").textContent !== "—", null, {timeout:90000});
    assert.equal(await page.locator("#multiCards .finished").count(), 4);
    console.log(await page.textContent(".multi-summary"));
    // Exercise the second row independently of actual system count.
    await page.route("**/api/hardware", async route => {
      const response = await route.fetch();
      const h = await response.json();
      await route.fulfill({json:{...h, remote:{host:"Sensor fixture",busy:0, temp:null}}});
    });
    await page.click('[data-screen="compare"]');
    await page.waitForSelector('#raceSensors .sensor-row:has-text("Sensor fixture")');
    const remote = page.locator("#raceSensors .sensor-row").nth(1);
    assert.match(await remote.innerText(), /0%/);
    assert.match(await remote.innerText(), /—/);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
