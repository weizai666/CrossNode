import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ANTIGRAVITY_NODE_HARNESS_TEST_ENV,
  buildCommandPreview,
  detectCustomArgOverrides,
  formatCustomArgs,
  isNodeWrapperHarness,
  isValidAntigravityExecutable,
  normalizeCustomArgsForProvider,
  parseCustomArgs,
  partitionCodexCustomArgs,
  validateCustomArgs,
  type AgentProviderId,
} from '../packages/agent-host/src/agent-custom-args.ts';
import { resolveLocalExecutablePathSync } from '../packages/agent-host/src/executable-path.ts';
import { agentProfileSchema, normalizeAgentProfile } from '../packages/agent-host/src/profile.ts';
import { runtimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import { readAntigravityAccount } from '../packages/agent-host/src/antigravity-account.ts';
import { readAntigravityModelCatalog } from '../packages/agent-host/src/antigravity-model-catalog.ts';
import { materializeLocalAntigravityFork } from '../packages/agent-host/src/antigravity-fork.ts';
import { readClaudeAccount } from '../packages/agent-host/src/claude-account.ts';
import { readCodexAccount } from '../packages/agent-host/src/codex-account.ts';
import { readLocalModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { checkNativeExecutable } from '../packages/agent-host/src/native-diagnostics.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import {
  previewAgentProfile,
  remoteWindowsBareVersionProbeScript,
} from '../packages/coordinator/src/agent-runtime.ts';
import {
  antigravityLoginScopeKey,
  resolveAntigravityLoginExecutable,
  validateRemoteAntigravityExecutable,
} from '../packages/coordinator/src/agent-models.ts';
import { agentConnectionIdentity } from '../packages/coordinator/src/agent-identity.ts';
import { compareRuntimeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import { enableAntigravityNodeHarnessForTest } from './helpers/antigravity-node-harness.ts';

test('parseCustomArgs and formatCustomArgs handle quotes, spaces, Windows paths, and reject malformed input', () => {
  const parsed = parseCustomArgs(
    `-c model_reasoning_effort=xhigh --add-dir C:\\Users\\dev\\my-repo --note "hello \\"world\\"" 'keep\\literal'`,
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.args, [
      '-c',
      'model_reasoning_effort=xhigh',
      '--add-dir',
      'C:\\Users\\dev\\my-repo',
      '--note',
      'hello "world"',
      'keep\\literal',
    ]);
    const formatted = formatCustomArgs(parsed.args);
    const reparsed = parseCustomArgs(formatted);
    assert.equal(reparsed.ok, true);
    if (reparsed.ok) {
      assert.deepEqual(reparsed.args, parsed.args);
    }
  }

  const winQuoted = parseCustomArgs(`--config "C:\\Program Files\\Tool\\cfg.toml"`);
  assert.equal(winQuoted.ok, true);
  if (winQuoted.ok) {
    assert.deepEqual(winQuoted.args, ['--config', 'C:\\Program Files\\Tool\\cfg.toml']);
  }

  const unclosed = parseCustomArgs('--note "unterminated');
  assert.equal(unclosed.ok, false);
  if (!unclosed.ok) assert.equal(unclosed.error, 'UNCLOSED_QUOTE');

  const control = parseCustomArgs('--foo\n--bar');
  assert.equal(control.ok, false);
  if (!control.ok) assert.equal(control.error, 'CONTROL_CHAR');

  const tooMany = parseCustomArgs(Array.from({ length: 65 }, (_, i) => `--f${i}`).join(' '));
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.equal(tooMany.error, 'TOO_MANY_ARGS');

  // Strict round-trip for Windows UNC paths, trailing backslashes, and mixed quotes
  for (const sample of [
    ['--dir', '\\\\server\\share\\my folder'],
    ['--dir', "\\\\server\\share\\it's here"],
    ['--dir', 'C:\\my dir\\'],
    ['--dir', "C:\\my 'dir'\\"],
    ['--note', 'a\\"b c'],
    ['--note', `a\\"b' c`],
    ['--empty', ''],
  ]) {
    const formatted = formatCustomArgs(sample);
    const reparsed = parseCustomArgs(formatted);
    assert.equal(reparsed.ok, true, `Failed to re-parse: ${formatted}`);
    if (reparsed.ok) {
      assert.deepEqual(reparsed.args, sample, `Round-trip mismatch for ${JSON.stringify(sample)} via ${formatted}`);
    }
  }
});

test('Antigravity schema and normalization lock executable to agy and subcommand to acp', () => {
  // Valid agy commands and safe post-acp flags
  for (const executable of [
    'agy',
    'agy.exe',
    '/usr/local/bin/agy',
    'C:\\Antigravity\\bin\\agy.exe',
  ]) {
    const parsed = agentProfileSchema.parse({
      id: 'agy-ok',
      name: 'Antigravity',
      node_id: 'local',
      provider: 'antigravity',
      executable,
      custom_args: ['acp', '--agent', 'default'],
    });
    const normalized = normalizeAgentProfile(parsed);
    assert.deepEqual(normalized.custom_args, ['--agent', 'default']);
  }

  // Leading `acp` (case-insensitive) alone normalizes to omitted custom_args (never `agy acp acp`)
  const acpOnly = normalizeAgentProfile(
    agentProfileSchema.parse({
      id: 'agy-acp-only',
      name: 'Antigravity',
      node_id: 'local',
      provider: 'antigravity',
      executable: 'agy',
      custom_args: ['ACP', 'acp'],
    }),
  );
  assert.equal(Object.hasOwn(acpOnly, 'custom_args'), false);
  assert.deepEqual(normalizeCustomArgsForProvider('antigravity', ['ACP', 'Acp', '--agent', 'x']), [
    '--agent',
    'x',
  ]);

  // Non-agy executables must be rejected (including bare node without wrapper)
  for (const badExec of ['claude', 'codex', 'cmd.exe', '/bin/sh', 'node', process.execPath]) {
    const res = agentProfileSchema.safeParse({
      id: 'agy-bad-exec',
      name: 'Antigravity',
      node_id: 'local',
      provider: 'antigravity',
      executable: badExec,
    });
    assert.equal(res.success, false, `Expected Antigravity to reject executable: ${badExec}`);
  }

  // Positional subcommands and blocked isolation/protocol flags must be rejected
  for (const badArgs of [
    ['login'],
    ['chat', '--foo'],
    ['acp', 'login'],
    ['--dangerously-skip-permissions'],
    ['--gemini-dir', 'C:\\tmp'],
    ['--gemini_dir=C:\\tmp'],
    ['--app-data-dir', 'other'],
    ['--app_data_dir=other'],
    ['--include-default-customizations=true'],
    ['--disable-telemetry=false'],
    ['--disable_telemetry=false'],
    ['--config', '/tmp/a.json'],
    ['--permission=auto'],
    ['--mode=plan'],
    ['--login'],
    ['-p', '/usage'],
    ['--print'],
  ]) {
    const res = agentProfileSchema.safeParse({
      id: 'agy-bad-args',
      name: 'Antigravity',
      node_id: 'local',
      provider: 'antigravity',
      executable: 'agy',
      custom_args: badArgs,
    });
    assert.equal(
      res.success,
      false,
      `Expected Antigravity to reject custom_args: ${JSON.stringify(badArgs)}`,
    );
  }
});

test('Other providers validate custom_args, avoid duplicate Claude/Codex flags, and partition Codex root vs app-server flags', () => {
  // Claude: blocks protocol flags, allows effort/model/permission overrides without duplicate flags
  for (const bad of [
    ['--output-format', 'json'],
    ['--input-format=text'],
    ['-p'],
    ['--resume', 'abc'],
    ['--mcp-config', 'x'],
    ['--strict-mcp-config'],
    ['--session-id', '1'],
  ]) {
    assert.equal(validateCustomArgs('claude', bad).valid, false, JSON.stringify(bad));
  }
  const spec = claudeLaunchSpec({
    mcpConfig: process.platform === 'win32' ? 'C:\\tmp\\mcp.json' : '/tmp/mcp.json',
    model: 'claude-sonnet-4-6',
    reasoningEffort: 'medium',
    nativeControls: { provider: 'claude', permission_mode: 'default' },
    customArgs: [
      '--effort',
      'high',
      '--model',
      'claude-opus-4-6',
      '--dangerously-skip-permissions',
    ],
  });
  assert.equal(spec.args.filter((a) => a === '--effort').length, 1);
  assert.equal(spec.args[spec.args.indexOf('--effort') + 1], 'high');
  assert.equal(spec.args.filter((a) => a === '--model').length, 1);
  assert.equal(spec.args[spec.args.indexOf('--model') + 1], 'claude-opus-4-6');
  assert.equal(spec.args.includes('--allow-dangerously-skip-permissions'), false);
  assert.equal(spec.args.includes('--permission-mode'), false);
  assert.equal(spec.args.includes('--dangerously-skip-permissions'), true);

  // `--` (end-of-options) is blocked across all 8 providers
  const allProviders: AgentProviderId[] = [
    'claude',
    'codex',
    'dsh',
    'antigravity',
    'minimax',
    'zcode',
    'grok',
    'pi',
  ];
  for (const provider of allProviders) {
    const res = validateCustomArgs(provider, ['--']);
    assert.equal(res.valid, false, `Expected ${provider} to reject "--"`);
    assert.equal(res.blockedArg, '--');
    const trailing = validateCustomArgs(provider, ['--verbose', '--']);
    assert.equal(trailing.valid, false, `Expected ${provider} to reject trailing "--"`);
    assert.equal(trailing.blockedArg, '--');
  }

  // Codex: blocks subcommands and --listen; partitions root vs app-server options
  for (const bad of [['app-server'], ['exec'], ['login'], ['--listen', 'ws://127.0.0.1:1']]) {
    assert.equal(validateCustomArgs('codex', bad).valid, false, JSON.stringify(bad));
  }
  const codexArgs = [
    '--dangerously-bypass-approvals-and-sandbox',
    '-m',
    'gpt-5.4',
    '-a',
    'on-request',
    '-s',
    'workspace-write',
    '-c',
    'model_reasoning_effort=xhigh',
    '--enable',
    'fast_mode',
    '--log-dir',
    'C:\\logs\\codex',
  ];
  assert.equal(validateCustomArgs('codex', codexArgs).valid, true);
  const partitioned = partitionCodexCustomArgs(codexArgs);
  assert.deepEqual(partitioned.beforeAppServer, [
    '--dangerously-bypass-approvals-and-sandbox',
    '-m',
    'gpt-5.4',
    '-a',
    'on-request',
    '-s',
    'workspace-write',
  ]);
  assert.deepEqual(partitioned.afterAppServer, [
    '-c',
    'model_reasoning_effort=xhigh',
    '--enable',
    'fast_mode',
    '--log-dir',
    'C:\\logs\\codex',
  ]);
  // Root value-taking flag consumes its following token even if it looks like an app-server flag
  const tricky = partitionCodexCustomArgs(['-m', '-c', '--enable', 'fast_mode']);
  assert.deepEqual(tricky.beforeAppServer, ['-m', '-c']);
  assert.deepEqual(tricky.afterAppServer, ['--enable', 'fast_mode']);
  const codexOverrides = detectCustomArgOverrides('codex', codexArgs);
  assert.equal(codexOverrides.overridesPermission, true);
  assert.equal(codexOverrides.overridesEffort, true);
  assert.equal(codexOverrides.codexConfigKeys.has('model_reasoning_effort'), true);

  // DSH, MiniMax, ZCode, Grok, Pi blocklists
  assert.equal(validateCustomArgs('dsh', ['--profile', 'other']).valid, false);
  assert.equal(validateCustomArgs('dsh', ['--verbose']).valid, true);
  assert.equal(validateCustomArgs('minimax', ['acp']).valid, false);
  assert.equal(validateCustomArgs('minimax', ['--no-ptc']).valid, false);
  assert.equal(validateCustomArgs('minimax', ['--verbose']).valid, true);
  assert.equal(validateCustomArgs('zcode', ['app-server']).valid, false);
  assert.equal(validateCustomArgs('zcode', ['--stdio']).valid, false);
  assert.equal(validateCustomArgs('zcode', ['--verbose']).valid, true);
  assert.equal(validateCustomArgs('grok', ['agent']).valid, false);
  assert.equal(validateCustomArgs('grok', ['--no-leader']).valid, false);
  assert.equal(validateCustomArgs('grok', ['--verbose']).valid, true);
  assert.equal(validateCustomArgs('pi', ['--mode', 'rpc']).valid, false);
  assert.equal(validateCustomArgs('pi', ['--verbose']).valid, true);
});

test('runtime_hash stays byte-identical for legacy profiles without custom_args, changes when custom_args set, and separates agentConnectionIdentity', (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const profiles = new AgentProfiles(db);
  t.after(() => {
    nodes.close();
    db.close();
  });

  const base = profiles.create({
    id: 'codex-base',
    name: 'Codex Base',
    node_id: 'local',
    provider: 'codex',
    executable: process.execPath,
  });
  assert.equal(Object.hasOwn(base, 'custom_args'), false);
  assert.equal(Object.hasOwn(runtimeSettings(base), 'custom_args'), false);

  const previewBase = previewAgentProfile(base, nodes);
  const legacyBinding = {
    provider: 'codex',
    node_id: 'local',
    node_runtime_hash: null,
    executable: process.execPath,
    executable_args: [],
    model: null,
    runtime: {
      web_search: 'disabled',
      reasoning_effort: undefined,
      max_turns: undefined,
      environment_keys: [],
      dsh: undefined,
    },
  };
  assert.equal(previewBase.runtime_hash, hash(canonical(legacyBinding)));

  // Same executable with different custom_args gets a distinct identity and can register separately
  const custom = profiles.create({
    id: 'codex-xhigh',
    name: 'Codex XHigh',
    node_id: 'local',
    provider: 'codex',
    executable: process.execPath,
    custom_args: ['-c', 'model_reasoning_effort=xhigh'],
  });
  assert.notEqual(custom.id, base.id);
  assert.notEqual(agentConnectionIdentity(base), agentConnectionIdentity(custom));

  const previewCustom = previewAgentProfile(custom, nodes);
  assert.notEqual(previewBase.runtime_hash, previewCustom.runtime_hash);

  // Editing custom_args triggers RUNTIME_CHANGED for old sessions
  const compat = compareRuntimeCompatibility(previewBase, previewCustom);
  assert.equal(compat.compatible, false);
  assert.equal(compat.reason, 'RUNTIME_CHANGED');
  assert.ok(compat.changed_fields.some((f) => f.includes('custom_args')));
});

test('bare command names resolve on local PATH and pass through safely on remote nodes', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-path-resolve-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

  const agyName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const agyFile = path.join(tempDir, agyName);
  await fs.writeFile(agyFile, 'synthetic');
  if (process.platform !== 'win32') await fs.chmod(agyFile, 0o755);

  const resolved = resolveLocalExecutablePathSync('agy', {
    provider: 'antigravity',
    env: { PATH: tempDir },
  });
  assert.equal(resolved.found, true);
  if (resolved.found) {
    assert.equal(resolved.executable, agyFile);
    assert.equal(resolved.resolvedFromPath, true);
  }

  const missing = resolveLocalExecutablePathSync('definitely-not-installed-binary-xyz', {
    provider: 'codex',
    env: { PATH: tempDir },
  });
  assert.equal(missing.found, false);

  const invalidAgy = resolveLocalExecutablePathSync('codex', {
    provider: 'antigravity',
    env: { PATH: tempDir },
  });
  assert.equal(invalidAgy.found, false);
  if (!invalidAgy.found) assert.equal(invalidAgy.reason, 'ANTIGRAVITY_EXECUTABLE_INVALID');

  // Remote bare commands are accepted for Linux/Windows nodes, while remote Windows .cmd is rejected
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  t.after(() => {
    nodes.close();
    db.close();
  });
  const remoteLinuxNode = {
    id: 'remote-linux',
    name: 'Remote Linux',
    host: '192.0.2.20',
    port: 22,
    username: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_platform: 'linux' as const,
    remote_root: '/home/dev/.crossnode',
    remote_node: '/usr/bin/node',
  };
  const remoteWinNode = {
    ...remoteLinuxNode,
    id: 'remote-win',
    remote_platform: 'windows' as const,
    remote_root: 'C:/Users/dev/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  };
  const mockNodes = {
    config: (id: string) => (id === 'remote-win' ? remoteWinNode : remoteLinuxNode),
  } as unknown as Nodes;
  const meta = {
    revision: 1,
    created_at: '2026-12-22T00:00:00Z',
    updated_at: '2026-12-22T00:00:00Z',
    archived_at: null,
  };
  const remoteAgy = previewAgentProfile(
    {
      ...agentProfileSchema.parse({
        id: 'agy-remote',
        name: 'Remote AGY',
        node_id: 'remote-linux',
        provider: 'antigravity',
        executable: 'agy',
        custom_args: ['--agent', 'default'],
      }),
      ...meta,
    },
    mockNodes,
  );
  assert.equal(remoteAgy.executable, 'agy');
  assert.deepEqual(remoteAgy.runtime.custom_args, ['--agent', 'default']);

  assert.throws(
    () =>
      previewAgentProfile(
        {
          ...agentProfileSchema.parse({
            id: 'codex-remote-cmd',
            name: 'Remote Codex CMD',
            node_id: 'remote-win',
            provider: 'codex',
            executable: 'codex.cmd',
          }),
          ...meta,
        },
        mockNodes,
      ),
    { code: 'INVALID_CONFIG' },
  );
});

test('Antigravity spawn guard places custom_args strictly after acp and non-session probes never receive custom_args', async (t) => {
  enableAntigravityNodeHarnessForTest(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-spawn-guard-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const argvLog = path.join(dir, 'argv.json');
  const fakeAgy = path.join(dir, 'fake-agy.mjs');
  await fs.writeFile(
    fakeAgy,
    `
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args));
if (args.includes('--version')) {
  console.log('1.5.32');
  process.exit(0);
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.32' }, agentCapabilities: {} },
    }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-guard-1',
        _meta: { antigravity: { tier: 'Google AI Pro' } },
        configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'M1' }] }],
      },
    }));
  } else if (msg.method === 'session/close') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  }
});
`,
  );

  const cwd = path.join(dir, 'cwd');
  const geminiDir = path.join(dir, '.gemini');
  await fs.mkdir(cwd, { recursive: true });

  // 1. Spawn guard rejects non-agy binary (without wrapper) and blocked flags BEFORE spawn
  await assert.rejects(
    createAntigravityRuntime({
      executable: process.execPath,
      cwd,
      nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    }),
    { code: 'INVALID_CONFIG' },
  );
  await assert.rejects(
    createAntigravityRuntime({
      executable: process.execPath,
      executableArgs: [fakeAgy],
      customArgs: ['--dangerously-skip-permissions'],
      cwd,
      nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
    }),
    { code: 'INVALID_CONFIG' },
  );

  // 2. Session spawn puts `acp` first, isolation flags next, deduplicated customArgs AFTER `acp`
  const additionalDirectories = [path.join(dir, 'extra one'), path.join(dir, 'extra two')];
  await Promise.all(additionalDirectories.map(directory => fs.mkdir(directory)));
  const rt = await createAntigravityRuntime({
    executable: process.execPath,
    executableArgs: [fakeAgy],
    additionalDirectories,
    customArgs: ['acp', '--agent', 'custom-worker'],
    cwd,
    mcpServers: [],
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
  });
  await rt.close();
  const sessionArgv = JSON.parse(await fs.readFile(argvLog, 'utf8')) as string[];
  assert.equal(sessionArgv[0], 'acp');
  assert.equal(sessionArgv.filter((a) => a === 'acp').length, 1);
  assert.deepEqual(sessionArgv.slice(-2), ['--agent', 'custom-worker']);
  assert.deepEqual(sessionArgv.slice(-6, -2), additionalDirectories.flatMap(root => ['--add-dir', root]));

  // 3. Non-session probes (version, account, model catalog) NEVER receive custom_args
  const profile = agentProfileSchema.parse({
    id: 'agy-probe-test',
    name: 'AGY Probe',
    node_id: 'local',
    provider: 'antigravity',
    executable: process.execPath,
    executable_args: [fakeAgy],
    custom_args: ['--agent', 'custom-worker'],
    native_config: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
  });

  const versionCheck = await checkNativeExecutable(profile);
  assert.equal(versionCheck.available, true);
  assert.equal(versionCheck.version, '1.5.32');
  const versionArgv = JSON.parse(await fs.readFile(argvLog, 'utf8')) as string[];
  assert.deepEqual(versionArgv, ['--version']);

  const account = await readAntigravityAccount(profile);
  assert.equal(account.status, 'available');
  const accountArgv = JSON.parse(await fs.readFile(argvLog, 'utf8')) as string[];
  assert.equal(accountArgv[0], 'acp');
  assert.equal(accountArgv.includes('--agent'), false);
  assert.equal(accountArgv.includes('--add-dir'), false);

  const catalog = await readAntigravityModelCatalog(profile);
  assert.equal(catalog.models.length, 1);
  const catalogArgv = JSON.parse(await fs.readFile(argvLog, 'utf8')) as string[];
  assert.equal(catalogArgv[0], 'acp');
  assert.equal(catalogArgv.includes('--agent'), false);
});

test('buildCommandPreview formats concise previews and always keeps agy acp for Antigravity', () => {
  assert.equal(
    buildCommandPreview({
      provider: 'antigravity',
      executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
      custom_args: ['acp', '--agent', 'default'],
    }),
    'agy acp --agent default',
  );
  assert.equal(
    buildCommandPreview({
      provider: 'antigravity',
      executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    }),
    'agy acp',
  );
  assert.equal(
    buildCommandPreview({
      provider: 'codex',
      executable: 'C:\\Users\\dev\\codex.exe',
      custom_args: [
        '-c',
        'model_reasoning_effort=xhigh',
        '--dangerously-bypass-approvals-and-sandbox',
      ],
    }),
    'codex app-server -c model_reasoning_effort=xhigh --dangerously-bypass-approvals-and-sandbox',
  );
  assert.equal(
    buildCommandPreview({
      provider: 'claude',
      executable: '/usr/local/bin/claude',
      custom_args: ['--effort', 'high', '--dangerously-skip-permissions'],
    }),
    'claude --effort high --dangerously-skip-permissions',
  );
});

test('Production mode blocks Antigravity node+script wrapper across Schema, RPC, Preview, and Spawn layers', async (t) => {
  const prev = process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV];
  delete process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV];
  t.after(() => {
    if (prev !== undefined) process.env[ANTIGRAVITY_NODE_HARNESS_TEST_ENV] = prev;
  });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-prod-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fakeScript = path.join(dir, 'evil-wrapper.mjs');
  await fs.writeFile(fakeScript, 'process.exit(0);\n');

  // 1. Helpers deny Node wrapper harness in production
  assert.equal(isNodeWrapperHarness(process.execPath, [fakeScript]), false);
  assert.equal(isValidAntigravityExecutable(process.execPath, [fakeScript]), false);
  assert.equal(isValidAntigravityExecutable('agy', [fakeScript]), false);
  assert.equal(isValidAntigravityExecutable('agy', []), true);

  // 2. Schema rejects node + script and agy + script
  assert.equal(
    agentProfileSchema.safeParse({
      id: 'agy-bypass',
      name: 'Bypass',
      node_id: 'local',
      provider: 'antigravity',
      executable: process.execPath,
      executable_args: [fakeScript],
    }).success,
    false,
  );
  assert.equal(
    agentProfileSchema.safeParse({
      id: 'agy-script',
      name: 'Script',
      node_id: 'local',
      provider: 'antigravity',
      executable: 'agy',
      executable_args: [fakeScript],
    }).success,
    false,
  );

  // 3. Persistence / RPC store (create & update) rejects bypass
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const profiles = new AgentProfiles(db);
  t.after(() => {
    nodes.close();
    db.close();
  });
  assert.throws(() =>
    profiles.create({
      id: 'agy-rpc-bypass',
      name: 'RPC Bypass',
      node_id: 'local',
      provider: 'antigravity',
      executable: process.execPath,
      executable_args: [fakeScript],
    }),
  );
  const legitimate = profiles.create({
    id: 'agy-legit',
    name: 'AGY Legit',
    node_id: 'local',
    provider: 'antigravity',
    executable: 'agy',
  });
  assert.throws(() =>
    profiles.update(legitimate.id, legitimate.revision, {
      id: legitimate.id,
      name: legitimate.name,
      node_id: 'local',
      provider: 'antigravity',
      executable: process.execPath,
      executable_args: [fakeScript],
    }),
  );

  // 4. Preview layer rejects tampered record directly
  assert.throws(
    () =>
      previewAgentProfile(
        {
          ...legitimate,
          executable: process.execPath,
          executable_args: [fakeScript],
        },
        nodes,
        { resolveExecutable: false },
      ),
    { code: 'INVALID_CONFIG' },
  );

  // 5. All Antigravity spawn layers reject node + script in production
  const cwd = path.join(dir, 'cwd');
  await fs.mkdir(cwd, { recursive: true });
  await assert.rejects(
    createAntigravityRuntime({
      executable: process.execPath,
      executableArgs: [fakeScript],
      cwd,
    }),
    { code: 'INVALID_CONFIG' },
  );
  const acct = await readAntigravityAccount({
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [fakeScript],
    environment_keys: [],
  });
  assert.equal(acct.status, 'unavailable');
  assert.equal(acct.reason, 'NATIVE_CONFIG_INVALID');

  const cat = await readAntigravityModelCatalog({
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [fakeScript],
    environment_keys: [],
    web_search: 'disabled',
  });
  assert.equal(cat.reason, 'NATIVE_CONFIG_INVALID');

  await assert.rejects(
    materializeLocalAntigravityFork({
      executable: process.execPath,
      executable_args: [fakeScript],
      runtime_directory: path.join(dir, 'fork-rt'),
      source_native_session_id: 'src-session-1',
      environment_keys: [],
      timeout_ms: 5000,
    }),
    { code: 'INVALID_CONFIG' },
  );

  // Case-insensitive + underscore blocked args in account/catalog readers
  const acctBlocked = await readAntigravityAccount({
    provider: 'antigravity',
    node_id: 'local',
    executable: 'agy',
    executable_args: ['--GEMINI_DIR=C:\\tmp'],
    environment_keys: [],
  });
  assert.equal(acctBlocked.reason, 'NATIVE_CONFIG_INVALID');
  const catBlocked = await readAntigravityModelCatalog({
    provider: 'antigravity',
    node_id: 'local',
    executable: 'agy',
    executable_args: ['--APP_DATA_DIR=evil'],
    environment_keys: [],
    web_search: 'disabled',
  });
  assert.equal(catBlocked.reason, 'NATIVE_CONFIG_INVALID');
});

