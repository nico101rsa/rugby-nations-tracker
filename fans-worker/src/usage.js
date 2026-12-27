// Our own usage counter: how many phones open the app, how often, and which
// parts get used. Nico, 23 Oct 2026: yes to "our own collector, sending the
// same events as Aptabase to a free Cloudflare store Nico owns, alongside
// Aptabase". Aptabase's free plan stops recording at 20,000 events a month;
// one November match week was 94,661, so the figures went blank from 21 Nov.
//
// Like pulse.js this is the rules and the storage with no Cloudflare in it,
// so `node --test` runs the lot against node:sqlite (usage.test.mjs).
//
//   checkBatch(input)           is this a batch we take? -> { ok, batch } | { ok:false, error }
//   init / keep / purge / read  the store, over sql(query, ...params) -> rows
//   handleUsage(req, sql, deps) the two routes, as { status, body }
//   checkToken(jwt, deps)       is this the app repo's own stats job?
//
// ONE REQUEST, NOT ONE PER EVENT. The free plan gives this Worker, the pulse
// and the match-day scheduler 100,000 requests a day BETWEEN THEM. So the
// phone notes its events in memory and sends them together: once a few
// seconds after opening and once on leaving (src/usage-counter.js in the app
// repo). It posts text/plain, so no preflight doubles the count. The busiest
// week so far (9 Nov 2026, 24,410 visits) comes to about 16,000 requests on
// its best day.
//
// WHAT A BATCH IS. { id, session, version, events: [{ n, p, ago }] }:
//   id       32 hex characters made up for this one batch, so a batch sent
//            twice counts once
//   session  32 hex characters, kept in the app's memory, new after an hour
//            without use
//   version  the app's version
//   events   the name, its details and how many seconds ago it happened. The
//            details are what Aptabase gets, the install number of a phone
//            that said yes to "Count this phone?" included
//
// WHAT IS KEPT. One row per batch: those four, the time, the country and
// region Cloudflare names, and a one-way code for the phone made from its
// address and a secret that changes every day (UTC) and is then deleted. So
// a phone counts once a day and can't be followed to the next one. The
// address itself is never stored. Rows go after KEEP_DAYS. privacy.html says
// exactly this; change the two together.
//
// WHO CAN READ IT. Only the app repo's stats job. It shows GitHub's own
// signed token for that job, so there is no password to keep or renew.

export const KEEP_DAYS = 90;
// Past this many batches in a day new ones are refused, so a flood here can't
// spend the allowance the pulse and "online now" share.
export const MAX_BATCHES_A_DAY = 40_000;
export const PAGE = 2000;
export const SEND_RATE = { votes: 60, perMs: 60_000 };
export const MAX_BODY = 16_000;
const MAX_EVENTS = 100;
const MAX_AGO_S = 24 * 3600;
const DAY_MS = 86_400_000;

const HEX32 = /^[a-f0-9]{32}$/;
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;

export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const cleanProps = (p) => {
  if (p == null) return {};
  if (typeof p !== "object" || Array.isArray(p)) return null;
  const out = {};
  const entries = Object.entries(p);
  if (entries.length > 12) return null;
  for (const [k, v] of entries) {
    if (!KEY.test(k)) return null;
    if (typeof v === "string") out[k] = v.slice(0, 120);
    else if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[k] = v;
    else if (v != null) return null;
  }
  return out;
};

export function checkBatch(input) {
  const bad = (error) => ({ ok: false, error });
  if (!input || typeof input !== "object") return bad("not a batch");
  if (!HEX32.test(String(input.id ?? ""))) return bad("id");
  if (!HEX32.test(String(input.session ?? ""))) return bad("session");
  if (typeof input.version !== "string" || !/^[0-9.]{0,16}$/.test(input.version)) return bad("version");
  if (!Array.isArray(input.events) || !input.events.length || input.events.length > MAX_EVENTS) return bad("events");
  const events = [];
  for (const e of input.events) {
    if (!e || typeof e !== "object" || !NAME.test(String(e.n ?? ""))) return bad("event name");
    const p = cleanProps(e.p);
    if (!p) return bad("event details");
    const ago = Number(e.ago);
    if (!Number.isFinite(ago) || ago < 0) return bad("event time");
    events.push({ n: e.n, p, ago: Math.min(MAX_AGO_S, Math.round(ago)) });
  }
  return { ok: true, batch: { id: input.id, session: input.session, version: input.version, events } };
}

// ---- the store ---------------------------------------------------------------

export function init(sql) {
  // Keyed by day first, so one day is one stretch: the ceiling, a page and
  // the clear-out all read only the rows they need, and no index is written.
  sql(`CREATE TABLE IF NOT EXISTS usage (
    day TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, phone TEXT NOT NULL,
    session TEXT NOT NULL, version TEXT NOT NULL, country TEXT NOT NULL,
    region TEXT NOT NULL, events TEXT NOT NULL, PRIMARY KEY (day, id)
  ) WITHOUT ROWID`);
  sql(`CREATE TABLE IF NOT EXISTS usage_secret (day TEXT NOT NULL PRIMARY KEY, secret TEXT NOT NULL) WITHOUT ROWID`);
}

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

// The day's secret, made on first use. Making a new one deletes the older.
export function daySecret(sql, day, rng = crypto) {
  const have = sql(`SELECT secret FROM usage_secret WHERE day = ?`, day)[0]?.secret;
  if (have) return have;
  const secret = hex(rng.getRandomValues(new Uint8Array(32)));
  sql(`DELETE FROM usage_secret`);
  sql(`INSERT INTO usage_secret (day, secret) VALUES (?, ?)`, day, secret);
  return secret;
}

