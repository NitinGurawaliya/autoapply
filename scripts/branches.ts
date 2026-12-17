import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The branch rules' one command (CLAUDE.md "Branches and worktrees"): what is live, what has not landed on main, and
 * which files two worktrees are both changing. Every session runs it when it starts and before it lands.
 *   npm run branches            report only, changes nothing
 *   npm run branches -- --clean also removes each worktree whose work is all on main and that holds nothing uncommitted
 *                               (a stray *.log aside), deletes its branch, and prunes entries whose folder is gone
 * The live folder, the worker's folder, the repo's own folder, the shared autoapply-main and the worktree it runs from
 * are never removed.
 */

const PROJECTS = "C:/Users/USER/Desktop/projects";
const LIVE = `${PROJECTS}/wingman-cloudflare`;
const WORKER = `${PROJECTS}/autoapply-worker`;
const KEEP = [LIVE, WORKER, `${PROJECTS}/autoapply`, `${PROJECTS}/autoapply-main`].map((p) => norm(p));
const CONTAINER = "wingman-naukri";

function norm(p: string) {
  return resolve(p).replace(/\\/g, "/").toLowerCase();
}

function git(args: string[], cwd = process.cwd(), keepLead = false): string {
  try {
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
    return keepLead ? out.trimEnd() : out.trim();
  } catch {
    return "";
  }
}

type Tree = { path: string; branch: string; head: string; gone: boolean };

function worktrees(): Tree[] {
  const out: Tree[] = [];
  let cur: Partial<Tree> = {};
  for (const line of git(["worktree", "list", "--porcelain"]).split("\n").concat("")) {
    if (line.startsWith("worktree ")) cur = { path: line.slice(9), branch: "(detached)", gone: false };
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace("refs/heads/", "");
    else if (line.startsWith("prunable")) cur.gone = true;
    else if (line === "" && cur.path) {
      out.push({ ...(cur as Tree), gone: cur.gone || !existsSync(cur.path) });
      cur = {};
    }
  }
  return out;
}

/** Commits on HEAD whose change is not on main (git cherry: a rebased or squashed copy on main counts as landed). */
function unlanded(head: string): string[] {
  return git(["cherry", "origin/main", head]).split("\n").filter((l) => l.startsWith("+ ")).map((l) => l.slice(2, 9));
}

/**
 * Uncommitted paths that really differ from main. A file whose content already equals main's is a stale copy, not work,
 * and a stray *.log (the stealthy Chrome leaves one) is not work either. Untracked folders count as one path.
 */
function uncommitted(path: string): string[] {
  return git(["status", "--porcelain"], path, true)
    .split("\n")
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, ""))
    .filter((f) => !/\.log$/.test(f))
    .filter((f) => f.endsWith("/") || !existsSync(join(path, f)) || git(["hash-object", join(path, f)]) !== git(["rev-parse", `origin/main:${f}`]));
}

/** Files a branch changed since it left main, leaving out those whose content now equals main's (landed another way). */
function changed(head: string): string[] {
  const base = git(["merge-base", "origin/main", head]);
  if (!base) return [];
  return git(["diff", "--name-only", base, head])
    .split("\n")
    .filter((f) => f && git(["rev-parse", `${head}:${f}`]) !== git(["rev-parse", `origin/main:${f}`]));
}

function short(sha: string) {
  return sha.slice(0, 7);
}

function container(): string {
  try {
    return execFileSync("docker", ["inspect", CONTAINER, "--format", "{{.Config.Image}} {{.State.Status}}"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
    }).trim();
  } catch {
    return "not running (or Docker is not answering)";
  }
}

