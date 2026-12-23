import type { TestContext } from 'node:test';
import { ANTIGRAVITY_NODE_HARNESS_TEST_ENV } from '../../packages/agent-host/src/agent-custom-args.ts';

/**
 * Opt-in helper for isolated fake-ACP unit/integration tests that simulate
 * `agy` with `node <fake-acp.mjs>`. Production processes and the browser UI
 * never set this environment variable, so Antigravity always requires the real
 * `agy` binary outside explicit fake-ACP tests.
 */
export function enableAntigravityNodeHarnessForTest(t: TestContext): void {
  const previous = process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV];
  process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV] = '1';
  t.after(() => {
    if (previous === undefined) {
      delete process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV];
    } else {
      process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV] = previous;
    }
  });
}

/**
 * File-scoped opt-in for dedicated fake-ACP test files (Node's test runner
 * executes each test file in an isolated child process).
 */
export function enableAntigravityNodeHarnessForFile(): void {
  process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV] = '1';
}
