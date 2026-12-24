import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { Grant, ToolName } from '../packages/contracts/src/index.ts';
import { turnPermissionContext } from '../packages/contracts/src/permissions.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { projectExtraRoots } from '../packages/p0-host/src/workspace-roots.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { Workspaces } from '../packages/coordinator/src/workspaces.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';

const execFileAsync = promisify(execFile);

const normalizePath = (value: string) =>
  process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function initGitRepo(root: string) {
  await runGit(root, ['init', '-b', 'main']);
  await runGit(root, ['config', '--local', 'core.autocrlf', 'false']);
  await runGit(root, ['config', 'user.name', 'Swarm Extra Roots']);
  await runGit(root, ['config', 'user.email', 'extra-roots@crossnode.test']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'main.ts'), 'export const primary = true;\n', 'utf8');
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-m', 'initial commit']);
}

async function createSwarmExtraRootsHarness(
  t: TestContext,
  options: {
    sandboxMode?: 'host_contained' | 'workspace_sandbox';
    hostSandboxWritable?: boolean;
  } = {},
) {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-extra-roots-')),
  );
  const fixture = await createFixture(path.join(dir, 'fixture'));
  await initGitRepo(fixture.root);

  const extra = path.join(dir, 'mygeminigirl');
  const extraSubdir = path.join(extra, 'src');
  const outside = path.join(dir, 'outside-dir');
  const hostWritable = path.join(dir, 'host-writable');
  await fs.mkdir(extraSubdir, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
  await fs.mkdir(hostWritable, { recursive: true });

  const extraAppFile = path.join(extraSubdir, 'app.ts');
  const extraEnvFile = path.join(extra, '.env');
  const outsideSecretFile = path.join(outside, 'secret.txt');
  const hostWritableFile = path.join(hostWritable, 'host-only.txt');
  await fs.writeFile(extraAppFile, 'export const app = "mygeminigirl";\n', 'utf8');
  await fs.writeFile(extraEnvFile, 'SECRET_TOKEN=do-not-leak\n', 'utf8');
  await fs.writeFile(outsideSecretFile, 'outside secret\n', 'utf8');
  await fs.writeFile(hostWritableFile, 'host writable only\n', 'utf8');

  const escapeLink = path.join(extra, 'escape-outside');
  await fs.symlink(outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');

  fixture.config.workspace.extra_roots = [extra];
  fixture.config.allow_project_env_files = false;
  if (options.sandboxMode) fixture.config.sandbox_mode = options.sandboxMode;
  if (options.hostSandboxWritable) fixture.config.sandbox_writable_paths = [hostWritable];

  const host = await Host.open(fixture.config);
  const projectId = host.config.workspace.id;
  const db = new DatabaseSync(':memory:');
  const workspaces = new Workspaces(db);
  const checkoutLeases = new CheckoutLeases(db);
  const store = new SwarmStore(db);
  const dispatched: SwarmTurnDispatchContext[] = [];
  const grantsById = new Map<string, Grant>();
  const tokensByGrantId = new Map<string, string>();
  let grantSeq = 0;

  const profiles = new Map([
    [
      'prof_agy',
      {
        id: 'prof_agy',
        provider: 'antigravity' as const,
        node_id: 'local',
        model: 'gemini-4-neon',
        reasoning_effort: 'xhigh',
        revision: 1,
      },
    ],
    [
      'prof_codex',
      {
        id: 'prof_codex',
        provider: 'codex' as const,
        node_id: 'local',
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id: string) => {
        const p = profiles.get(id);
        if (!p) throw new Error(`Missing profile: ${id}`);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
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
      agent_profile_id: 'prof_agy',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'gemini-4-neon',
      reasoning_effort: 'xhigh',
    }),
    issueGrant: async (input) => {
      const id = `grant_sw_extra_${++grantSeq}`;
      const rawToken = `tok_sw_extra_${String(grantSeq).padStart(32, '0')}`;
      const checkoutId = input.checkout_id ?? PRIMARY_CHECKOUT_ID;
      const checkoutRec =
        checkoutId === PRIMARY_CHECKOUT_ID
          ? await host.checkouts.ensurePrimary()
          : host.checkouts.get(checkoutId);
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
        checkout: {
          id: checkoutRec.checkout_id,
          generation: checkoutRec.generation,
          root_identity: checkoutRec.root_fs_id,
        },
        swarm: input.swarm,
      };
      host.config.grants.push(grant);
      grantsById.set(id, grant);
      tokensByGrantId.set(id, rawToken);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  });

  t.after(async () => {
    await service.close();
    await host.close();
    db.close();
    const real = await fs.realpath(dir);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-swarm-extra-roots-'));
    await fs.rm(real, { recursive: true, force: true });
  });

  const callHost = async (
    grantId: string,
    tool: ToolName,
    args: Record<string, unknown> = {},
  ) => {
    const token = tokensByGrantId.get(grantId);
    assert.ok(token, `Missing raw token for grant ${grantId}`);
    return (
      (await host.invoke(token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  };

  const getGrant = (grantId: string) => {
    const grant = grantsById.get(grantId);
    assert.ok(grant, `Missing grant ${grantId}`);
    return grant;
  };

  const buildTurnContext = async (grantId: string) => {
    const grant = getGrant(grantId);
    const checkoutId = grant.checkout?.id ?? PRIMARY_CHECKOUT_ID;
    const checkoutRec =
      checkoutId === PRIMARY_CHECKOUT_ID
        ? await host.checkouts.ensurePrimary()
        : host.checkouts.get(checkoutId);
    const extraRoots = projectExtraRoots(host.config, grant);
    return {
      extraRoots,
      text: turnPermissionContext(grant, {
        extra_roots: extraRoots,
        project_name: host.resolvedProjectName(),
        workspace_root: checkoutRec.code_root,
        execution_node_platform: process.platform,
        agent_host_is_remote: false,
        agent_cwd_is_workspace: false,
        checkout_id: checkoutId,
      }),
    };
  };

  return {
    projectId,
    primaryRoot: host.files.root,
    extra,
    extraSubdir,
    extraAppFile,
    extraEnvFile,
    outside,
    outsideSecretFile,
    hostWritable,
    hostWritableFile,
    escapeLink,
    host,
    service,
    dispatched,
    callHost,
    getGrant,
    buildTurnContext,
  };
}

test('dispatch_only Swarm workers (inherit and worktree) inherit extra_roots under host_contained while rejecting outside paths and .env', async (t) => {
  const h = await createSwarmExtraRootsHarness(t, { sandboxMode: 'host_contained' });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_desktop_gemini',
    title: 'Multi-folder Swarm regression',
    goal: 'Develop in registered extra folder with dispatch_only coordinator',
    prompt: 'Coordinate @codex-arch and @ag-frontend across primary and extra_roots.',
    coordinator_mode: 'dispatch_only',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_extra_host_contained',
  })) as { swarm: { id: string } };
  const swarmId = started.swarm.id;

  // 1. Coordinator in dispatch_only mode is read_only, sees extra_roots, and cannot mutate or execute.
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordCtx = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  assert.ok(coordCtx);
  const coordGrant = h.getGrant(coordCtx.grant_id);
  assert.equal(coordGrant.permission_mode, 'read_only');
  assert.deepEqual(coordGrant.modes, ['read']);
  assert.equal(coordGrant.workspace_jailed, false);

  const coordInfo = await h.callHost(coordCtx.grant_id, 'workspace_info');
  assert.equal(coordInfo.execution_scope, 'project');
  assert.deepEqual(coordInfo.extra_roots, [{ path: h.extra, missing: false }]);
  assert.equal(coordInfo.sandbox.mode, 'host_contained');

  const coordTurn = await h.buildTurnContext(coordCtx.grant_id);
  assert.deepEqual(coordTurn.extraRoots, [h.extra]);
  assert.ok(coordTurn.text.includes(JSON.stringify([h.extra])));

  const coordRead = await h.callHost(coordCtx.grant_id, 'files_read', {
    paths: [h.extraAppFile],
  });
  assert.equal(coordRead.files[0].external, false);
  assert.match(coordRead.files[0].content, /mygeminigirl/);
  await assert.rejects(
    h.callHost(coordCtx.grant_id, 'changes_apply', {
      idempotency_key: randomUUID(),
      files: [{ path: path.join(h.extra, 'coord-denied.txt'), expected_hash: null, content: 'no' }],
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    h.callHost(coordCtx.grant_id, 'commands_exec', {
      executable: process.execPath,
      args: ['-v'],
      cwd: h.extra,
      wait_ms: 10000,
      idempotency_key: randomUUID(),
    }),
    { code: 'SCOPE_DENIED' },
  );

  // 2. Spawn writable workers matching both workspace modes: inherit (primary) and worktree (isolated).
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_codex_arch',
    name: 'codex-arch',
    brief: 'Update extra folder architecture in inherit mode',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_ag_frontend',
    name: 'ag-frontend',
    brief: 'Update extra folder frontend in isolated worktree mode',
    permission: 'workspace_full',
    workspace: 'worktree',
  });

  await h.service.dispatchMemberTurn(swarmId, 'codex-arch');
  await h.service.dispatchMemberTurn(swarmId, 'ag-frontend');

  for (const spec of [
    { name: 'codex-arch', isWorktree: false, extraFile: 'arch-note.txt' },
    { name: 'ag-frontend', isWorktree: true, extraFile: 'frontend-note.txt' },
  ]) {
    const workerCtx = h.dispatched.find((d) => d.member.name === spec.name)!;
    assert.ok(workerCtx, `Expected dispatched turn for ${spec.name}`);
    const workerGrant = h.getGrant(workerCtx.grant_id);
    assert.equal(workerGrant.workspace_jailed, true);
    assert.equal(workerGrant.permission_mode, 'full_access');
    assert.equal(workerCtx.swarm_controls.worktree_jailed_writes, spec.isWorktree);

    const info = await h.callHost(workerCtx.grant_id, 'workspace_info');
    assert.equal(info.execution_scope, 'project');
    assert.deepEqual(info.extra_roots, [{ path: h.extra, missing: false }]);
    assert.equal(info.sandbox.mode, 'host_contained');
    if (spec.isWorktree) {
      assert.notEqual(normalizePath(info.workspace_root), normalizePath(h.primaryRoot));
      assert.equal(normalizePath(info.primary_workspace_root), normalizePath(h.primaryRoot));
    } else {
      assert.equal(normalizePath(info.workspace_root), normalizePath(h.primaryRoot));
    }

    const turnCtx = await h.buildTurnContext(workerCtx.grant_id);
    assert.deepEqual(turnCtx.extraRoots, [h.extra]);
    assert.ok(turnCtx.text.includes(JSON.stringify([h.extra])));

    // Allow group: read, list, write and execute inside extra_roots (and subdir).
    const listed = await h.callHost(workerCtx.grant_id, 'files_list', {
      path: h.extra,
      pattern: '**/*.ts',
    });
    assert.equal(listed.external, false);
    assert.ok(listed.entries.some((entry: any) => entry.path === h.extraAppFile));

    const read = await h.callHost(workerCtx.grant_id, 'files_read', { paths: [h.extraAppFile] });
    assert.equal(read.files[0].external, false);
    assert.match(read.files[0].content, /mygeminigirl/);

    const targetExtraFile = path.join(h.extra, spec.extraFile);
    const written = await h.callHost(workerCtx.grant_id, 'changes_apply', {
      idempotency_key: randomUUID(),
      files: [{ path: targetExtraFile, expected_hash: null, content: `written by ${spec.name}` }],
    });
    assert.equal(written.status, 'succeeded', JSON.stringify(written.result));
    assert.equal(written.result.files[0].external, false);
    assert.equal(await fs.readFile(targetExtraFile, 'utf8'), `written by ${spec.name}`);

    // For worktree worker, relative writes stay isolated inside the worktree rather than mutating primary.
    if (spec.isWorktree) {
      const wtOnly = await h.callHost(workerCtx.grant_id, 'changes_apply', {
        idempotency_key: randomUUID(),
        files: [{ path: 'worktree-only.txt', expected_hash: null, content: 'isolated' }],
      });
      assert.equal(wtOnly.status, 'succeeded');
      assert.equal(await fs.readFile(path.join(info.workspace_root, 'worktree-only.txt'), 'utf8'), 'isolated');
      await assert.rejects(fs.stat(path.join(h.primaryRoot, 'worktree-only.txt')), { code: 'ENOENT' });
    }

    const cmd = await h.callHost(workerCtx.grant_id, 'commands_exec', {
      executable: process.execPath,
      args: ['-e', 'console.log(process.cwd())'],
      cwd: h.extraSubdir,
      wait_ms: 10000,
      idempotency_key: randomUUID(),
    });
    assert.equal(cmd.status, 'succeeded', JSON.stringify(cmd.result));
    assert.equal(cmd.result.sandbox_mode, 'host_contained');
    assert.equal(
      normalizePath(
        (await h.callHost(workerCtx.grant_id, 'commands_output', { operation_id: cmd.id })).stdout.trim(),
      ),
      normalizePath(h.extraSubdir),
    );

    // Deny group: outside paths, .env and symlink escape stay strictly blocked.
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'files_read', { paths: [h.outsideSecretFile] }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(h.callHost(workerCtx.grant_id, 'files_list', { path: h.outside }), {
      code: 'SCOPE_DENIED',
    });
    const deniedWrite = await h.callHost(workerCtx.grant_id, 'changes_apply', {
      idempotency_key: randomUUID(),
      files: [{ path: path.join(h.outside, `${spec.name}-denied.txt`), expected_hash: null, content: 'no' }],
    });
    assert.equal(deniedWrite.result.error.code, 'SCOPE_DENIED');
    await assert.rejects(fs.stat(path.join(h.outside, `${spec.name}-denied.txt`)), { code: 'ENOENT' });
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'commands_exec', {
        executable: process.execPath,
        args: ['-v'],
        cwd: h.outside,
        wait_ms: 10000,
        idempotency_key: randomUUID(),
      }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'files_read', { paths: [h.extraEnvFile] }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'files_read', { paths: [path.join(h.escapeLink, 'secret.txt')] }),
      { code: 'PATH_UNSUPPORTED' },
    );
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'commands_exec', {
        executable: process.execPath,
        args: ['-v'],
        cwd: h.escapeLink,
        wait_ms: 10000,
        idempotency_key: randomUUID(),
      }),
      { code: 'PATH_UNSUPPORTED' },
    );
  }
});

