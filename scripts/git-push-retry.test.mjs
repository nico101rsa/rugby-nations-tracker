import test from "node:test";
import assert from "node:assert/strict";
import { pushWithRetries, pushOutcome, PULL_REBASE } from "./git-push-retry.mjs";
import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const recorder = (failUntil) => {
  const cmds = [];
  let pushes = 0;
  return {
    cmds,
    run: (cmd) => {
      cmds.push(cmd);
      if (cmd === "git push" && ++pushes <= failUntil) throw new Error("failed to push some refs");
    },
  };
};

test("a push that lands first time does not rebase", () => {
  const r = recorder(0);
  assert.equal(pushWithRetries({ run: r.run }), true);
  assert.deepEqual(r.cmds, ["git push"]);
});

test("a lost race is rebased and retried", () => {
  const r = recorder(1);
  assert.equal(pushWithRetries({ run: r.run }), true);
  assert.deepEqual(r.cmds, ["git push", PULL_REBASE, "git push"]);
});

test("a SECOND lost race is retried too — the case that killed run 4349", () => {
  const r = recorder(2);
  assert.equal(pushWithRetries({ run: r.run }), true);
  assert.equal(r.cmds.filter((c) => c === "git push").length, 3);
});

test("gives up quietly rather than throwing, so the caller can carry on", () => {
  const r = recorder(Infinity);
  const logged = [];
  assert.equal(pushWithRetries({ run: r.run, log: (m) => logged.push(m) }), false);
  assert.equal(r.cmds.filter((c) => c === "git push").length, 4);
  assert.match(logged[0], /stays local/);
});

test("a failing pull that left no rebase behind (a fetch race) does not abort the remaining attempts", () => {
  const cmds = [];
  let pushes = 0;
  const run = (cmd) => {
    cmds.push(cmd);
    if (cmd === PULL_REBASE) throw new Error("rebase raced too");
    if (cmd === "git rebase --abort") throw new Error("fatal: No rebase in progress?");
    if (cmd === "git push" && ++pushes <= 2) throw new Error("failed to push some refs");
  };
  assert.equal(pushWithRetries({ run }), true);
  assert.equal(cmds.filter((c) => c === "git push").length, 3);
  assert.ok(!cmds.some((c) => c.startsWith("git reset")), "a race is not a conflict: nothing is dropped");
});

test("a CONFLICTING rebase is aborted and this pass's commit dropped, so the checkout is never left mid-rebase", () => {
  const cmds = [];
  const logged = [];
  const run = (cmd) => {
    cmds.push(cmd);
    if (cmd === "git push") throw new Error("failed to push some refs");
    if (cmd === PULL_REBASE) throw new Error("CONFLICT (content): Merge conflict in standings.json");
  };
  assert.equal(pushWithRetries({ run, log: (m) => logged.push(m) }), false);
  assert.deepEqual(cmds, ["git push", PULL_REBASE, "git rebase --abort", "git reset --keep @{u}"]);
  assert.match(logged[0], /next pass rebuilds/);
});

test("a conflict whose reset git refuses keeps the commit local and stops trying", () => {
  const cmds = [];
  const logged = [];
  const run = (cmd) => {
    cmds.push(cmd);
    if (cmd === "git push") throw new Error("failed to push some refs");
    if (cmd === PULL_REBASE) throw new Error("CONFLICT");
    if (cmd.startsWith("git reset")) throw new Error("error: Entry 'nations.json' not uptodate. Cannot merge.");
  };
  assert.equal(pushWithRetries({ run, log: (m) => logged.push(m) }), false);
  assert.equal(cmds.filter((c) => c === "git push").length, 1);
  assert.match(logged[0], /stays local/);
});

