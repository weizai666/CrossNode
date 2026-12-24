import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { hostConfigSchema, type Grant } from '../packages/contracts/src/index.ts';
import { turnPermissionContext } from '../packages/contracts/src/permissions.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import {
  codexPermissionPlan,
  codexPermissionTurnParams,
  codexWorkspaceRoots,
  confirmCodexPermissions,
  matchesCodexPermissions,
} from '../packages/agent-host/src/codex-native-permissions.ts';
import {
  projectExtraRoots,
  validateWorkspaceRoots,
} from '../packages/p0-host/src/workspace-roots.ts';
import {
  checkProjectStorage,
  gitOrigin,
  projectRoots,
} from '../packages/coordinator/src/project-roots.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import { DatabaseSync } from 'node:sqlite';
import type { Backend } from '../packages/coordinator/src/backend.ts';
import { dispatchProjectProcedure } from '../packages/coordinator/src/backend-dispatch-project.ts';

async function folders(t: TestContext) {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crossnode-folders-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    await fs.rm(base, { recursive: true, force: true });
  });
  const mkdir = async (name: string) => {
    const value = path.join(base, name);
    await fs.mkdir(value, { recursive: true });
    return value;
  };
  const root = await mkdir('project');
  const state = await mkdir('state');
  const extra = await mkdir('second project');
  const old = hostConfigSchema.parse({
    protocol_version: '0.1',
    node_id: 'local',
    state_dir: state,
    grants: [],
    workspace: { id: 'p', root },
  });
  return { base, root, extra, state, old, mkdir };
}

test('old config stays readable and registration permits up to 15 added folders', async (t) => {
  const { old, root } = await folders(t);
  assert.deepEqual(old.workspace, { id: 'p', root });
  const extra_roots = Array.from({ length: 15 }, (_, i) => path.join(os.tmpdir(), 'other' + i));
  const register = procedures['projects.register'];
  const input = { id: 'p', name: 'Test', root, extra_roots };
  assert.deepEqual(register.parse(input), input);
  assert.equal(
    register.safeParse({ ...input, extra_roots: [...extra_roots, '16'] }).success,
    false,
  );
  assert.equal(
    hostConfigSchema.safeParse({ ...old, workspace: { ...old.workspace, extra_roots } }).success,
    true,
  );
  assert.equal(
    hostConfigSchema.safeParse({
      ...old,
      workspace: { ...old.workspace, extra_roots: [...extra_roots, '16'] },
    }).success,
    false,
  );
});

