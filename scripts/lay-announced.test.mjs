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

test("layAnnounced: an edit to the table takes on the next pass (moved, deleted, added)", () => {
  const laid = layAnnounced(file(), opts);
  const moved = { ...seed, id: "seed-2027-07-17-nzl-rsa", date: "2027-07-17T07:05:00.000Z" };
  const afterMove = layAnnounced(laid, { ...opts, announced: [moved] });
  assert.deepEqual(afterMove.teams.RSA.next.map((e) => e.id), [moved.id, opener.id], "the old date is gone, not kept beside the new");
  const afterDelete = layAnnounced(laid, { ...opts, announced: [] });
  assert.deepEqual(afterDelete.teams.RSA.next.map((e) => e.id), [opener.id]);
  const afterAdd = layAnnounced(laid, { ...opts, announced: [seed, moved] });
  assert.deepEqual(afterAdd.teams.RSA.next.map((e) => e.id), [seed.id, moved.id, opener.id]);
});

test("a hand-entered date beats the vendor's on a team's list, while the seed stands", () => {
  const file = { updatedAt: "x", teams: {
    IRE: { next: [{ id: 17537422, date: "2027-02-06T20:10:00.000Z", league: "Six Nations", opponent: "England", opponentCode: "ENG", tracked: true, homeAway: "H" }] },
    ENG: { next: [{ id: 17537422, date: "2027-02-06T20:10:00.000Z", league: "Six Nations", opponent: "Ireland", opponentCode: "IRE", tracked: true, homeAway: "A" }] },
  } };
  const seeded = [{ id: "seed-6n2027-ire-eng", date: "2027-02-05T20:10:00Z", timeTBC: true, seeded: true, home: { code: "IRE" }, away: { code: "ENG" } }];
  const opts = { now: Date.parse("2026-12-04T00:00:00Z"), announced: [], table: {} };
  const out = layAnnounced(file, { ...opts, seeded });
  for (const code of ["IRE", "ENG"]) {
    assert.equal(out.teams[code].next[0].date, "2027-02-05T20:10:00.000Z", code);
    assert.equal(out.teams[code].next[0].timeTBC, true);
    assert.equal(out.teams[code].next[0].id, 17537422, "the vendor's row, with the union's date");
  }
  // In step afterwards, and untouched once ESPN has published (no seed left).
  assert.equal(layAnnounced(out, { ...opts, seeded }), null);
  assert.equal(layAnnounced(file, { ...opts, seeded: [] }), null);
  // The reverse fixture a fortnight later is another game.
  const far = [{ ...seeded[0], date: "2027-02-20T20:10:00Z" }];
  assert.equal(layAnnounced(file, { ...opts, seeded: far }), null);
});
