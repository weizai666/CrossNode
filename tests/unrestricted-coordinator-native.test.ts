import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { Workspaces } from '../packages/coordinator/src/workspaces.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { SwarmStore } from '../packages/swarm/src/store.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  defaultNativeControls,
  effectiveNativeControlsForProject,
  resolveNativeControls,
  shouldElevateNativeControlsForUnrestrictedProject,
  unrestrictedNativeControls,
  type NativeControls,
  type NativeProvider,
} from '../packages/agent-host/src/native-controls.ts';
import {
  claudeDisallowedToolsForOptions,
  antigravitySwarmPolicyContext,
} from '../packages/agent-host/src/swarm-controls.ts';
import { turnPermissionContext } from '../packages/contracts/src/permissions.ts';
import { hostConfigSchema, type Grant } from '../packages/contracts/src/index.ts';

const ALL_PROVIDERS: readonly NativeProvider[] = [
  'codex',
  'dsh',
  'claude',
  'antigravity',
  'minimax',
  'grok',
  'zcode',
  'pi',
];

async function removeTempDir(dir: string, prefix: string): Promise<void> {
  const resolved = await fs.realpath(dir);
  assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith(prefix));
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

test('native-controls unrestricted elevation covers all 8 providers while holding read_only, plan, remote SSH, and default-project redlines', () => {
  const expectedByProvider: Record<NativeProvider, NativeControls> = {
    codex: {
      provider: 'codex',
      permission_mode: 'danger-full-access',
      sandbox_mode: 'danger-full-access',
      approval_policy: 'never',
    },
    dsh: {
      provider: 'dsh',
      permission_mode: 'danger-full-access',
      sandbox_mode: 'danger-full-access',
      approval_policy: 'never',
    },
    claude: {
      provider: 'claude',
      permission_mode: 'bypassPermissions',
    },
    antigravity: {
      provider: 'antigravity',
      permission_mode: 'full_access',
    },
    minimax: {
      provider: 'minimax',
      permission_mode: 'full_access',
    },
    grok: {
      provider: 'grok',
      permission_mode: 'full_access',
    },
    zcode: {
      provider: 'zcode',
      permission_mode: 'full_access',
    },
    pi: {
      provider: 'pi',
      permission_mode: 'full_access',
    },
  };

  for (const provider of ALL_PROVIDERS) {
    for (const permissionMode of ['ask', 'auto'] as const) {
      const base = defaultNativeControls(provider, permissionMode);

      // Local non-read-only turn under 'unrestricted' elevates to unconfined tier.
      const elevated = effectiveNativeControlsForProject(provider, base, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: false,
        permissionMode,
        modes: ['read', 'edit', 'execute'],
        workMode: 'default',
      });
      assert.deepEqual(elevated, expectedByProvider[provider], `${provider} (${permissionMode})`);
      assert.doesNotThrow(() => resolveNativeControls(provider, elevated, 'full_access'));

      // Redline: remote SSH agent host NEVER elevates native CLI controls.
      const remote = effectiveNativeControlsForProject(provider, base, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: true,
        permissionMode,
        modes: ['read', 'edit', 'execute'],
        workMode: 'default',
      });
      assert.deepEqual(remote, base, `${provider} remote must not elevate`);

      // Redline: plan mode NEVER elevates.
      const planTurn = effectiveNativeControlsForProject(provider, base, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: false,
        permissionMode,
        modes: ['read', 'edit', 'execute'],
        workMode: 'plan',
      });
      assert.deepEqual(planTurn, base, `${provider} plan must not elevate`);

      // Redline: control (compact) turns NEVER elevate.
      const controlTurn = effectiveNativeControlsForProject(provider, base, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: false,
        permissionMode,
        modes: ['read', 'edit', 'execute'],
        workMode: 'default',
        control: 'compact',
      });
      assert.deepEqual(controlTurn, base, `${provider} control turn must not elevate`);

      // Non-unrestricted sandbox modes NEVER alter native controls.
      for (const nonUnrestricted of [undefined, null, 'host_contained', 'workspace_sandbox', 'strict_offline'] as const) {
        const unchanged = effectiveNativeControlsForProject(provider, base, {
          projectSandboxMode: nonUnrestricted,
          agentHostIsRemote: false,
          permissionMode,
          modes: ['read', 'edit', 'execute'],
          workMode: 'default',
        });
        assert.deepEqual(unchanged, base, `${provider} under ${String(nonUnrestricted)}`);
      }
    }

    // Redline: read_only grant & read_only native controls NEVER elevate.
    const readOnlyBase = defaultNativeControls(provider, 'read_only');
    assert.equal(
      shouldElevateNativeControlsForUnrestrictedProject(readOnlyBase, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: false,
        permissionMode: 'read_only',
        modes: ['read'],
        workMode: 'default',
      }),
      false,
      `${provider} read_only must not elevate`,
    );
    assert.equal(
      shouldElevateNativeControlsForUnrestrictedProject(readOnlyBase, {
        projectSandboxMode: 'unrestricted',
        agentHostIsRemote: false,
        permissionMode: 'ask',
        modes: ['read', 'edit', 'execute'],
        workMode: 'default',
      }),
      false,
      `${provider} read_only controls must not elevate even if ask`,
    );
  }

  // Preserves Claude non-permission modifiers while elevating to bypassPermissions.
  const claudeWithModifiers: NativeControls = {
    provider: 'claude',
    permission_mode: 'acceptEdits',
    fast_mode: true,
    ultracode: true,
    output_style: 'Concise',
    advisor_model: 'opus',
  };
  assert.deepEqual(unrestrictedNativeControls('claude', claudeWithModifiers), {
    provider: 'claude',
    permission_mode: 'bypassPermissions',
    fast_mode: true,
    ultracode: true,
    output_style: 'Concise',
    advisor_model: 'opus',
  });

  // Drops Codex permission profile selection so legacy danger-full-access stays schema-valid, preserving fast_mode.
  const codexWithProfile: NativeControls = {
    provider: 'codex',
    codex_permissions: { mode: 'profile', id: 'research' },
    approval_policy: 'on-request',
    fast_mode: true,
  };
  const elevatedCodex = effectiveNativeControlsForProject('codex', codexWithProfile, {
    projectSandboxMode: 'unrestricted',
    agentHostIsRemote: false,
    permissionMode: 'auto',
    modes: ['read', 'edit', 'execute'],
    workMode: 'default',
  });
  assert.deepEqual(elevatedCodex, {
    provider: 'codex',
    permission_mode: 'danger-full-access',
    sandbox_mode: 'danger-full-access',
    approval_policy: 'never',
    fast_mode: true,
  });
  assert.doesNotThrow(() => resolveNativeControls('codex', elevatedCodex, 'full_access'));
});

