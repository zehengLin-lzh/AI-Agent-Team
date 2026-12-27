// Drives the desktop UI in headless Chrome and saves what it shows as frames.
// Run it through record.sh, which starts the demo backend first and turns
// the frames into a GIF afterwards.
//
//   node demo/desktop/record.mjs <app-url> <frames-dir>
//
// No dependencies: it speaks the Chrome DevTools Protocol over Node's own
// WebSocket. The arrow in the picture is drawn by this script, because a
// headless browser has no pointer of its own.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [appUrl, framesDir] = process.argv.slice(2);
if (!appUrl || !framesDir) {
  console.error("usage: node record.mjs <app-url> <frames-dir>");
  process.exit(2);
}
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.CDP_PORT || 9347);
const SIZE = { width: 1200, height: 750 };
const FRAME_MS = 110;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const profile = mkdtempSync(join(tmpdir(), "agent-team-demo-chrome-"));
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb",
  // Sharp text: twice the pixels, set on the browser itself. (Emulating the
  // scale per page instead makes clicks land at half their coordinates
  // whenever one arrives while a screenshot is being taken.)
  "--force-device-scale-factor=2",
  `--window-size=${SIZE.width},${SIZE.height}`, "about:blank",
], { stdio: "ignore" });

async function pageSocket() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = pages.find((p) => p.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // Chrome is still starting.
    }
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

const socket = new WebSocket(await pageSocket());
await new Promise((open, fail) => {
  socket.onopen = open;
  socket.onerror = fail;
});
let nextId = 0;
const waiting = new Map();
socket.onmessage = (message) => {
  const { id, result, error } = JSON.parse(message.data);
  if (!waiting.has(id)) return;
  const { done, fail } = waiting.get(id);
  waiting.delete(id);
  if (error) fail(new Error(error.message));
  else done(result);
};
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    const id = ++nextId;
    waiting.set(id, { done, fail });
    socket.send(JSON.stringify({ id, method, params }));
  });

/** Evaluate an expression in the page and return its value. */
async function page(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function until(expression, what, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page(`Boolean(${expression})`)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// ── the pointer ─────────────────────────────────────────────────────────
const POINTER = `
  const arrow = document.createElement("div");
  arrow.id = "demo-pointer";
  arrow.style.cssText = "position:fixed;left:0;top:0;z-index:99999;pointer-events:none;width:18px;height:18px;transform:translate(600px,420px)";
  arrow.innerHTML = '<svg viewBox="0 0 18 18" width="18" height="18"><path d="M2 1.5v13l3.6-3.3 2.4 5.3 2.2-1-2.4-5.2h4.9z" fill="#fff" stroke="#111" stroke-width="1.1" stroke-linejoin="round"/></svg>';
  const attach = () => document.body && !document.getElementById("demo-pointer") && document.body.appendChild(arrow);
  document.addEventListener("DOMContentLoaded", attach);
  attach();
  window.addEventListener("mousemove", (e) => { arrow.style.transform = "translate(" + e.clientX + "px," + e.clientY + "px)"; }, true);
`;
let at = { x: 600, y: 420 };

async function moveTo(x, y) {
  const steps = 14;
  const from = at;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t * t * (3 - 2 * t);
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: from.x + (x - from.x) * ease, y: from.y + (y - from.y) * ease,
    });
    await sleep(22);
  }
  at = { x, y };
}

/** Centre of the element an expression finds, in viewport pixels. */
async function centre(expression, what) {
  await until(expression, what);
  return page(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
}

async function click(expression, what) {
  const { x, y } = await centre(expression, what);
  await moveTo(x, y);
  await sleep(220);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1,
    });
  }
  await sleep(250);
}

/** Scroll until an element is in view, at a pace the eye can follow. */
async function scrollTo(expression) {
  await page(`void (${expression}).scrollIntoView({ behavior: "smooth", block: "center" })`);
  await sleep(900);
}

/** Click a field and make sure the typing that follows goes into it. */
async function clickField(expression, what) {
  await click(expression, what);
  await page(`(${expression}).focus()`);
}

