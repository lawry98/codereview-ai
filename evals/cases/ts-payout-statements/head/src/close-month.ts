import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildStatements } from "./statements";
import type { LedgerExport } from "./types";

async function main(): Promise<void> {
  const [exportPath, outDir] = process.argv.slice(2);
  if (!exportPath || !outDir) {
    process.stderr.write("usage: close-month <ledger-export.json> <out-dir>\n");
    process.exitCode = 1;
    return;
  }

  const ledger = JSON.parse(await readFile(exportPath, "utf8")) as LedgerExport;

  const failed = ledger.payouts.filter((payout) => payout.status === "failed");
  await writeFile(join(outDir, `failed-payouts-${ledger.month}.json`), JSON.stringify(failed, null, 2));

  const statements = buildStatements(ledger.accounts, ledger.payouts);
  await writeFile(join(outDir, `statements-${ledger.month}.json`), JSON.stringify(statements, null, 2));
}

await main();
