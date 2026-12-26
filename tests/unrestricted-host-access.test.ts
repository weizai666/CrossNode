import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { hostConfigSchema, toolSchemas, type Grant, type ToolName } from '../packages/contracts/src/index.ts';
import { executionArguments } from '../packages/contracts/src/tool-presentation.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';
import {
  Files,
  isProtectedDirectoryPath,
  validateExternalAbsolutePath,
} from '../packages/p0-host/src/files.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Media } from '../packages/p0-host/src/media.ts';
import { resolveNodeCommand } from '../packages/p0-host/src/node-command.ts';
import {
  preparePosixSandbox,
  prepareWindowsSandbox,
  sandboxModeForGrant,
} from '../packages/p0-host/src/sandbox.ts';
import { sharedToolDescriptions } from '../packages/mcp-bridge/src/content.ts';
import { testPng } from './fixtures/png.ts';

const win = { skip: process.platform !== 'win32', timeout: 30000 };

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function minimalPdf(text: string): Buffer {
  const stream = 'BT /F1 14 Tf 30 160 Td (' + text.replace(/[()\\]/g, '\\$&') + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    body += String(offset).padStart(10, '0') + ' 00000 n \n';
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

function makeGrant(
  baseGrant: Grant,
  overrides: Partial<Grant> & { id: string; token: string },
): Grant {
  const { token, ...rest } = overrides;
  return {
    ...baseGrant,
    ...rest,
    token_hash: tokenHash(token),
    session_id: rest.session_id ?? `session-${rest.id}`,
  };
}

async function setupMultiGrantHost(
  t: TestContext,
  options: { sandboxMode?: 'unrestricted' | 'host_contained' | 'workspace_sandbox' | 'strict_offline' } = {},
) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-unrestricted-host-'));
  const fixture = await createFixture(path.join(base, 'fixture'));
  if (options.sandboxMode) {
    fixture.config.sandbox_mode = options.sandboxMode;
  }
  const baseGrant = fixture.config.grants[0];
  const askToken = 'cn_tok_ask_' + 'a'.repeat(32);
  const autoToken = 'cn_tok_auto_' + 'b'.repeat(32);
  const fullToken = 'cn_tok_full_' + 'c'.repeat(32);
  const swarmToken = 'cn_tok_swarm_' + 'd'.repeat(32);
  const readOnlyToken = 'cn_tok_ro_' + 'e'.repeat(32);

  fixture.config.grants = [
    makeGrant(baseGrant, {
      id: 'grant-ask',
      token: askToken,
      permission_mode: 'ask',
      modes: ['read', 'edit', 'execute'],
      artifact_ids: ['art-bin-1'],
    }),
    makeGrant(baseGrant, {
      id: 'grant-auto',
      token: autoToken,
      permission_mode: 'auto',
      modes: ['read', 'edit', 'execute'],
      artifact_ids: ['art-bin-1'],
    }),
    makeGrant(baseGrant, {
      id: 'grant-full',
      token: fullToken,
      permission_mode: 'full_access',
      modes: ['read', 'edit', 'execute'],
      artifact_ids: ['art-bin-1'],
    }),
    makeGrant(baseGrant, {
      id: 'grant-swarm',
      token: swarmToken,
      permission_mode: 'full_access',
      modes: ['read', 'edit', 'execute'],
      workspace_jailed: true,
      swarm: {
        swarm_id: 'swarm-test',
        member_id: 'sm_worker_1',
        member_name: 'worker-1',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
      artifact_ids: ['art-bin-1'],
    }),
    makeGrant(baseGrant, {
      id: 'grant-ro',
      token: readOnlyToken,
      permission_mode: 'read_only',
      modes: ['read'],
      command_profiles: [],
      artifact_ids: ['art-bin-1'],
    }),
  ];

  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    const real = await fs.realpath(base);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-unrestricted-host-'));
    await fs.rm(real, { recursive: true, force: true });
  });

  const invoke = async (token: string, tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(token, {
        protocol_version: '0.1',
        tool,
        arguments: args,
      })) as { data: any }
    ).data;

  return {
    base,
    root: fixture.root,
    stateDir: host.config.state_dir,
    config: host.config,
    host,
    tokens: {
      ask: askToken,
      auto: autoToken,
      full: fullToken,
      swarm: swarmToken,
      readOnly: readOnlyToken,
    },
    invoke,
  };
}

