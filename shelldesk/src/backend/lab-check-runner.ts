import { runInNewContext } from "node:vm";
import { redactSensitiveText } from "../core/redact.ts";
import { classifyReadOnlyCommand, evaluateLabCheck, type LabCheck, type LabCheckOutcome, type RegexMatcher } from "../core/lab-checks.ts";
import { executeTargetCommand, type TargetCommandResult } from "./target-exec.ts";

export const LAB_CHECK_TIMEOUT_MS = 10_000;
const MAX_ERROR_CHARS = 500;
const REGEX_TIMEOUT_MS = 50;

/** Backtracking the structural filter missed (e.g. `a*a*a*b`) must not freeze the event loop: a timeout means "does not match". */
const boundedMatch: RegexMatcher = (pattern, text) => {
  try {
    return runInNewContext("re.test(s)", { re: pattern, s: text }, { timeout: REGEX_TIMEOUT_MS }) === true;
  } catch {
    return false;
  }
};

export interface LabCheckTarget {
  dataDirectory: string;
  workspaceId?: string;
  containerId?: string;
}

export type TargetExec = (
  dataDirectory: string,
  command: string,
  options?: { containerId?: string; workspaceId?: string; timeoutMs?: number; login?: boolean },
) => Promise<TargetCommandResult>;

/** The only path that executes a lab check: the classifier runs here again, whoever proposed the command. */
export async function runLabCheck(
  check: LabCheck,
  target: LabCheckTarget,
  exec: TargetExec = executeTargetCommand,
): Promise<LabCheckOutcome> {
  const verdict = classifyReadOnlyCommand(check.verificationCommand);
  if (verdict.kind === "rejected") return { kind: "rejected", reason: verdict.reason };
  const result = await exec(target.dataDirectory, check.verificationCommand, {
    containerId: target.containerId,
    workspaceId: target.workspaceId,
    timeoutMs: LAB_CHECK_TIMEOUT_MS,
    login: false,
  });
  if (result.exitCode < 0 && result.error) {
    return { kind: "error", message: redactSensitiveText(result.error).slice(0, MAX_ERROR_CHARS) };
  }
  return evaluateLabCheck(check, {
    exitCode: result.exitCode,
    stdout: redactSensitiveText(result.stdout),
    stderr: redactSensitiveText(result.stderr),
  }, boundedMatch);
}
