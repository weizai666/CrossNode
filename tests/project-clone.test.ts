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
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import {
  markRequestRejected,
  requestErrorOutcome,
} from '../packages/contracts/src/request-outcome.ts';
import {
  isIdempotentReadMethod,
  type RpcData,
  type RpcParams,
} from '../packages/client/src/index.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import {
  CloneJob,
  GitProgressParser,
  type GitProgress,
} from '../packages/coordinator/src/project-clone-progress.ts';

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
    const running = jobs.status('job');
    assert.equal(running.phase, 'connecting');
    assert.deepEqual(jobs.cancel('job'), { cancelled: true });
    const stopping = jobs.status('job');
    assert.equal(stopping.phase, 'cancelling');
    assert.ok(stopping.seq > running.seq);
    assert.deepEqual(jobs.cancel('job'), { cancelled: false });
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

function inactive(clone_id: string) {
  return {
    clone_id,
    active: false,
    phase: null,
    percent: null,
    indeterminate: false,
    current: null,
    total: null,
    received_bytes: null,
    bytes_per_second: null,
    started_at: null,
    updated_at: null,
    seq: 0,
  };
}

test('clone status is a strict idempotent read and does not change clone request syntax', () => {
  assert.equal(isIdempotentReadMethod('projects.clone_status'), true);
  assert.equal(isIdempotentReadMethod('projects.clone'), false);
  assert.equal(isIdempotentReadMethod('projects.clone_cancel'), false);
  const status = procedures['projects.clone_status'];
  assert.deepEqual(status.parse({ clone_id: 'a' }), { clone_id: 'a' });
  for (const params of [{}, { clone_id: '' }, { clone_id: 'a', url: 'secret' }])
    assert.equal(status.safeParse(params).success, false);
  assert.deepEqual(new ProjectClones().status('unknown'), inactive('unknown'));
  const env = cloneEnvironment('https://example.com/owner/name', {
    LANG: 'zh_CN',
    LC_ALL: 'fr_FR',
  });
  assert.equal(env.LANG, 'C');
  assert.equal(env.LC_ALL, 'C');
});

test('Git progress survives UTF-8 and CRLF splits, drops long lines and exposes only stage metrics', () => {
  const updates: GitProgress[] = [];
  const parser = new GitProgressParser((progress) => updates.push(progress));
  const text = [
    'fatal: https://user:secret@host/private.git?key=secret\n',
    'remote: 中文 secret\rremote: Enumerating objects: 501, done.\r\n',
    'remote: Counting objects:   9% (45/501)\r',
    'remote: Compressing objects: (10/20), done.\n',
    'Receiving objects:  42% (42/100), 1.25 MiB | 2.50 KiB/s\r',
    'Receiving objects:  77% (77/100) | 1.5 GiB | 10 bytes/s\n',
    'Receiving objects:  80% (80/100), 150 B | 0.5 MiB/s\r',
    'Receiving objects:  90% (90/100), 152 bytes | 12 B/s\r',
    'Receiving objects: 100% (100/100) ' + 'x'.repeat(10000) + 'Counting objects: 1%\r',
    'Resolving deltas:  60% (6/10), done.\r',
    'remote: success! secret\nremote: cancelling: 100%\n',
    'Updating files: 99% (99/100), done.',
  ].join('');
  for (const byte of Buffer.from(text)) parser.write(Buffer.from([byte]));
  assert.equal(updates.length, 8);
  parser.end();
  for (const update of updates) {
    assert.deepEqual(Object.keys(update).sort(), [
      'bytes_per_second',
      'current',
      'percent',
      'phase',
      'received_bytes',
      'total',
    ]);
  }
  assert.deepEqual(
    updates.map((u) => [
      u.phase,
      u.percent,
      u.current,
      u.total,
      u.received_bytes,
      u.bytes_per_second,
    ]),
    [
      ['enumerating', null, 501, null, null, null],
      ['counting', 9, 45, 501, null, null],
      ['compressing', 50, 10, 20, null, null],
      ['receiving', 42, 42, 100, 1310720, 2560],
      ['receiving', 77, 77, 100, 1610612736, 10],
      ['receiving', 80, 80, 100, 150, 524288],
      ['receiving', 90, 90, 100, 152, 12],
      ['resolving', 60, 6, 10, null, null],
      ['checking_out', 99, 99, 100, null, null],
    ],
  );
  assert.doesNotMatch(JSON.stringify(updates), /secret|private|host|https/);
});

