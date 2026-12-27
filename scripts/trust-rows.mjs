// nations.json's games in the trust check's shape, by nation code.
import { API_SPORTS_CODE_BY_ID } from "./static-fixtures.mjs";
export const nationsRows = (doc) => [...(doc?.results ?? []), ...(doc?.fixtures ?? [])].map((r) => ({
  from: "nations", id: r.id, date: r.date, home: API_SPORTS_CODE_BY_ID[r.home?.id], away: API_SPORTS_CODE_BY_ID[r.away?.id],
  h: r.home?.score ?? null, a: r.away?.score ?? null, live: !!r.status?.live, tbc: false,
})).filter((g) => g.home && g.away);