/** Removes a worktree's folder without following a junction out of it (node_modules is often one). */
function removeTree(t: Tree) {
  for (const name of readdirSync(t.path)) {
    const p = join(t.path, name);
    if (lstatSync(p).isSymbolicLink()) execFileSync("cmd", ["/c", "rmdir", p.replace(/\//g, "\\")]);
  }
  git(["worktree", "remove", "--force", t.path]);
}

function main() {
  const clean = process.argv.includes("--clean");
  git(["fetch", "-q", "--prune", "origin"]);
  const mainSha = git(["rev-parse", "origin/main"]);
  console.log(`origin/main  ${short(mainSha)}  ${git(["log", "-1", "--format=%s", "origin/main"]).slice(0, 90)}\n`);

  const trees = worktrees();
  const here = norm(git(["rev-parse", "--show-toplevel"]));
  const live = trees.find((t) => norm(t.path) === norm(LIVE));
  const worker = trees.find((t) => norm(t.path) === norm(WORKER));
  const tag = (t?: Tree) => (!t ? "missing" : t.head === mainSha ? `${short(t.head)} = main` : `${short(t.head)} NOT main (${unlanded(t.head).length} unlanded)`);
  console.log("LIVE");
  console.log(`  website      ${tag(live)}`);
  console.log(`  apply worker ${tag(worker)}`);
  console.log(`  container    ${container()}  (main is ${short(mainSha)})\n`);

  const touched = new Map<string, string[]>();
  const removable: Tree[] = [];
  const rows: string[] = [];
  for (const t of trees) {
    if (t.gone) {
      rows.push(`  gone        ${t.path}`);
      continue;
    }
    const kept = KEEP.includes(norm(t.path)) || norm(t.path) === here;
    const commits = unlanded(t.head);
    const dirty = uncommitted(t.path);
    if (!commits.length && !dirty.length) {
      if (!kept) removable.push(t);
      continue;
    }
    const files = new Set([...(commits.length ? changed(t.head) : []), ...dirty]);
    for (const f of files) touched.set(f, [...(touched.get(f) ?? []), t.branch]);
    const when = git(["log", "-1", "--format=%cd", "--date=short", t.head]);
    rows.push(`  ${String(commits.length).padStart(2)} unlanded ${String(dirty.length).padStart(3)} uncommitted  ${when}  ${t.branch}  ${t.path}`);
  }

  console.log("NOT ON MAIN (each must land, be pushed as a backup branch, or be thrown away)");
  console.log(rows.length ? rows.join("\n") : "  nothing: every worktree's work is on main");

  const checkedOut = new Set(trees.map((t) => t.branch));
  const loose = git(["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n").filter((b) => b && !checkedOut.has(b));
  const looseLanded: string[] = [];
  const looseRows: string[] = [];
  for (const b of loose) {
    const n = unlanded(b).length;
    if (!n) looseLanded.push(b);
    else looseRows.push(`  ${String(n).padStart(2)} unlanded  ${git(["log", "-1", "--format=%cd", "--date=short", b])}  ${b}${git(["ls-remote", "--heads", "origin", b]) ? "  (backed up on GitHub)" : ""}`);
  }
  console.log("\nBRANCHES WITHOUT A WORKTREE, NOT ON MAIN");
  console.log(looseRows.length ? looseRows.join("\n") : "  none");

  const clashes = [...touched].filter(([, b]) => b.length > 1);
  console.log("\nFILES TWO WORKTREES ARE BOTH CHANGING (whoever lands second rebases and re-runs the checks)");
  console.log(clashes.length ? clashes.map(([f, b]) => `  ${f}  <-  ${b.join(", ")}`).join("\n") : "  none");

  const gone = trees.filter((t) => t.gone).length;
  console.log(
    `\nLANDED AND CLEAN: ${removable.length} worktree(s) and ${looseLanded.length} branch(es) can go${gone ? `, ${gone} entr${gone > 1 ? "ies" : "y"} point at deleted folders` : ""}`,
  );
  if (!clean) {
    if (removable.length || gone || looseLanded.length) console.log("  npm run branches -- --clean   removes them");
    return;
  }
  for (const t of removable) {
    removeTree(t);
    if (t.branch !== "(detached)") git(["branch", "-D", t.branch]);
    console.log(`  removed ${t.path} (${t.branch})`);
  }
  for (const b of looseLanded) if (b !== "main") git(["branch", "-D", b]);
  if (looseLanded.length) console.log(`  deleted ${looseLanded.length} landed branch(es) with no worktree`);
  git(["worktree", "prune"]);
  if (gone) console.log(`  pruned ${gone} dead entr${gone > 1 ? "ies" : "y"}`);
}

main();
