// The cron Worker mirrors refresh-data.yml's timers, and the two hosts number
// weekdays differently: GitHub 0 = Sunday to 6 = Saturday, Cloudflare 1 =
// Sunday to 7 = Saturday. "6", copied across, ran the Saturday match timer every
// Friday from July 2026 to 2 Jan 2027 (about 208 runs on Fridays, 105 on
// Saturdays) with every check green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const uncommented = read("worker/wrangler.jsonc").replace(/^\s*\/\/.*$/gm, "");
const worker = JSON.parse(uncommented).triggers.crons;
const github = [...read(".github/workflows/refresh-data.yml").matchAll(/^\s*- cron: "([^"]+)"/gm)].map((m) => m[1]);

test("the Worker's crons name their weekdays", () => {
  for (const cron of worker) assert.doesNotMatch(cron.split(" ")[4], /\d/, `${cron}: write SUN to SAT`);
});

test("the Worker and refresh-data.yml fire on the same days and times", () => {
  const named = github.map((cron) => {
    const fields = cron.split(" ");
    return [...fields.slice(0, 4), fields[4].replace(/\d/g, (d) => DAYS[d % 7])].join(" ");
  });
  assert.deepEqual([...worker].sort(), named.sort());
});
