/**
 * PART B ARTIFACT: prototype handoff validation harness.
 *
 * Why this shape: every time R&D hands a prototype to engineering, the
 * first hour is spent manually poking at whatever JSON/CSV they exported
 * to find out how messy it actually is - which fields are silently
 * missing, whether IDs are unique, whether the schema they described in
 * Slack matches the data they actually sent. That poking is what this
 * exercise's catalogue generation/enrichment steps needed too.
 *
 * This script generalizes that check into a reusable CLI: point it at any
 * JSON array + a Zod schema, and it reports schema conformance AND data
 * quality signals (missing-field rates per field, duplicate ids, empty
 * strings vs. absent keys) that Zod parsing alone won't surface but that
 * matter for deciding "is this handoff production-shaped yet."
 *
 * For the NEXT prototype: instead of writing a bespoke sanity-check
 * script per handoff, define the Zod schema for whatever R&D produced
 * (10 minutes) and run this against it. It becomes the first gate in any
 * "R&D prototype -> engineering" handoff, before anyone writes
 * integration code against the data.
 *
 * Usage: tsx scripts/validateCatalogue.ts <path-to-json> [--schema=raw|enriched]
 */
import { readFileSync } from "fs";
import { z } from "zod";
import { RawGameSchema, EnrichedGameSchema } from "../src/types.js";

const SCHEMAS = {
  raw: RawGameSchema,
  enriched: EnrichedGameSchema,
} as const;

function fieldMissingRates(records: Record<string, unknown>[]): Record<string, number> {
  const fieldCounts: Record<string, number> = {};
  const allKeys = new Set<string>();
  for (const r of records) for (const k of Object.keys(r)) allKeys.add(k);

  for (const key of allKeys) {
    const missing = records.filter(
      (r) => r[key] === undefined || r[key] === null || r[key] === ""
    ).length;
    fieldCounts[key] = missing / records.length;
  }
  return fieldCounts;
}

function findDuplicateIds(records: { id?: string }[]): string[] {
  const seen = new Map<string, number>();
  for (const r of records) {
    if (!r.id) continue;
    seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
  }
  return [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
}

function main() {
  const args = process.argv.slice(2);
  const path = args.find((a) => !a.startsWith("--"));
  const schemaArg = (args.find((a) => a.startsWith("--schema="))?.split("=")[1] ??
    "raw") as keyof typeof SCHEMAS;

  if (!path) {
    console.error("Usage: tsx scripts/validateCatalogue.ts <path-to-json> [--schema=raw|enriched]");
    process.exit(1);
  }

  const schema = SCHEMAS[schemaArg];
  if (!schema) {
    console.error(`Unknown schema "${schemaArg}". Options: ${Object.keys(SCHEMAS).join(", ")}`);
    process.exit(1);
  }

  const data = JSON.parse(readFileSync(path, "utf-8"));
  if (!Array.isArray(data)) {
    console.error("Expected a JSON array at the top level.");
    process.exit(1);
  }

  console.log(`Validating ${data.length} records from ${path} against "${schemaArg}" schema...\n`);

  // 1. Schema conformance
  const listSchema = z.array(schema);
  const result = listSchema.safeParse(data);
  if (result.success) {
    console.log("✔ All records conform to schema.");
  } else {
    console.log(`✘ ${result.error.issues.length} schema issue(s):`);
    for (const issue of result.error.issues.slice(0, 20)) {
      console.log(`  - [${issue.path.join(".")}] ${issue.message}`);
    }
    if (result.error.issues.length > 20) {
      console.log(`  ... and ${result.error.issues.length - 20} more`);
    }
  }

  // 2. Duplicate IDs
  const dupes = findDuplicateIds(data);
  if (dupes.length > 0) {
    console.log(`\n✘ Duplicate IDs found: ${dupes.join(", ")}`);
  } else {
    console.log("\n✔ No duplicate IDs.");
  }

  // 3. Field completeness report - not a pass/fail, just visibility into
  // how "thin" the handoff actually is, per field.
  console.log("\nField missing-rate (data quality signal, not a failure):");
  const rates = fieldMissingRates(data);
  for (const [field, rate] of Object.entries(rates).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${field.padEnd(20)} ${(rate * 100).toFixed(0)}% missing`);
  }

  process.exit(result.success && dupes.length === 0 ? 0 : 1);
}

main();
