// What the checks saw go wrong, kept in faults.json on the trust-log branch: one
// row per fault fans could see, with when it began and when it cleared. Only
// what a check measured. Cause, fix and
// guard are written elsewhere.
const day = (t) => new Date(t).toISOString().slice(0, 10);

// faults: [{ key, saw, area, since, cleared?, check }] -> the new list, or the
// same one when nothing changed.
export function addFaults(rows, faults) {
  const out = [...(rows ?? [])];
  let changed = false;
  for (const f of faults) {
    const id = `${day(f.since)} ${f.key}`, i = out.findIndex((r) => r.id === id);
    if (i < 0 && f.saw) { out.push({ id, saw: f.saw, area: f.area, check: f.check, since: new Date(f.since).toISOString(), cleared: f.cleared ? new Date(f.cleared).toISOString() : null }); changed = true; }
    else if (i >= 0 && f.cleared && !out[i].cleared) { out[i] = { ...out[i], cleared: new Date(f.cleared).toISOString() }; changed = true; }
  }
  return changed ? out.slice(-400) : rows ?? [];
}
