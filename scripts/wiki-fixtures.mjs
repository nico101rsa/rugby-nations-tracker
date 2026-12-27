// The games as Wikipedia has them: a source that shares nothing with ESPN,
// api-sports or SportsAPI Pro, and is edited by people who watched the game.
//
// WHY. Every feed here comes from a vendor, and vendors fail together: on 4 Dec
// 2026 none listed the games of July to September 2027, and until 27 Dec 2026
// nothing on Actions compared a kickoff, a home side or a final score with
// anything outside the pipeline. The fixtures review of 4 Dec asked for this
// reader ("a weekly job on Actions that reads a second source"). The trust
// check (trust-check.mjs) runs it.
//
// It is a LEAD, never published: a difference is raised for Claude to settle
// from the union's own page. Facts only (who, when, the score); no text of
// Wikipedia's is kept.
//
//   node scripts/wiki-fixtures.mjs            prints what each page yields

import { CODE_NAMES } from "./fetch-espn-fixtures.mjs";

const API = "https://en.wikipedia.org/w/api.php";
const AGENT = { "user-agent": "rugby-nations-tracker (github.com/nico101rsa/rugby-nations-tracker)" };

// The season pages worth asking for in a year. A title that doesn't exist (yet)
// is skipped, so next year's can stand here before anyone writes them.
export const pagesFor = (year) => [
  `${year} Six Nations Championship`,
  `${year} Rugby Championship`,
  `${year} Nations Championship`,
  `${year} Pacific Nations Cup`,
  `${year} Men's Rugby World Cup`,
  ...["A", "B", "C", "D", "E", "F"].map((p) => `${year} Men's Rugby World Cup Pool ${p}`),
  `${year} Men's Rugby World Cup knockout stage`,
  `${year} mid-year rugby union tests`,
  `${year} end-of-year rugby union internationals`,
  `${year} Rugby World Cup warm-up matches`,
];

const CODE_BY_NAME = Object.fromEntries(Object.entries(CODE_NAMES).map(([c, n]) => [n.toLowerCase(), c]));

