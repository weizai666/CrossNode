import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import {
  SWARM_MUTATING_TOOL_NAMES,
  swarmToolNames,
  swarmToolSchemas,
} from '../packages/contracts/src/swarm-tools.ts';
import {
  SwarmBoardRouter,
  SwarmStore,
  isSwarmMessageAddressedTo,
  swarmOwnerProcedures,
} from '../packages/swarm/src/index.ts';

const start = {
  swarm_id: 'swarm_channels',
  project_id: 'p1',
  host_conversation_id: 'conv1',
  initial_prompt: 'Review the changes',
  idempotency_key: 'start',
  permission_ceiling: 'read_only',
  coordinator: {
    agent_profile_id: 'profile1',
    provider: 'codex',
    node_id: 'local',
    checkout_id: 'primary',
  },
} as const;

function setup(t: TestContext, narrator = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new SwarmStore(db);
  const router = new SwarmBoardRouter(store);
  const {
    swarm: { id },
  } = store.createSwarm({ ...start, narrator });
  const spawn = (name: string, n = 1) => {
    const { members } = store.spawnMembers(id, 'coordinator', {
      idempotency_key: 'spawn_' + name + '_' + n,
      name,
      n,
      brief: 'Review ' + name,
      permission: 'read_only',
    });
    for (const member of members)
      store.updateMemberState(id, member.name, { member_state: 'waiting' });
  };
  spawn('dev', 2);
  spawn('qa');
  spawn('dev-ops');
  spawn('narrator');
  const first = store.getSwarm(id).board_head_seq + 1;
  return { id, db, store, router, spawn, first };
}

test('older SQLite rows and default idempotency keys survive mode and channel migrations', (t) => {
  const { db, store, id } = setup(t);
  const input = { idempotency_key: 'old', kind: 'result', body: 'done' } as const;
  store.appendBoardMessage(id, 'qa', input);
  // Restore the previous schema in this in-memory fixture, retaining all rows and intents.
  db.exec(`
    DROP INDEX swarm_board_messages_channel_idx;
    ALTER TABLE swarm_board_messages DROP COLUMN channel;
    DROP TABLE swarm_channels;
    ALTER TABLE swarms DROP COLUMN coordinator_mode;
    ALTER TABLE swarms DROP COLUMN narrator;
    DELETE FROM schema_migrations WHERE namespace = 'swarm' AND version IN (2, 3);
  `);
  const migrated = new SwarmStore(db);
  const { swarm, replayed } = migrated.createSwarm({
    ...start,
    coordinator_mode: 'hands_on',
    narrator: false,
  });
  assert.equal(replayed, true);
  assert.equal(swarm.coordinator_mode, 'hands_on');
  assert.equal(swarm.narrator, false);
  assert.throws(
    () => migrated.createSwarm({ ...start, coordinator_mode: 'dispatch_only' }),
    /different/,
  );
  assert.throws(() => migrated.createSwarm({ ...start, narrator: true }), /different/);
  assert.equal(
    migrated.appendBoardMessage(id, 'qa', { ...input, channel: 'general' }).replayed,
    true,
  );
  assert.ok(migrated.readBoardMessages(id).messages.every((m) => m.channel === 'general'));
  assert.equal(
    migrated.snapshot(id).channels[0]!.subscribers.length,
    migrated.listMembers(id).length,
  );
  const created = migrated.createSwarm({
    ...start,
    swarm_id: 'dispatch',
    host_conversation_id: 'conv2',
    idempotency_key: 'start2',
    coordinator_mode: 'dispatch_only',
    narrator: true,
  });
  const reopened = new SwarmStore(db).getSwarm(created.swarm.id);
  assert.equal(reopened.coordinator_mode, 'dispatch_only');
  assert.equal(reopened.narrator, true);
});