test('default workspace_sandbox Swarm workers include project extra_roots in sandbox_writable_roots but exclude host sandbox_writable_paths', async (t) => {
  const h = await createSwarmExtraRootsHarness(t, {
    sandboxMode: undefined,
    hostSandboxWritable: true,
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_sandbox_swarm',
    title: 'Workspace sandbox Swarm regression',
    goal: 'Verify default workspace_sandbox extra_roots inheritance and host writable exclusion',
    prompt: 'Run sandboxed workers on registered extra folder.',
    coordinator_mode: 'dispatch_only',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_extra_workspace_sandbox',
  })) as { swarm: { id: string } };
  const swarmId = started.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordCtx = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_sb_inherit',
    name: 'worker-sb-inherit',
    brief: 'Run in workspace_sandbox inherit mode',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_sb_worktree',
    name: 'worker-sb-wt',
    brief: 'Run in workspace_sandbox worktree mode',
    permission: 'workspace_full',
    workspace: 'worktree',
  });

  await h.service.dispatchMemberTurn(swarmId, 'worker-sb-inherit');
  await h.service.dispatchMemberTurn(swarmId, 'worker-sb-wt');

  for (const name of ['worker-sb-inherit', 'worker-sb-wt']) {
    const workerCtx = h.dispatched.find((d) => d.member.name === name)!;
    const workerGrant = h.getGrant(workerCtx.grant_id);
    assert.equal(workerGrant.workspace_jailed, true);

    const info = await h.callHost(workerCtx.grant_id, 'workspace_info');
    assert.equal(info.execution_scope, 'project');
    assert.equal(info.sandbox.mode, 'workspace_sandbox');
    assert.deepEqual(info.extra_roots, [{ path: h.extra, missing: false }]);

    const marker = `${name}-ran.txt`;
    const execRes = await h.callHost(workerCtx.grant_id, 'commands_exec', {
      executable: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ok')`],
      cwd: h.extra,
      wait_ms: 10000,
      idempotency_key: randomUUID(),
    });
    assert.equal(execRes.status, 'succeeded', JSON.stringify(execRes.result));
    assert.equal(execRes.result.sandbox_mode, 'workspace_sandbox');
    assert.equal(await fs.readFile(path.join(h.extra, marker), 'utf8'), 'ok');

    const writableRoots = (execRes.result.sandbox_writable_roots as string[]).map(normalizePath);
    assert.ok(writableRoots.includes(normalizePath(info.workspace_root)));
    assert.ok(writableRoots.includes(normalizePath(h.extra)));
    assert.ok(
      !writableRoots.includes(normalizePath(h.hostWritable)),
      'workspace_jailed worker must never inherit host config.sandbox_writable_paths',
    );

    // Host-level sandbox_writable_paths and arbitrary outside paths stay denied to jailed workers.
    for (const deniedDir of [h.hostWritable, h.outside]) {
      await assert.rejects(
        h.callHost(workerCtx.grant_id, 'commands_exec', {
          executable: process.execPath,
          args: ['-v'],
          cwd: deniedDir,
          wait_ms: 10000,
          idempotency_key: randomUUID(),
        }),
        { code: 'SCOPE_DENIED' },
      );
    }
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'files_read', { paths: [h.hostWritableFile] }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(
      h.callHost(workerCtx.grant_id, 'files_read', { paths: [h.outsideSecretFile] }),
      { code: 'SCOPE_DENIED' },
    );
  }
});