// The real thing, against real git: two writers of one derived file, the
// second one's rebase conflicts. Afterwards the second checkout must be on
// its branch, level with origin, and able to publish its next pass.
test("real git: after a conflict the next pass publishes on top of the other writer", () => {
  const root = mkdtempSync(join(tmpdir(), "push-retry-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_NOSYSTEM: "1", HOME: root };
  const sh = (cwd, cmd) => execSync(cmd, { cwd, env, stdio: "pipe" }).toString().trim();
  try {
    sh(root, "git init -q --bare -b main origin.git");
    sh(root, "git clone -q origin.git a");
    writeFileSync(join(root, "a", "standings.json"), '{\n  "updatedAt": "t0"\n}\n');
    writeFileSync(join(root, "a", "nations.json"), "n0\n");
    sh(join(root, "a"), "git add -A && git commit -qm base && git push -q origin main");
    sh(root, "git clone -q origin.git b");
    const b = join(root, "b");

    // Writer A (team-events) lands first; writer B (the burst) changed the same line.
    writeFileSync(join(root, "a", "standings.json"), '{\n  "updatedAt": "tA"\n}\n');
    sh(join(root, "a"), "git commit -qam A && git push -q origin main");
    writeFileSync(join(b, "standings.json"), '{\n  "updatedAt": "tB"\n}\n');
    sh(b, "git commit -qam B");
    // An uncommitted file another step wrote, which upstream did not touch, survives.
    writeFileSync(join(b, "nations.json"), "n-fresh\n");

    const logged = [];
    const ok = pushWithRetries({ run: (cmd) => sh(b, cmd), log: (m) => logged.push(m) });
    assert.equal(ok, false);
    assert.match(logged[0], /next pass rebuilds/);
    assert.ok(!existsSync(join(b, ".git", "rebase-merge")) && !existsSync(join(b, ".git", "rebase-apply")), "not mid-rebase");
    assert.equal(sh(b, "git rev-parse HEAD"), sh(b, "git rev-parse @{u}"), "level with origin");
    assert.equal(readFileSync(join(b, "standings.json"), "utf8"), '{\n  "updatedAt": "tA"\n}\n');
    assert.equal(readFileSync(join(b, "nations.json"), "utf8"), "n-fresh\n", "uncommitted work kept");

    // The next pass: rebuild, commit, push — it lands.
    writeFileSync(join(b, "standings.json"), '{\n  "updatedAt": "tB2"\n}\n');
    sh(b, "git commit -qam B2");
    assert.equal(pushWithRetries({ run: (cmd) => sh(b, cmd), log: () => {} }), true);
    assert.equal(sh(root, "git --git-dir origin.git show main:standings.json"), '{\n  "updatedAt": "tB2"\n}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pushOutcome tells a conflict from a lost race, and push-data exits red only on the lost race", async () => {
  const { pushOutcome } = await import("./git-push-retry.mjs");
  const { exitCodeFor } = await import("./push-data.mjs");
  const conflict = (cmd) => {
    if (cmd === "git push") throw new Error("failed to push some refs");
    if (cmd === PULL_REBASE) throw new Error("CONFLICT");
  };
  const quiet = () => {};
  assert.equal(pushOutcome({ run: () => {}, log: quiet }), "pushed");
  assert.equal(pushOutcome({ run: conflict, log: quiet }), "dropped");
  assert.equal(pushOutcome({ run: (c) => { if (c.startsWith("git reset")) throw new Error("refused"); conflict(c); }, log: quiet }), "kept");
  assert.equal(pushOutcome({ run: (c) => { if (c === "git push") throw new Error("rejected"); }, log: quiet }), "lost");
  assert.deepEqual(["pushed", "dropped", "kept", "lost"].map(exitCodeFor), [0, 0, 0, 1]);
});

test("refresh-data's final push goes through push-data, not a bare rebase that exits red on a conflict", () => {
  const yml = readFileSync(new URL("../.github/workflows/refresh-data.yml", import.meta.url), "utf8");
  assert.match(yml, /node scripts\/push-data\.mjs/);
  assert.doesNotMatch(yml, /git pull --rebase --autostash && git push/);
});

// The runner has no git identity until refresh-data.yml's last step, and the
// burst pushes long before it. A rebase replays the pass's commit, so it needs
// a committer: without one it died ("Committer identity unknown"), was read as
// a conflict and the pass was dropped, on a race that conflicted with nothing.
// Mon 16 Nov 2026 (Sydney): one pass lost mid-game in Scotland v Australia,
// then three in a row. `user.useConfigOnly` stops git guessing an identity
// from the machine, which is what the runner's empty user name amounts to.
test("real git: a lost race with no conflict is rebased and pushed on a checkout that has no git identity", () => {
  const root = mkdtempSync(join(tmpdir(), "push-ident-"));
  const base = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: root };
  for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) delete base[k];
  const named = { ...base, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cwd, cmd, env = base) => execSync(cmd, { cwd, env, stdio: "pipe" }).toString().trim();
  try {
    sh(root, "git init -q --bare -b main origin.git");
    sh(root, "git clone -q origin.git a");
    writeFileSync(join(root, "a", "nations.json"), "n0\n");
    writeFileSync(join(root, "a", "news-pool.json"), "p0\n");
    sh(join(root, "a"), "git add -A && git commit -qm base && git push -q origin main", named);
    sh(root, "git clone -q origin.git b");
    const b = join(root, "b");
    sh(b, "git config user.useConfigOnly true");

    // Another job lands a different file; the burst committed the way it does, with -c.
    writeFileSync(join(root, "a", "news-pool.json"), "p1\n");
    sh(join(root, "a"), "git commit -qam pool && git push -q origin main", named);
    writeFileSync(join(b, "nations.json"), "n-live\n");
    sh(b, 'git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit -qam live');

    const logged = [];
    assert.equal(pushWithRetries({ run: (cmd) => sh(b, cmd), log: (m) => logged.push(m) }), true, logged.join("; "));
    assert.deepEqual(logged, []);
    assert.equal(sh(root, "git --git-dir origin.git show main:nations.json"), "n-live");
    assert.equal(sh(root, "git --git-dir origin.git show main:news-pool.json"), "p1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the bursts commit with the identity the rebase carries, from one place", () => {
  for (const f of ["scripts/refresh.mjs", "scripts/fixtures-burst.mjs"]) {
    const src = readFileSync(f, "utf8");
    assert.match(src, /git \$\{BOT_IDENTITY\} commit/, f);
    assert.doesNotMatch(src, /git pull --rebase/, f);
  }
});

// ---- with real repositories ------------------------------------------------------
//
// Australia v New Zealand, Sat 17 Oct 2026: a burst starts on an old commit with
// headlines waiting, uncommitted, in nations.json; the run before it has just
// published both files. Until 27 Dec 2026 its commit stayed local and conflicted
// on every pass, and phones got no score for 74 minutes.

function twoClones() {
  const root = mkdtempSync(join(tmpdir(), "burst-"));
  const run = (cwd) => (cmd) => execSync(cmd, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const id = `git config user.name t && git config user.email t@t`;
  run(root)("git init -q --bare -b main origin.git && git clone -q origin.git other 2>&1 && git clone -q origin.git burst 2>&1");
  const other = run(join(root, "other")), burst = run(join(root, "burst"));
  const put = (who, file, text) => writeFileSync(join(root, who, file), text);
  other(`git checkout -q -b main; ${id}`);
  put("other", "nations.json", "news 1\n"); put("other", "fixtures.json", "62' 14-43\n");
  other("git add -A && git commit -qm start && git push -q -u origin main");
  burst(`git pull -q origin main && git checkout -q main; git branch -q -u origin/main; ${id}`);
  return { other, burst, put, onMain: (file) => { other("git pull -q"); return readFileSync(join(root, "other", file), "utf8"); }, at: (file) => readFileSync(join(root, "burst", file), "utf8") };
}

test("a burst that starts behind main, with another step's file uncommitted, publishes from its second pass on", () => {
  const w = twoClones();
  w.put("other", "fixtures.json", "66' 14-43\n"); w.put("other", "nations.json", "news 2\n");
  w.other("git commit -qam 'the run before' && git push -q");
  w.put("burst", "nations.json", "news 3, not committed\n");
  const pass = (text) => {
    w.put("burst", "fixtures.json", text);
    w.burst("git add fixtures.json && git commit -qm pass");
    return pushOutcome({ run: w.burst, log: () => {} });
  };
  assert.equal(pass("67' 14-43\n"), "dropped");
  assert.equal(w.at("nations.json"), "news 2\n", "main's copy of a file both changed");
  assert.equal(pass("70' 21-43\n"), "pushed");
  assert.equal(w.onMain("fixtures.json"), "70' 21-43\n");
});

test("an uncommitted file main did not touch is carried over the conflict", () => {
  const w = twoClones();
  w.put("other", "fixtures.json", "66' 14-43\n");
  w.other("git commit -qam 'the run before' && git push -q");
  w.put("burst", "nations.json", "news 3, not committed\n");
  w.put("burst", "fixtures.json", "67' 14-43\n");
  w.burst("git add fixtures.json && git commit -qm pass");
  assert.equal(pushOutcome({ run: w.burst, log: () => {} }), "dropped");
  assert.equal(w.at("nations.json"), "news 3, not committed\n");
});