test('channel tool and owner schemas support named channels while keeping actor identity host-bound', () => {
  const request = {
    idempotency_key: 'ch1',
    action: 'create',
    channel: '评审',
    member_names: ['qa'],
  };
  assert.ok(swarmToolNames.includes('swarm_channel'));
  assert.ok(SWARM_MUTATING_TOOL_NAMES.includes('swarm_channel'));
  assert.deepEqual(swarmToolSchemas.swarm_channel.parse(request), request);
  assert.throws(() =>
    swarmToolSchemas.swarm_channel.parse({ ...request, caller_name: 'coordinator' }),
  );
  assert.throws(() => swarmToolSchemas.swarm_channel.parse({ ...request, channel: '   ' }));
  assert.throws(() => swarmToolSchemas.swarm_channel.parse({ ...request, channel: '#qa' }));
  const owner = { ...request, swarm_id: start.swarm_id };
  assert.deepEqual(swarmOwnerProcedures['swarm.channel'].parse(owner), owner);
  const send = {
    swarm_id: start.swarm_id,
    channel: '评审',
    text: 'hello',
    idempotency_key: 'send',
  };
  assert.equal(swarmOwnerProcedures['swarm.send'].parse(send).channel, '评审');
  assert.equal(
    swarmOwnerProcedures['swarm.board_read'].parse({ swarm_id: start.swarm_id, channel: '评审' })
      .channel,
    '评审',
  );
  assert.equal(swarmToolSchemas.swarm_read_board.parse({ channel: '评审' }).channel, '评审');
  assert.equal(
    swarmToolSchemas.swarm_post.parse({
      idempotency_key: 'p1',
      channel: '评审',
      kind: 'result',
      body: 'ok',
    }).channel,
    '评审',
  );
});

test('subscriptions persist and replay without reapplying changes, while management stays scoped', (t) => {
  const { id, store, db } = setup(t);
  const input = {
    idempotency_key: 'create',
    channel: 'reviews',
    action: 'create' as const,
    member_names: ['qa'],
  };
  assert.throws(() => store.updateChannel(id, 'qa', input), /coordinator/);
  assert.deepEqual(store.updateChannel(id, null, input).subscribers, ['qa']);
  assert.throws(() => store.updateChannel(id, null, { ...input, channel: 'ops' }), /different/);
  assert.throws(
    () => store.updateChannel(id, null, { ...input, idempotency_key: 'duplicate' }),
    /already exists/,
  );
  const sub = { action: 'subscribe', channel: 'reviews', idempotency_key: 'self' } as const;
  assert.throws(
    () => store.updateChannel(id, 'dev-1', { ...sub, member_names: ['dev-2'] }),
    /coordinator/,
  );
  assert.throws(
    () => store.updateChannel(id, 'coordinator', { ...sub, member_names: ['dev-1', 'missing'] }),
    /not found/,
  );
  assert.deepEqual(store.listChannels(id)[1]!.subscribers, ['qa']);
  const joined = store.updateChannel(id, 'dev-1', sub);
  assert.deepEqual(joined.subscribers, ['qa', 'dev-1']);
  assert.deepEqual(new SwarmStore(db).snapshot(id).channels[1], joined);
  const leave = { ...sub, action: 'unsubscribe', idempotency_key: 'leave' } as const;
  store.updateChannel(id, 'dev-1', leave);
  assert.deepEqual(store.updateChannel(id, 'dev-1', sub), joined);
  assert.deepEqual(store.listChannels(id)[1]!.subscribers, ['qa']);
  assert.throws(() => store.updateChannel(id, 'qa', { ...leave, channel: 'general' }), /General/);
  assert.throws(
    () => store.updateChannel(id, null, { ...leave, action: 'archive', channel: 'general' }),
    /General/,
  );
  store.updateMemberState(id, 'dev-2', { member_state: 'unknown' });
  assert.throws(() => store.updateChannel(id, 'dev-2', sub), /Fenced/);
  store.updateMemberState(id, 'dev-ops', { member_state: 'killed' });
  assert.throws(() => store.updateChannel(id, 'dev-ops', sub), /Killed/);
});

