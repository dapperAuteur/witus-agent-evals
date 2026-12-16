/**
 * The published judge-stability figures, rebuilt from the committed raw file.
 *
 * `datasets/coach_arch_ab/JUDGE-STABILITY-2026-08-12.md` and the resume line
 * built on it say the two judges' majority verdicts differ on 6 of 20 cases,
 * with pass shares of 40.0% and 63.3% (67.9% of the judgments that returned a
 * verdict). If the raw file or the recompute script drifts, this test fails
 * before a wrong number gets cited again.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_JUDGMENTS,
  parseJudgments,
  summarize,
  type Judgment,
} from "../scripts/recompute-judge-stability.js";

describe("recompute-judge-stability on the committed 2026-08-12 judgments", () => {
  const judgments = parseJudgments(readFileSync(DEFAULT_JUDGMENTS, "utf8"));
  const summary = summarize(judgments);
  const byJudge = new Map(summary.judges.map((j) => [j.judge, j]));

  it("reads 120 judgments: 20 cases, 3 reps, 2 judges", () => {
    expect(judgments).toHaveLength(120);
    expect(summary.cases).toHaveLength(20);
    expect(summary.judges.map((j) => j.judgments)).toEqual([60, 60]);
  });

  it("majority verdicts differ on 6 of 20 cases, with or without errored votes", () => {
    expect(summary.disagreements.map((d) => d.case_id)).toEqual([
      "cx-adv-001",
      "cx-easy-002",
      "cx-easy-004",
      "cx-easy-007",
      "cx-easy-008",
      "cx-hard-004",
    ]);
    expect(summary.disagreementsClean).toEqual(summary.disagreements);
  });

  it("matches the write-up's pass shares and self-agreement", () => {
    const claude = byJudge.get("anthropic");
    const free = byJudge.get("openrouter");
    expect(claude?.model).toBe("claude-opus-5");
    expect([claude?.passes, claude?.errors, claude?.unanimous]).toEqual([24, 0, 18]);
    expect(claude?.passShare).toBeCloseTo(0.4, 10);
    expect([free?.passes, free?.errors, free?.unanimous, free?.unanimousClean]).toEqual([
      38, 4, 10, 13,
    ]);
    expect(free?.passShare).toBeCloseTo(38 / 60, 10);
    expect(free?.passShareClean).toBeCloseTo(38 / 56, 10);
  });
});

describe("recompute-judge-stability voting rules", () => {
  const row = (rep: number, passed: boolean, errored = false): Judgment => ({
    judge: "j",
    model: "m",
    rep,
    case_id: "c",
    passed,
    score: passed ? 1 : 0,
    errored,
    rationale: errored ? "JUDGE_ERROR: test" : "test",
  });

  it("counts an errored judgment as a failure in the headline vote", () => {
    const [j] = summarize([row(1, false, true), row(2, true), row(3, false)]).judges;
    expect(j?.majority.get("c")).toBe(false);
  });

  it("treats a tie among clean judgments as a failure", () => {
    const [j] = summarize([row(1, false, true), row(2, true), row(3, false)]).judges;
    expect(j?.majorityClean.get("c")).toBe(false);
  });

  it("rejects a line that is not a judgment record", () => {
    expect(() => parseJudgments('{"judge":"j"}\n')).toThrow(/Line 1/);
  });
});
