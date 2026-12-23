import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Host } from '../packages/p0-host/src/host.ts';
import {
  SwarmService,
  type SwarmServicePorts,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmStore,
  type SwarmSnapshot,
} from '../packages/swarm/src/index.ts';

type LaunchOptions = {
  coordinator_mode?: 'hands_on' | 'dispatch_only';
  narrator?: boolean;
};

function createHarness(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants = new Map<string, Parameters<SwarmServicePorts['issueGrant']>[0]>();
  const turns: SwarmTurnDispatchContext[] = [];
  const host = {
    config: { workspace: { id: 'proj_modes' }, grants: [] },
    store: { db, revoke: () => {} },
    commands: { running: new Map() },
  } as unknown as Host;
  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id) =>
        ({
          id,
          provider: 'codex',
          node_id: 'local',
          model: 'test-model',
          revision: 1,
        }) as ReturnType<SwarmServicePorts['profiles']['get']>,
    },
    sessions: {
      create: () => assert.fail('dispatchTurn must intercept session creation'),
      get: () => assert.fail('Mock turns do not create live sessions'),
      cancel: () => assert.fail('No live session to cancel'),
    },
    resolveHostConversation: () => ({ agent_profile_id: 'prof_modes', checkout_id: 'primary' }),
    readWorkspaceSnapshot: async (_projectId, checkout_id) => ({
      checkout_id,
      is_git: false,
      branch: null,
      head_oid: null,
      tree_oid: null,
      dirty_files: [],
    }),
    issueGrant: async (input) => {
      const id = 'grant_modes_' + grants.size;
      grants.set(id, input);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      turns.push(ctx);
    },
  });
  t.after(async () => {
    await service.close();
    db.close();
  });

  async function start(options: LaunchOptions = {}) {
    return (await service.ownerInvoke('swarm.start', {
      project_id: 'proj_modes',
      host_conversation_id: 'conv_modes',
      prompt: 'Implement the client and server in parallel and verify their integration.',
      permission_ceiling: 'workspace_full',
      write_ceiling_confirmed: true,
      idempotency_key: 'start_modes',
      ...options,
    })) as SwarmSnapshot;
  }

  async function dispatch(swarmId: string, name: string) {
    await service.dispatchMemberTurn(swarmId, name);
    const ctx = turns.find((turn) => turn.swarm.id === swarmId && turn.member.name === name);
    assert.ok(ctx, 'Expected a startup turn for @' + name);
    const grant = grants.get(ctx.grant_id);
    assert.ok(grant, 'Missing grant for @' + name);
    return { ctx, grant };
  }

  return { start, dispatch, snapshot: (id: string) => new SwarmStore(db).snapshot(id) };
}

function coordinatorProtocol(ctx: SwarmTurnDispatchContext) {
  // Only the host's instructions count, never the user prompt or board messages.
  const protocol = ctx.prompt.match(
    /<swarm_protocol\b[^>]*role="coordinator"[^>]*>[\s\S]*?<\/swarm_protocol>/,
  )?.[0];
  assert.ok(protocol, 'Missing coordinator startup protocol');
  return protocol;
}

function assertVerificationPolicy(protocol: string) {
  assert.match(
    protocol,
    /\bformal\b[^.\n]*\b(?:one|1) independent verifier per 2\s*(?:[-–—]|to)\s*4 (?:implementers|workers)\b/i,
  );
}

test('swarm.start keeps hands-on leadership and no extra workers for legacy callers', async (t) => {
  const h = createHarness(t);
  const started = await h.start();
  assert.deepEqual(
    started.members.map((m) => m.name),
    [SWARM_COORDINATOR_NAME],
  );
  const { ctx, grant } = await h.dispatch(started.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(grant.permission_mode, 'full_access');
  const protocol = coordinatorProtocol(ctx);
  assert.match(protocol, /\bhands-on lead\b/i);
  const defaults = { coordinator_mode: 'hands_on', narrator: false } as const;
  assert.partialDeepStrictEqual(started.swarm, defaults);
  assert.partialDeepStrictEqual(h.snapshot(started.swarm.id).swarm, defaults);
  assert.equal((await h.start(defaults)).swarm.id, started.swarm.id);
  assertVerificationPolicy(protocol);
});

test('dispatch_only delegates implementation and retains independent verification', async (t) => {
  const h = createHarness(t);
  const started = await h.start({ coordinator_mode: 'dispatch_only' });
  const expected = { coordinator_mode: 'dispatch_only', narrator: false };
  assert.partialDeepStrictEqual(started.swarm, expected);
  assert.partialDeepStrictEqual(h.snapshot(started.swarm.id).swarm, expected);
  assert.ok(!started.members.some((m) => m.name === 'narrator'));

  const { ctx } = await h.dispatch(started.swarm.id, SWARM_COORDINATOR_NAME);
  const protocol = coordinatorProtocol(ctx);
  assert.match(protocol, /\bdispatch[-_ ]only\b/i);
  assert.match(protocol, /\bdelegate technical work\b/i);
  assert.doesNotMatch(protocol, /hands-on lead|combine orchestration with direct implementation/i);
  assertVerificationPolicy(protocol);
});

test('narrator gets a separate read-only worker turn even in a writable Swarm', async (t) => {
  const h = createHarness(t);
  const started = await h.start({ narrator: true });
  const expected = { coordinator_mode: 'hands_on', narrator: true };
  assert.partialDeepStrictEqual(started.swarm, expected);
  const stored = h.snapshot(started.swarm.id);
  assert.partialDeepStrictEqual(stored.swarm, expected);
  const member = stored.members.find((m) => m.name === 'narrator');
  assert.ok(member);
  assert.equal(member.role, 'worker');
  assert.equal(member.permission, 'read_only');
  const { ctx: lead } = await h.dispatch(stored.swarm.id, SWARM_COORDINATOR_NAME);
  const { ctx, grant } = await h.dispatch(stored.swarm.id, member.name);
  assert.notEqual(ctx.session_id, lead.session_id);
  assert.notEqual(ctx.grant_id, lead.grant_id);
  assert.equal(grant.swarm.member_name, member.name);
  assert.equal(grant.workspace_jailed, true);
  assert.equal(grant.permission_mode, 'read_only');
  assert.deepEqual(grant.modes, ['read']);
  assert.match(ctx.prompt, /swarm_post\(kind="status_update", channel="general", mentions=\[\]\)/);
});

test('swarm.start replay preserves both options and never duplicates the narrator', async (t) => {
  const h = createHarness(t);
  const options = { coordinator_mode: 'dispatch_only', narrator: true } as const;
  const started = await h.start(options);
  const replay = await h.start(options);
  assert.equal(replay.swarm.id, started.swarm.id);
  assert.partialDeepStrictEqual(replay.swarm, options);
  const original = started.members.find((m) => m.name === 'narrator');
  assert.ok(original);
  assert.deepEqual(
    replay.members.filter((m) => m.name === 'narrator').map((m) => m.member_id),
    [original.member_id],
  );
  assert.equal(replay.swarm.board_head_seq, started.swarm.board_head_seq);
  await assert.rejects(h.start({ ...options, narrator: false }), { code: 'IDEMPOTENCY_CONFLICT' });
  await assert.rejects(h.start({ ...options, coordinator_mode: 'hands_on' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
});