test('archived channels retain history and idempotent posts but reject new delivery', (t) => {
  const { id, store, router, db } = setup(t);
  const channel = 'backend';
  const input = {
    idempotency_key: 'p1',
    channel,
    kind: 'result' as const,
    body: 'done',
    mentions: ['qa'],
  };
  assert.throws(() => router.routePost(id, 'dev-1', input), /does not exist/);
  store.updateChannel(id, 'coordinator', { action: 'create', channel, idempotency_key: 'room' });
  const before = router.routePost(id, 'dev-1', input);
  assert.throws(() => router.routePost(id, 'dev-1', { ...input, channel: 'general' }), /different/);
  const archive = { action: 'archive', channel, idempotency_key: 'archive' } as const;
  assert.throws(() => store.updateChannel(id, 'qa', archive), /coordinator/);
  assert.equal(store.updateChannel(id, 'coordinator', archive).archived, true);
  assert.throws(
    () => store.updateChannel(id, 'qa', { ...archive, action: 'subscribe' }),
    /archived/,
  );
  assert.throws(
    () => router.routePost(id, 'dev-1', { ...input, idempotency_key: 'p2' }),
    /archived/,
  );
  assert.throws(() => store.appendBoardMessage(id, 'qa', { ...input, kind: 'ack' }), /archived/);
  const replay = router.routePost(id, 'dev-1', input);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.wakes, []);
  const reopened = new SwarmStore(db);
  assert.equal(reopened.snapshot(id).channels[1]!.archived, true);
  assert.deepEqual(reopened.readBoardMessages(id, { channel }).messages, [before.message]);
  assert.equal(reopened.getSwarm(id).board_head_seq, before.message.seq);
});

test('numbered group delivery is exact, deduplicated, self-excluding and charged once per target', (t) => {
  const { id, store, router, spawn } = setup(t);
  const post = {
    idempotency_key: 'group',
    kind: 'directive' as const,
    mentions: ['dev', 'dev-1'],
    body: 'review',
  };
  const before = store.getSwarm(id).epoch_wake_count;
  const sent = router.routePost(id, 'qa', post);
  assert.deepEqual(sent.message.mentions, ['dev', 'dev-1']);
  assert.deepEqual(sent.wakes.map((w) => w.member_name).sort(), ['dev-1', 'dev-2']);
  assert.equal(sent.budget.wake_count - before, 2);
  assert.equal(store.snapshot(id).member_summaries['dev-2']!.brief_excerpt, post.body);
  assert.equal(isSwarmMessageAddressedTo(sent.message, 'dev-2'), true);
  assert.equal(isSwarmMessageAddressedTo(sent.message, 'dev-ops'), false);
  const memberPost = router.routePost(id, 'dev-1', { ...post, mentions: ['dev'] });
  assert.deepEqual(
    memberPost.receipts.map((r) => r.target_name),
    ['dev-2'],
  );
  const ack = router.routePost(id, 'qa', { ...post, kind: 'ack', idempotency_key: 'ack' });
  assert.deepEqual(ack.message.mentions, []);
  assert.deepEqual(ack.wakes, []);
  const unknown = router.routePost(id, 'qa', {
    ...post,
    mentions: ['de'],
    idempotency_key: 'unmatched',
  });
  assert.equal(unknown.receipts[0]?.status, 'skipped_not_found');
  spawn('dev-3');
  spawn('dev');
  const replay = router.routePost(id, 'qa', post);
  assert.deepEqual(replay.receipts, sent.receipts);
  assert.equal(isSwarmMessageAddressedTo(replay.message, 'dev-3'), false);
  assert.equal(isSwarmMessageAddressedTo(replay.message, 'dev'), false);
  const exact = router.routePost(id, 'qa', {
    ...post,
    idempotency_key: 'exact',
    mentions: ['dev'],
  });
  assert.deepEqual(
    exact.receipts.map((r) => r.target_name),
    ['dev'],
  );
  assert.equal(isSwarmMessageAddressedTo(exact.message, 'dev-1'), false);
});