async function type(text, perKeyMs = 38) {
  for (const char of text) {
    await send("Input.insertText", { text: char });
    await sleep(perKeyMs);
  }
}

// ── frames ──────────────────────────────────────────────────────────────
mkdirSync(framesDir, { recursive: true });
const frames = [];
let recording = true;
async function record() {
  let index = 0;
  while (recording) {
    const started = Date.now();
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const name = `f${String(index++).padStart(5, "0")}.png`;
    writeFileSync(join(framesDir, name), Buffer.from(data, "base64"));
    frames.push({ name, at: started });
    await sleep(Math.max(0, FRAME_MS - (Date.now() - started)));
  }
}

// ── the story ───────────────────────────────────────────────────────────
const byText = (selector, text) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.textContent.includes(${JSON.stringify(text)}))`;

let failed = null;
try {
  await send("Emulation.setDeviceMetricsOverride", { ...SIZE, deviceScaleFactor: 0, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("matAgent.language", "en"); localStorage.setItem("matAgent.onboarding", '{"stage":"done"}'); ${POINTER}`,
  });
  await send("Page.navigate", { url: appUrl });
  await until(byText("nav button", "to review"), "the task list");
  await sleep(600);

  const recorder = record();
  await sleep(1400);

  // A new task in the project, from the plus beside its tasks.
  await click(`document.querySelector('[data-section="tasks"] [data-add]')`, "the plus beside Tasks");
  await sleep(900);
  await clickField(`document.querySelector("main textarea")`, "the prompt box");
  await type("Add discount codes to checkout");
  await sleep(700);
  await click(`document.querySelector('main form button[type="submit"]')`, "the start button");

  // The team works until one of them needs a decision: pick an answer and send it.
  const answer = byText("[role=dialog] form button", "full price");
  await until(answer, "the question");
  await sleep(2600);
  await click(answer, "the answer");
  await sleep(900);
  await click(`(${answer}).closest("form").querySelector('button[type="submit"]')`, "the send button");

  // The plan is read and accepted before anything is built.
  const build = byText("[role=tabpanel] button", "Build this plan");
  await until(build, "the plan", 60_000);
  await sleep(1800);
  await click(build, "the button that starts the build");
  // Asked once per project: may its tests be run on what the agents write?
  const tests = byText("button", "Run them");
  await until(tests, "the question about the tests");
  await sleep(2200);
  await click(tests, "the button that allows them");
  await moveTo(620, 560);
  // It finishes on the result page: what changed and why, in words.
  const merge = byText("[role=tabpanel] button", "main");
  await until(merge, "the finished task", 120_000);
  await sleep(3600);
  // The code is there for whoever wants it.
  await click(byText("[data-change] button", "See the code"), "the way to the code");
  await sleep(2600);
  await click(`document.querySelector('button[aria-label="Hide changes panel"]')`, "the button that puts the code away");
  await sleep(700);
  await scrollTo(merge);
  await sleep(2800);
  await click(merge, "the merge button");
  await until(byText("[role=tabpanel] p", "Merged"), "the merge");
  await moveTo(700, 330);
  await sleep(2600);

  recording = false;
  await recorder;
} catch (error) {
  failed = error;
  recording = false;
}

// Each frame is shown until the next one was taken, so the GIF keeps real time.
const lines = ["ffconcat version 1.0"];
frames.forEach((frame, i) => {
  const next = frames[i + 1]?.at ?? frame.at + FRAME_MS;
  lines.push(`file '${frame.name}'`, `duration ${((next - frame.at) / 1000).toFixed(3)}`);
});
if (frames.length) lines.push(`file '${frames.at(-1).name}'`);
writeFileSync(join(framesDir, "frames.txt"), lines.join("\n") + "\n");

socket.close();
chrome.kill();
await sleep(300);
rmSync(profile, { recursive: true, force: true });

if (failed) {
  console.error(`Recording stopped: ${failed.message}`);
  process.exit(1);
}
const seconds = frames.length ? (frames.at(-1).at - frames[0].at) / 1000 : 0;
console.log(`${frames.length} frames, ${seconds.toFixed(1)} s`);