test('turnPermissionContext reflects unrestricted host access for executable vs read-only turns without altering default modes', () => {
  const baseWorkspace = {
    project_name: 'CrossNode',
    workspace_root: '/repo',
    execution_node_platform: 'win32',
    agent_host_is_remote: false,
    agent_cwd_is_workspace: true,
  };

  const unrestrictedExec = turnPermissionContext(
    { permission_mode: 'ask', modes: ['read', 'edit', 'execute'], approval_tools: [] },
    { ...baseWorkspace, project_sandbox_mode: 'unrestricted' },
  );
  assert.match(unrestrictedExec, /"project_sandbox_mode":"unrestricted"/);
  assert.match(unrestrictedExec, /"unrestricted_host_access":true/);
  assert.match(unrestrictedExec, /without external-write approval/);
  assert.match(unrestrictedExec, /only Crossnode state_dir remains protected/);
  assert.match(unrestrictedExec, /Execute task commands directly via commands_exec/);

  const unrestrictedReadOnly = turnPermissionContext(
    { permission_mode: 'read_only', modes: ['read'], approval_tools: [] },
    { ...baseWorkspace, project_sandbox_mode: 'unrestricted' },
  );
  assert.match(unrestrictedReadOnly, /"command_execution_available":false/);
  assert.match(unrestrictedReadOnly, /"unrestricted_host_access":true/);
  assert.match(unrestrictedReadOnly, /Read-only turn \(file edits and command execution are disabled\)/);
  assert.match(unrestrictedReadOnly, /allows reading files anywhere on the execution host outside Crossnode state_dir/);
  assert.doesNotMatch(unrestrictedReadOnly, /Execute task commands directly via commands_exec/);

  const defaultExec = turnPermissionContext(
    { permission_mode: 'ask', modes: ['read', 'edit', 'execute'], approval_tools: [] },
    { ...baseWorkspace, project_sandbox_mode: 'host_contained' },
  );
  assert.doesNotMatch(defaultExec, /unrestricted_host_access/);
  assert.doesNotMatch(defaultExec, /project_sandbox_mode/);
  assert.doesNotMatch(defaultExec, /state_dir remains protected/);
});

