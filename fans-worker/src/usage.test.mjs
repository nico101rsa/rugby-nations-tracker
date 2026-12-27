import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import * as u from "./usage.js";
import { makeLimiter } from "./pulse.js";

function store() {
  const db = new DatabaseSync(":memory:");
  const sql = (q, ...p) => { const st = db.prepare(q); return /^\s*select/i.test(q) ? st.all(...p) : (st.run(...p), []); };
  u.init(sql);
  return sql;
}
const NOW = Date.parse("2027-02-05T21:00:00Z"), DAY = 86_400_000;
const id = (n) => n.toString(16).padStart(32, "0");
const batch = (n, over = {}) => ({ id: id(n), session: id(900 + n), version: "1.3.24", events: [{ n: "app_opened", p: { tab: "fixtures" }, ago: 4 }], ...over });
const deps = () => ({ allow: makeLimiter(u.SEND_RATE), count: u.makeDayCount() });
const post = (sql, body, over = {}, d = deps()) => u.handleUsage({ method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), ip: "1.2.3.4", agent: "iPhone", country: "GB", region: "England", now: NOW, ...over }, sql, d);
const all = (sql, from = "2020-01-01", to = "2099-01-01") => u.read(sql, { from, to }).batches;

test("a batch is kept as sent, with where it came from", async () => {
  const sql = store();
  assert.deepEqual(await post(sql, batch(1)), { status: 200, body: { ok: true } });
  const [r] = all(sql);
  assert.deepEqual({ ...r, phone: "" }, { day: "2027-02-05", at: NOW, phone: "", session: id(901), version: "1.3.24", country: "GB", region: "England", events: [{ n: "app_opened", p: { tab: "fixtures" }, ago: 4 }] });
});

test("the same batch sent twice counts once, midnight between them or not", async () => {
  const sql = store();
  await post(sql, batch(1)); await post(sql, batch(1)); await post(sql, batch(1), { now: NOW + 4 * 3600_000 });
  assert.equal(all(sql).length, 1);
});

test("a phone has one code in a day and another the next, and the address is nowhere", async () => {
  const sql = store();
  await post(sql, batch(1)); await post(sql, batch(2)); await post(sql, batch(3), { ip: "9.9.9.9" }); await post(sql, batch(4), { now: NOW + DAY });
  const by = Object.fromEntries(all(sql).map((r) => [r.session, r.phone]));
  assert.equal(by[id(901)], by[id(902)]);
  assert.notEqual(by[id(901)], by[id(903)]);
  assert.notEqual(by[id(901)], by[id(904)]);
  assert.equal(JSON.stringify([...sql("SELECT * FROM usage"), ...sql("SELECT * FROM usage_secret")]).includes("1.2.3.4"), false);
  assert.deepEqual(sql("SELECT day FROM usage_secret").map((r) => r.day), ["2027-02-06"], "yesterday's secret is gone");
});

test("only what the policy names is stored", () => {
  assert.deepEqual(store()("SELECT name FROM pragma_table_info('usage') ORDER BY cid").map((r) => r.name), ["day", "id", "at", "phone", "session", "version", "country", "region", "events"]);
});

