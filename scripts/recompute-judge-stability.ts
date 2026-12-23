#!/usr/bin/env -S npx tsx
/**
 * Recompute the 2026-08-12 judge stability figures from the raw judgments.
 *
 * WHY THIS EXISTS. `datasets/coach_arch_ab/JUDGE-STABILITY-2026-08-12.md`
 * reports that two judges, given the same 20 stored answers three times each,
 * reached different majority verdicts on 6 of the 20, and that one passed 40%
 * of its judgments while the other passed more than 60%. Those numbers are only
 * worth citing if anyone can rebuild them. This script reads the committed raw
 * judgments and prints every figure in that write-up's headline, so a reader
 * can check them without an API key, a judge call or an agent run.
 *
 * WHAT IT READS. One JSON object per line, as `scripts/judge-stability.ts`
 * wrote them: `judge`, `model`, `rep`, `case_id`, `passed`, `score`, `errored`,
 * `rationale`. Nothing else is needed; no harness code is imported.
 *
 * HOW ERRORS COUNT. The harness records a judgment that fails (a timeout, a
 * malformed reply) as `passed: false` with `errored: true`, because a broken
 * judge is never a pass. The headline figures keep that rule. The script also
 * prints the same figures over the judgments that returned a verdict, because
 * the write-up reports both.
 *
 * USAGE
 *
 *   npx tsx scripts/recompute-judge-stability.ts
 *   npx tsx scripts/recompute-judge-stability.ts runs/judge-stability/<file>.jsonl
 *
 * Exit code 0 on success, 1 if the file is missing or a line is malformed.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_JUDGMENTS = "runs/judge-stability/20260812-judgments.jsonl";

export interface Judgment {
  judge: string;
  model: string;
  rep: number;
  case_id: string;
  passed: boolean;
  score: number;
  errored: boolean;
  rationale: string;
}

export interface JudgeSummary {
  judge: string;
  model: string;
  cases: number;
  judgments: number;
  errors: number;
  passes: number;
  /** Passes over every judgment, errors counted as failures (harness rule). */
  passShare: number;
  /** Passes over the judgments that returned a verdict. */
  passShareClean: number;
  /** rep number -> pass share for that rep, errors counted as failures. */
  perRep: Array<{ rep: number; passes: number; judgments: number }>;
  /** Cases where every judgment for the case agrees, errors as failures. */
  unanimous: number;
  /** Same, counting only the judgments that returned a verdict. */
  unanimousClean: number;
  /** case id -> majority verdict, errors counted as failures. */
  majority: Map<string, boolean>;
  /** case id -> majority over clean judgments only; a tie is a failure. */
  majorityClean: Map<string, boolean>;
}

export interface Disagreement {
  case_id: string;
  verdicts: Record<string, boolean>;
}

export interface StabilitySummary {
  judges: JudgeSummary[];
  cases: string[];
  /** Cases whose majority verdicts differ between the first two judges. */
  disagreements: Disagreement[];
  /** Same comparison with errored judgments left out of each vote. */
  disagreementsClean: Disagreement[];
}

/** Parse the JSONL text, failing loudly on any line that is not a judgment. */
export function parseJudgments(text: string): Judgment[] {
  const out: Judgment[] = [];
  text.split("\n").forEach((line, index) => {
    if (line.trim().length === 0) return;
    const row = JSON.parse(line) as Record<string, unknown>;
    const ok =
      typeof row["judge"] === "string" &&
      typeof row["model"] === "string" &&
      typeof row["rep"] === "number" &&
      typeof row["case_id"] === "string" &&
      typeof row["passed"] === "boolean" &&
      typeof row["score"] === "number" &&
      typeof row["errored"] === "boolean" &&
      typeof row["rationale"] === "string";
    if (!ok) {
      throw new Error(`Line ${index + 1} is not a judgment record`);
    }
    out.push(row as unknown as Judgment);
  });
  return out;
}

/** True when more than half the verdicts pass. A tie is not a pass. */
function majorityPass(verdicts: boolean[]): boolean {
  const passes = verdicts.filter(Boolean).length;
  return passes * 2 > verdicts.length;
}

function allSame(verdicts: boolean[]): boolean {
  return verdicts.every((v) => v === verdicts[0]);
}