test('Coordinator projects.update_settings, Conversations native elevation, redlines, and Codex receipt confirmation work end-to-end', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-unrestricted-coord-'));
  const storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-unrestricted-store-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(dir, 'no-service') });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  t.after(async () => {
    await backend.close();
    await host.close();
    await removeTempDir(storageRoot, 'crossnode-unrestricted-store-');
    await removeTempDir(dir, 'crossnode-unrestricted-coord-');
  });

  const projectId = fixture.config.workspace.id;
  const rpc = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  // Backward compatibility: legacy config_json without sandbox_mode parses cleanly.
  const legacyRaw = JSON.parse(
    String(backend.db.prepare('SELECT config_json FROM projects WHERE id=?').get(projectId)!.config_json),
  );
  delete legacyRaw.sandbox_mode;
  assert.equal(hostConfigSchema.parse(legacyRaw).sandbox_mode, undefined);

  // Set allow_project_env_files=true, then toggle sandbox_mode='unrestricted' and back to null.
  await rpc('projects.update_settings', { project_id: projectId, allow_project_env_files: true });
  const updated = await rpc('projects.update_settings', {
    project_id: projectId,
    sandbox_mode: 'unrestricted',
  });
  assert.equal(updated.sandbox_mode, 'unrestricted');
  assert.equal(updated.allow_project_env_files, true);
  assert.equal(host.config.sandbox_mode, 'unrestricted');

  // Register local profiles for Codex, DSH, Claude, Antigravity, MiniMax, Grok, ZCode, Pi.
  const neverScript = path.join(dir, 'never-run.mjs');
  await fs.writeFile(neverScript, 'throw new Error("Fixture must not spawn real CLI");');
  const storageDir = async (name: string) => {
    const target = path.join(storageRoot, name);
    await fs.mkdir(target, { recursive: true });
    return target;
  };

  const localProfileIds: Record<NativeProvider, string> = {
    codex: 'prof-codex',
    dsh: 'prof-dsh',
    claude: 'prof-claude',
    antigravity: 'prof-antigravity',
    minimax: 'prof-minimax',
    grok: 'prof-grok',
    zcode: 'prof-zcode',
    pi: 'prof-pi',
  };
  for (const provider of ALL_PROVIDERS) {
    const providerDir = await storageDir(provider);
    if (provider === 'dsh') {
      await rpc('agent_profiles.create', {
        id: localProfileIds[provider],
        name: 'Local DSH',
        provider: 'dsh',
        node_id: 'local',
        executable: process.execPath,
        executable_args: [neverScript],
        web_search: 'disabled',
        dsh: { home: providerDir, profile: 'crossnode', provider: 'deepseek-official', patches: [] },
      });
    } else {
      const nativeConfigByProvider: Record<Exclude<NativeProvider, 'dsh'>, Record<string, unknown>> = {
        codex: { kind: 'codex', home: providerDir },
        claude: { kind: 'claude', config_dir: providerDir },
        antigravity: { kind: 'antigravity', gemini_dir: providerDir },
        minimax: { kind: 'minimax', data_dir: providerDir },
        grok: { kind: 'grok', grok_home: providerDir },
        zcode: { kind: 'zcode', data_dir: providerDir },
        pi: { kind: 'pi', agent_dir: providerDir },
      };
      await rpc('agent_profiles.create', {
        id: localProfileIds[provider],
        name: `Local ${provider}`,
        provider,
        node_id: 'local',
        executable: provider === 'antigravity' ? 'agy' : process.execPath,
        executable_args: provider === 'antigravity' ? [] : [neverScript],
        web_search: 'disabled',
        native_config: nativeConfigByProvider[provider],
      });
    }
  }

  // Register a remote SSH node and remote Codex + Claude profiles to test Redline #2.
  const nowIso = new Date().toISOString();
  backend.db
    .prepare('INSERT INTO nodes(id,config_json,created_at) VALUES(?,?,?)')
    .run(
      'ssh-remote',
      JSON.stringify({
        id: 'ssh-remote',
        name: 'SSH Remote Node',
        host: '192.0.2.10',
        port: 22,
        username: 'dev',
        remote_root: '/srv/crossnode',
        remote_node: '/usr/bin/node',
        remote_platform: 'linux',
        host_key_sha256: 'SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
      nowIso,
    );
  for (const provider of ['codex', 'claude'] as const) {
    await rpc('agent_profiles.create', {
      id: `remote-${provider}`,
      name: `Remote ${provider}`,
      provider,
      node_id: 'ssh-remote',
      executable: `/usr/local/bin/${provider}`,
      executable_args: [],
      web_search: 'disabled',
    });
  }

  // Intercept Conversations launch & validation to inspect exact session inputs and issued grants.
  const launched: Array<{ input: Record<string, any>; grant: Grant }> = [];
  const convPorts = (backend.conversations as any).ports;
  convPorts.validate = async () => {};
  convPorts.launch = (input: Record<string, any>, launchHost: Host) => {
    const grant = launchHost.config.grants.find((g) => g.id === input.grant_id)!;
    launched.push({ input: structuredClone(input), grant: structuredClone(grant) });
    return {
      id: input.id,
      project_id: input.project_id,
      grant_id: input.grant_id,
      status: 'running',
    };
  };

  // 1. All 8 local providers in 'ask' mode automatically elevate under 'unrestricted' without mutating persisted settings.
  for (const provider of ALL_PROVIDERS) {
    const conv = await rpc('conversations.create', {
      id: `chat-unrestricted-${provider}`,
      project_id: projectId,
      agent_profile_id: localProfileIds[provider],
      expected_profile_revision: 1,
      settings: {
        authorization: { permission_mode: 'ask', modes: ['read', 'edit', 'execute'] },
        native_controls: defaultNativeControls(provider, 'ask'),
      },
    });
    launched.length = 0;
    await rpc('conversations.send', {
      conversation_id: conv.id,
      expected_revision: conv.revision,
      id: `turn-unrestricted-${provider}`,
      text: 'Inspect host environment',
      idempotency_key: `key-unrestricted-${provider}`,
    });
    assert.equal(launched.length, 1, `expected launch for ${provider}`);
    const { input, grant } = launched[0]!;
    assert.deepEqual(
      input.native_controls,
      defaultNativeControls(provider, 'full_access'),
      `local ${provider} must elevate under unrestricted`,
    );
    assert.equal(grant.permission_mode, 'full_access', `local ${provider} grant elevated`);
    if (provider === 'claude') {
      assert.deepEqual(grant.native_permissions, {
        provider: 'claude',
        mode: 'bypassPermissions',
      });
    }
    // Persisted conversation settings remain untouched ('ask'), never permanently overwritten.
    const reloaded = await rpc('conversations.get', { conversation_id: conv.id });
    assert.equal(reloaded.settings.authorization.permission_mode, 'ask');
    assert.deepEqual(reloaded.settings.native_controls, defaultNativeControls(provider, 'ask'));
  }

  // 2. Redline #1: read_only and plan turns NEVER elevate under 'unrestricted'.
  const roCodex = await rpc('conversations.create', {
    id: 'chat-ro-codex',
    project_id: projectId,
    agent_profile_id: localProfileIds.codex,
    expected_profile_revision: 1,
    settings: {
      authorization: { permission_mode: 'read_only', modes: ['read'] },
      native_controls: defaultNativeControls('codex', 'read_only'),
    },
  });
  launched.length = 0;
  await rpc('conversations.send', {
    conversation_id: roCodex.id,
    expected_revision: roCodex.revision,
    id: 'turn-ro-codex',
    text: 'Read only check',
    idempotency_key: 'key-ro-codex',
  });
  assert.equal(launched[0]!.grant.permission_mode, 'read_only');
  assert.deepEqual(launched[0]!.grant.modes, ['read']);
  assert.deepEqual(launched[0]!.input.native_controls, defaultNativeControls('codex', 'read_only'));

  const planClaude = await rpc('conversations.create', {
    id: 'chat-plan-claude',
    project_id: projectId,
    agent_profile_id: localProfileIds.claude,
    expected_profile_revision: 1,
    settings: {
      work_mode: 'plan',
      authorization: { permission_mode: 'ask', modes: ['read', 'edit', 'execute'] },
      native_controls: { provider: 'claude', permission_mode: 'default' },
    },
  });
  launched.length = 0;
  await rpc('conversations.send', {
    conversation_id: planClaude.id,
    expected_revision: planClaude.revision,
    id: 'turn-plan-claude',
    text: 'Plan check',
    idempotency_key: 'key-plan-claude',
  });
  assert.equal(launched[0]!.grant.permission_mode, 'read_only');
  assert.equal(launched[0]!.grant.native_permissions, undefined);
  assert.deepEqual(launched[0]!.input.native_controls, {
    provider: 'claude',
    permission_mode: 'default',
  });

  // 3. Redline #2: Remote SSH profiles NEVER elevate local/remote native CLI under 'unrestricted'.
  for (const provider of ['codex', 'claude'] as const) {
    const remoteConv = await rpc('conversations.create', {
      id: `chat-remote-${provider}`,
      project_id: projectId,
      agent_profile_id: `remote-${provider}`,
      expected_profile_revision: 1,
      settings: {
        authorization: { permission_mode: 'ask', modes: ['read', 'edit', 'execute'] },
        native_controls: defaultNativeControls(provider, 'ask'),
      },
    });
    launched.length = 0;
    await rpc('conversations.send', {
      conversation_id: remoteConv.id,
      expected_revision: remoteConv.revision,
      id: `turn-remote-${provider}`,
      text: 'Remote SSH check',
      idempotency_key: `key-remote-${provider}`,
    });
    assert.deepEqual(
      launched[0]!.input.native_controls,
      defaultNativeControls(provider, 'ask'),
      `remote ${provider} must NOT elevate`,
    );
    assert.equal(launched[0]!.grant.permission_mode, 'ask');
    if (provider === 'claude') {
      assert.deepEqual(launched[0]!.grant.native_permissions, {
        provider: 'claude',
        mode: 'default',
      });
    }
  }

  // 4. codex_permission_state confirms danger-full-access receipt while unrestricted, and reverts to pending when disabled.
  const codexConfirmChat = await rpc('conversations.create', {
    id: 'chat-codex-confirm',
    project_id: projectId,
    agent_profile_id: localProfileIds.codex,
    expected_profile_revision: 1,
    settings: {
      authorization: { permission_mode: 'auto', modes: ['read', 'edit', 'execute'] },
      native_controls: defaultNativeControls('codex', 'auto'),
    },
  });
  const baseGrant = host.config.grants[0]!;
  backend.db
    .prepare(
      'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'turn-codex-confirm',
      projectId,
      'local',
      baseGrant.id,
      'codex',
      'key-codex-confirm',
      'fixture',
      '{}',
      'succeeded',
      'codex-thread-unrestricted',
      nowIso,
      nowIso,
      JSON.stringify({ profile_id: localProfileIds.codex, profile_revision: 1 }),
    );
  backend.db
    .prepare(
      'INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,context_reset,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      'turn-codex-confirm',
      codexConfirmChat.id,
      'key-codex-confirm',
      'fixture',
      'fixture',
      'succeeded',
      baseGrant.id,
      0,
      nowIso,
      nowIso,
    );
  backend.db
    .prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
    .run(
      'turn-codex-confirm',
      'native.event',
      JSON.stringify({
        native: {
          method: 'crossnode/nativePermissionsApplied',
          params: {
            provider: 'codex',
            native_session_id: 'codex-thread-unrestricted',
            selection: defaultNativeControls('codex', 'full_access'),
            active_permission_profile: null,
            sandbox_mode: 'danger-full-access',
            approval_policy: 'never',
            mode: 'default',
          },
        },
      }),
      nowIso,
    );
  const confirmedUnderUnrestricted = await rpc('conversations.get', {
    conversation_id: codexConfirmChat.id,
  });
  assert.equal(confirmedUnderUnrestricted.codex_permission_state?.status, 'confirmed');

  // 5. Switching project back to host_contained immediately stops elevating new turns and marks Codex receipt pending.
  await rpc('projects.update_settings', {
    project_id: projectId,
    sandbox_mode: 'host_contained',
  });
  const pendingAfterDisable = await rpc('conversations.get', {
    conversation_id: codexConfirmChat.id,
  });
  assert.equal(pendingAfterDisable.codex_permission_state?.status, 'pending');

  const normalCodex = await rpc('conversations.create', {
    id: 'chat-normal-codex',
    project_id: projectId,
    agent_profile_id: localProfileIds.codex,
    expected_profile_revision: 1,
    settings: {
      authorization: { permission_mode: 'ask', modes: ['read', 'edit', 'execute'] },
      native_controls: defaultNativeControls('codex', 'ask'),
    },
  });
  launched.length = 0;
  await rpc('conversations.send', {
    conversation_id: normalCodex.id,
    expected_revision: normalCodex.revision,
    id: 'turn-normal-codex',
    text: 'Default sandbox check',
    idempotency_key: 'key-normal-codex',
  });
  assert.deepEqual(launched[0]!.input.native_controls, defaultNativeControls('codex', 'ask'));
  assert.equal(launched[0]!.grant.permission_mode, 'ask');
});

