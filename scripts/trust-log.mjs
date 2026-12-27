// The trust record: a branch of its own, `trust-log`, so an hourly write starts
// no publish of the app's files and races no other job on main.
//
//   trust.json   the newest look, the open problems, a tally per day (trust-check-run.mjs)
//   faults.json  each fault fans could see (faults.mjs)
//   games.json   one row per Test the live check watched (live-check-run.mjs)
//
// Anyone can read it at raw.githubusercontent.com/nico101rsa/rugby-nations-tracker/trust-log/<file>;
// the scorecard and Claude's routines do.
export const LOG_BRANCH = "trust-log";

export async function readLog(gh, file) {
  try {
    const { content } = await gh.call("GET", `contents/${file}?ref=${LOG_BRANCH}`);
    return JSON.parse(Buffer.from(content, "base64").toString("utf8"));
  } catch (err) { if (/HTTP 404/.test(err.message)) return null; throw err; }
}

// files: { name: document }. The rest of the branch stays as it is. Two writers
// (the hourly check and a live run) can meet, so a lost race is tried again.
export async function writeLog(gh, files, message, { tries = 4, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const tree = Object.entries(files).map(([path, doc]) => ({ path, mode: "100644", type: "blob", content: JSON.stringify(doc, null, 1) + "\n" }));
  for (let i = 1; ; i++) {
    try {
      let parent = null;
      try { parent = (await gh.call("GET", `git/ref/heads/${LOG_BRANCH}`)).object.sha; } catch (err) { if (!/HTTP 404/.test(err.message)) throw err; }
      const base = parent ? (await gh.call("GET", `git/commits/${parent}`)).tree.sha : undefined;
      const t = await gh.call("POST", "git/trees", { base_tree: base, tree });
      const c = await gh.call("POST", "git/commits", { message, tree: t.sha, parents: parent ? [parent] : [] });
      if (parent) await gh.call("PATCH", `git/refs/heads/${LOG_BRANCH}`, { sha: c.sha });
      else await gh.call("POST", "git/refs", { ref: `refs/heads/${LOG_BRANCH}`, sha: c.sha });
      return c.sha;
    } catch (err) { if (i >= tries) throw err; await sleep(1500 * i); }
  }
}