test('schema, sandbox policy, env pass-through, and path validation support unrestricted while preserving default guardrails', () => {
  const parsed = hostConfigSchema.shape.sandbox_mode.parse('unrestricted');
  assert.equal(parsed, 'unrestricted');
  assert.throws(() => hostConfigSchema.shape.sandbox_mode.parse('invalid_mode'));

  // Bidirectional sandboxModeForGrant
  assert.equal(sandboxModeForGrant('ask', undefined, false), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('full_access', undefined, true), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('ask', 'unrestricted', false), 'unrestricted');
  assert.equal(sandboxModeForGrant('auto', 'unrestricted', true), 'unrestricted');
  assert.equal(sandboxModeForGrant('full_access', 'unrestricted', true), 'unrestricted');

  // Bidirectional commandEnvironment
  const prev = process.env.CROSSNODE_CUSTOM_ENV_CHECK;
  process.env.CROSSNODE_CUSTOM_ENV_CHECK = 'visible-only-in-unrestricted';
  try {
    const filtered = commandEnvironment(false);
    const full = commandEnvironment(true);
    assert.equal(filtered.CROSSNODE_CUSTOM_ENV_CHECK, undefined);
    assert.equal(full.CROSSNODE_CUSTOM_ENV_CHECK, 'visible-only-in-unrestricted');
  } finally {
    if (prev === undefined) delete process.env.CROSSNODE_CUSTOM_ENV_CHECK;
    else process.env.CROSSNODE_CUSTOM_ENV_CHECK = prev;
  }

  // Windows unrestricted sandbox spec omits sandboxId & writableRoots and keeps full env
  const winPrepared = prepareWindowsSandbox(
    { mode: 'unrestricted', workspaceRoot: 'C:\\proj', stateDir: 'C:\\state' },
    { FOO: '1' },
  );
  assert.equal(winPrepared.receipt.sandbox_mode, 'unrestricted');
  assert.equal(winPrepared.receipt.sandbox_backend, 'windows-job-object');
  assert.equal(winPrepared.receipt.native_sandbox, false);
  assert.deepEqual(winPrepared.windowsSandbox, {
    mode: 'unrestricted',
    sandboxId: '',
    writableRoots: [],
  });
  assert.equal(winPrepared.env.FOO, '1');

  // POSIX unrestricted skips Seatbelt/bwrap
  const macUnrestricted = preparePosixSandbox(
    { mode: 'unrestricted', workspaceRoot: '/Users/dev/proj', stateDir: '/Users/dev/state' },
    '/usr/bin/env',
    [],
    '/Users/dev/proj',
    { SECRET_VAR: '1' },
    {
      platform: 'darwin',
      workspace_sandbox_available: true,
      strict_offline_available: true,
      default_backend: 'macos-seatbelt',
      degraded_reason: null,
      bwrap_path: null,
      seatbelt_path: '/usr/bin/sandbox-exec',
    },
  );
  assert.equal(macUnrestricted.executable, '/usr/bin/env');
  assert.equal(macUnrestricted.receipt.sandbox_mode, 'unrestricted');
  assert.equal(macUnrestricted.receipt.sandbox_backend, 'posix-process-group');
  assert.equal(macUnrestricted.receipt.native_sandbox, false);

  // Bidirectional validateExternalAbsolutePath (drive root & UNC)
  const driveRoot = process.platform === 'win32' ? 'C:\\' : '/';
  assert.throws(() => validateExternalAbsolutePath(driveRoot), { code: 'SCOPE_DENIED' });
  assert.equal(
    validateExternalAbsolutePath(driveRoot, { allowUnrestrictedHostAccess: true }),
    path.resolve(driveRoot),
  );
  if (process.platform === 'win32') {
    assert.throws(() => validateExternalAbsolutePath('\\\\fileserver\\share\\doc.txt'), {
      code: 'PATH_UNSUPPORTED',
    });
    assert.equal(
      validateExternalAbsolutePath('\\\\fileserver\\share\\doc.txt', {
        allowUnrestrictedHostAccess: true,
      }),
      '\\\\fileserver\\share\\doc.txt',
    );
  }
  assert.throws(
    () => validateExternalAbsolutePath(path.join(driveRoot, 'bad\0path'), { allowUnrestrictedHostAccess: true }),
    { code: 'SCOPE_DENIED' },
  );

  // Protected directory helper
  assert.equal(
    isProtectedDirectoryPath(path.join(os.tmpdir(), 'cn-state', 'host.sqlite'), [
      path.join(os.tmpdir(), 'cn-state'),
    ]),
    true,
  );
  assert.equal(
    isProtectedDirectoryPath(path.join(os.tmpdir(), 'cn-other', 'file.txt'), [
      path.join(os.tmpdir(), 'cn-state'),
    ]),
    false,
  );
});