test('only subscribed current members receive channel broadcasts, explicit mentions cross channels', (t) => {
  const { id, store, router, first } = setup(t, true);
  const channel = '设计&评审';
  store.updateChannel(id, null, {
    action: 'create',
    channel,
    idempotency_key: 'room',
    member_names: ['qa'],
  });
  const broadcast = {
    idempotency_key: 'all',
    channel,
    kind: 'directive' as const,
    body: 'only subscribers',
    mentions: ['all'],
  };
  assert.throws(() => router.routePost(id, 'qa', broadcast), /Coordinator/);
  assert.throws(
    () => router.routePost(id, 'qa', { ...broadcast, priority: 'urgent', mentions: ['dev'] }),
    /urgent/,
  );
  const sent = router.routePost(id, 'coordinator', broadcast);
  assert.deepEqual(
    sent.wakes.map((w) => w.member_name),
    ['qa'],
  );
  const directed = router.routePost(id, 'qa', {
    ...broadcast,
    body: 'group question',
    mentions: ['dev'],
  });
  assert.deepEqual(directed.wakes.map((w) => w.member_name).sort(), ['dev-1', 'dev-2']);
  const read = (viewer_name: string, mentions_me = false) =>
    store.readBoardMessages(id, { channel, viewer_name, mentions_me }).messages.map((m) => m.seq);
  assert.deepEqual(read('dev-ops'), []);
  assert.deepEqual(read('qa', true), [sent.message.seq]);
  assert.deepEqual(read('dev-2', true), [directed.message.seq]);
  assert.deepEqual(read('coordinator'), [sent.message.seq, directed.message.seq]);
  assert.deepEqual(read('narrator'), read('coordinator'));
  assert.deepEqual(read('narrator', true), []);
  const envelope = router.buildWakeDeltaEnvelope(id, 'dev-2', { from_seq: first, max_chars: 1 });
  assert.deepEqual(envelope.messages, [directed.message]);
  assert.match(envelope.xml, /channel="设计&amp;评审"/);
  assert.match(envelope.xml, /<body>group question<\/body>/);
  assert.doesNotMatch(envelope.xml, /only subscribers/);
  store.advanceDeliveredSeq(id, 'dev-ops', first - 1);
  assert.equal(router.consumePiggybackDelta(id, 'dev-ops'), null);
  assert.equal(store.getMember(id, 'dev-ops').delivered_seq, directed.message.seq);
  store.updateChannel(id, 'qa', { action: 'unsubscribe', channel, idempotency_key: 'out' });
  const next = router.routePost(id, 'coordinator', { ...broadcast, idempotency_key: 'next' });
  assert.deepEqual(next.receipts, []);
  const ping = router.routePost(id, 'coordinator', {
    ...broadcast,
    idempotency_key: 'ping',
    mentions: ['qa'],
  });
  assert.deepEqual(
    ping.receipts.map((r) => r.target_name),
    ['qa'],
  );
  assert.ok(read('qa').includes(ping.message.seq));
  assert.ok(!read('qa').includes(next.message.seq));
});

test('channel filters apply before pagination, and a worker named narrator gets no special visibility by default', (t) => {
  const { id, store, router, first } = setup(t);
  const channel = 'build';
  store.updateChannel(id, 'coordinator', { action: 'create', channel, idempotency_key: 'room' });
  const post = { kind: 'status_update' as const, body: 'internal progress', channel };
  store.appendBoardMessage(id, 'qa', { ...post, idempotency_key: 'hidden1' });
  const general = store.appendBoardMessage(id, 'qa', {
    kind: 'status_update',
    body: 'public',
    idempotency_key: 'visible',
  });
  store.appendBoardMessage(id, 'qa', { ...post, idempotency_key: 'hidden2' });
  const query = { viewer_name: 'narrator', from_seq: first, sender: 'qa', limit: 1 };
  const page = store.readBoardMessages(id, query);
  assert.deepEqual(page.messages, [general.message]);
  assert.equal(page.has_more, false);
  const extra = store.appendBoardMessage(id, 'qa', {
    kind: 'result',
    body: 'done',
    idempotency_key: 'visible2',
  });
  assert.equal(store.readBoardMessages(id, query).has_more, true);
  assert.deepEqual(
    store.readBoardMessages(id, { ...query, after_seq: general.message.seq }).messages,
    [extra.message],
  );
  assert.equal(store.readBoardMessages(id, { ...query, channel }).messages.length, 0);
  assert.equal(store.readBoardMessages(id, { channel, viewer_name: 'qa' }).messages.length, 2);
  assert.equal(
    store.readBoardMessages(id, { channel, viewer_name: 'coordinator' }).messages.length,
    2,
  );
  assert.doesNotMatch(
    router.buildWakeDeltaEnvelope(id, 'narrator', { from_seq: first }).xml,
    /internal progress/,
  );
});
