// A model that takes the request and never answers (18-29 Dec 2026: fifteen
// editions lost, each to one unanswered call). Real sockets, short limits.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { geminiCall, geminiUsage, resetGeminiUsage } from "./generate-digests.mjs";

const answer = (text) => JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] });

// Plays one step per request: "hang", "drop", "half" (headers, then silence),
// a status number, or text to answer with. The last step repeats.
async function withServer(steps, run) {
  const models = [];
  const server = createServer((req, res) => {
    const step = steps[Math.min(models.length, steps.length - 1)];
    models.push(req.url.match(/models\/([^:]+):/)[1]);
    if (step === "hang") return;
    if (step === "drop") return void req.socket.destroy();
    if (step === "half") return void (res.writeHead(200), res.write("{"));
    if (typeof step === "number") return void (res.writeHead(step), res.end("busy"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(answer(step));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const waits = [];
  try {
    const call = (prompt = "p") => geminiCall("key", prompt, {
      fetchFn: (url, init) => fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, init),
      wait: async (ms) => void waits.push(ms),
      answerMs: 150,
    });
    return await run({ call, models, waits });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

beforeEach(() => resetGeminiUsage());

for (const fault of ["hang", "drop", "half"]) {
  test(`geminiCall: one ${fault} is tried again and the edition is written`, () =>
    withServer([fault, "edition"], async ({ call, models, waits }) => {
      assert.equal(await call(), "edition");
      assert.equal(models.length, 2);
      assert.equal(models[0], models[1], "the same model first");
      assert.ok(waits.includes(15000), "after a pause");
      assert.equal(geminiUsage().totalRejections, 1, "and the run report counts it");
    }));
}

test("geminiCall: 503, then silence, the shape of 28 Dec 2026", () =>
  withServer([503, "hang", "edition"], async ({ call }) => assert.equal(await call(), "edition")));

test("geminiCall: a model silent twice hands over to the next, which later calls start with", () =>
  withServer(["hang", "hang", "one", "two"], async ({ call, models }) => {
    assert.equal(await call(), "one");
    assert.notEqual(models[2], models[0]);
    assert.equal(await call(), "two");
    assert.equal(models[3], models[2]);
  }));

test("geminiCall: a service that is down costs four tries, not the whole ladder", () =>
  withServer(["hang"], async ({ call, models }) => {
    await assert.rejects(call(), /no answer/);
    assert.equal(models.length, 4);
  }));

test("geminiCall: a refusal that waiting can't mend still fails at once", () =>
  withServer([400], async ({ call, models }) => {
    await assert.rejects(call(), /400: busy/);
    assert.equal(models.length, 1);
  }));