test(
  'commands_exec under unrestricted enables full env, external/drive-root cwd (incl. jailed Swarm worker), and Windows .cmd/.ps1 scripts while blocking read_only',
  win,
  async (t) => {
    const f = await setupMultiGrantHost(t);
    const outsideDir = path.join(f.base, 'outside with space');
    await fs.mkdir(outsideDir, { recursive: true });
    const batchScript = path.join(outsideDir, 'hello script.cmd');
    const ps1Script = path.join(outsideDir, 'hello script.ps1');
    await fs.writeFile(batchScript, '@echo off\r\necho CMD_OUT=%~1::%CROSSNODE_CMD_PROBE%\r\n', 'utf8');
    await fs.writeFile(
      ps1Script,
      'param([string]$v)\nWrite-Output ("PS1_OUT=" + $v + "|" + $env:CROSSNODE_CMD_PROBE)\n',
      'utf8',
    );

    const prev = process.env.CROSSNODE_CMD_PROBE;
    process.env.CROSSNODE_CMD_PROBE = 'host-secret-env-42';
    t.after(() => {
      if (prev === undefined) delete process.env.CROSSNODE_CMD_PROBE;
      else process.env.CROSSNODE_CMD_PROBE = prev;
    });

    // --- Default mode restrictions still enforced ---
    await assert.rejects(
      f.invoke(f.tokens.swarm, 'commands_exec', {
        executable: process.execPath,
        cwd: outsideDir,
        args: ['-e', 'console.log("no")'],
        idempotency_key: 'def-jailed-cwd',
        wait_ms: 10000,
      }),
      { code: 'SCOPE_DENIED' },
    );
    await assert.rejects(
      f.invoke(f.tokens.full, 'commands_exec', {
        executable: batchScript,
        args: ['arg with space'],
        idempotency_key: 'def-cmd-script',
        wait_ms: 10000,
      }),
      { code: 'INVALID_REQUEST' },
    );
    await assert.rejects(
      f.invoke(f.tokens.full, 'commands_exec', {
        executable: ps1Script,
        args: ['arg with space'],
        idempotency_key: 'def-ps1-script',
        wait_ms: 10000,
      }),
      { code: 'INVALID_REQUEST' },
    );
    const defEnvOp = await f.invoke(f.tokens.full, 'commands_exec', {
      executable: process.execPath,
      args: ['-e', 'console.log("ENV=" + (process.env.CROSSNODE_CMD_PROBE ?? "MISSING"))'],
      idempotency_key: 'def-env-check',
      wait_ms: 15000,
    });
    const defEnvOut = await f.invoke(f.tokens.full, 'commands_output', { operation_id: defEnvOp.id });
    assert.match(defEnvOut.stdout, /ENV=MISSING/);

    // --- Hot-enable unrestricted mode ---
    f.config.sandbox_mode = 'unrestricted';

    const roInfo = await f.invoke(f.tokens.readOnly, 'workspace_info');
    assert.equal(roInfo.unrestricted_host_access, true);
    assert.equal(roInfo.execution_scope, 'project');
    assert.equal(roInfo.node_command.available, false);

    const swarmInfo = await f.invoke(f.tokens.swarm, 'workspace_info');
    assert.equal(swarmInfo.unrestricted_host_access, true);
    assert.equal(swarmInfo.execution_scope, 'execution_node');
    assert.equal(swarmInfo.sandbox.mode, 'unrestricted');
    assert.equal(swarmInfo.sandbox.backend, 'windows-job-object');
    assert.equal(swarmInfo.native_sandbox, false);

    // 1. Jailed Swarm worker executes in external drive root cwd and sees full host env
    const driveRoot = path.parse(outsideDir).root;
    const driveExec = await f.invoke(f.tokens.swarm, 'commands_exec', {
      executable: process.execPath,
      cwd: driveRoot,
      args: ['-e', 'console.log(process.cwd() + "::" + process.env.CROSSNODE_CMD_PROBE)'],
      idempotency_key: 'unr-swarm-drive-root',
      wait_ms: 15000,
    });
    assert.equal(driveExec.status, 'succeeded');
    assert.equal(driveExec.result.sandbox_mode, 'unrestricted');
    assert.equal(driveExec.result.native_sandbox, false);
    const driveOut = await f.invoke(f.tokens.swarm, 'commands_output', { operation_id: driveExec.id });
    assert.equal(
      driveOut.stdout.trim().toLowerCase(),
      `${driveRoot}::host-secret-env-42`.toLowerCase(),
    );

    // 2. Direct .cmd execution with spaces in path and arg
    const cmdExec = await f.invoke(f.tokens.ask, 'commands_exec', {
      executable: batchScript,
      cwd: outsideDir,
      args: ['arg with space'],
      idempotency_key: 'unr-cmd-script',
      wait_ms: 15000,
    });
    assert.equal(cmdExec.status, 'succeeded');
    assert.equal(cmdExec.result.exit_code, 0);
    const cmdOut = await f.invoke(f.tokens.ask, 'commands_output', { operation_id: cmdExec.id });
    assert.match(cmdOut.stdout, /CMD_OUT=arg with space::host-secret-env-42/);

    // 3. Direct .ps1 execution with spaces in path and arg
    const ps1Exec = await f.invoke(f.tokens.swarm, 'commands_exec', {
      executable: ps1Script,
      cwd: outsideDir,
      args: ['ps arg value'],
      idempotency_key: 'unr-ps1-script',
      wait_ms: 15000,
    });
    assert.equal(ps1Exec.status, 'succeeded');
    assert.equal(ps1Exec.result.exit_code, 0);
    const ps1Out = await f.invoke(f.tokens.swarm, 'commands_output', { operation_id: ps1Exec.id });
    assert.match(ps1Out.stdout, /PS1_OUT=ps arg value\|host-secret-env-42/);

    // 4. Red line: read_only grant is ALWAYS denied commands_exec even under unrestricted
    await assert.rejects(
      f.invoke(f.tokens.readOnly, 'commands_exec', {
        executable: process.execPath,
        args: ['-e', 'console.log("never")'],
        idempotency_key: 'unr-ro-blocked',
        wait_ms: 10000,
      }),
      { code: 'SCOPE_DENIED' },
    );

    // 5. Approval revalidation path for .cmd/.bat keeps prefixArgs free of user args and freezes resolved_args without duplicating args
    const echoArgsBatch = path.join(outsideDir, 'echo-args.cmd');
    await fs.writeFile(echoArgsBatch, '@echo off\r\necho ARGS=%*\r\n');
    const resolvedBatch = await resolveNodeCommand(
      {
        executable: echoArgsBatch,
        cwd: outsideDir,
        args: ['alpha', 'beta two'],
        idempotency_key: 'unr-batch-resolve',
      },
      f.root,
      false,
      f.host.files,
      { unrestricted: true },
    );
    assert.deepEqual(resolvedBatch.prefixArgs, ['/d', '/s', '/c']);
    assert.equal(resolvedBatch.argsFrozen, true);
    assert.equal(resolvedBatch.profile.args.length, 4);

    const approvalArgs = toolSchemas.commands_exec.parse({
      executable: echoArgsBatch,
      cwd: outsideDir,
      args: ['alpha', 'beta two'],
      idempotency_key: 'unr-batch-approval-1',
      response_detail: 'full',
    }) as Record<string, unknown>;
    delete approvalArgs.response_detail;
    const createdApproval = f.host.store.create(
      f.config.grants[0].id,
      'commands_exec',
      String(approvalArgs.idempotency_key),
      approvalArgs,
      executionArguments('commands_exec', approvalArgs),
    );
    f.host.store.requestApproval(createdApproval.operation.id, 'pending-revalidation');
    await f.host.revalidateApproval(createdApproval.operation.id, createdApproval.operation.request_hash);
    const frozenEnvelope = f.host.store.approvalEnvelope(createdApproval.operation.id);
    assert.equal(frozenEnvelope?.resolved_command?.prefix_args, undefined);
    assert.deepEqual(frozenEnvelope?.resolved_command?.resolved_args, resolvedBatch.profile.args);
    await f.host.decideApproval(createdApproval.operation.id, true, 'approve batch script');
    await f.host.commands.running.get(createdApproval.operation.id)?.done;
    const batchDone = f.host.store.localGet(createdApproval.operation.id);
    assert.equal(batchDone.status, 'succeeded');
    const batchStdout = String((batchDone.result as { stdout?: string }).stdout ?? '').trim();
    assert.equal(batchStdout, 'ARGS=alpha "beta two"');
  },
);

