/**
 * The people of the fake GitHub, where the app is installed for them, and the repositories they choose from. All dates
 * are counted back from the start of the run, so "2 hours ago" stays true.
 */
import { lines, makeRepository, noise, REPOSITORIES } from "./fixtures.mjs";

const HOUR = 3_600_000;
const START = Date.now();
export const ago = (hours) => new Date(START - hours * HOUR).toISOString();

/** `octocat` has everything, `mira-k` a little of her own, `newcomer` has not installed the app. */
export const USERS = {
  octocat: { id: 583231, login: "octocat" },
  "mira-k": { id: 42007, login: "mira-k" },
  newcomer: { id: 99001, login: "newcomer" },
};

const LONG_TITLE =
  "Rotate refresh tokens on every use, end the whole family when an old one comes back, and write down which device it " +
  "was, so that support can tell people what happened";

/** Lines the Mock provider reports, by severity: each pull request gets other ones. */
const PROBLEMS = [
  "  const rows = await db.query(`SELECT id FROM projects WHERE owner = '${owner}'`);",
  "  element.innerHTML = project.name;",
  "  const key = createHash('sha1').update(project.id).digest('hex');",
  "  try { await save(project); } catch (error) {}",
  "  projects.forEach(async (project) => { await save(project); });",
  "  const copy = JSON.parse(JSON.stringify(project));",
  "  if (project.owner == owner) return project;",
  "  var total = projects.length;",
  "  console.log('project', project.id);",
  "  // TODO: page through the rest",
  "  return eval(project.formula);",
];

function projectChange(number) {
  // Every fifth one is clean; the others have one to four problems.
  const count = number % 5 === 0 ? 0 : 1 + (number % 4);
  const problems = Array.from({ length: count }, (_, index) => PROBLEMS[(number * 3 + index * 4) % PROBLEMS.length]);
  const before = lines("import { db } from '../db';", "", "export async function work(owner, project, projects, element) {", "  return project;", "}");
  const after = before.replace("  return project;\n", `${problems.map((line) => `${line}\n`).join("")}  return project ?? null;\n`);
  return { path: `src/routes/step-${number}.ts`, before, after };
}

const TOPICS = ["Page the list of projects", "Cache the member count", "Move the export to a worker", "Read the owner from the session", "Show archived projects", "Update the schema"];
const AUTHORS = ["mira-k", "octocat", "jonas", "dependabot[bot]"];

/** 80 pull requests: more than one page of open ones, and some of every other kind. */
const projectPulls = Array.from({ length: 80 }, (_, index) => {
  const number = 418 - index;
  const closed = index % 10 === 6;
  const merged = index % 10 === 7;
  return {
    number,
    title: index === 1 ? LONG_TITLE : `${TOPICS[index % TOPICS.length]}${index < TOPICS.length ? "" : `, part ${Math.floor(index / TOPICS.length) + 1}`}`,
    author: AUTHORS[index % AUTHORS.length],
    draft: index % 9 === 3,
    state: closed || merged ? "closed" : "open",
    mergedAt: merged ? ago(index * 7 + 1) : null,
    updatedAt: ago(index * 7 + 2),
    files: [projectChange(number)],
  };
});

const small = (name, hours, description) =>
  makeRepository({
    owner: "e2e-public",
    name,
    description,
    pushedAt: ago(hours),
    pulls: [{ number: 12, title: `Tidy up ${name}`, author: "jonas", updatedAt: ago(hours), files: [projectChange(12)] }],
    files: { "README.md": lines(`# ${name}`) },
  });

/** Everything the signed-in people can choose from, besides what `fixtures.mjs` has for everybody. */
const MORE_REPOSITORIES = [
  makeRepository({
    owner: "e2e-public",
    name: "projects-api",
    description: "The API behind the project pages",
    pushedAt: ago(2),
    pulls: projectPulls,
    files: { "src/index.ts": lines("export const version = 1;") },
  }),
  makeRepository({ owner: "e2e-public", name: "web", description: null, pushedAt: ago(30), files: { "index.html": lines("<title>Web</title>") } }),
  small("docs", 60, "What we tell people"),
  small("mobile", 90, "The app for phones"),
  small("payments", 200, "Cards and invoices"),
  small("search", 500, "The index"),
  small("design-tokens", 900, "Colours and sizes"),
  small("infrastructure", 2_000, "Servers"),
  makeRepository({
    owner: "mira-k",
    name: "notes",
    description: "Small things",
    pushedAt: ago(5),
    pulls: [
      { number: 1, title: "Sort the notes by date", author: "mira-k", updatedAt: ago(5), files: [projectChange(3)] },
      { number: 2, title: "Search in the notes", author: "mira-k", updatedAt: ago(9), files: [projectChange(7)] },
    ],
  }),
];

export const ALL_REPOSITORIES = [...REPOSITORIES, ...MORE_REPOSITORIES];

const reposOf = (owner) => ALL_REPOSITORIES.filter((repository) => repository.owner === owner).map(({ name }) => `${owner}/${name}`);

/** Where the app is installed, by login. A suspended installation lists nothing. */
export const INSTALLATIONS = {
  octocat: [
    { id: 7001, account: "e2e-public", type: "Organization", selection: "all", suspended: false, repositories: reposOf("e2e-public") },
    { id: 7002, account: "e2e-private", type: "Organization", selection: "selected", suspended: false, repositories: reposOf("e2e-private") },
    { id: 7003, account: "e2e-archive", type: "Organization", selection: "all", suspended: true, repositories: [] },
  ],
  "mira-k": [{ id: 7004, account: "mira-k", type: "User", selection: "all", suspended: false, repositories: reposOf("mira-k") }],
  newcomer: [],
};

/** The secrets of the app for one run. They never existed before. */
export function madeUpApp() {
  return { clientId: `Iv23.${noise(`client ${START}`, 12)}`, slug: "e2e-review" };
}