test('status snapshots change monotonically and reset all metrics when publication begins', () => {
  const job = new CloneJob('sample');
  const parser = new GitProgressParser((progress) => job.update(progress));
  parser.write(Buffer.from('Receiving objects: 42% (42/100), 1 KiB | 2 B/s\r'));
  const snapshot = job.snapshot;
  assert.deepEqual(snapshot, {
    ...inactive('sample'),
    active: true,
    phase: 'receiving',
    percent: 42,
    current: 42,
    total: 100,
    received_bytes: 1024,
    bytes_per_second: 2,
    started_at: snapshot.started_at,
    updated_at: snapshot.updated_at,
    seq: 2,
  });
  job.update('publishing');
  assert.equal(job.snapshot.seq, 3);
  assert.equal(job.snapshot.indeterminate, true);
  assert.equal(job.snapshot.started_at, snapshot.started_at);
  for (const key of ['received_bytes', 'bytes_per_second', 'current', 'total', 'percent'] as const)
    assert.equal(job.snapshot[key], null);
  assert.equal(snapshot.percent, 42);
});

test('untrusted progress cannot claim completion or introduce invalid numbers', () => {
  const updates: GitProgress[] = [];
  const parser = new GitProgressParser((progress) => updates.push(progress));
  parser.write(
    Buffer.from('remote: Receiving objects: 999% (12/0), 9999999999999999999 GiB | NaN B/s\n'),
  );
  parser.write(Buffer.from('remote: Counting objects: waiting for https://token@host/private\n'));
  parser.write(Buffer.from('unknown: 100%\nremote: publishing: 100%\nremote: fatal: 100%\n'));
  parser.end();
  assert.deepEqual(
    updates.map((u) => u.phase),
    ['receiving', 'counting'],
  );
  for (const update of updates) {
    assert.equal(update.percent, null);
    assert.equal(update.received_bytes, null);
    assert.equal(update.bytes_per_second, null);
  }
  assert.doesNotMatch(JSON.stringify(updates), /token|private/);
});

function ioFailure(code: string) {
  return Object.assign(new Error('sensitive https://user:secret@host/private.git'), { code });
}

function verifyFailure(code: string, outcome: 'rejected' | 'unknown', stage?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CrossnodeError);
    assert.equal(error.code, code);
    assert.equal(requestErrorOutcome(error), outcome);
    if (stage) assert.ok(error.message.includes('[' + stage + ']'), error.message);
    assert.doesNotMatch(error.message, /secret|private\.git|https:|crossnode-clone-|[A-Z]:\\/);
    return true;
  };
}

test('missing and non-directory parents fail before cloning with actionable, redacted errors', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const file = path.join(parent_dir, 'file');
  await fs.writeFile(file, 'keep');
  for (const [parent, code] of [
    [path.join(parent_dir, 'absent'), 'CLONE_PARENT_NOT_FOUND'],
    [file, 'CLONE_PARENT_NOT_DIRECTORY'],
    [path.join(file, 'missing'), 'CLONE_PARENT_NOT_DIRECTORY'],
  ]) {
    await assert.rejects(
      jobs.run(
        backend,
        { id: 'new', clone_id: 'a', parent_dir: parent, url: url + '/empty.git' },
        publish,
      ),
      verifyFailure(code, 'rejected', 'parent'),
    );
    assert.deepEqual(jobs.status('a'), inactive('a'));
  }
  assert.deepEqual(await fs.readdir(parent_dir), ['file']);
});

test('clone classifies staging and destination I/O, including disk quota and access failures', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const input = { id: 'new', url: url + '/empty.git', parent_dir };
  for (const [errno, code] of [
    ['EACCES', 'CLONE_ACCESS_DENIED'],
    ['EPERM', 'CLONE_ACCESS_DENIED'],
    ['ENOSPC', 'CLONE_NO_SPACE'],
    ['EDQUOT', 'CLONE_NO_SPACE'],
    ['EIO', 'CLONE_IO_FAILED'],
    ['EBUSY', 'CLONE_DESTINATION_BUSY'],
  ]) {
    const stage = t.mock.method(fs, 'mkdtemp', async () => {
      throw ioFailure(errno);
    });
    try {
      await assert.rejects(
        jobs.run(backend, input, publish),
        verifyFailure(code, 'rejected', 'staging'),
      );
    } finally {
      stage.mock.restore();
    }
  }
  const destination = path.join(parent_dir, 'empty');
  await fs.mkdir(destination);
  for (const op of ['readdir', 'lstat'] as const) {
    const original: (file: string) => Promise<unknown> = fs[op];
    const mock = t.mock.method(fs, op, async (file: string) => {
      if (file === destination) throw ioFailure('EACCES');
      return original(file);
    });
    try {
      await assert.rejects(
        jobs.run(backend, input, publish),
        verifyFailure('CLONE_ACCESS_DENIED', 'rejected', 'destination'),
      );
    } finally {
      mock.mock.restore();
    }
  }
  assert.deepEqual(await fs.readdir(destination), []);
});