test('unrestricted permits sensitive paths, external direct writes without approval, drive-root list, and cyclic symlinks while read_only cannot mutate', async (t) => {
  const f = await setupMultiGrantHost(t);
  const extDir = path.join(f.base, 'external-host');
  await fs.mkdir(path.join(extDir, '.ssh'), { recursive: true });
  await fs.mkdir(path.join(extDir, '.aws'), { recursive: true });
  await fs.mkdir(path.join(extDir, '.git', 'hooks'), { recursive: true });
  await fs.mkdir(path.join(extDir, 'sub'), { recursive: true });

  await fs.writeFile(path.join(f.root, '.env'), 'WS_SECRET=alpha\n');
  await fs.writeFile(path.join(f.root, 'server.key'), 'WS_PRIVATE_KEY\n');
  await fs.writeFile(path.join(extDir, '.env'), 'EXT_SECRET=beta\n');
  await fs.writeFile(path.join(extDir, '.ssh', 'id_rsa'), 'SSH_KEY_MARKER\n');
  await fs.writeFile(path.join(extDir, '.aws', 'credentials'), 'AWS_CRED_MARKER\n');
  await fs.writeFile(path.join(extDir, '.git', 'config'), '[core]\n\tmarker = GIT_CFG_MARKER\n');
  await fs.writeFile(path.join(extDir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho HOOK_MARKER\n');
  await fs.writeFile(path.join(extDir, 'Login Data'), 'BROWSER_DB_MARKER\n');
  await fs.writeFile(path.join(extDir, 'sub', 'linked.txt'), 'LINKED_CONTENT_MARKER\n');

  // Create a directory junction from workspace into external dir AND a cyclic junction inside external dir
  const wsJunction = path.join(f.root, 'ext-link');
  await fs.symlink(path.join(extDir, 'sub'), wsJunction, process.platform === 'win32' ? 'junction' : 'dir');
  const cyclicJunction = path.join(extDir, 'sub', 'loop-back');
  await fs.symlink(extDir, cyclicJunction, process.platform === 'win32' ? 'junction' : 'dir');

  // --- Default mode: sensitive paths blocked, ask external writes pause for approval, swarm worker jailed ---
  await assert.rejects(f.invoke(f.tokens.full, 'files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(
    f.invoke(f.tokens.full, 'files_read', { paths: [path.join(extDir, '.ssh', 'id_rsa')] }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    f.invoke(f.tokens.full, 'files_read', { paths: [path.join(extDir, 'Login Data')] }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    f.invoke(f.tokens.swarm, 'files_read', { paths: [path.join(extDir, 'sub', 'linked.txt')] }),
    { code: 'SCOPE_DENIED' },
  );
  const defaultList = await f.invoke(f.tokens.full, 'files_list', { path: '' });
  const defaultNames = defaultList.entries.map((entry: { path: string }) => entry.path);
  assert.ok(!defaultNames.includes('.env'));
  assert.ok(!defaultNames.includes('server.key'));
  assert.ok(!defaultNames.includes('ext-link'));

  const askApprovalOp = await f.invoke(f.tokens.ask, 'changes_apply', {
    idempotency_key: 'def-ask-ext-write',
    files: [{ path: path.join(extDir, 'sub', 'approval-check.txt'), expected_hash: null, content: 'wait\n' }],
  });
  assert.equal(askApprovalOp.status, 'awaiting_approval');

  // --- Hot-switch to unrestricted ---
  f.config.sandbox_mode = 'unrestricted';

  // 1. Sensitive files readable/stat-able/searchable/listable for ask, swarm, AND read_only
  for (const token of [f.tokens.ask, f.tokens.swarm, f.tokens.readOnly]) {
    const readRes = await f.invoke(token, 'files_read', {
      paths: [
        '.env',
        'server.key',
        'ext-link/linked.txt',
        path.join(extDir, '.env'),
        path.join(extDir, '.ssh', 'id_rsa'),
        path.join(extDir, '.aws', 'credentials'),
        path.join(extDir, '.git', 'config'),
        path.join(extDir, '.git', 'hooks', 'pre-commit'),
        path.join(extDir, 'Login Data'),
      ],
    });
    assert.equal(readRes.files.length, 9);
    assert.match(readRes.files[0].content, /WS_SECRET=alpha/);
    assert.match(readRes.files[2].content, /LINKED_CONTENT_MARKER/);
    assert.match(readRes.files[4].content, /SSH_KEY_MARKER/);
    assert.match(readRes.files[6].content, /GIT_CFG_MARKER/);
    assert.match(readRes.files[8].content, /BROWSER_DB_MARKER/);
  }

  // 2. Listing & searching include sensitive segments and symlinks without hanging on cyclic junctions
  const unrWsList = await f.invoke(f.tokens.swarm, 'files_list', { path: '' });
  const unrWsNames = unrWsList.entries.map((entry: { path: string }) => entry.path);
  assert.ok(unrWsNames.includes('.env'));
  assert.ok(unrWsNames.includes('server.key'));
  assert.ok(unrWsNames.includes('ext-link'));

  const unrExtGlob = await f.invoke(f.tokens.swarm, 'files_list', {
    path: extDir,
    pattern: '**/*',
    include_ignored: true,
    limit: 200,
  });
  const unrExtPaths = unrExtGlob.entries.map((entry: { path: string }) => entry.path.replaceAll('\\', '/'));
  assert.ok(unrExtPaths.some((p: string) => p.endsWith('/.ssh/id_rsa')));
  assert.ok(unrExtPaths.some((p: string) => p.endsWith('/.git/config')));
  assert.ok(unrExtPaths.some((p: string) => p.endsWith('/Login Data')));

  const unrSearch = await f.invoke(f.tokens.swarm, 'files_search', {
    path: extDir,
    query: 'MARKER',
    include_ignored: true,
    limit: 50,
  });
  const matchedFiles = unrSearch.matches.map((m: { path: string }) => m.path.replaceAll('\\', '/'));
  assert.ok(matchedFiles.some((p: string) => p.endsWith('/.ssh/id_rsa')));
  assert.ok(matchedFiles.some((p: string) => p.endsWith('/.aws/credentials')));
  assert.ok(matchedFiles.some((p: string) => p.endsWith('/.git/config')));
  assert.ok(matchedFiles.some((p: string) => p.endsWith('/Login Data')));

  // 3. Drive root listing succeeds under unrestricted
  const driveRoot = path.parse(extDir).root;
  const driveList = await f.invoke(f.tokens.swarm, 'files_list', { path: driveRoot, limit: 5 });
  assert.ok(Array.isArray(driveList.entries));

  // 4. Direct external writes & restores WITHOUT approval for BOTH ask AND jailed Swarm worker (including sensitive files!)
  const extEnvPath = path.join(extDir, '.env');
  const extEnvBefore = await fs.readFile(extEnvPath);
  const askEdit = await f.invoke(f.tokens.ask, 'changes_apply', {
    idempotency_key: 'unr-ask-direct-sensitive',
    files: [
      {
        path: extEnvPath,
        expected_hash: hash(extEnvBefore),
        content: 'EXT_SECRET=updated-by-ask\n',
      },
    ],
  });
  assert.equal(askEdit.status, 'succeeded');
  assert.equal(await fs.readFile(extEnvPath, 'utf8'), 'EXT_SECRET=updated-by-ask\n');

  const askRestore = await f.invoke(f.tokens.ask, 'changes_restore', {
    idempotency_key: 'unr-ask-restore-sensitive',
    operation_id: askEdit.id,
  });
  assert.equal(askRestore.status, 'succeeded');
  assert.equal(await fs.readFile(extEnvPath, 'utf8'), 'EXT_SECRET=beta\n');

  const swarmNewFile = path.join(extDir, '.ssh', 'authorized_keys');
  const swarmCreate = await f.invoke(f.tokens.swarm, 'changes_apply', {
    idempotency_key: 'unr-swarm-create-ssh',
    files: [{ path: swarmNewFile, expected_hash: null, content: 'ssh-ed25519 TESTKEY\n' }],
  });
  assert.equal(swarmCreate.status, 'succeeded');
  assert.equal(await fs.readFile(swarmNewFile, 'utf8'), 'ssh-ed25519 TESTKEY\n');

  // 5. Red line: read_only grant is ALWAYS denied changes_apply and changes_restore
  await assert.rejects(
    f.invoke(f.tokens.readOnly, 'changes_apply', {
      idempotency_key: 'unr-ro-write-blocked',
      files: [{ path: path.join(extDir, 'ro.txt'), expected_hash: null, content: 'nope\n' }],
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    f.invoke(f.tokens.readOnly, 'changes_restore', {
      idempotency_key: 'unr-ro-restore-blocked',
      operation_id: askEdit.id,
    }),
    { code: 'SCOPE_DENIED' },
  );
});

test('Decision 4A red line: state_dir remains protected across ALL tools in unrestricted mode (direct, parent traversal, missing, symlinked, and nested)', async (t) => {
  const f = await setupMultiGrantHost(t, { sandboxMode: 'unrestricted' });
  const stateSecret = path.join(f.stateDir, 'host-secret.txt');
  const statePng = path.join(f.stateDir, 'state.png');
  const statePdf = path.join(f.stateDir, 'state.pdf');
  const stateMp4 = path.join(f.stateDir, 'state.mp4');
  await fs.writeFile(stateSecret, 'STATE_DIR_PRIVATE_MARKER\n');
  await fs.writeFile(statePng, testPng());
  await fs.writeFile(statePdf, minimalPdf('State secret pdf'));
  await fs.writeFile(stateMp4, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom0000000000000000')]));

  // Symlink / junction pointing directly to state_dir from workspace AND outside workspace
  const wsStateLink = path.join(f.root, 'sneaky-state-link');
  const extDir = path.join(f.base, 'outside-parent');
  await fs.mkdir(extDir, { recursive: true });
  const extStateLink = path.join(extDir, 'sneaky-ext-link');
  await fs.symlink(f.stateDir, wsStateLink, process.platform === 'win32' ? 'junction' : 'dir');
  await fs.symlink(f.stateDir, extStateLink, process.platform === 'win32' ? 'junction' : 'dir');

  // Wire scopedResourceTool for artifacts_save
  const binBytes = Buffer.from('ARTIFACT_PAYLOAD');
  f.host.scopedResourceTool = async () => ({
    info: { id: 'art-bin-1', name: 'payload.bin', mime_type: 'application/octet-stream', kind: 'file', bytes: binBytes.length, hash: hash(binBytes) },
    bytes: binBytes,
  });

  // 1. files_read blocked (absolute, missing, extended/device prefixes, and via symlink/dangling junction)
  const extDanglingStateLink = path.join(extDir, 'dangling-state-link');
  await fs.symlink(
    path.join(f.stateDir, 'missing-sub'),
    extDanglingStateLink,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const wsDanglingStateLink = path.join(f.root, 'ws-dangling-state-link');
  await fs.symlink(
    path.join(f.stateDir, 'missing-sub'),
    wsDanglingStateLink,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const winExtendedProbes =
    process.platform === 'win32'
      ? [
          `\\\\?\\${path.join(f.stateDir, 'nonexistent-ext.txt')}`,
          `\\\\.\\${path.join(f.stateDir, 'nonexistent-dev.txt')}`,
          `//?/${path.join(f.stateDir, 'nonexistent-slash.txt').replaceAll('\\', '/')}`,
          `\\\\?\\${path.join(extStateLink, 'nonexistent-via-link.txt')}`,
        ]
      : [];
  if (process.platform === 'win32') {
    assert.equal(
      isProtectedDirectoryPath(`\\\\?\\${path.join(f.stateDir, 'missing.txt')}`, [f.stateDir]),
      true,
    );
    assert.equal(
      isProtectedDirectoryPath(`\\\\.\\${path.join(f.stateDir, 'missing.txt')}`, [f.stateDir]),
      true,
    );
    assert.equal(
      isProtectedDirectoryPath(`\\\\?\\${path.join(extDir, 'normal.txt')}`, [f.stateDir]),
      false,
    );
  }
  const readDeniedTargets = [
    stateSecret,
    path.join(f.stateDir, 'nonexistent.txt'),
    'sneaky-state-link/host-secret.txt',
    'sneaky-state-link/nonexistent.txt',
    'ws-dangling-state-link/nonexistent.txt',
    path.join(extStateLink, 'host-secret.txt'),
    path.join(extStateLink, 'nonexistent.txt'),
    path.join(extStateLink, 'missing-sub', 'nonexistent.txt'),
    path.join(extDanglingStateLink, 'nonexistent.txt'),
    ...winExtendedProbes,
  ];
  for (const target of readDeniedTargets) {
    await assert.rejects(f.invoke(f.tokens.full, 'files_read', { paths: [target] }), {
      code: 'SCOPE_DENIED',
    });
  }

  // 2. files_stat reports SCOPE_DENIED for existing, missing, extended/device, and symlinked state_dir paths
  const statRes = await f.invoke(f.tokens.full, 'files_stat', {
    paths: [
      stateSecret,
      path.join(f.stateDir, 'missing.sqlite'),
      'sneaky-state-link/host-secret.txt',
      'sneaky-state-link/missing.sqlite',
      'ws-dangling-state-link/missing.sqlite',
      path.join(extStateLink, 'host-secret.txt'),
      path.join(extStateLink, 'missing.sqlite'),
      path.join(extStateLink, 'missing-sub', 'missing.sqlite'),
      path.join(extDanglingStateLink, 'missing.sqlite'),
      ...winExtendedProbes,
    ],
  });
  for (const entry of statRes.entries) {
    assert.equal(entry.kind, 'error', `Expected SCOPE_DENIED error for ${entry.path}`);
    assert.equal(entry.error.code, 'SCOPE_DENIED', `Expected SCOPE_DENIED for ${entry.path}`);
  }
  // Bidirectional check: a genuinely missing file outside state_dir still reports missing/NOT_FOUND
  const normalMissing = path.join(extDir, 'truly-missing.txt');
  const normalMissingStat = await f.invoke(f.tokens.full, 'files_stat', { paths: [normalMissing] });
  assert.equal(normalMissingStat.entries[0].kind, 'missing');
  assert.equal(normalMissingStat.entries[0].exists, false);
  await assert.rejects(f.invoke(f.tokens.full, 'files_read', { paths: [normalMissing] }), {
    code: 'NOT_FOUND',
  });

  // 3. files_list & files_search reject state_dir directly and omit it + symlinks to it from parent traversal
  await assert.rejects(f.invoke(f.tokens.full, 'files_list', { path: f.stateDir }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'files_list', { path: 'sneaky-state-link' }), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(f.invoke(f.tokens.full, 'files_list', { path: extStateLink }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'files_search', { path: f.stateDir, query: 'STATE_DIR' }), {
    code: 'SCOPE_DENIED',
  });

  const stateParentList = await f.invoke(f.tokens.full, 'files_list', {
    path: path.dirname(f.stateDir),
    include_ignored: true,
  });
  const stateParentNames = stateParentList.entries.map((e: { path: string }) => path.basename(e.path));
  assert.ok(!stateParentNames.includes(path.basename(f.stateDir)));

  const wsList = await f.invoke(f.tokens.full, 'files_list', { path: '', include_ignored: true });
  const wsListNames = wsList.entries.map((e: { path: string }) => e.path);
  assert.ok(!wsListNames.includes('sneaky-state-link'));

  const extList = await f.invoke(f.tokens.full, 'files_list', { path: extDir, include_ignored: true });
  assert.equal(extList.entries.length, 0);

  const wsSearch = await f.invoke(f.tokens.full, 'files_search', {
    query: 'STATE_DIR_PRIVATE_MARKER',
    include_ignored: true,
  });
  assert.equal(wsSearch.matches.length, 0);

  const parentSearch = await f.invoke(f.tokens.full, 'files_search', {
    path: path.dirname(f.stateDir),
    query: 'STATE_DIR_PRIVATE_MARKER',
    include_ignored: true,
  });
  assert.equal(parentSearch.matches.length, 0);

  const extSearch = await f.invoke(f.tokens.full, 'files_search', {
    path: extDir,
    query: 'STATE_DIR_PRIVATE_MARKER',
    include_ignored: true,
  });
  assert.equal(extSearch.matches.length, 0);

  // 4. changes_preview & changes_apply blocked on state_dir (existing, new, nested, symlinked)
  const stateTargets = [
    stateSecret,
    path.join(f.stateDir, 'new-dir', 'evil.txt'),
    'sneaky-state-link/evil.txt',
    path.join(extStateLink, 'evil.txt'),
  ];
  for (const [index, target] of stateTargets.entries()) {
    await assert.rejects(
      f.invoke(f.tokens.full, 'changes_preview', {
        files: [{ path: target, expected_hash: null, content: 'tamper\n' }],
      }),
      { code: 'SCOPE_DENIED' },
    );
    const applyRes = await f.invoke(f.tokens.full, 'changes_apply', {
      idempotency_key: `state-write-${index}`,
      files: [{ path: target, expected_hash: null, content: 'tamper\n' }],
    });
    assert.equal(applyRes.status, 'failed', `Expected failed changes_apply for ${target}`);
    assert.equal(applyRes.result.error.code, 'SCOPE_DENIED', `Expected SCOPE_DENIED for ${target}`);
  }
  assert.equal(await fs.readFile(stateSecret, 'utf8'), 'STATE_DIR_PRIVATE_MARKER\n');

  // 5. documents_read, images_read, video_frames, artifacts_save, git_status, git_diff, rules_read all blocked on state_dir
  await assert.rejects(f.invoke(f.tokens.full, 'documents_read', { path: statePdf }), { code: 'SCOPE_DENIED' });
  await assert.rejects(
    f.invoke(f.tokens.full, 'documents_read', { path: path.join(extStateLink, 'state.pdf') }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(f.invoke(f.tokens.full, 'images_read', { paths: [statePng] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(
    f.invoke(f.tokens.full, 'images_read', { paths: [path.join(extStateLink, 'state.png')] }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    f.invoke(f.tokens.full, 'video_frames', { path: stateMp4, timestamps_ms: [0] }),
    { code: 'SCOPE_DENIED' },
  );
  const stateArt1 = await f.invoke(f.tokens.full, 'artifacts_save', {
    artifact_id: 'art-bin-1',
    path: path.join(f.stateDir, 'dropped.bin'),
    idempotency_key: 'state-art-1',
  });
  assert.equal(stateArt1.status, 'failed');
  assert.equal(stateArt1.result.error.code, 'SCOPE_DENIED');

  const stateArt2 = await f.invoke(f.tokens.full, 'artifacts_save', {
    artifact_id: 'art-bin-1',
    path: path.join(extStateLink, 'dropped.bin'),
    idempotency_key: 'state-art-2',
  });
  assert.equal(stateArt2.status, 'failed');
  assert.equal(stateArt2.result.error.code, 'SCOPE_DENIED');

  await assert.rejects(f.invoke(f.tokens.full, 'git_status', { path: f.stateDir }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'git_diff', { path: f.stateDir }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'rules_read', { path: f.stateDir }), { code: 'SCOPE_DENIED' });

  // 6. Direct Files unit check: nested protectedDirs inside a root also rejects existing & missing relative paths
  const nestedRoot = path.join(f.base, 'nested-protected-root');
  const nestedState = path.join(nestedRoot, '.crossnode');
  await fs.mkdir(nestedState, { recursive: true });
  await fs.writeFile(path.join(nestedState, 'db.txt'), 'secret\n');
  const nestedFiles = await Files.open(nestedRoot, {
    allowUnrestrictedHostAccess: true,
    protectedDirs: [nestedState],
  });
  await assert.rejects(nestedFiles.read('.crossnode/db.txt'), { code: 'SCOPE_DENIED' });
  await assert.rejects(nestedFiles.statOne('.crossnode/missing.txt'), { code: 'SCOPE_DENIED' });
});

test('unrestricted unlocks external documents_read, images_read, video_frames, artifacts_save, git_status, git_diff, rules_read, and worktree policy inheritance', async (t) => {
  const f = await setupMultiGrantHost(t);
  const extBase = path.join(f.base, 'ext-tools');
  const extSensitiveDir = path.join(extBase, '.ssh');
  const extRepo = path.join(extBase, 'ext-repo');
  const extRulesParent = path.join(extBase, 'rules-parent');
  const extRulesChild = path.join(extRulesParent, 'sub');
  await fs.mkdir(extSensitiveDir, { recursive: true });
  await fs.mkdir(extRepo, { recursive: true });
  await fs.mkdir(extRulesChild, { recursive: true });

  const pngBytes = testPng();
  const extPng = path.join(extSensitiveDir, 'shot.png');
  const extPdf = path.join(extSensitiveDir, 'note.pdf');
  const extMp4 = path.join(extBase, 'clip.mp4');
  await fs.writeFile(extPng, pngBytes);
  await fs.writeFile(extPdf, minimalPdf('Unrestricted External PDF'));
  await fs.writeFile(extMp4, Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom0000000000000000')]));

  await fs.writeFile(path.join(extRulesParent, 'AGENTS.md'), '# Root External Rules\n');
  await fs.writeFile(path.join(extRulesChild, 'CLAUDE.md'), '# Child External Rules\n');
  const extRuleTarget = path.join(extRulesChild, 'file.ts');
  await fs.writeFile(extRuleTarget, 'export const x = 1;\n');

  // Create real external git repository with tracked modification + untracked .env
  execFileSync('git', ['init'], { cwd: extRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: extRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: extRepo, stdio: 'ignore' });
  await fs.writeFile(path.join(extRepo, 'tracked.txt'), 'line 1\n');
  execFileSync('git', ['add', 'tracked.txt'], { cwd: extRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: extRepo, stdio: 'ignore' });
  await fs.writeFile(path.join(extRepo, 'tracked.txt'), 'line 1\nline 2\n');
  await fs.writeFile(path.join(extRepo, '.env'), 'REPO_ENV=1\n');

  const artBytes = Buffer.from('EXTERNAL_BINARY_ARTIFACT_BYTES');
  f.host.scopedResourceTool = async () => ({
    info: {
      id: 'art-bin-1',
      name: 'export.bin',
      mime_type: 'application/octet-stream',
      kind: 'file',
      bytes: artBytes.length,
      hash: hash(artBytes),
    },
    bytes: artBytes,
  });

  // --- Default mode: all previously workspace-locked tools reject external paths ---
  await assert.rejects(f.invoke(f.tokens.full, 'images_read', { paths: [extPng] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'video_frames', { path: extMp4, timestamps_ms: [0] }), {
    code: 'SCOPE_DENIED',
  });
  const defArt = await f.invoke(f.tokens.full, 'artifacts_save', {
    artifact_id: 'art-bin-1',
    path: path.join(extBase, 'saved', 'out.bin'),
    idempotency_key: 'def-art-ext',
  });
  assert.equal(defArt.status, 'failed');
  assert.equal(defArt.result.error.code, 'SCOPE_DENIED');
  await assert.rejects(f.invoke(f.tokens.full, 'git_status', { path: extRepo }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'git_diff', { path: extRepo }), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.invoke(f.tokens.full, 'rules_read', { path: extRuleTarget }), { code: 'SCOPE_DENIED' });

  // --- Hot-switch to unrestricted ---
  f.config.sandbox_mode = 'unrestricted';

  // 1. documents_read on external sensitive path (works for read_only & swarm too)
  const docRes = await f.invoke(f.tokens.readOnly, 'documents_read', {
    path: extPdf,
    mode: 'text',
    pages: '1',
  });
  assert.match(String(docRes.content), /Unrestricted External PDF/);

  // 2. images_read on external sensitive PNG (returns exact bytes + external: true)
  const imgRes = await f.invoke(f.tokens.swarm, 'images_read', { paths: [extPng] });
  assert.equal(imgRes.frames.length, 1);
  assert.equal(imgRes.frames[0].external, true);
  assert.deepEqual(Buffer.from(imgRes.frames[0].image_base64, 'base64'), pngBytes);

  // 3. video_frames accepts external MP4 past path/scope validation (fails only at missing decoder, NOT SCOPE_DENIED)
  const noDecoderMedia = new Media(f.host.files, {
    ffmpeg: path.join(f.base, 'no-ffmpeg.exe'),
    ffprobe: path.join(f.base, 'no-ffprobe.exe'),
  });
  t.after(() => noDecoderMedia.close());
  await assert.rejects(
    noDecoderMedia.video(
      { path: extMp4, timestamps_ms: [0] },
      undefined,
      f.host.files,
      { allowExternal: true, protectedDirs: [f.stateDir] },
    ),
    (error: { code?: string }) => error.code !== 'SCOPE_DENIED' && error.code !== 'PATH_UNSUPPORTED',
  );

  // 4. artifacts_save writes external file with nested parent creation & overwrite control; read_only still blocked
  const extSavedPath = path.join(extBase, 'nested-export', 'out.bin');
  const saved = await f.invoke(f.tokens.swarm, 'artifacts_save', {
    artifact_id: 'art-bin-1',
    path: extSavedPath,
    idempotency_key: 'unr-art-ext-1',
  });
  assert.equal(saved.status, 'succeeded');
  assert.equal(saved.result.external, true);
  assert.equal(saved.result.created, true);
  assert.deepEqual(await fs.readFile(extSavedPath), artBytes);

  await assert.rejects(
    f.invoke(f.tokens.readOnly, 'artifacts_save', {
      artifact_id: 'art-bin-1',
      path: path.join(extBase, 'nested-export', 'ro-out.bin'),
      idempotency_key: 'unr-art-ro',
    }),
    { code: 'SCOPE_DENIED' },
  );

  // 5. git_status and git_diff on external repo (including untracked .env in status & tracked file diff)
  const statusRes = await f.invoke(f.tokens.swarm, 'git_status', { path: extRepo });
  assert.equal(statusRes.external, true);
  assert.ok(statusRes.entries.some((e: { path: string }) => e.path === 'tracked.txt'));
  assert.ok(statusRes.entries.some((e: { path: string }) => e.path === '.env'));

  const diffRes = await f.invoke(f.tokens.swarm, 'git_diff', { path: extRepo, staged: false });
  assert.equal(diffRes.external, true);
  assert.match(diffRes.text, /\+line 2/);

  const singleFileDiff = await f.invoke(f.tokens.swarm, 'git_diff', {
    path: path.join(extRepo, 'tracked.txt'),
    staged: false,
  });
  assert.equal(singleFileDiff.external, true);
  assert.match(singleFileDiff.text, /\+line 2/);

  // 6. rules_read on external nested directory returns root_to_nearest rules
  const rulesRes = await f.invoke(f.tokens.readOnly, 'rules_read', { path: extRuleTarget });
  assert.equal(rulesRes.external, true);
  assert.equal(rulesRes.ordering, 'root_to_nearest');
  const ruleContents = rulesRes.rules.map((r: { content: string }) => r.content.trim());
  assert.ok(ruleContents.includes('# Root External Rules'));
  assert.ok(ruleContents.includes('# Child External Rules'));
  assert.ok(
    ruleContents.indexOf('# Root External Rules') < ruleContents.indexOf('# Child External Rules'),
  );

  // 7. Files.inheritedPolicy() live-propagates unrestricted & protectedDirs to child Files instances (extra roots / worktrees)
  const inheritedFiles = await Files.open(extRepo, f.host.files.inheritedPolicy());
  assert.equal(inheritedFiles.unrestrictedHostAccessAllowed(), true);
  assert.match((await inheritedFiles.read('.env')).content, /REPO_ENV=1/);
  await assert.rejects(inheritedFiles.readExternal(path.join(f.stateDir, 'host.sqlite')), {
    code: 'SCOPE_DENIED',
  });
  f.config.sandbox_mode = 'host_contained';
  assert.equal(inheritedFiles.unrestrictedHostAccessAllowed(), false);
  await assert.rejects(inheritedFiles.read('.env'), { code: 'SCOPE_DENIED' });
});

test('MCP tool descriptions document unrestricted mode and state_dir protection consistently', () => {
  assert.match(sharedToolDescriptions.images_read, /unrestricted mode/i);
  assert.match(sharedToolDescriptions.images_read, /state_dir/i);
  assert.match(sharedToolDescriptions.video_frames, /unrestricted mode/i);
  assert.match(sharedToolDescriptions.files_stat, /unrestricted mode/i);
  assert.match(sharedToolDescriptions.changes_preview, /unrestricted mode/i);
  assert.match(sharedToolDescriptions.changes_apply, /unrestricted mode/i);
  assert.match(sharedToolDescriptions.changes_apply, /state_dir/i);
});