test("the policy names this counter and how long it keeps things", () => {
  const policy = readFileSync(new URL("../../privacy.html", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(policy, /our own copy of the usage notes/i);
  assert.ok(policy.includes(`${u.KEEP_DAYS} days`));
});

test("rows older than the policy says are deleted by the day's first batch", async () => {
  const sql = store(), d = deps();
  await post(sql, batch(1), { now: NOW - (u.KEEP_DAYS + 1) * DAY }, d);
  await post(sql, batch(2), { now: NOW - (u.KEEP_DAYS - 1) * DAY }, d);
  await post(sql, batch(3), {}, d);
  assert.equal(all(sql).length, 2);
});

test("anything that isn't a batch is refused and stores nothing", async () => {
  const sql = store();
  const ev = (e) => batch(1, { events: [e] });
  for (const [bad, why] of [
    ["{", "not json"], [batch(1, { id: "nico" }), "id"], [batch(1, { session: 7 }), "session"], [batch(1, { version: "<b>" }), "version"],
    [batch(1, { events: [] }), "events"], [batch(1, { events: Array(101).fill({ n: "a", ago: 0 }) }), "events"],
    [ev({ n: "DROP TABLE", ago: 0 }), "event name"], [ev({ n: "a", p: { x: { deep: 1 } }, ago: 0 }), "event details"], [ev({ n: "a", ago: -1 }), "event time"], [ev({ n: "a" }), "event time"],
  ]) assert.deepEqual(await post(sql, bad), { status: 400, body: { error: why } });
  assert.equal((await post(sql, "x".repeat(u.MAX_BODY + 1))).status, 413);
  assert.equal(all(sql).length, 0);
});

test("a full day and a hammering address are refused", async () => {
  const sql = store();
  const full = { ...deps(), count: { now: () => u.MAX_BATCHES_A_DAY, add() {}, purgeDue: () => false } };
  assert.equal((await post(sql, batch(1), {}, full)).status, 429);
  const d = deps();
  for (let i = 0; i < u.SEND_RATE.votes; i++) assert.equal((await post(sql, batch(i), {}, d)).status, 200);
  assert.equal((await post(sql, batch(99), {}, d)).status, 429);
});

test("the day's count starts from the table after a restart, and again each day", async () => {
  const sql = store();
  await post(sql, batch(1)); await post(sql, batch(2));
  const c = u.makeDayCount();
  assert.equal(c.now(sql, NOW), 2);
  c.add();
  assert.equal(c.now(sql, NOW), 3);
  assert.equal(c.now(sql, NOW + DAY), 0);
});

test("pages follow on until the last, inside the days asked for", async () => {
  const sql = store();
  for (let i = 0; i < 25; i++) await post(sql, batch(i), { now: NOW - (i % 5) * DAY });
  const seen = [];
  let after = "";
  do {
    const p = u.read(sql, { from: "2027-02-02", to: "2027-02-05", after, limit: 6 });
    seen.push(...p.batches.map((b) => b.session));
    after = p.next;
  } while (after);
  assert.equal(seen.length, 20);
  assert.equal(new Set(seen).size, 20);
  assert.equal((await u.handleUsage({ method: "GET", query: { from: "x" } }, sql, deps())).status, 400);
});

// ---- who may read ---------------------------------------------------------------

const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
const pair = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
const other = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const getKeys = async () => ({ keys: [jwk] });
const good = { ...u.READER, exp: NOW / 1000 + 300, nbf: NOW / 1000 - 10 };
async function token(claims = good, { key = pair, head = { alg: "RS256", kid: "k1" } } = {}) {
  const text = `${b64(head)}.${b64(claims)}`;
  return `${text}.${Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, new TextEncoder().encode(text))).toString("base64url")}`;
}
const ask = (t) => u.checkToken(t, { getKeys, now: NOW });

test("the stats job's own token opens the door", async () => assert.equal(await ask(await token()), null));

test("no other token does", async () => {
  assert.equal(await ask(""), "no token");
  assert.equal(await ask("a.b.c"), "unreadable");
  assert.equal(await ask(await token({ ...good, repository_id: "1" })), "repository_id");
  assert.equal(await ask(await token({ ...good, repository_owner_id: "1" })), "repository_owner_id");
  assert.equal(await ask(await token({ ...good, aud: "https://github.com/nico101rsa" })), "aud");
  assert.equal(await ask(await token({ ...good, iss: "https://example.com" })), "iss");
  assert.equal(await ask(await token({ ...good, workflow_ref: good.workflow_ref.replace("main", "a-branch") })), "workflow_ref");
  assert.equal(await ask(await token({ ...good, exp: NOW / 1000 - 60 })), "expired");
  assert.equal(await ask(await token(good, { key: other })), "signature");
  assert.equal(await ask(await token(good, { head: { alg: "none", kid: "k1" } })), "algorithm");
  assert.equal(await ask(await token(good, { head: { alg: "RS256", kid: "k2" } })), "key");
  const [h, , s] = (await token()).split(".");
  assert.equal(await ask(`${h}.${b64({ ...good, exp: good.exp + 9999 })}.${s}`), "signature");
});