test('a staging directory without verified identity is retained and reported as unknown', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const original = Files.open;
  const mock = t.mock.method(Files, 'open', async (directory: string) => {
    if (path.basename(directory).startsWith('.crossnode-clone-')) throw ioFailure('EPERM');
    return original(directory);
  });
  try {
    await assert.rejects(
      jobs.run(backend, { id: 'new', url: url + '/empty.git', parent_dir }, publish),
      verifyFailure('CLONE_ACCESS_DENIED', 'unknown', 'cleanup'),
    );
  } finally {
    mock.mock.restore();
  }
  assert.equal((await fs.readdir(parent_dir)).length, 1);
});

test('storage and registration errors distinguish read-only rejection from possible effects', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const input = { id: 'new', url: url + '/empty.git', parent_dir };
  const db = backend.db;
  backend.db = {
    prepare: () => ({ all: () => [{ config_json: '{}' }], get: () => undefined }),
  } as unknown as Backend['db'];
  backend.agentStoragePaths = async () => {
    throw ioFailure('ENOENT');
  };
  await assert.rejects(
    jobs.run(backend, input, publish),
    verifyFailure('CLONE_IO_FAILED', 'rejected', 'storage'),
  );
  backend.db = db;

  const reject = async () => {
    const error = ioFailure('EACCES');
    markRequestRejected(error);
    throw error;
  };
  await assert.rejects(
    jobs.run(backend, input, reject),
    verifyFailure('CLONE_ACCESS_DENIED', 'rejected', 'registration'),
  );
  assert.deepEqual(await fs.readdir(parent_dir), []);
  await assert.rejects(
    jobs.run(backend, input, async () => {
      throw ioFailure('EACCES');
    }),
    verifyFailure('CLONE_ACCESS_DENIED', 'unknown', 'registration'),
  );
  assert.deepEqual(await fs.readdir(parent_dir), []);
  // A failed registration check does not erase a clone in a pre-existing folder.
  const existing = path.join(parent_dir, 'empty');
  await fs.mkdir(existing);
  await assert.rejects(
    jobs.run(backend, input, reject),
    verifyFailure('CLONE_ACCESS_DENIED', 'unknown', 'registration'),
  );
  assert.ok((await fs.stat(path.join(existing, '.git'))).isDirectory());
});

test(
  'Windows retries briefly locked checkouts and reports persistent contention',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const { jobs, backend, url, parent_dir, publish } = await fixture(t);
    const input = { id: 'new', url: url + '/empty.git', parent_dir };
    const rename = fs.rename;
    const errors = ['EPERM', 'EACCES', 'EBUSY'];
    const mock = t.mock.method(fs, 'rename', async (source: string, destination: string) => {
      if (errors.length) throw ioFailure(errors.shift()!);
      await rename(source, destination);
    });
    await jobs.run(backend, input, publish);
    assert.equal(mock.mock.callCount(), 4);
    assert.ok((await fs.stat(path.join(parent_dir, 'empty', '.git'))).isDirectory());
    mock.mock.restore();
    const locked = t.mock.method(fs, 'rename', async () => {
      throw ioFailure('EPERM');
    });
    await assert.rejects(
      jobs.run(backend, { ...input, directory_name: 'locked' }, publish),
      verifyFailure('CLONE_DESTINATION_BUSY', 'rejected', 'rename'),
    );
    assert.equal(locked.mock.callCount(), 6);
    assert.deepEqual(await fs.readdir(parent_dir), ['empty']);
  },
);