function summarizeJudge(judge: string, rows: Judgment[]): JudgeSummary {
  const byCase = new Map<string, Judgment[]>();
  for (const row of rows) {
    const list = byCase.get(row.case_id) ?? [];
    list.push(row);
    byCase.set(row.case_id, list);
  }

  const majority = new Map<string, boolean>();
  const majorityClean = new Map<string, boolean>();
  let unanimous = 0;
  let unanimousClean = 0;
  for (const [caseId, list] of byCase) {
    const verdicts = list.map((j) => j.passed);
    const clean = list.filter((j) => !j.errored).map((j) => j.passed);
    majority.set(caseId, majorityPass(verdicts));
    majorityClean.set(caseId, majorityPass(clean));
    if (allSame(verdicts)) unanimous += 1;
    if (allSame(clean)) unanimousClean += 1;
  }

  const reps = [...new Set(rows.map((j) => j.rep))].sort((a, b) => a - b);
  const perRep = reps.map((rep) => {
    const inRep = rows.filter((j) => j.rep === rep);
    return { rep, passes: inRep.filter((j) => j.passed).length, judgments: inRep.length };
  });

  const passes = rows.filter((j) => j.passed).length;
  const errors = rows.filter((j) => j.errored).length;
  const models = [...new Set(rows.map((j) => j.model))];
  return {
    judge,
    model: models.join(", "),
    cases: byCase.size,
    judgments: rows.length,
    errors,
    passes,
    passShare: rows.length === 0 ? 0 : passes / rows.length,
    passShareClean: rows.length - errors === 0 ? 0 : passes / (rows.length - errors),
    perRep,
    unanimous,
    unanimousClean,
    majority,
    majorityClean,
  };
}

function compare(
  first: JudgeSummary,
  second: JudgeSummary,
  cases: string[],
  pick: (s: JudgeSummary) => Map<string, boolean>,
): Disagreement[] {
  const out: Disagreement[] = [];
  for (const caseId of cases) {
    const a = pick(first).get(caseId);
    const b = pick(second).get(caseId);
    if (a === undefined || b === undefined) continue;
    if (a !== b) {
      out.push({ case_id: caseId, verdicts: { [first.judge]: a, [second.judge]: b } });
    }
  }
  return out;
}

/** Every figure in the write-up's headline, computed from the raw rows. */
export function summarize(judgments: Judgment[]): StabilitySummary {
  const judgeNames = [...new Set(judgments.map((j) => j.judge))].sort();
  const judges = judgeNames.map((name) =>
    summarizeJudge(
      name,
      judgments.filter((j) => j.judge === name),
    ),
  );
  const cases = [...new Set(judgments.map((j) => j.case_id))].sort();
  const [first, second] = judges;
  if (!first || !second) {
    return { judges, cases, disagreements: [], disagreementsClean: [] };
  }
  return {
    judges,
    cases,
    disagreements: compare(first, second, cases, (s) => s.majority),
    disagreementsClean: compare(first, second, cases, (s) => s.majorityClean),
  };
}

function pct(numerator: number, denominator: number): string {
  const value = denominator === 0 ? 0 : (numerator / denominator) * 100;
  return `${numerator}/${denominator} = ${value.toFixed(1)}%`;
}

export function formatSummary(path: string, total: number, s: StabilitySummary): string {
  const lines: string[] = [`Raw judgments: ${path} (${total} judgments)`];
  for (const j of s.judges) {
    const reps = j.perRep.length;
    lines.push(
      ``,
      `${j.judge} / ${j.model}`,
      `  Judgments: ${j.judgments} (${j.cases} cases x ${reps} reps), errors ${j.errors}`,
      `  Pass share, errors counted as failures: ${pct(j.passes, j.judgments)}`,
      `  Pass share, judgments that returned a verdict: ${pct(j.passes, j.judgments - j.errors)}`,
      `  Pass rate per rep: ${j.perRep.map((r) => `${((r.passes / r.judgments) * 100).toFixed(1)}%`).join(" / ")}`,
      `  Self-agreement (every verdict identical): ${pct(j.unanimous, j.cases)}`,
      `  Self-agreement over clean judgments only: ${pct(j.unanimousClean, j.cases)}`,
      `  Majority verdict passes: ${pct([...j.majority.values()].filter(Boolean).length, j.cases)}`,
    );
  }
  const [first, second] = s.judges;
  if (first && second) {
    lines.push(
      ``,
      `Majority verdicts differ on ${s.disagreements.length} of ${s.cases.length} cases:`,
    );
    for (const d of s.disagreements) {
      const cells = Object.entries(d.verdicts)
        .map(([judge, passed]) => `${judge} ${passed ? "pass" : "fail"}`)
        .join(", ");
      lines.push(`  ${d.case_id}: ${cells}`);
    }
    const same =
      s.disagreementsClean.length === s.disagreements.length &&
      s.disagreementsClean.every((d, i) => d.case_id === s.disagreements[i]?.case_id);
    lines.push(
      `With errored judgments left out of each vote: ${s.disagreementsClean.length} of ${s.cases.length}` +
        (same ? ` (the same cases)` : ` (different cases)`),
    );
  }
  return `${lines.join("\n")}\n`;
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    const path = process.argv[2] ?? DEFAULT_JUDGMENTS;
    const judgments = parseJudgments(readFileSync(path, "utf8"));
    process.stdout.write(formatSummary(path, judgments.length, summarize(judgments)));
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