export async function phoneCode(secret, ip, agent) {
  const bytes = new TextEncoder().encode(`${secret}|${ip}|${agent}`);
  return hex(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 24);
}

// True when the batch is in the store (now, or from an earlier send).
export function keep(sql, batch, { phone, country, region, now }) {
  const day = utcDay(now);
  // A send repeated across midnight has yesterday's row.
  if (sql(`SELECT id FROM usage WHERE day = ? AND id = ?`, utcDay(now - DAY_MS), batch.id).length) return true;
  sql(
    `INSERT INTO usage (day, id, at, phone, session, version, country, region, events)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, id) DO NOTHING`,
    day, batch.id, now, phone, batch.session, batch.version, country, region, JSON.stringify(batch.events),
  );
  return true;
}

export const purge = (sql, now) => sql(`DELETE FROM usage WHERE day < ?`, utcDay(now - KEEP_DAYS * DAY_MS));

// One page of the days [from, to], after the cursor "<day> <id>".
export function read(sql, { from, to, after = "", limit = PAGE }) {
  const [day = "", id = ""] = after.split(" ");
  const rows = sql(
    `SELECT day, id, at, phone, session, version, country, region, events FROM usage
     WHERE (day, id) > (?, ?) AND day >= ? AND day <= ? ORDER BY day, id LIMIT ?`,
    day || from, id, from, to, limit,
  );
  const last = rows.at(-1);
  return {
    batches: rows.map(({ id: _, events, ...r }) => ({ ...r, events: JSON.parse(events) })),
    next: rows.length === limit ? `${last.day} ${last.id}` : null,
  };
}

// How many batches today, remembered: counted once when the object wakes or
// the day turns, then added to.
export function makeDayCount() {
  let day = null, n = 0, purgedOn = null;
  return {
    now(sql, ms) {
      if (day !== utcDay(ms)) {
        day = utcDay(ms);
        n = Number(sql(`SELECT COUNT(*) AS n FROM usage WHERE day = ?`, day)[0]?.n) || 0;
      }
      return n;
    },
    add() { n += 1; },
    purgeDue(ms) {
      if (purgedOn === utcDay(ms)) return false;
      purgedOn = utcDay(ms);
      return true;
    },
  };
}

// ---- the routes ----------------------------------------------------------------

// POST /usage                      -> note a batch; answers { ok: true }
// GET  /usage?from=&to=&after=     -> a page of batches. index.js lets only
//                                     the stats job's token through to this.
export async function handleUsage({ method, body = "", ip = "", agent = "", country = "", region = "", query = {}, now = Date.now() }, sql, { allow, count }) {
  if (method === "GET") {
    const { from, to, after = "" } = query;
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!day.test(from ?? "") || !day.test(to ?? "") || (after && !/^\d{4}-\d{2}-\d{2} [a-f0-9]{32}$/.test(after))) return { status: 400, body: { error: "from, to or after" } };
    return { status: 200, body: read(sql, { from, to, after }) };
  }
  if (method !== "POST") return { status: 405, body: { error: "method" } };
  if (body.length > MAX_BODY) return { status: 413, body: { error: "too large" } };
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    return { status: 400, body: { error: "not json" } };
  }
  const checked = checkBatch(input);
  if (!checked.ok) return { status: 400, body: { error: checked.error } };
  if (!allow(ip, now)) return { status: 429, body: { error: "slow down" } };
  if (count.now(sql, now) >= MAX_BATCHES_A_DAY) return { status: 429, body: { error: "full for today" } };
  if (count.purgeDue(now)) purge(sql, now);
  const phone = await phoneCode(daySecret(sql, utcDay(now)), ip, agent);
  keep(sql, checked.batch, { phone, country: String(country).slice(0, 2), region: String(region).slice(0, 60), now });
  count.add();
  return { status: 200, body: { ok: true } };
}

// ---- who may read ----------------------------------------------------------------

// GitHub signs a token for a running job that names the repository, the
// branch and the workflow file. The ids are numbers, so a renamed or
// re-created repository can't stand in.
export const READER = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "rugby-tracker-fans",
  repository_id: "1289624393",
  repository_owner_id: "131452809",
  workflow_ref: "nico101rsa/rugby-nations-tracker-app/.github/workflows/stats-report.yml@refs/heads/main",
};
export const KEYS_URL = `${READER.iss}/.well-known/jwks`;

const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(unb64(s)));

// null when the token is good, else the reason. getKeys() -> { keys: [jwk] }.
export async function checkToken(jwt, { getKeys, now = Date.now() }) {
  try {
    const bits = String(jwt ?? "").split(".");
    if (bits.length !== 3) return "no token";
    const head = part(bits[0]), claims = part(bits[1]);
    if (head.alg !== "RS256") return "algorithm";
    for (const [k, want] of Object.entries(READER)) if (String(claims[k]) !== want) return k;
    const s = now / 1000;
    if (!(claims.exp > s - 30)) return "expired";
    if (claims.nbf != null && claims.nbf > s + 60) return "not yet valid";
    const jwk = (await getKeys()).keys?.find((k) => k.kid === head.kid && k.kty === "RSA");
    if (!jwk) return "key";
    const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, alg, false, ["verify"]);
    const good = await crypto.subtle.verify(alg, key, unb64(bits[2]), new TextEncoder().encode(`${bits[0]}.${bits[1]}`));
    return good ? null : "signature";
  } catch {
    return "unreadable";
  }
}
