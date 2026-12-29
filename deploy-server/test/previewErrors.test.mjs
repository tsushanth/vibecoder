import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { DEFAULT_BUILDER_ORIGINS, builderOrigins, injectEarly, reporterScript } from "../previewErrors.js";

const BUILDER = "https://vibebuild.cc";

/** The script in a made-up window. framed:false is a page opened on its own. */
function page({ framed = true, inline = false, origins = [BUILDER] } = {}) {
  const handlers = {};
  const sent = [];
  const window = {};
  // copied through JSON: the objects come from another realm
  const parent = framed ? { postMessage: (data, origin) => sent.push({ data: JSON.parse(JSON.stringify(data)), origin }) } : window;
  Object.assign(window, { parent, addEventListener: (type, fn) => { handlers[type] = fn; } });
  const code = reporterScript(origins, { inline }).replace(/^<script>|<\/script>$/g, "");
  vm.runInNewContext(code, { window });
  const hello = (origin = BUILDER, source = parent) => handlers.message?.({ source, origin, data: { vb: "preview-hello" } });
  const error = (message) => handlers.error?.({ message });
  const reject = (reason) => handlers.unhandledrejection?.({ reason });
  const press = (el) => handlers.click?.({ target: { closest: () => el } });
  const startPick = (origin = BUILDER) => handlers.message?.({ source: parent, origin, data: { vb: "pick-start" } });
  return { handlers, sent, hello, error, reject, press, startPick, parentWindow: parent };
}

test("a page opened on its own gets no listeners at all", () => {
  assert.deepEqual(Object.keys(page({ framed: false }).handlers), []);
});

test("errors are kept until the builder says hello, then sent to its origin only", () => {
  const p = page();
  p.error("Uncaught TypeError: x is not a function");
  assert.equal(p.sent.length, 0);
  p.hello();
  assert.deepEqual(p.sent, [{ data: { vb: "preview-error", message: "Uncaught TypeError: x is not a function", after: "" }, origin: BUILDER }]);
  p.error("Uncaught ReferenceError: y is not defined");
  assert.equal(p.sent.length, 2);
});

test("a hello from another origin or another window is ignored", () => {
  const p = page();
  p.error("Uncaught Error: a");
  p.hello("https://evil.example");
  p.hello(BUILDER, {});
  p.hello("https://someapp.vibebuild.cc");
  assert.equal(p.sent.length, 0);
});

test("repeats are sent once, and at most five a page", () => {
  const p = page();
  p.hello();
  for (let i = 0; i < 3; i++) p.error("Uncaught Error: same");
  for (let i = 0; i < 20; i++) p.error(`Uncaught Error: ${i}`);
  assert.equal(p.sent.length, 5);
});

test("the pressed control is named, never what was typed into a field", () => {
  const p = page();
  p.hello();
  p.press({ tagName: "BUTTON", getAttribute: () => null, innerText: "Save\n settings", id: "save" });
  p.error("Uncaught Error: one");
  p.press({ tagName: "INPUT", type: "text", getAttribute: () => null, value: "my private note", innerText: "", id: "note" });
  p.error("Uncaught Error: two");
  p.press({ tagName: "INPUT", type: "submit", getAttribute: () => null, value: "Send", id: "s" });
  p.reject(new TypeError("boom"));
  assert.deepEqual(p.sent.map((m) => m.data.after), ["Save settings", "note", "Send"]);
  assert.equal(p.sent[2].data.message, "Unhandled promise rejection: TypeError: boom");
});

test("browser noise is dropped; the inline copy also drops what the frame itself causes", () => {
  const refusals = ["Uncaught SecurityError: The operation is insecure.", "Unhandled promise rejection: TypeError: Failed to fetch"];
  const inline = page({ inline: true });
  inline.hello();
  for (const m of ["ResizeObserver loop limit exceeded", "Script error.", ...refusals]) inline.error(m);
  inline.reject({ name: "NotAllowedError", message: "play() failed" });
  inline.error("Uncaught SecurityError: Failed to execute 'pushState' on 'History': origin 'null'");
  assert.equal(inline.sent.length, 0);
  const own = page();
  own.hello();
  own.error("Unhandled promise rejection: TypeError: Failed to fetch");
  assert.equal(own.sent.length, 1);
});

test("the script goes ahead of the app's own code and keeps the doctype first", () => {
  assert.equal(injectEarly("<!doctype html><html><head><script>a()</script></head></html>", "<x>"), "<!doctype html><html><head><x><script>a()</script></head></html>");
  assert.equal(injectEarly("<!doctype html><body>b</body>", "<x>"), "<!doctype html><x><body>b</body>");
  assert.equal(injectEarly("<header>h</header>", "<x>"), "<x><header>h</header>");
});

test("the builder origins come from the setting, and anything else falls back to the defaults", () => {
  assert.deepEqual(builderOrigins(undefined), DEFAULT_BUILDER_ORIGINS);
  assert.deepEqual(builderOrigins("*"), DEFAULT_BUILDER_ORIGINS);
  assert.deepEqual(builderOrigins("http://localhost:3000, https://vibebuild.cc"), ["http://localhost:3000", BUILDER]);
  assert.ok(!reporterScript(["</script><script>x"]).slice(8).includes("</script><script>x"));
});

test("a page is only changed when the builder asks for it", () => {
  const server = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const asks = server.match(/reportErrors: req\.query\[PREVIEW_PARAM\] === "1"/g) || [];
  assert.equal(asks.length, 2); // custom domains and subdomains
});

test("visual edit: a click picks an element only after the greeted builder asks, and the pick goes to its origin only", () => {
  const p = page();
  const el = { nodeType: 1, tagName: "H1", innerText: "  Fresh  bread ", id: "", getAttribute: (k) => (k === "class" ? "title big extra" : null), outerHTML: "<h1 class=\"title big extra\">Fresh bread</h1>", parentElement: null, closest: () => null };
  let prevented = 0;
  const click = () => p.handlers.click({ target: el, preventDefault: () => prevented++, stopPropagation: () => {} });
  const ask = (vb, origin = BUILDER) => p.handlers.message({ source: p.parentWindow, origin, data: { vb } });
  // asking before the hello, or from another origin, does nothing
  p.handlers.message({ source: undefined, origin: BUILDER, data: { vb: "pick-start" } });
  click();
  assert.equal(prevented, 0);
  p.hello();
  p.handlers.message({ source: {}, origin: BUILDER, data: { vb: "pick-start" } });
  click();
  assert.equal(prevented, 0, "another window cannot start picking");
  p.startPick();
  click();
  assert.equal(prevented, 1);
  const picked = p.sent.find((m) => m.data.vb === "picked");
  assert.equal(picked.origin, BUILDER);
  assert.deepEqual({ ...picked.data, color: undefined, bg: undefined, size: undefined }, { vb: "picked", tag: "h1", text: "Fresh bread", path: "h1.title.big", html: "<h1 class=\"title big extra\">Fresh bread</h1>", color: undefined, bg: undefined, size: undefined });
  // one pick per ask: the next click is the app's own again
  click();
  assert.equal(prevented, 1);
  assert.equal(p.sent.filter((m) => m.data.vb === "picked").length, 1);
});
