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
    assert.deepEqual(await values(".decode"), ["68.0", "28.9"]);
    await page.click("#playComparison");
    await page.waitForSelector(".llamacpp .sample-output:not(:empty)");
    await page.click("#playComparison");
    assert.equal(await page.innerText("#playComparison"), "Resume");
    await page.click("#playComparison");
    await page.waitForSelector(".loom.finished");
    assert.equal(await page.locator(".llamacpp.finished").count(), 0);
    await page.waitForSelector(".llamacpp.finished");
    const answers = await values(".sample-output");
    assert.ok(answers[0].length > 0);
    assert.equal(answers[0], answers[1]);
    assert.deepEqual(await values(".elapsed"), ["3.76 s", "8.86 s"]);
    await page.click("#playComparison");
    await page.click("#resetComparison");
    assert.deepEqual(await values(".sample-output"), ["", ""]);
    await page.selectOption("#compareSample", "1");
    await page.selectOption("#compareModel", "0");
    await page.click("#playComparison");
    await page.waitForSelector(".sample-output:not(:empty)");
    await page.click("[data-screen=inference]");
    await page.click("[data-screen=compare]");
    assert.equal(await page.innerText("#playComparison"), "Resume");
    await page.setViewportSize({width: 390, height: 840});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.goto(offline.href + "#compare");
    await page.waitForSelector("#playComparison:enabled");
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