test(
  'shutdown aborts Windows rename backoff before another publication attempt',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const { jobs, backend, url, parent_dir, publish } = await fixture(t);
    const shutdown = new AbortController();
    Object.defineProperty(backend, 'shutdownSignal', { value: shutdown.signal });
    const locked = t.mock.method(fs, 'rename', async () => {
      setTimeout(() => shutdown.abort(), 10);
      throw ioFailure('EBUSY');
    });
    await assert.rejects(
      jobs.run(backend, { id: 'new', url: url + '/empty.git', parent_dir }, publish),
      verifyFailure('CANCELLED', 'rejected'),
    );
    assert.equal(locked.mock.callCount(), 1);
    assert.deepEqual(await fs.readdir(parent_dir), []);
  },
);

test('cleanup retries locks, retains the primary failure and records unconfirmed residual writes', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const input = { id: 'new', url: url + '/missing.git', parent_dir };
  const rm = fs.rm;
  const errors = ['EBUSY', 'EPERM', 'ENOTEMPTY'];
  const mock = t.mock.method(fs, 'rm', async (...args: Parameters<typeof fs.rm>) => {
    if (errors.length) throw ioFailure(errors.shift()!);
    return rm(...args);
  });
  try {
    await assert.rejects(
      jobs.run(backend, input, publish),
      verifyFailure('CLONE_FAILED', 'rejected'),
    );
    assert.equal(mock.mock.callCount(), 4);
    assert.deepEqual(await fs.readdir(parent_dir), []);
  } finally {
    mock.mock.restore();
  }

  const blocked = t.mock.method(fs, 'rm', async () => {
    throw ioFailure('EBUSY');
  });
  try {
    await assert.rejects(
      jobs.run(backend, input, publish),
      verifyFailure('CLONE_FAILED', 'unknown', 'cleanup'),
    );
    assert.equal(blocked.mock.callCount(), 6);
    assert.equal((await fs.readdir(parent_dir)).length, 1);
  } finally {
    blocked.mock.restore();
  }
});

test(
  'cancellation keeps its code when cleanup fails and reports an uncertain outcome',
  { timeout: 15000 },
  async (t) => {
    const { jobs, backend, url, parent_dir, pending, publish } = await fixture(t);
    const input = { id: 'new', url: url + '/slow', parent_dir, clone_id: 'job' };
    const work = jobs.run(backend, input, publish);
    await Promise.race([pending, work]);
    const cleanup = t.mock.method(fs, 'rm', async () => {
      throw ioFailure('EIO');
    });
    try {
      assert.deepEqual(jobs.cancel('job'), { cancelled: true });
      await assert.rejects(work, verifyFailure('CANCELLED', 'unknown', 'cleanup'));
      assert.deepEqual(jobs.status('job'), inactive('job'));
    } finally {
      cleanup.mock.restore();
    }
  },
);

test('a replacement between cleanup attempts is never removed', async (t) => {
  const { jobs, backend, url, parent_dir, publish } = await fixture(t);
  const rm = t.mock.method(fs, 'rm', async (folder: string) => {
    await fs.rename(folder, path.join(parent_dir, 'moved'));
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'keep'), 'owner');
    throw ioFailure('EBUSY');
  });
  try {
    await assert.rejects(
      jobs.run(backend, { id: 'new', url: url + '/missing.git', parent_dir }, publish),
      verifyFailure('CLONE_FAILED', 'unknown', 'cleanup'),
    );
    assert.equal(rm.mock.callCount(), 1);
    const name = (await fs.readdir(parent_dir)).find((entry) =>
      entry.startsWith('.crossnode-clone-'),
    );
    assert.ok(name);
    assert.equal(await fs.readFile(path.join(parent_dir, name, 'keep'), 'utf8'), 'owner');
  } finally {
    rm.mock.restore();
  }
});

test('publishing remains visible, refuses cancellation and preserves references after late failure', async (t) => {
  const { jobs, backend, url, parent_dir } = await fixture(t);
  const root = path.join(parent_dir, 'empty');
  const input = { id: 'new', clone_id: 'job', url: url + '/empty.git', parent_dir };
  const work = jobs.run(backend, input, async () => {
    const status = jobs.status('job');
    assert.equal(status.phase, 'publishing');
    assert.equal(status.indeterminate, true);
    assert.equal(status.active, true);
    assert.equal(status.percent, null);
    assert.ok(status.seq >= 3);
    assert.deepEqual(jobs.cancel('job'), { cancelled: false });
    backend.db = {
      prepare: () => ({
        all: () => [{ config_json: JSON.stringify({ workspace: { root } }) }],
      }),
    } as unknown as Backend['db'];
    throw ioFailure('EIO');
  });
  const start = jobs.status('job');
  assert.equal(start.phase, 'preparing');
  assert.equal(start.seq, 1);
  assert.equal(start.started_at, start.updated_at);
  assert.equal(new Date(start.started_at!).toISOString(), start.started_at);
  await assert.rejects(work, verifyFailure('CLONE_IO_FAILED', 'unknown', 'registration'));
  assert.deepEqual(jobs.status('job'), inactive('job'));
  assert.ok((await fs.stat(path.join(root, '.git'))).isDirectory());
});