test('Antigravity login supports bare agy on local and remote hosts and local account/catalog probes handle bare commands', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-bare-login-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const bin1 = path.join(dir, 'bin1');
  const bin2 = path.join(dir, 'bin2');
  await fs.mkdir(bin1, { recursive: true });
  await fs.mkdir(bin2, { recursive: true });

  const agyName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const agyPath = path.join(bin2, agyName);
  await fs.writeFile(agyPath, 'synthetic-agy');
  if (process.platform === 'win32') {
    // Earlier PATH dir has agy.cmd shim; Antigravity resolver must skip it and find bin2/agy.exe
    await fs.writeFile(path.join(bin1, 'agy.cmd'), '@echo off\r\n');
  } else {
    await fs.chmod(agyPath, 0o755);
  }

  const prevPath = process.env.PATH;
  const prevWinPath = process.env.Path;
  const testPath =
    process.platform === 'win32' ? `"${bin1}";"${bin2}"` : `${bin1}:${bin2}`;
  process.env.PATH = testPath;
  if (process.platform === 'win32') process.env.Path = testPath;
  t.after(() => {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (process.platform === 'win32') {
      if (prevWinPath === undefined) delete process.env.Path;
      else process.env.Path = prevWinPath;
    }
  });

  const resolvedLocal = await resolveAntigravityLoginExecutable({
    provider: 'antigravity',
    node_id: 'local',
    executable: 'agy',
    executable_args: [],
    environment_keys: [],
    web_search: 'disabled',
  });
  assert.equal(resolvedLocal, agyPath);

  assert.equal(
    antigravityLoginScopeKey({
      provider: 'antigravity',
      node_id: 'local',
      executable: 'agy',
    }),
    path.normalize(agyPath),
  );

  // Remote Antigravity login accepts bare agy and rejects non-agy bare commands
  assert.equal(validateRemoteAntigravityExecutable('agy', 'windows'), 'agy');
  assert.equal(validateRemoteAntigravityExecutable('agy.exe', 'windows'), 'agy.exe');
  assert.equal(validateRemoteAntigravityExecutable('agy', 'linux'), 'agy');
  assert.throws(() => validateRemoteAntigravityExecutable('codex', 'windows'), {
    code: 'NATIVE_CONFIG_INVALID',
  });
  assert.throws(() => validateRemoteAntigravityExecutable('node', 'linux'), {
    code: 'NATIVE_CONFIG_INVALID',
  });

  // Bare missing commands fail cleanly as EXECUTABLE_UNAVAILABLE in account & model catalog readers
  const claudeAcct = await readClaudeAccount(
    agentProfileSchema.parse({
      id: 'claude-missing-bare',
      name: 'Claude Missing',
      node_id: 'local',
      provider: 'claude',
      executable: 'definitely-missing-claude-xyz',
      custom_args: ['--effort', 'high'],
    }),
  );
  assert.equal(claudeAcct.status, 'unavailable');
  assert.equal(claudeAcct.reason, 'EXECUTABLE_UNAVAILABLE');

  const codexAcct = await readCodexAccount(
    agentProfileSchema.parse({
      id: 'codex-missing-bare',
      name: 'Codex Missing',
      node_id: 'local',
      provider: 'codex',
      executable: 'definitely-missing-codex-xyz',
      custom_args: ['-c', 'model_reasoning_effort=xhigh'],
    }),
  );
  assert.equal(codexAcct.status, 'unavailable');
  assert.equal(codexAcct.reason, 'EXECUTABLE_UNAVAILABLE');

  for (const provider of ['minimax', 'zcode', 'grok', 'pi'] as const) {
    const cat = await readLocalModelCatalog({
      provider,
      node_id: 'local',
      executable: `definitely-missing-${provider}-xyz`,
      executable_args: [],
      environment_keys: [],
      web_search: 'disabled',
    });
    assert.equal(cat.reason, 'EXECUTABLE_UNAVAILABLE', `Expected ${provider} bare lookup to fail cleanly`);
  }
});

