import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { layAnnounced } from "./lay-announced.mjs";

const NOW = Date.parse("2026-12-04T00:00:00Z");
const seed = {
  id: "seed-2027-07-10-nzl-rsa", date: "2027-07-10T07:05:00.000Z", timeTBC: true,
  home: { code: "NZL", name: "New Zealand", tracked: true }, away: { code: "RSA", name: "South Africa", tracked: true },
  comp: { key: "trc-2027", label: "TRC '27", kind: "competition" }, venue: null, seeded: true, announced: true,
};
const opener = { id: 16248083, date: "2027-10-03T03:45:00.000Z", league: "World Cup, Pool B", opponent: "Italy", opponentCode: "ITA", tracked: true, homeAway: "H", us: null, them: null, result: null };
const file = () => ({ updatedAt: "2026-12-02T22:13:51.176Z", source: "x", teams: { RSA: { last: [{ id: 1 }], next: [opener] }, ENG: { last: [], next: [] } } });
const opts = { now: NOW, table: {}, announced: [seed] };

test("layAnnounced: the announced game goes in ahead of the World Cup opener; last, updatedAt and other teams are untouched", () => {
  const input = file();
  const out = layAnnounced(input, opts);
  assert.deepEqual(out.teams.RSA.next.map((e) => e.id), [seed.id, opener.id]);
  assert.deepEqual(out.teams.RSA.last, [{ id: 1 }]);
  assert.deepEqual(out.teams.ENG, { last: [], next: [] });
  assert.equal(out.updatedAt, input.updatedAt);
  assert.deepEqual(input, file(), "input not mutated");
});

test("layAnnounced: a second pass changes nothing, and so writes nothing", () => {
  assert.equal(layAnnounced(layAnnounced(file(), opts), opts), null);
  assert.equal(layAnnounced(file(), { ...opts, announced: [] }), null);
  assert.equal(layAnnounced(null, opts), null);
});

test("layAnnounced: a row comes back out once its day has passed", () => {
  const laid = layAnnounced(file(), opts);
  const later = layAnnounced(laid, { ...opts, now: Date.parse("2027-07-11T00:00:00Z") });
  assert.deepEqual(later.teams.RSA.next.map((e) => e.id), [opener.id]);
});

test("the rebuild workflow lays the announced games and commits team-events.json with the rest", async () => {
  const yml = await readFile(new URL("../.github/workflows/fixtures-rebuild.yml", import.meta.url), "utf8");
  assert.match(yml, /node scripts\/lay-announced\.mjs/);
  assert.match(yml, /git add fixtures\.json calendar team-events\.json/);
  assert.ok(yml.includes("- scripts/lay-announced.mjs"));
});