test('additional folders must be ordinary absolute directories disjoint from each other, state and primary', async (t) => {
  const { root, state, extra, mkdir, base } = await folders(t);
  const sibling = await mkdir('project-two');
  const child = await mkdir('project/sub');
  const nested = await mkdir('second project/sub');
  const privateFolder = await mkdir('state/private');
  const regularFile = path.join(base, 'a.txt');
  await fs.writeFile(regularFile, 'text');
  assert.deepEqual(await validateWorkspaceRoots(root, state, [extra, sibling]), [extra, sibling]);
  for (const list of [
    [root],
    [base],
    [child],
    [state],
    [privateFolder],
    [extra, extra],
    [nested, extra],
    [extra, nested],
    ['relative'],
    [regularFile],
    [path.join(base, 'missing')],
  ])
    await assert.rejects(validateWorkspaceRoots(root, state, list));
  const link = path.join(base, 'link');
  await fs.symlink(extra, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(validateWorkspaceRoots(root, state, [link]), { code: 'PATH_UNSUPPORTED' });
});

test('retained missing folders are visible and removable but new missing paths, overlaps and links fail', async t => {
  const { old, base, extra, state, root, mkdir } = await folders(t);
  const missing = path.join(base, 'moved');
  const stored = [missing, extra];
  assert.deepEqual(await validateWorkspaceRoots(root, state, [], stored), stored);
  const next = await mkdir('new');
  assert.deepEqual(await validateWorkspaceRoots(root, state, [next], stored), [...stored, next]);
  await assert.rejects(validateWorkspaceRoots(root, state, [missing]), { code: 'ENOENT' });
  const config = { ...old, workspace: { ...old.workspace, extra_roots: stored } };
  assert.deepEqual(projectRoots(config.workspace)[1], { path: missing, primary: false, missing: true, git: null });
  assert.deepEqual(projectExtraRoots(config, { id: 'local-owner' } as Grant), [extra]);
  for (const unsafe of [state, root, path.join(root, 'missing'), path.join(state, 'missing'), path.join(extra, 'missing')])
    await assert.rejects(validateWorkspaceRoots(root, state, [], [...stored, unsafe]), { code: 'INVALID_CONFIG' });
  await fs.symlink(extra, missing, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(validateWorkspaceRoots(root, state, [], stored), { code: 'PATH_UNSUPPORTED' });
  await assert.rejects(validateWorkspaceRoots(root, state, [next], stored), { code: 'PATH_UNSUPPORTED' });
  await fs.rmdir(extra);
  await assert.rejects(validateWorkspaceRoots(root, state, [], [missing]));
});

test('SSH vault and all Agent revisions are protected in either overlap direction', async (t) => {
  const { base, root, extra, state, mkdir } = await folders(t);
  const storage = await mkdir('agents/history');
  const vault = await mkdir('private/vault');
  const backend = {
    root: path.join(state, 'coordinator'),
    connectionServiceDirectory: path.join(base, 'service'),
    nodes: { credentialVault: { directory: vault } },
    db: { prepare: () => ({ all: () => [{ config_json: '{}' }] }) },
    agentStoragePaths: async () => [storage],
  } as unknown as Backend;
  await checkProjectStorage(backend, [root, extra, storage + '-source', vault + '-tests']);
  for (const location of [storage, vault, path.join(base, 'service', 'ssh-credentials')]) {
    for (const candidate of [location, path.dirname(location), path.join(location, 'sub')])
      await assert.rejects(checkProjectStorage(backend, [root, candidate]), {
        code: 'SCOPE_DENIED',
      });
  }
  await assert.rejects(checkProjectStorage(backend, [root, state]), { code: 'INVALID_CONFIG' });
});

test('jailed grants inherit registered project extra roots while missing and replaced directories stay excluded', async (t) => {
  const { old, extra, root } = await folders(t);
  const config = { ...old, workspace: { ...old.workspace, extra_roots: [extra] } };
  const grant = { id: 'g', permission_mode: 'auto', modes: ['read', 'edit', 'execute'] } as Grant;
  const jailed = { ...grant, workspace_jailed: true } as Grant;
  assert.deepEqual(projectExtraRoots(config, grant), [extra]);
  assert.deepEqual(projectExtraRoots(config, jailed), [extra]);
  const workspace = {
    project_name: 'p',
    workspace_root: root,
    execution_node_platform: process.platform,
    agent_cwd_is_workspace: true,
    agent_host_is_remote: false,
  };
  const prompt = (targetGrant: Grant, extra_roots: string[]) =>
    turnPermissionContext(targetGrant, { ...workspace, extra_roots });
  assert.ok(prompt(grant, [extra]).includes(JSON.stringify([extra])));
  assert.ok(prompt(jailed, projectExtraRoots(config, jailed)).includes(JSON.stringify([extra])));
  assert.ok(!prompt(grant, []).includes('extra_roots'));
  await fs.rmdir(extra);
  assert.deepEqual(projectExtraRoots(config, grant), []);
  assert.deepEqual(projectExtraRoots(config, jailed), []);
  await fs.symlink(root, extra, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(projectExtraRoots(config, grant), []);
  assert.deepEqual(projectExtraRoots(config, jailed), []);
});

test('folder mutations update an offline catalogue or a live Host, even when the extra folder is another primary', async (t) => {
  const { base, extra, old, state, root } = await folders(t);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE projects(id TEXT PRIMARY KEY, config_json TEXT); CREATE TABLE agent_profile_revisions(config_json TEXT)',
  );
  const insert = db.prepare('INSERT INTO projects VALUES(?,?)');
  insert.run('p', JSON.stringify(old));
  insert.run('other', JSON.stringify({ ...old, workspace: { id: 'other', root: extra } }));
  const hosts = new Map<string, { config: typeof old }>();
  const config = (id: string) =>
    hosts.get(id)?.config ??
    hostConfigSchema.parse(
      JSON.parse(
        String(db.prepare('SELECT config_json FROM projects WHERE id=?').get(id)?.config_json),
      ),
    );
  let saved = 0;
  let removed = false;
  const backend = {
    db,
    config,
    hosts,
    root: path.join(state, 'coordinator'),
    nodes: { credentialVault: { directory: path.join(base, 'vault') } },
    connectionServiceDirectory: path.join(base, 'service'),
    updates: { assertAvailable() {} },
    isProjectRemoved: () => removed,
    project: (id: string) => ({ roots: projectRoots(config(id).workspace), open: hosts.has(id) }),
    save(host: { config: typeof old }, next: typeof old) {
      host.config = next;
      saved++;
    },
  } as unknown as Backend;
  const mutate = (method: 'projects.add_root' | 'projects.remove_root', directory: string) =>
    dispatchProjectProcedure(backend, method, { project_id: 'p', root: directory });
  await mutate('projects.add_root', extra);
  assert.equal(saved, 0);
  assert.deepEqual(config('p').workspace.extra_roots, [extra]);
  await assert.rejects(mutate('projects.add_root', extra), { code: 'INVALID_CONFIG' });
  await assert.rejects(mutate('projects.remove_root', root), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(mutate('projects.remove_root', 'relative'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(mutate('projects.remove_root', state), { code: 'NOT_FOUND' });
  hosts.set('p', { config: config('p') });
  await fs.rmdir(extra);
  const another = path.join(base, 'another');
  await fs.mkdir(another);
  await mutate('projects.add_root', another);
  assert.deepEqual(config('p').workspace.extra_roots, [extra, another]);
  removed = true;
  await assert.rejects(mutate('projects.add_root', another), { code: 'NOT_FOUND' });
  await assert.rejects(mutate('projects.remove_root', another), { code: 'NOT_FOUND' });
  await mutate('projects.remove_root', extra);
  assert.deepEqual(config('p').workspace.extra_roots, [another]);
  removed = false;
  await mutate('projects.remove_root', another);
  assert.equal(saved, 3);
  assert.deepEqual(config('p').workspace.extra_roots, []);
  assert.equal(config('other').workspace.root, extra);
});

test('root summary keeps primary first, distinguishes Git without origin and strips credentials', async (t) => {
  const { old, root, extra } = await folders(t);
  const workspace = { ...old.workspace, extra_roots: [extra] };
  assert.deepEqual(projectRoots(workspace), [
    { path: root, primary: true, git: null },
    { path: extra, primary: false, git: null },
  ]);
  await fs.mkdir(path.join(extra, '.git'));
  await fs.writeFile(path.join(extra, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const file = path.join(extra, '.git', 'config');
  const summary = () => projectRoots(workspace)[1]!.git;
  assert.deepEqual(summary(), { remote_url: null, provider: null, repo: null });
  await fs.writeFile(
    file,
    '[remote "origin"]\n url = https://user:secret@github.com/owner/name.git?token=hidden\n',
  );
  assert.deepEqual(summary(), {
    remote_url: 'https://github.com/owner/name.git',
    provider: 'github',
    repo: 'owner/name',
  });
  await fs.writeFile(
    file,
    '[remote "upstream"]\n url = https://example.org/team/a\n[remote "origin"]\n url = git@gitlab.com:group/team/code.git\n',
  );
  assert.equal(summary()?.provider, 'gitlab');
  assert.equal(summary()?.repo, 'group/team/code');
  assert.equal(gitOrigin('ssh://git@gitee.com/name/repo.git').provider, 'gitee');
  assert.equal(gitOrigin('git@bitbucket.org:user/code.git').provider, 'bitbucket');
  assert.equal(gitOrigin('https://github.com.other.test/team/project').provider, 'other');
});

test('Codex revokes a stale resumed root before sending, including after the last folder is unlinked', () => {
  const plan = codexPermissionPlan({ provider: 'codex', permission_mode: 'workspace-write' });
  const receipt = (writableRoots: string[]) => confirmCodexPermissions(plan, {
    sandbox: { type: 'workspaceWrite', writableRoots, excludeSlashTmp: true },
    approvalPolicy: 'untrusted',
  });
  const old = receipt(['A', 'B', 'user-config']);
  for (const roots of [['B'], []]) {
    const next = codexWorkspaceRoots(plan, roots, old, ['user-config']);
    const expected = ['user-config', ...roots];
    assert.deepEqual(next.sandboxPolicy, receipt(expected).sandboxPolicy);
    assert.equal(matchesCodexPermissions(next, old), false);
    assert.equal(matchesCodexPermissions(next, receipt(expected)), true);
  }
  const final = codexWorkspaceRoots(plan, undefined, receipt(['A']));
  assert.deepEqual(final.sandboxPolicy, receipt([]).sandboxPolicy);
  assert.equal(matchesCodexPermissions(final, receipt(['A'])), false);
  const fresh = codexPermissionPlan({ provider: 'codex', codex_permissions: { mode: 'default' } },
    'default', receipt(['native-default']));
  assert.deepEqual(codexWorkspaceRoots(fresh, ['B'], old).sandboxPolicy, receipt(['native-default', 'B']).sandboxPolicy);
});

test('Claude launch and Codex workspace policy include granted roots without changing restricted or profile modes', () => {
  const roots = ['first', 'with spaces'].map((name) => path.resolve(name));
  const claude = { mcpConfig: path.resolve('mcp.json'), additionalDirectories: roots };
  const native = claudeLaunchSpec({
    ...claude,
    nativeControls: { provider: 'claude', permission_mode: 'default' },
  });
  const index = native.args.indexOf('--add-dir');
  assert.ok(index >= 0);
  assert.deepEqual(native.args.slice(index + 1, index + 3), roots);
  assert.ok(!claudeLaunchSpec(claude).args.includes('--add-dir'));
  const controls = { provider: 'codex', permission_mode: 'workspace-write' } as const;
  const selected = codexPermissionPlan(controls);
  const confirmed = confirmCodexPermissions(selected, {
    sandbox: { type: 'workspaceWrite', writableRoots: ['existing'], excludeSlashTmp: true },
    approvalPolicy: 'untrusted',
  });
  assert.deepEqual(
    codexPermissionTurnParams(codexWorkspaceRoots(selected, roots, confirmed, ['existing'])).sandboxPolicy,
    { ...confirmed.sandboxPolicy, writableRoots: ['existing', ...roots] },
  );
  for (const plan of [
    codexPermissionPlan(controls, 'plan'),
    codexPermissionPlan({ permission_mode: 'read-only' }),
    codexPermissionPlan({ provider: 'codex', codex_permissions: { mode: 'profile', id: 'work' } }),
  ])
    assert.equal(codexWorkspaceRoots(plan, roots), plan);
});
