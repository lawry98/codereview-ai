/**
 * Builds the demo catalog (`npm run demo:catalog`).
 *
 * Reads every example under demo/examples/ and every bundled recording under demo/recordings/, builds and checks them
 * with the one builder (`buildDemoExample` / `buildDemoCatalog`), then writes each example's `pr.diff` and
 * `src/core/demo/catalog.generated.json`. Output is deterministic; the drift test fails when it is stale.
 * Exits 1 with the builder's message when an example or recording is invalid (nothing is written then).
 */
import { buildDemoCatalog, buildDemoExample } from "../src/core/demo/build";
import { readDemoExamples, readDemoRecordings, writeDemoArtifacts } from "../src/core/demo/fs";
import { InputError } from "../src/core/errors";

async function main(): Promise<void> {
  const examples = (await readDemoExamples()).map((input) => buildDemoExample(input));
  const catalog = buildDemoCatalog(examples, await readDemoRecordings());
  await writeDemoArtifacts(catalog);
  for (const example of catalog.examples) {
    const bugs = example.answerKey.bugs.length;
    console.log(`  ${example.slug}: ${example.changedFiles.length} changed file(s), ${bugs} planted bug(s)`);
  }
  console.log(
    `Wrote ${catalog.examples.length} example(s) and ${catalog.recordings.length} recording(s) to src/core/demo/catalog.generated.json`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof InputError || error instanceof Error ? error.message : String(error));
  process.exit(1);
});
