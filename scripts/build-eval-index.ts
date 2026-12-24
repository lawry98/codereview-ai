/**
 * Builds the published eval index (`npm run eval:index`).
 *
 * Loads the suite (demo examples + evals/cases), reads every published result under evals/results/ (real full-suite
 * runs only; a simulated or subset file there is an error) and writes `src/core/evals/published.generated.json`: the
 * suite summary and the latest result per config. Output is deterministic; the drift test fails when it is stale.
 * Exits 1 with the message when a case or a results file is invalid (nothing is written then).
 */
import { InputError } from "../src/core/errors";
import { loadEvalCases, summarizeSuite } from "../src/core/evals/cases";
import { buildPublishedIndex, readPublishedResults, writePublishedIndex } from "../src/core/evals/results-fs";

async function main(): Promise<void> {
  const suite = summarizeSuite(await loadEvalCases());
  const results = await readPublishedResults();
  const index = buildPublishedIndex(suite, results);
  await writePublishedIndex(index);

  const languages = Object.values(suite.byLanguage).filter((count) => count > 0).length;
  console.log(
    `  suite: ${suite.caseCount} case(s) (${suite.demoCount} demo, ${suite.evalCount} eval, ${suite.cleanCount} clean), ` +
      `${suite.bugCount} planted bug(s), ${languages} language(s)`,
  );
  console.log(`  evals/results: ${results.length} published result file(s)`);
  for (const result of index.results) {
    console.log(`  ${result.config.id}: ${result.id}${result.complete ? "" : " (partial)"}`);
  }
  console.log(`Wrote ${index.results.length} result(s) to src/core/evals/published.generated.json`);
}

main().catch((error: unknown) => {
  console.error(error instanceof InputError || error instanceof Error ? error.message : String(error));
  process.exit(1);
});
