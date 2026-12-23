import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { Files } from '../packages/p0-host/src/files.ts';
import type { Host } from '../packages/p0-host/src/host.ts';

/** Hold a real primary-checkout mutation after Host admission, before the write. */
export async function withActiveProjectMutation(t: TestContext, host: Host, check: () => Promise<void>) {
  let markEntered!: () => void;
  let resume!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const apply = Files.prototype.apply;
  const held = t.mock.method(Files.prototype, 'apply', async function(this: Files, ...args: Parameters<Files['apply']>) {
    markEntered();
    await release;
    return apply.apply(this, args);
  });
  const pending = host.invokeLocalOwner({
    protocol_version: '0.1',
    tool: 'changes_apply',
    arguments: {
      idempotency_key: 'busy-removal-fixture',
      files: [{ path: 'busy-guard.txt', expected_hash: null, content: 'pending' }],
    },
  });
  try {
    await Promise.race([entered, pending]);
    assert.equal(host.busy, true);
    assert.equal(host.isCheckoutBusy(), true);
    await check();
  } finally {
    resume();
    held.mock.restore();
    await pending;
  }
  assert.equal(host.busy, false);
}
