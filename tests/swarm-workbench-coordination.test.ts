import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { modelIdentifier } from '../packages/contracts/src/model-identifier-pattern.ts';
import {
  countSwarmAttentionItems,
  filterSwarmBoardMessages,
  isSwarmQuotaLimited,
  latestSwarmNarration,
  partitionSwarmMembers,
  swarmLaunchParams,
  swarmNumberedGroups,
  toggleSwarmSubscribers,
  type SwarmBoardMessageLike,
} from '../packages/workbench/src/lib-swarm-core.ts';

function post(seq: number, overrides: Partial<SwarmBoardMessageLike> = {}): SwarmBoardMessageLike {
  return {
    seq,
    sender_name: 'coordinator',
    kind: 'status_update',
    priority: 'normal',
    mentions: [],
    body: 'Update',
    ...overrides,
  };
}

test('launch keeps the legacy payload by default and allows both opt-ins independently', () => {
  assert.deepEqual(swarmLaunchParams({}), {});
  assert.deepEqual(swarmLaunchParams({ coordinator_mode: 'hands_on', narrator: false }), {});
  assert.deepEqual(swarmLaunchParams({ coordinator_mode: 'dispatch_only' }), {
    coordinator_mode: 'dispatch_only',
  });
  assert.deepEqual(swarmLaunchParams({ narrator: true }), { narrator: true });
  const both = { coordinator_mode: 'dispatch_only', narrator: true } as const;
  assert.deepEqual(swarmLaunchParams(both), both);
});

test('numbered groups respect exact names and @all, and a group toggles only its members', () => {
  const groups = swarmNumberedGroups(
    ['dev-1', 'dev-12', 'dev-x', 'qa', 'qa-1', 'web-ui-1', 'all-2'].map((name) => ({ name })),
  );
  assert.deepEqual(
    [...groups],
    [
      ['dev', ['dev-1', 'dev-12']],
      ['web-ui', ['web-ui-1']],
    ],
  );
  const chosen = ['qa', 'dev-1'];
  const full = toggleSwarmSubscribers(chosen, groups.get('dev')!);
  assert.deepEqual(full, ['qa', 'dev-1', 'dev-12']);
  assert.deepEqual(toggleSwarmSubscribers(full, groups.get('dev')!), ['qa']);
  assert.deepEqual(chosen, ['qa', 'dev-1']);
});

test('channel, attention, group, member and search filters compose and keep directives hidden', () => {
  const groups = swarmNumberedGroups([{ name: 'dev-1' }, { name: 'dev-2' }]);
  const messages = [
    post(1, { sender_name: 'dev-1' }),
    post(2, {
      channel: 'build',
      mentions: ['dev'],
      delivery_receipts: [{ target_name: 'dev-1' }],
      kind: 'question',
    }),
    post(3, { channel: 'build', mentions: ['dev-2'] }),
    post(4, { channel: 'build', sender_name: null, kind: 'directive', mentions: ['dev-1'] }),
    post(5, { channel: 'build', sender_name: 'dev-11' }),
    post(6, { channel: '复核', sender_name: 'dev-2', priority: 'urgent' }),
  ];
  const select = (options: Partial<Parameters<typeof filterSwarmBoardMessages>[1]>) =>
    filterSwarmBoardMessages(messages, { mode: 'all', groups, ...options }).map((m) => m.seq);
  assert.deepEqual(select({}), [1, 2, 3, 5, 6]);
  assert.deepEqual(select({ channel: 'general' }), [1]);
  assert.deepEqual(select({ query: '#Build' }), [2, 3, 5]);
  assert.deepEqual(select({ channel: 'build', member: 'dev' }), [2, 3]);
  assert.deepEqual(select({ mode: 'attention', member: 'dev' }), [2, 6]);
  assert.deepEqual(select({ mode: 'attention', member: 'dev', channel: '复核' }), [6]);
  assert.deepEqual(select({ member: 'dev-1' }), [1, 2]);
  assert.deepEqual(select({ member: 'dev-2' }), [3, 6]);
  assert.deepEqual(select({ member: 'dev-2', channel: 'build', query: 'missing' }), []);
});

test('a later exact name cannot claim earlier numbered group deliveries', () => {
  const groups = swarmNumberedGroups([{ name: 'dev-1' }, { name: 'dev' }]);
  const messages = [
    post(1, { mentions: ['dev'], delivery_receipts: [{ target_name: 'dev-1' }] }),
    post(2, { mentions: ['dev'], delivery_receipts: [{ target_name: 'dev' }] }),
    post(3, { mentions: ['dev'], delivery_receipts: null }),
  ];
  const filter = (member: string) =>
    filterSwarmBoardMessages(messages, { mode: 'all', groups, member }).map((m) => m.seq);
  assert.deepEqual(filter('dev'), [2, 3]);
  assert.deepEqual(filter('dev-1'), [1]);
});

