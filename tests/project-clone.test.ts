import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  cloneDirectory,
  cloneEnvironment,
  cloneGit,
  ProjectClones,
} from '../packages/coordinator/src/project-clone.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import type { Backend } from '../packages/coordinator/src/backend.ts';

test('only SSH clones default to BatchMode and respect a user-defined Git SSH command', () => {
  for (const url of ['ssh://git@example.com/owner/name', 'git@example.com:owner/name.git']) {
    const custom = 'ssh -i "custom key"';
    assert.equal(cloneEnvironment(url, {}).GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
    assert.equal(cloneEnvironment(url, { GIT_SSH_COMMAND: custom }).GIT_SSH_COMMAND, custom);
    assert.equal(cloneEnvironment(url, {}).GIT_TERMINAL_PROMPT, '0');
  }
  assert.equal(cloneEnvironment('https://example.com/owner/name', {}).GIT_SSH_COMMAND, undefined);
});

async function fixture(t: TestContext) {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crossnode-clone-'));
  const parent_dir = path.join(base, 'repos');
  await fs.mkdir(parent_dir);
  const jobs = new ProjectClones();
  const controller = new AbortController();
  const backend = {
    shutdownSignal: controller.signal,
    root: path.join(base, 'state', 'coordinator'),
    connectionServiceDirectory: path.join(base, 'service'),
    nodes: { credentialVault: { directory: path.join(base, 'vault') } },
    db: { prepare: () => ({ all: () => [], get: () => undefined }) },
    isProjectRemoved: () => false,
    config: () => ({
      workspace: { root: path.join(base, 'primary') },
      state_dir: path.join(base, 'state'),
    }),
    publishClone: async (work: () => Promise<unknown>) => work(),
  } as unknown as Backend;
  let started!: () => void;
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  // A dumb HTTP empty repository exercises real Git with no accounts or outbound traffic.
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/slow/')) {
      started();
      return;
    }
    if (request.url?.startsWith('/empty.git/info/refs')) response.end('');
    else if (request.url === '/empty.git/HEAD') response.end('ref: refs/heads/main\n');
    else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    controller.abort();
    server.closeAllConnections();
    server.close();
    assert.equal(path.dirname(await fs.realpath(base)), await fs.realpath(os.tmpdir()));
    await fs.rm(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port;
  const publish = async (method: string, params: object) => ({ method, ...params });
  return { jobs, base, backend, pending, url, parent_dir, publish };
}

test('clone accepts Git network forms, one registration intent and a single directory name', () => {
  for (const url of [
    'https://github.com/org/name.git',
    'http://example.net/org/name/',
    'ssh://git@host:2222/team/name.git',
    'git@host:org/name.git',
  ])
    assert.equal(cloneDirectory(url), 'name');
  assert.equal(cloneDirectory('https://host/org/name.git?key=example', 'my project'), 'my project');
  assert.equal(cloneDirectory('https://host/org/hello%20world.git?key=example'), 'hello world');
  for (const url of [
    '-c',
    '--upload-pack=x',
    'ext::helper',
    'file:///root/repo',
    '/home/repo',
    'D:\\repo',
    '../repo',
    'git://host/a',
    'https://host/\ncmd',
    'git@-oOption:x',
  ])
    assert.throws(() => cloneDirectory(url), { code: 'INVALID_ARGUMENT' });
  const url = 'https://host/project.git';
  for (const leaf of ['..', '.', 'a/b', 'a\\b', '/tmp', 'C:folder', 'a\0b'])
    assert.throws(() => cloneDirectory(url, leaf), { code: 'INVALID_ARGUMENT' });
  const input = { url, parent_dir: os.tmpdir() };
  const api = procedures['projects.clone'];
  assert.equal(api.safeParse(input).success, false);
  assert.equal(api.safeParse({ ...input, id: 'a', project_id: 'b' }).success, false);
  assert.equal(api.safeParse({ ...input, id: 'a' }).success, true);
  assert.equal(api.safeParse({ ...input, project_id: 'b', clone_id: 'job' }).success, true);
});

test('real Git clone publishes new projects and existing empty extra folders', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const input = { id: 'new', url: url + '/empty.git', parent_dir, clone_id: 'job' };
  const root = path.join(parent_dir, 'empty');
  assert.deepEqual(await jobs.run(backend, input, publish), {
    method: 'projects.register',
    id: 'new',
    name: 'empty',
    root,
  });
  assert.ok((await fs.stat(path.join(root, '.git'))).isDirectory());
  assert.deepEqual(jobs.cancel('job'), { cancelled: false });
  const extra = path.join(parent_dir, 'other project');
  await fs.mkdir(extra);
  assert.deepEqual(
    await jobs.run(
      backend,
      { url: input.url, project_id: 'a', parent_dir, directory_name: path.basename(extra) },
      publish,
    ),
    { method: 'projects.add_root', project_id: 'a', root: extra },
  );
  assert.ok((await fs.stat(path.join(extra, '.git'))).isDirectory());
  await assert.rejects(jobs.run(backend, input, publish), { code: 'DIRECTORY_NOT_EMPTY' });
  assert.ok((await fs.stat(path.join(root, '.git'))).isDirectory());
});