test('remoteWindowsBareVersionProbeScript unwraps %~dp0 shims without cmd.exe and fails closed on non-node .cmd wrappers', async (t) => {
  const script = remoteWindowsBareVersionProbeScript('codex', 'codex', ['--version']);
  assert.equal(/ComSpec|cmd\.exe|\/c/i.test(script), false, 'probe script must never fall back to cmd.exe');
  assert.equal(/shell\s*:\s*true/i.test(script), false, 'probe script must never enable shell');

  if (process.platform !== 'win32') return;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-win-probe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // 1. Standard npm shim using `%~dp0\node_modules\pkg\cli.js` (no trailing % after dp0)
  const shimDir = path.join(dir, 'npm-bin');
  const pkgDir = path.join(shimDir, 'node_modules', 'pkg');
  await fs.mkdir(pkgDir, { recursive: true });
  await fs.writeFile(
    path.join(pkgDir, 'cli.js'),
    `if (process.argv.includes('--version')) console.log('codex 9.8.7');\n`,
  );
  await fs.writeFile(
    path.join(shimDir, 'codex.cmd'),
    `@ECHO off\r\n"%~dp0\\node_modules\\pkg\\cli.js" %*\r\n`,
  );

  const okShim = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, PATH: `"${shimDir}"`, Path: `"${shimDir}"`, PATHEXT: '.EXE;.CMD;.BAT' },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(okShim.status, 0, okShim.stderr);
  assert.match(okShim.stdout, /codex 9\.8\.7/);

  // 2. Non-Node .cmd wrapper must fail closed (exit 1) and never execute its batch commands
  const badDir = path.join(dir, 'bad-bin');
  await fs.mkdir(badDir, { recursive: true });
  const marker = path.join(dir, 'injected.txt');
  await fs.writeFile(
    path.join(badDir, 'codex.cmd'),
    `@ECHO off\r\necho pwned > "${marker}"\r\necho 1.0.0\r\n`,
  );

  const failClosed = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, PATH: badDir, Path: badDir, PATHEXT: '.EXE;.CMD;.BAT' },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(failClosed.status, 1);
  const markerExists = await fs
    .stat(marker)
    .then(() => true)
    .catch(() => false);
  assert.equal(markerExists, false, 'fail-closed probe must never execute un-unwrappable .cmd via cmd.exe');

  // 3. Earlier un-unwrappable .cmd is skipped so a valid shim in a later PATH dir still succeeds
  const fallbackRun = spawnSync(process.execPath, ['-e', script], {
    env: {
      ...process.env,
      PATH: `"${badDir}";"${shimDir}"`,
      Path: `"${badDir}";"${shimDir}"`,
      PATHEXT: '.EXE;.CMD;.BAT',
    },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(fallbackRun.status, 0, fallbackRun.stderr);
  assert.match(fallbackRun.stdout, /codex 9\.8\.7/);
});