test(
  'Backend.invoke polls isolated clone jobs independently of writes and keeps legacy results',
  {
    timeout: 30000,
  },
  async (t) => {
    const { base, url, parent_dir, pending } = await fixture(t);
    const setup = await createFixture(path.join(base, 'fixture'));
    const host = await Host.open(setup.config);
    await host.listen();
    const backend = new Backend(host, {
      connectionServiceDirectory: path.join(base, 'connections'),
      allowQuotaReads: false,
    });
    try {
      await backend.initialize();
      const call = async <M extends Procedure>(
        method: M,
        params: RpcParams<M>,
        request_id: string = randomUUID(),
      ) =>
        (
          (await backend.invoke({ api_version: '1', request_id, method, params })) as {
            data: RpcData<M>;
          }
        ).data;
      const status = (clone_id: string) => call('projects.clone_status', { clone_id });
      const missing = {
        url: url + '/empty.git',
        parent_dir: path.join(parent_dir, 'absent'),
        id: 'missing',
      };
      await assert.rejects(
        call('projects.clone', missing, 'missing_request'),
        verifyFailure('CLONE_PARENT_NOT_FOUND', 'rejected', 'parent'),
      );
      await assert.rejects(
        call('projects.clone', missing, 'missing_request'),
        verifyFailure('CLONE_PARENT_NOT_FOUND', 'rejected', 'parent'),
      );

      const slow = call('projects.clone', {
        id: 'slow',
        url: url + '/slow',
        parent_dir,
        clone_id: 'first',
      });
      const cancelled = assert.rejects(slow, verifyFailure('CANCELLED', 'rejected'));
      await Promise.race([pending, slow]);
      const before = await status('first');
      assert.equal(before.phase, 'connecting');
      assert.equal(before.indeterminate, true);
      assert.equal(before.active, true);
      assert.ok(before.seq >= 2);
      assert.deepEqual(Object.keys(before).sort(), Object.keys(inactive('first')).sort());
      assert.doesNotMatch(JSON.stringify(before), /127\.0\.0\.1|slow|repos/);
      assert.deepEqual(await status('other'), inactive('other'));

      const input = { id: 'another', url: url + '/empty.git', parent_dir, clone_id: 'second' };
      const result = await call('projects.clone', input, 'new_request');
      assert.deepEqual(result, { id: 'another', root: path.join(parent_dir, 'empty'), open: true });
      assert.deepEqual(await call('projects.clone', input, 'new_request'), result);
      assert.deepEqual(await status('second'), inactive('second'));
      const extra = await call('projects.clone', {
        project_id: 'another',
        url: input.url,
        parent_dir,
        directory_name: 'extra',
      });
      assert.ok(
        'roots' in extra && extra.roots?.some((row) => row.path === path.join(parent_dir, 'extra')),
      );
      assert.deepEqual(await status('first'), before);
      assert.deepEqual(await call('projects.clone_cancel', { clone_id: 'second' }), {
        cancelled: false,
      });
      assert.deepEqual(await call('projects.clone_cancel', { clone_id: 'first' }), {
        cancelled: true,
      });
      await cancelled;
      assert.deepEqual(await status('first'), inactive('first'));

      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holding = backend.publishClone(() => barrier);
      t.signal.addEventListener('abort', release, { once: true });
      try {
        const read = call('projects.clone_status', { clone_id: 'first' }, 'read_request');
        assert.deepEqual(await read, inactive('first'));
      } finally {
        t.signal.removeEventListener('abort', release);
        release();
        await holding;
      }
      assert.equal(
        backend.db
          .prepare('SELECT 1 FROM management_requests WHERE request_id=?')
          .get('read_request'),
        undefined,
      );
      assert.equal(
        backend.db
          .prepare('SELECT 1 FROM management_events WHERE kind=?')
          .get('projects.clone_status'),
        undefined,
      );
    } finally {
      await backend.close();
      await host.close();
    }
  },
);