test('failed clones clean only their own staging area and block protected targets before writing', async (t) => {
  const { jobs, backend, base, url, parent_dir, publish } = await fixture(t);
  const input = { id: 'new', url: url + '/missing.git', parent_dir };
  await assert.rejects(jobs.run(backend, input, publish), { code: 'CLONE_FAILED' });
  assert.deepEqual(await fs.readdir(parent_dir), []);
  const failPublish = async () => {
    throw new Error('registration conflict');
  };
  await assert.rejects(
    jobs.run(backend, { ...input, url: url + '/empty.git' }, failPublish),
    /registration conflict/,
  );
  assert.deepEqual(await fs.readdir(parent_dir), []);
  const existing = path.join(parent_dir, 'missing');
  await fs.mkdir(existing);
  await assert.rejects(jobs.run(backend, input, publish), { code: 'CLONE_FAILED' });
  assert.ok((await fs.stat(existing)).isDirectory());
  await assert.rejects(
    jobs.run(backend, { ...input, parent_dir: base, directory_name: 'vault' }, publish),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    jobs.run(
      backend,
      { project_id: 'a', parent_dir: base, url: input.url, directory_name: 'primary' },
      publish,
    ),
    { code: 'INVALID_CONFIG' },
  );
  await assert.rejects(fs.stat(path.join(base, 'vault')), { code: 'ENOENT' });
});

test(
  'in-flight clone can be cancelled, concurrent duplicates fail, and cancelled work is never published',
  { timeout: 15000 },
  async (t) => {
    const { jobs, backend, url, parent_dir, pending, publish } = await fixture(t);
    const input = { id: 'new', url: url + '/slow', parent_dir, clone_id: 'job' };
    const work = jobs.run(backend, input, async () => assert.fail('published after cancel'));
    await Promise.race([pending, work]);
    await assert.rejects(jobs.run(backend, input, publish), { code: 'BUSY' });
    await assert.rejects(jobs.run(backend, { ...input, clone_id: 'second' }, publish), {
      code: 'BUSY',
    });
    assert.deepEqual(jobs.cancel('job'), { cancelled: true });
    await assert.rejects(work, { code: 'CANCELLED' });
    assert.deepEqual(jobs.cancel('job'), { cancelled: false });
    assert.deepEqual(await fs.readdir(parent_dir), []);
  },
);

test(
  'a stalled transport times out and a missing Git installation reports a distinct error',
  { timeout: 15000 },
  async (t) => {
    const { url, parent_dir } = await fixture(t);
    await assert.rejects(
      cloneGit(url + '/slow', path.join(parent_dir, 'slow'), AbortSignal.timeout(500)),
      { code: 'CLONE_TIMEOUT' },
    );
    const previous = process.env.PATH;
    try {
      process.env.PATH = parent_dir;
      await assert.rejects(
        cloneGit(url + '/empty.git', path.join(parent_dir, 'empty'), new AbortController().signal),
        { code: 'GIT_NOT_FOUND' },
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  },
);