test('narration selects the latest general status update regardless of input order', () => {
  const author = { sender_name: 'narrator' };
  assert.equal(latestSwarmNarration([post(1), post(2, { ...author, kind: 'ack' })]), undefined);
  const latest = post(12, { ...author, channel: 'general' });
  assert.equal(
    latestSwarmNarration([
      post(14, { ...author, channel: 'ui' }),
      post(13, { ...author, kind: 'question' }),
      latest,
      post(2, author),
    ]),
    latest,
  );
  assert.equal(latestSwarmNarration([post(1, author)])?.seq, 1);
});

test('only an enabled, live narrator stays in the current roster without a workstream', () => {
  const actor = { name: 'narrator', role: 'worker', depth: 1, member_state: 'waiting' };
  const work = [{ owner: 'dev' }];
  assert.deepEqual(partitionSwarmMembers([actor], work).standby, [actor]);
  assert.deepEqual(partitionSwarmMembers([actor], work, true).current, [actor]);
  const retired = { ...actor, member_state: 'killed' };
  assert.deepEqual(partitionSwarmMembers([retired], work, true).retired, [retired]);
});

test('switching DSH routes for one model ID uses the selected route and its effort choices', () => {
  // Load the same pure helper region as swarm-model-switch-ui.test.ts.
  const source = readFileSync('packages/workbench/src/ui-swarm-pane.tsx', 'utf8');
  const helpers = source.slice(
    source.indexOf('// --- swarm-model-switch-helpers:start ---'),
    source.indexOf('// --- swarm-model-switch-helpers:end ---'),
  );
  const { buildMemberSwitchModelPayload, resolveEffortOptionsForModel, nextEffortForModelChange } =
    new Function(
      'modelIdentifier',
      stripTypeScriptTypes(helpers).replace(/^export\s+/gm, '') +
        '\nreturn { buildMemberSwitchModelPayload, resolveEffortOptionsForModel, nextEffortForModelChange };',
    )(modelIdentifier);
  const models = ['low', 'high'].map((effort) => ({
    id: 'same',
    provider: effort + '-route',
    default_reasoning_effort: effort,
    reasoning_efforts: [{ id: effort, name: effort }],
  }));
  assert.equal(nextEffortForModelChange(models, 'same', 'low', 'high-route'), 'high');
  assert.equal(
    resolveEffortOptionsForModel(models, 'same', 'high', 'high-route').matchedModel,
    models[1],
  );
  const member = {
    name: 'dev',
    role: 'worker',
    member_state: 'queued',
    provider: 'dsh',
    model: 'same',
    model_provider: 'low-route',
    reasoning_effort: null,
  };
  const input = {
    member,
    swarmId: 'sw_1',
    nextModel: 'same',
    nextModelProvider: 'high-route',
    nextEffort: null,
    cancelActiveTurn: false,
    idempotencyKey: 'switch_route',
  };
  const changed = buildMemberSwitchModelPayload(input);
  assert.equal(changed.model, 'same');
  assert.equal(changed.model_provider, 'high-route');
  assert.equal(buildMemberSwitchModelPayload({ ...input, nextModelProvider: 'low-route' }), null);
  assert.equal(
    buildMemberSwitchModelPayload({ ...input, member: { ...member, provider: 'codex' } }),
    null,
  );
});

test('quota cooldown gets attention while queued, without counting a failed member twice', () => {
  const queued = { member_state: 'queued', last_error: { quota_cooldown_until: 1800000000000 } };
  const failed = { member_state: 'failed', last_error: { code: 'CODEX_USAGE_LIMIT' } };
  const busy = { member_state: 'queued', last_error: { message: 'working on rate limit docs' } };
  assert.ok(isSwarmQuotaLimited(queued));
  assert.ok(isSwarmQuotaLimited(failed));
  assert.ok(
    isSwarmQuotaLimited({ member_state: 'failed', last_error: { code: 'QUOTA_EXHAUSTED' } }),
  );
  assert.equal(isSwarmQuotaLimited(busy), false);
  assert.equal(isSwarmQuotaLimited({ ...failed, member_state: 'working' }), false);
  assert.equal(isSwarmQuotaLimited({ ...queued, member_state: 'killed' }), false);
  assert.equal(isSwarmQuotaLimited({ ...queued, last_error: null }), false);
  assert.equal(
    countSwarmAttentionItems({ swarm: { status: 'active' }, members: [queued, failed, busy] }),
    2,
  );
});