// {{ru|FRA}}, {{ru-rt|France}}, {{flagicon|FRA}} [[France national rugby union team|France]]
export function teamCode(text) {
  const t = String(text ?? "");
  for (const m of t.matchAll(/\{\{\s*(?:ru|ru-rt|rut|ru-big|flagicon|flag|flagu|fb|rugby)[^|{}]*\|\s*([^|{}]+)/gi)) {
    const v = m[1].trim();
    if (CODE_NAMES[v.toUpperCase()]) return v.toUpperCase();
    if (CODE_BY_NAME[v.toLowerCase()]) return CODE_BY_NAME[v.toLowerCase()];
  }
  const plain = t.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^{}]*\}\}/g, "").replace(/'''?/g, "").trim();
  return CODE_BY_NAME[plain.toLowerCase()] ?? null;
}

const ZONES = { UTC: 0, GMT: 0, WET: 0, BST: 1, IST: 1, WEST: 1, CET: 1, CEST: 2, SAST: 2, JST: 9, AWST: 8, ACST: 9.5, ACDT: 10.5, AEST: 10, AEDT: 11, NZST: 12, NZDT: 13, FJT: 12, ART: -3, EST: -5, EDT: -4, CDT: -5, CST: -6, MDT: -6, PDT: -7 };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const clean = (s) => String(s ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[\s\S]*?(?:<\/ref>|\/>)/gi, "").replace(/&nbsp;|\u00a0/g, " ").trim();

// The day (local to the ground) and, where a time and its zone are given, the
// kickoff in UTC.
export function whenOf(date, time) {
  const d = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/.exec(clean(date)) ?? null;
  const iso = /(\d{4})\|(\d{1,2})\|(\d{1,2})/.exec(clean(date));
  const [y, m, day] = d && MONTHS.includes(d[2].toLowerCase()) ? [+d[3], MONTHS.indexOf(d[2].toLowerCase()), +d[1]] : iso ? [+iso[1], +iso[2] - 1, +iso[3]] : [];
  if (!y) return null;
  const local = Date.UTC(y, m, day);
  const out = { day: new Date(local).toISOString().slice(0, 10), at: null };
  const t = clean(time), hm = /(\d{1,2})[:.](\d{2})/.exec(t);
  if (!hm) return out;
  const utc = /UTC\s*([+\u2212\u2013-])\s*(\d{1,2})(?::(\d{2}))?/i.exec(t);
  const named = Object.keys(ZONES).find((z) => new RegExp(`\\b${z}\\b`).test(t));
  const off = utc ? (utc[1] === "+" ? 1 : -1) * (+utc[2] + +(utc[3] ?? 0) / 60) : named != null ? ZONES[named] : null;
  if (off == null) return out;
  const pm = /p\.?m/i.test(t) && +hm[1] < 12 ? 12 : 0;
  out.at = new Date(local + ((+hm[1] + pm) * 60 + +hm[2] - off * 60) * 60000).toISOString();
  return out;
}

// The parameters of one template, split at its own level only.
function params(body) {
  const out = {};
  let depth = 0, from = 0;
  const parts = [];
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === "{{" || two === "[[") { depth++; i++; } else if (two === "}}" || two === "]]") { depth--; i++; } else if (body[i] === "|" && depth === 0) { parts.push(body.slice(from, i)); from = i + 1; }
  }
  parts.push(body.slice(from));
  for (const p of parts) { const eq = p.indexOf("="); if (eq > 0) out[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim(); }
  return out;
}

// Wikitext -> [{ day, at, home, away, h, a }]: every match box naming two nations
// we know, a missing score as null.
export function gamesFrom(wikitext) {
  const text = String(wikitext ?? ""), out = [];
  for (const m of text.matchAll(/\{\{\s*(?:#invoke:\s*)?rugby ?box/gi)) {
    let depth = 0, end = m.index;
    for (; end < text.length; end++) {
      if (text.startsWith("{{", end)) { depth++; end++; } else if (text.startsWith("}}", end)) { depth--; end++; if (!depth) break; }
    }
    const p = params(text.slice(m.index + 2, end - 1));
    const home = teamCode(p.home ?? p.team1), away = teamCode(p.away ?? p.team2), when = whenOf(p.date, p.time);
    if (!home || !away || home === away || !when) continue;
    const s = /(\d{1,3})\s*[\u2013\u2212-]\s*(\d{1,3})/.exec(clean(p.score));
    out.push({ ...when, home, away, h: s ? +s[1] : null, a: s ? +s[2] : null });
  }
  return out;
}

// Every page in as few requests as Wikipedia allows (50 titles each).
export async function fetchWikiGames(years, { get = async (url) => { const r = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`Wikipedia HTTP ${r.status}`); return r.json(); }, log = () => {} } = {}) {
  const titles = years.flatMap(pagesFor), out = new Map();
  for (let i = 0; i < titles.length; i += 50) {
    const url = `${API}?action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(titles.slice(i, i + 50).join("|"))}`;
    for (const page of (await get(url)).query?.pages ?? []) {
      if (page.missing) continue;
      const games = gamesFrom(page.revisions?.[0]?.slots?.main?.content);
      log(`${page.title}: ${games.length} games, ${games.filter((g) => g.at).length} with a time, ${games.filter((g) => g.h != null).length} with a score`);
      for (const g of games) out.set(`${g.day} ${g.home}-${g.away}`, { ...g, page: page.title });
    }
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

if (process.argv[1]?.endsWith("wiki-fixtures.mjs")) {
  const years = process.argv.slice(2).map(Number).filter(Boolean);
  const games = await fetchWikiGames(years.length ? years : [2026, 2027], { log: console.log });
  for (const g of games) console.log(`${g.day} ${g.at?.slice(11, 16) ?? "--:--"} ${g.home} ${g.h ?? ""}-${g.a ?? ""} ${g.away}`);
}
