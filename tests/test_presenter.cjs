// Optional Playwright smoke test. No inference endpoints may receive a POST.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

async function main() {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN,
    args: ["--disable-gpu", "--disable-background-networking"]});
  try {
    const page = await browser.newPage({viewport:{width:1366, height:768}});
    page.setDefaultTimeout(5000);
    const errors = [], posts = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/api/**", route => {
      if (route.request().method() !== "POST") return route.continue();
      posts.push(route.request().url());
      return route.abort();
    });
    await page.clock.install();
    const offline = pathToFileURL(path.resolve(__dirname, "../dist/hrx-loom-demo.html"));
    await page.goto(new URL("#evidence", process.argv[2] || offline).href);
    await page.waitForSelector(".speed-row");
    const active = () => page.locator(".tab.is-active").getAttribute("data-screen");
    const click = selector => page.click(selector);
    await click("#present");
    if (await page.isVisible("#fullscreen")) {
      await click("#fullscreen");
      await page.waitForFunction(() => !!document.fullscreenElement);
      await click("#fullscreen");
      await page.waitForFunction(() => !document.fullscreenElement);
    }
    assert.equal(await page.locator(".trails").count(), 1);
    await page.selectOption("#workload","prefill_32k");
    await click(".speed-row:has-text('Ornith-1.5-122B')");
    await click("#next");
    assert.equal(await page.innerText("#weightSize"),"78.9 GB");
    await click('[data-part="gpu"]');
    assert.match(await page.innerText("#chipNote"), /parallel/);
    await click("#more");
    assert.equal(await page.evaluate(() => document.querySelector(".cmds").scrollWidth <=
      document.querySelector(".cmds").clientWidth), true);
    await page.keyboard.press("ArrowRight");
    assert.equal(await active(),"loop");
    assert.match(await page.locator("#walkModel option:checked").innerText(), /122B/);
    assert.ok(await page.evaluate(() => [...document.images].every(i => i.naturalWidth > 0)));
    await click("#walkPlay");
    await page.clock.runFor(10000);
    assert.match(await page.innerText("#walkText"),/Published result/);
    await click("#visitorReset");
    assert.equal(await active(),"inference");
    await page.fill("#prompt","Visitor example");
    await click("#next");
    await page.clock.fastForward(121000);
    assert.equal(await active(),"inference");
    assert.notEqual(await page.inputValue("#prompt"),"Visitor example");
    await click("#tour");
    assert.ok(await page.isDisabled("#generate"));
    for (const [ms, name] of [[8100,"compare"],[12000,"evidence"],[10000,"stack"],[10000,"loop"],[16000,"inference"]]) {
      await page.clock.runFor(ms);
      assert.equal(await active(),name);
      assert.equal(await page.innerText("#provMode").then(s => s.toLowerCase()),name === "compare" ? "recorded" : "simulation");
    }
    await click("#tour");
    assert.equal(await page.innerText("#answer"),"");
    assert.deepEqual(errors,[]);
    assert.deepEqual(posts,[]);
    console.log("Presenter, idle reset, linked model and unattended tour passed");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