test('SwarmService aligns worktree worker native_controls, swarm_controls, and protocol copy for unrestricted vs default/read-only/remote', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-unrestricted-swarm-'));
  const fixture = await createFixture(path.join(dir, 'primary'));
  const host = await Host.open(fixture.config);
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const workspaces = new Workspaces(db);
  const checkoutLeases = new CheckoutLeases(db);

  const dispatched: SwarmTurnDispatchContext[] = [];
  const grantsById = new Map<string, Grant>();
  let grantSeq = 0;

  const profiles = new Map<string, any>([
    ['prof_coord', { id: 'prof_coord', provider: 'antigravity', node_id: 'local', model: 'gemini-4-neon', reasoning_effort: 'xhigh', revision: 1 }],
    ['prof_codex_local', { id: 'prof_codex_local', provider: 'codex', node_id: 'local', model: 'gpt-5.4', reasoning_effort: 'high', revision: 1 }],
    ['prof_claude_local', { id: 'prof_claude_local', provider: 'claude', node_id: 'local', model: 'claude-opus', reasoning_effort: 'high', revision: 1 }],
    ['prof_codex_remote', { id: 'prof_codex_remote', provider: 'codex', node_id: 'ssh-remote', model: 'gpt-5.4', reasoning_effort: 'high', revision: 1 }],
  ]);

  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id: string) => {
        const p = profiles.get(id);
        if (!p) throw new Error(`Missing profile: ${id}`);
        return p;
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts sessions.create');
      },
      cancel: (sid: string) => ({ id: sid, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    workspaces,
    checkoutLeases,
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_coord',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'gemini-4-neon',
      reasoning_effort: 'xhigh',
    }),
    issueGrant: async (input) => {
      const id = `grant_sw_${++grantSeq}`;
      const rawToken = `tok_sw_${String(grantSeq).padStart(32, '0')}`;
      const checkoutRec = await host.checkouts.ensurePrimary();
      const grant: Grant = {
        id,
        token_hash: createHash('sha256').update(rawToken).digest('hex'),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        ...(input.native_permissions ? { native_permissions: input.native_permissions } : {}),
        checkout: {
          id: checkoutRec.checkout_id,
          generation: checkoutRec.generation,
          root_identity: checkoutRec.root_fs_id,
        },
        swarm: input.swarm,
      };
      host.config.grants.push(grant);
      grantsById.set(id, grant);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return { outcome: 'succeeded', final_assistant_text: 'ok' };
    },
  });

  t.after(async () => {
    await service.close();
    await host.close();
    db.close();
    await removeTempDir(dir, 'crossnode-unrestricted-swarm-');
  });

  const started = await service.ownerInvoke('swarm.start', {
    project_id: fixture.config.workspace.id,
    host_conversation_id: 'conv_unrestricted_swarm',
    title: 'Unrestricted swarm test',
    goal: 'Verify unrestricted worker native controls and prompts',
    prompt: 'Coordinate workers under unrestricted and default settings.',
    coordinator_mode: 'hands_on',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_unrestricted_swarm',
  });
  const swarmId = (started as { swarm: { id: string } }).swarm.id;

  const insertWorker = (input: {
    name: string;
    profileId: string;
    provider: 'codex' | 'claude';
    nodeId: string;
    permission: 'workspace_full' | 'read_only';
    workspaceMode: 'worktree' | 'inherit';
  }) => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO swarm_members (
        swarm_id, name, member_id, role, depth, spawned_by, origin,
        agent_profile_id, provider, node_id, model, model_provider, reasoning_effort,
        permission, workspace_mode, checkout_id, physical_checkout_key,
        ephemeral_dsh_home, member_epoch, conversation_id, native_session_id,
        active_session_id, active_grant_id, member_state, runtime_state,
        delivered_seq, acked_seq, pending_wake_seq, verified_tree_oid,
        last_error_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      swarmId,
      input.name,
      `mem_${input.name}`,
      'worker',
      1,
      'coordinator',
      'autonomous_spawn',
      input.profileId,
      input.provider,
      input.nodeId,
      'fixture-model',
      null,
      null,
      input.permission,
      input.workspaceMode,
      PRIMARY_CHECKOUT_ID,
      null,
      null,
      1,
      `conv_${input.name}`,
      null,
      null,
      null,
      'queued',
      'cold',
      0,
      0,
      1,
      null,
      null,
      now,
      now,
    );
  };

  insertWorker({
    name: 'local-codex-wt',
    profileId: 'prof_codex_local',
    provider: 'codex',
    nodeId: 'local',
    permission: 'workspace_full',
    workspaceMode: 'worktree',
  });
  insertWorker({
    name: 'local-claude-wt',
    profileId: 'prof_claude_local',
    provider: 'claude',
    nodeId: 'local',
    permission: 'workspace_full',
    workspaceMode: 'worktree',
  });
  insertWorker({
    name: 'local-ro-wt',
    profileId: 'prof_codex_local',
    provider: 'codex',
    nodeId: 'local',
    permission: 'read_only',
    workspaceMode: 'worktree',
  });
  insertWorker({
    name: 'remote-codex-wt',
    profileId: 'prof_codex_remote',
    provider: 'codex',
    nodeId: 'ssh-remote',
    permission: 'workspace_full',
    workspaceMode: 'worktree',
  });

  const dispatchMember = async (name: string) => {
    dispatched.length = 0;
    db.prepare(
      "UPDATE swarm_members SET member_state = 'queued', pending_wake_seq = delivered_seq + 1 WHERE swarm_id = ? AND name = ?",
    ).run(swarmId, name);
    await service.dispatchMemberTurn(swarmId, name);
    assert.equal(dispatched.length, 1, `expected dispatch for ${name}`);
    const ctx = dispatched[0]!;
    return { ctx, grant: grantsById.get(ctx.grant_id)! };
  };

  // A. Under default (non-unrestricted) project: local worktree workers stay jailed and clamped.
  host.config = { ...host.config, sandbox_mode: 'host_contained' };
  const defaultCodex = await dispatchMember('local-codex-wt');
  assert.equal(defaultCodex.ctx.swarm_controls.worktree_jailed_writes, true);
  assert.equal(defaultCodex.ctx.native_controls?.sandbox_mode, 'read-only');
  assert.match(defaultCodex.ctx.prompt, /Workers are project-jailed/);
  assert.equal(defaultCodex.grant.workspace_jailed, true);

  // B. Under 'unrestricted': local workspace_full worktree workers unlock native controls while keeping workspace_jailed routing.
  host.config = { ...host.config, sandbox_mode: 'unrestricted' };
  const unrestrictedCodex = await dispatchMember('local-codex-wt');
  assert.equal(unrestrictedCodex.ctx.swarm_controls.worktree_jailed_writes, false);
  assert.deepEqual(unrestrictedCodex.ctx.native_controls, {
    provider: 'codex',
    permission_mode: 'danger-full-access',
    sandbox_mode: 'danger-full-access',
    approval_policy: 'never',
  });
  assert.equal(unrestrictedCodex.grant.workspace_jailed, true);
  assert.equal(unrestrictedCodex.grant.permission_mode, 'full_access');
  assert.match(unrestrictedCodex.ctx.prompt, /Project unrestricted host access \(unrestricted\) is enabled/);
  assert.doesNotMatch(unrestrictedCodex.ctx.prompt, /Workers are project-jailed/);
  assert.doesNotMatch(
    antigravitySwarmPolicyContext(unrestrictedCodex.ctx.swarm_controls),
    /Use Crossnode MCP tools for all file edits and commands in the assigned isolated worktree/,
  );

  const unrestrictedClaude = await dispatchMember('local-claude-wt');
  assert.equal(unrestrictedClaude.ctx.swarm_controls.worktree_jailed_writes, false);
  assert.deepEqual(unrestrictedClaude.ctx.native_controls, {
    provider: 'claude',
    permission_mode: 'bypassPermissions',
  });
  assert.deepEqual(unrestrictedClaude.grant.native_permissions, {
    provider: 'claude',
    mode: 'bypassPermissions',
  });
  const claudeDisallowed = claudeDisallowedToolsForOptions({
    swarm: unrestrictedClaude.ctx.swarm_controls,
  });
  assert.equal(claudeDisallowed.includes('Bash'), false);
  assert.equal(claudeDisallowed.includes('Edit'), false);
  assert.equal(claudeDisallowed.includes('Agent'), true);
  assert.equal(claudeDisallowed.includes('AskUserQuestion'), true);

  // C. Redline #1: read_only worker remains strictly read-only under 'unrestricted'.
  const unrestrictedReadOnly = await dispatchMember('local-ro-wt');
  assert.equal(unrestrictedReadOnly.grant.permission_mode, 'read_only');
  assert.deepEqual(unrestrictedReadOnly.grant.modes, ['read']);
  assert.equal(unrestrictedReadOnly.ctx.native_controls?.sandbox_mode, 'read-only');
  assert.match(unrestrictedReadOnly.ctx.prompt, /this worker turn is read-only/);

  // D. Redline #2: Remote SSH worktree worker stays jailed and clamped under 'unrestricted'.
  const unrestrictedRemote = await dispatchMember('remote-codex-wt');
  assert.equal(unrestrictedRemote.ctx.swarm_controls.worktree_jailed_writes, true);
  assert.equal(unrestrictedRemote.ctx.native_controls?.sandbox_mode, 'read-only');
});
