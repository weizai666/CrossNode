import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { testPng } from './fixtures/png.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { ToolName, Grant } from '../packages/contracts/src/index.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { hash } from '../packages/p0-host/src/hash.ts';

async function setup(t: TestContext, mode?: Grant['permission_mode']) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-extra-files-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  const extra = path.join(directory, 'other folder');
  const second = extra + ' 2';
  const outside = extra + '-external';
  for (const root of [f.root, extra, second, outside]) {
    if (root !== f.root) await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'same.txt'), 'marker ' + path.basename(root));
  }
  f.config.workspace.extra_roots = [extra, second];
  f.config.grants[0].permission_mode = mode;
  if (mode === 'read_only') f.config.grants[0].modes = ['read'];
  const host = await Host.open(f.config);
  let backend: Backend | undefined;
  t.after(async () => {
    await backend?.close();
    await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-extra-files-'));
    await fs.rm(real, { recursive: true, force: true });
  });
  const call = async (tool: ToolName, args: Record<string, unknown> = {}) =>
    (
      (await host.invoke(f.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      }
    ).data;
  const rpc = async (method: Procedure, params: Record<string, unknown> = {}) => {
    if (!backend) {
      await host.listen();
      backend = new Backend(host, {
        connectionServiceDirectory: path.join(directory, 'connections'),
        allowQuotaReads: false,
      });
    }
    return (
      (await backend.invoke({
        api_version: '1',
        request_id: randomUUID(),
        method,
        params: { project_id: f.config.workspace.id, ...params },
      })) as { data: any }
    ).data;
  };
  return {
    ...f,
    host,
    call,
    rpc,
    directory,
    extra,
    second,
    outside,
    file: path.join(extra, 'same.txt'),
  };
}

const change = (name: string, content = 'updated') => ({
  path: name,
  expected_hash: null,
  content,
});
const apply = (filename: string) => ({ idempotency_key: randomUUID(), files: [change(filename)] });
const restore = (operation_id: string) => ({ idempotency_key: randomUUID(), operation_id });

function testPdf(text: string) {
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
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += String(offset).padStart(10, '0') + ' 00000 n \n';
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
}

const normalizePath = (value: string) =>
  process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

test('read-only tools preserve relative primary paths and isolate each additional folder', async (t) => {
  const { call, extra, second, outside, file } = await setup(t, 'read_only');
  assert.deepEqual(
    (await call('workspace_info')).extra_roots,
    [extra, second].map((path) => ({ path, missing: false })),
  );
  const names = ['same.txt', file, path.join(second, 'same.txt')];
  const { files } = await call('files_read', { paths: names });
  assert.deepEqual(
    files.map((entry: any) => entry.content),
    ['marker project', 'marker other folder', 'marker other folder 2'],
  );
  assert.deepEqual(
    files.map((entry: any) => entry.path),
    names,
  );
  assert.equal(files[1].external, false);
  const entries = (await call('files_stat', { paths: names })).entries;
  assert.equal(entries[1].hash, files[1].hash);
  assert.equal(entries[1].external, false);
  const mixed = await call('files_read', {
    items: [
      { path: file, if_none_match: files[1].hash },
      { path: file, range: { max_chars: 6 } },
      { path: path.join(outside, 'same.txt') },
    ],
    continue_on_error: true,
  });
  assert.equal(mixed.files[0].not_modified, true);
  assert.equal(mixed.files[1].content, 'marker');
  assert.equal(mixed.files[2].error.code, 'SCOPE_DENIED');
  const listing = await call('files_list', { path: extra });
  assert.equal(listing.external, false);
  assert.deepEqual(
    listing.entries.map((entry: any) => entry.path),
    [file],
  );
  await fs.mkdir(path.join(extra, 'nested'));
  const nested = path.join(extra, 'nested', 'entry.txt');
  await fs.writeFile(nested, 'marker child');
  await fs.writeFile(path.join(extra, 'AGENTS.md'), 'additional instructions');
  await fs.writeFile(path.join(extra, 'nested', 'CLAUDE.md'), 'child instructions');
  const search = await call('files_search', { path: extra, query: 'marker', limit: 1 });
  assert.equal(search.external, false);
  assert.ok(search.next_cursor);
  await assert.rejects(
    call('files_search', { path: second, query: 'marker', limit: 1, cursor: search.next_cursor }),
    { code: 'INVALID_REQUEST' },
  );
  const results = await call('files_search', { path: path.dirname(nested), query: 'marker' });
  assert.deepEqual(
    results.matches.map((entry: any) => entry.path),
    [nested],
  );
  const rules = await call('rules_read', { path: nested });
  assert.deepEqual(
    rules.rules.map((entry: any) => entry.content),
    ['additional instructions', 'child instructions'],
  );
  assert.equal(rules.root, extra);
  const image = path.join(second, 'preview.png');
  await fs.writeFile(image, testPng());
  const frame = (await call('images_read', { paths: [image] })).frames[0];
  assert.equal(frame.source_path, image);
  assert.equal(frame.external, false);
  const input = apply(path.join(extra, 'new.txt'));
  assert.equal((await call('changes_preview', { files: input.files })).files[0].external, false);
  await assert.rejects(call('changes_apply', input), { code: 'SCOPE_DENIED' });
  await assert.rejects(call('files_list', { path: outside }), { code: 'SCOPE_DENIED' });
});

test('project file policy covers additional roots under both read and edit grants', async (t) => {
  const { call, host, extra, file, outside } = await setup(t, 'auto');
  const env = path.join(extra, '.env.local');
  const template = path.join(extra, '.env.example');
  for (const name of [env, template, path.join(extra, 'credentials.json')])
    await fs.writeFile(name, 'secret marker');
  for (const name of [env, path.join(extra, 'credentials.json')]) {
    await assert.rejects(call('files_read', { paths: [name] }), { code: 'SCOPE_DENIED' });
    await assert.rejects(call('changes_preview', { files: [change(name)] }), {
      code: 'SCOPE_DENIED',
    });
  }
  assert.equal((await call('files_read', { paths: [template] })).files[0].content, 'secret marker');
  const search = await call('files_search', { path: extra, query: 'secret marker' });
  assert.ok(!search.matches.some((item: any) => item.path === env));
  host.config.allow_project_env_files = true;
  const read = (await call('files_read', { paths: [env] })).files[0];
  assert.equal(read.content, 'secret marker');
  const write = await call('changes_apply', {
    idempotency_key: randomUUID(),
    files: [{ ...change(env), expected_hash: read.hash }],
  });
  assert.equal(write.status, 'succeeded');
  await assert.rejects(call('files_read', { paths: [path.join(extra, 'credentials.json')] }), {
    code: 'SCOPE_DENIED',
  });
  const link = path.join(extra, 'escape');
  await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  const escaped = path.join(link, 'same.txt');
  for (const [tool, args] of [
    ['files_read', { paths: [escaped] }],
    ['files_list', { path: link }],
    ['files_search', { query: 'marker', path: link }],
    ['changes_preview', { files: [change(path.join(link, 'new.txt'))] }],
    ['documents_read', { path: path.join(link, 'other.pdf') }],
    ['git_diff', { path: escaped }],
  ] as const)
    await assert.rejects(call(tool, args), { code: 'PATH_UNSUPPORTED' });
  assert.equal(
    (await call('files_stat', { paths: [escaped] })).entries[0].error.code,
    'PATH_UNSUPPORTED',
  );
  assert.equal((await call('files_read', { paths: [file] })).files[0].external, false);
  assert.equal(
    (await call('files_read', { paths: [path.join(outside, 'same.txt')] })).files[0].external,
    true,
  );
  assert.equal(
    (await call('changes_apply', apply(path.join(outside, 'needs-approval')))).status,
    'awaiting_approval',
  );
});

test('a mixed-root edit has one journal, independent same-name files and hash-checked restore', async (t) => {
  for (const mode of [undefined, 'ask', 'auto'] as const) {
    const { call, root, file, extra, second } = await setup(t, mode);
    const target = path.join(second, 'nested', 'new.txt');
    const files = [
      { path: 'same.txt', expected_hash: hash(Buffer.from('marker project')), content: 'main' },
      {
        path: file,
        expected_hash: hash(Buffer.from('marker other folder')),
        replacements: [{ old_text: 'marker', new_text: 'extra' }],
      },
      change(target),
    ];
    const preview = await call('changes_preview', { files });
    assert.equal(preview.files[1].external, false);
    assert.equal(preview.files[1].root, extra);
    await assert.rejects(fs.stat(path.dirname(target)), { code: 'ENOENT' });
    const result = await call('changes_apply', { idempotency_key: randomUUID(), files });
    assert.equal(result.status, 'succeeded');
    assert.equal(result.result.files[1].external, false);
    assert.equal(await fs.readFile(file, 'utf8'), 'extra other folder');
    assert.equal(await fs.readFile(path.join(root, 'same.txt'), 'utf8'), 'main');
    await fs.writeFile(file, 'user edits');
    const conflict = await call('changes_restore', restore(result.id));
    assert.equal(conflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(await fs.readFile(target, 'utf8'), 'updated');
    await fs.writeFile(file, 'extra other folder');
    const undone = await call('changes_restore', restore(result.id));
    assert.equal(undone.status, 'succeeded');
    assert.equal(await fs.readFile(file, 'utf8'), 'marker other folder');
    assert.equal(await fs.readFile(path.join(root, 'same.txt'), 'utf8'), 'marker project');
    await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  }
});

test('mixed external approvals keep the granted folder identity and review only true external paths', async (t) => {
  const { call, host, extra, outside } = await setup(t, 'ask');
  const local = path.join(extra, 'local.txt'),
    external = path.join(outside, 'outside.txt');
  const input = { idempotency_key: randomUUID(), files: [change(local), change(external)] };
  const pending = await call('changes_apply', input);
  assert.equal(pending.status, 'awaiting_approval');
  assert.deepEqual(pending.result.external_paths, [external]);
  host.config.workspace.extra_roots = [];
  await assert.rejects(host.decideApproval(pending.id, true, 'review'), { code: 'SCOPE_DENIED' });
  for (const name of [local, external]) await assert.rejects(fs.stat(name), { code: 'ENOENT' });
  host.config.workspace.extra_roots = [extra];
  const accepted = (await host.decideApproval(pending.id, true, 'review')) as {
    data: { status: string };
  };
  assert.equal(accepted.data.status, 'succeeded');
  const undo = await call('changes_restore', restore(pending.id));
  assert.equal(undo.status, 'awaiting_approval');
  assert.deepEqual(undo.result.external_paths, [external]);
  await host.decideApproval(undo.id, true, 'review');
  for (const name of [local, external]) await assert.rejects(fs.stat(name), { code: 'ENOENT' });
});

test('additional-root deletes and intentional overwrites have the same undo behavior as primary edits', async (t) => {
  const { call, file } = await setup(t, 'auto');
  const original = await fs.readFile(file, 'utf8');
  const overwrite = await call('changes_apply', {
    files: [{ path: file, overwrite: true, content: 'replaced' }],
    idempotency_key: randomUUID(),
  });
  assert.equal(overwrite.status, 'succeeded');
  const remove = await call('changes_apply', {
    files: [{ path: file, delete: true, expected_hash: overwrite.result.files[0].after_hash }],
    idempotency_key: randomUUID(),
  });
  assert.equal(remove.status, 'succeeded');
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal((await call('changes_restore', restore(remove.id))).status, 'succeeded');
  assert.equal(await fs.readFile(file, 'utf8'), 'replaced');
  assert.equal((await call('changes_restore', restore(overwrite.id))).status, 'succeeded');
  assert.equal(await fs.readFile(file, 'utf8'), original);
});

test('an auto command can work in a registered folder and cannot follow a link to a sibling', async (t) => {
  const { call, extra, outside } = await setup(t, 'auto');
  const run = (cwd: string) =>
    call('commands_exec', {
      executable: process.execPath,
      args: ['-e', "require('node:fs').writeFileSync('marker.txt', 'in project')"],
      cwd,
      wait_ms: 10000,
      idempotency_key: randomUUID(),
    });
  const result = await run(extra);
  assert.equal(result.status, 'succeeded', JSON.stringify(result.result));
  assert.equal(await fs.readFile(path.join(extra, 'marker.txt'), 'utf8'), 'in project');
  const link = path.join(extra, 'link');
  await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(run(link), { code: 'PATH_UNSUPPORTED' });
  await assert.rejects(fs.stat(path.join(outside, 'marker.txt')), { code: 'ENOENT' });
});

test('jailed grants inherit registered extra roots while blocking outside paths, sensitive files, symlinks and host writable paths', async (t) => {
  const { call, rpc, host, directory, extra, second, outside, file } = await setup(t, 'full_access');
  const hostWritable = path.join(directory, 'host-writable');
  await fs.mkdir(hostWritable);
  host.config.sandbox_writable_paths = [hostWritable];

  const git = (...args: string[]) =>
    promisify(execFile)('git', ['-C', extra, ...args], { windowsHide: true });
  await git('init', '-q');
  await git('add', 'same.txt');
  await git(
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=project',
    'commit',
    '-qm',
    'base',
  );
  await fs.writeFile(file, 'marker modified in jailed extra\n');

  const nestedDir = path.join(extra, 'nested');
  await fs.mkdir(nestedDir);
  await fs.writeFile(path.join(extra, 'AGENTS.md'), 'extra jailed rules');
  const extraPdf = path.join(extra, 'spec.pdf');
  const outsidePdf = path.join(outside, 'outside.pdf');
  await fs.writeFile(extraPdf, testPdf('Jailed extra PDF marker'));
  await fs.writeFile(outsidePdf, testPdf('Outside PDF marker'));
  const extraPng = path.join(extra, 'diagram.png');
  const outsidePng = path.join(outside, 'outside.png');
  await fs.writeFile(extraPng, testPng());
  await fs.writeFile(outsidePng, testPng());
  const extraEnv = path.join(extra, '.env');
  await fs.writeFile(extraEnv, 'SECRET=1\n');
  const escapeLink = path.join(extra, 'escape-outside');
  await fs.symlink(outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
  const rootLink = path.join(extra, 'link-primary');
  await fs.symlink(host.files.root, rootLink, process.platform === 'win32' ? 'junction' : 'dir');

  const artifactBytes = Buffer.from('jailed-extra-artifact-payload', 'utf8');
  const artifact = await rpc('artifacts.import_file', {
    name: 'payload.bin',
    mime_type: 'application/octet-stream',
    data_base64: artifactBytes.toString('base64'),
  });
  host.config.grants[0].artifact_ids = [artifact.id];
  host.config.grants[0].workspace_jailed = true;

  const cmd = (cwd: string) => ({
    executable: process.execPath,
    args: ['-e', 'console.log(process.cwd())'],
    cwd,
    wait_ms: 10000,
    idempotency_key: randomUUID(),
  });

  // 1. Allow group: registered extra_roots are visible and usable across all tools with execution_scope='project'.
  const info = await call('workspace_info');
  assert.equal(info.execution_scope, 'project');
  assert.deepEqual(info.extra_roots, [
    { path: extra, missing: false },
    { path: second, missing: false },
  ]);

  assert.equal(
    (await call('files_read', { paths: ['same.txt'] })).files[0].content,
    'marker project',
  );
  const readExtra = (await call('files_read', { paths: [file] })).files[0];
  assert.equal(readExtra.external, false);
  assert.match(readExtra.content, /marker modified in jailed extra/);

  const listing = await call('files_list', { path: extra });
  assert.equal(listing.external, false);
  assert.ok(listing.entries.some((entry: any) => entry.path === file));

  const search = await call('files_search', { path: extra, query: 'marker' });
  assert.equal(search.external, false);
  assert.ok(search.matches.some((entry: any) => entry.path === file));

  const stat = (await call('files_stat', { paths: [file] })).entries[0];
  assert.equal(stat.external, false);
  assert.equal(stat.hash, readExtra.hash);

  const rules = await call('rules_read', { path: file });
  assert.equal(rules.root, extra);
  assert.equal(rules.external, false);
  assert.deepEqual(
    rules.rules.map((entry: any) => entry.content),
    ['extra jailed rules'],
  );

  const doc = await call('documents_read', { path: extraPdf, pages: '1' });
  assert.equal(doc.root, extra);
  assert.equal(doc.external, false);
  assert.match(doc.content, /Jailed extra PDF marker/);

  const img = (await call('images_read', { paths: [extraPng] })).frames[0];
  assert.equal(img.source_path, extraPng);
  assert.equal(img.external, false);

  const status = await call('git_status', { path: extra });
  assert.equal(status.root, extra);
  assert.equal(status.external, false);
  assert.match(status.text, /same\.txt/);

  const diff = await call('git_diff', { path: file, staged: false });
  assert.equal(diff.root, extra);
  assert.equal(diff.external, false);
  assert.match(diff.text, /marker modified in jailed extra/);

  const createdPath = path.join(extra, 'jailed-new.txt');
  const preview = await call('changes_preview', { files: [change(createdPath)] });
  assert.equal(preview.files[0].external, false);
  assert.equal(preview.files[0].root, extra);

  const created = await call('changes_apply', apply(createdPath));
  assert.equal(created.status, 'succeeded');
  assert.equal(created.result.files[0].external, false);
  assert.equal(await fs.readFile(createdPath, 'utf8'), 'updated');

  const undone = await call('changes_restore', restore(created.id));
  assert.equal(undone.status, 'succeeded');
  await assert.rejects(fs.stat(createdPath), { code: 'ENOENT' });

  const savedExtra = path.join(extra, 'saved', 'payload.bin');
  const savedArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: savedExtra,
    idempotency_key: randomUUID(),
  });
  assert.equal(savedArtifact.status, 'succeeded', JSON.stringify(savedArtifact.result));
  assert.equal(savedArtifact.result.path, savedExtra);
  assert.equal(savedArtifact.result.root, extra);
  assert.equal(savedArtifact.result.external, false);
  assert.deepEqual(await fs.readFile(savedExtra), artifactBytes);

  const duplicateArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: savedExtra,
    overwrite: false,
    idempotency_key: randomUUID(),
  });
  assert.equal(duplicateArtifact.result.error.code, 'VERSION_CONFLICT');

  const rootDirArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: extra,
    idempotency_key: randomUUID(),
  });
  assert.equal(rootDirArtifact.result.error.code, 'SCOPE_DENIED');

  const inExtra = await call('commands_exec', cmd(extra));
  assert.equal(inExtra.status, 'succeeded', JSON.stringify(inExtra.result));
  assert.equal(
    normalizePath((await call('commands_output', { operation_id: inExtra.id })).stdout.trim()),
    normalizePath(extra),
  );
  assert.equal(inExtra.result.sandbox_mode, 'workspace_sandbox');
  const writableRoots = (inExtra.result.sandbox_writable_roots as string[]).map(normalizePath);
  assert.ok(writableRoots.includes(normalizePath(extra)));
  assert.ok(writableRoots.includes(normalizePath(second)));
  assert.ok(!writableRoots.includes(normalizePath(hostWritable)));

  const inNested = await call('commands_exec', cmd(nestedDir));
  assert.equal(inNested.status, 'succeeded', JSON.stringify(inNested.result));
  assert.equal(
    normalizePath((await call('commands_output', { operation_id: inNested.id })).stdout.trim()),
    normalizePath(nestedDir),
  );

  // 2. Deny group: outside paths, host-level sandbox_writable_paths, sensitive files and symlink escapes stay blocked.
  const outsideFile = path.join(outside, 'same.txt');
  for (const [tool, args] of [
    ['files_list', { path: outside }],
    ['files_search', { path: outside, query: 'marker' }],
    ['files_read', { paths: [outsideFile] }],
    ['rules_read', { path: outsideFile }],
    ['documents_read', { path: outsidePdf }],
    ['images_read', { paths: [outsidePng] }],
    ['git_status', { path: outside }],
    ['git_diff', { path: outsideFile }],
    ['changes_preview', { files: [change(path.join(outside, 'denied.txt'))] }],
    ['commands_exec', cmd(outside)],
    ['commands_exec', cmd(hostWritable)],
  ] as const)
    await assert.rejects(call(tool, args), { code: 'SCOPE_DENIED' });

  assert.equal(
    (await call('files_stat', { paths: [outsideFile] })).entries[0].error.code,
    'SCOPE_DENIED',
  );
  assert.equal(
    (await call('changes_apply', apply(path.join(outside, 'denied.txt')))).result.error.code,
    'SCOPE_DENIED',
  );
  await assert.rejects(fs.stat(path.join(outside, 'denied.txt')), { code: 'ENOENT' });

  const deniedArtifactPath = path.join(outside, 'blocked.bin');
  const deniedArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: deniedArtifactPath,
    idempotency_key: randomUUID(),
  });
  assert.equal(deniedArtifact.status, 'failed');
  assert.equal(deniedArtifact.result.error.code, 'SCOPE_DENIED');
  await assert.rejects(fs.stat(deniedArtifactPath), { code: 'ENOENT' });

  // Sensitive paths inside extra root stay blocked for jailed grants too.
  for (const [tool, args] of [
    ['files_read', { paths: [extraEnv] }],
    ['changes_preview', { files: [change(extraEnv)] }],
    ['files_read', { paths: [path.join(extra, '.git', 'config')] }],
    ['git_diff', { path: path.join(extra, '.git', 'config') }],
  ] as const)
    await assert.rejects(call(tool, args), { code: 'SCOPE_DENIED' });
  const envArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: extraEnv,
    overwrite: true,
    idempotency_key: randomUUID(),
  });
  assert.equal(envArtifact.status, 'failed');
  assert.equal(envArtifact.result.error.code, 'SCOPE_DENIED');

  // Symlink escapes inside extra root stay blocked for file reads and command cwd.
  await assert.rejects(call('files_read', { paths: [path.join(escapeLink, 'same.txt')] }), {
    code: 'PATH_UNSUPPORTED',
  });
  await assert.rejects(call('commands_exec', cmd(escapeLink)), { code: 'PATH_UNSUPPORTED' });
  await assert.rejects(call('commands_exec', cmd(rootLink)), { code: 'PATH_UNSUPPORTED' });

  // 3. Detaching an extra root immediately revokes jailed access and cross-root restore.
  const keepForDetach = await call('changes_apply', apply(path.join(extra, 'before-detach.txt')));
  assert.equal(keepForDetach.status, 'succeeded');
  host.config.workspace.extra_roots = [second];
  assert.deepEqual((await call('workspace_info')).extra_roots, [{ path: second, missing: false }]);
  for (const [tool, args] of [
    ['files_list', { path: extra }],
    ['files_read', { paths: [file] }],
    ['commands_exec', cmd(extra)],
    ['changes_restore', restore(keepForDetach.id)],
  ] as const)
    await assert.rejects(call(tool, args), { code: 'SCOPE_DENIED' });
  assert.equal(
    (await call('changes_apply', apply(path.join(extra, 'after-detach.txt')))).result.error.code,
    'SCOPE_DENIED',
  );
  const detachedArtifact = await call('artifacts_save', {
    artifact_id: artifact.id,
    path: path.join(extra, 'after-detach.bin'),
    idempotency_key: randomUUID(),
  });
  assert.equal(detachedArtifact.status, 'failed');
  assert.equal(detachedArtifact.result.error.code, 'SCOPE_DENIED');
  assert.equal((await call('files_list', { path: second })).external, false);
});

test('read-only jailed grants can read registered extra roots while blocking writes, commands and outside paths', async (t) => {
  const { call, rpc, host, extra, second, outside, file } = await setup(t, 'read_only');
  const artifact = await rpc('artifacts.import_file', {
    name: 'readonly.bin',
    mime_type: 'application/octet-stream',
    data_base64: Buffer.from('readonly-payload').toString('base64'),
  });
  host.config.grants[0].artifact_ids = [artifact.id];
  host.config.grants[0].workspace_jailed = true;

  const info = await call('workspace_info');
  assert.equal(info.execution_scope, 'project');
  assert.deepEqual(info.extra_roots, [
    { path: extra, missing: false },
    { path: second, missing: false },
  ]);

  assert.equal((await call('files_read', { paths: [file] })).files[0].external, false);
  assert.equal((await call('files_list', { path: extra })).external, false);
  assert.equal((await call('files_search', { path: extra, query: 'marker' })).external, false);
  assert.equal((await call('files_stat', { paths: [file] })).entries[0].external, false);
  assert.equal(
    (await call('changes_preview', { files: [change(path.join(extra, 'preview.txt'))] })).files[0]
      .external,
    false,
  );

  await assert.rejects(call('changes_apply', apply(path.join(extra, 'denied.txt'))), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(
    call('artifacts_save', {
      artifact_id: artifact.id,
      path: path.join(extra, 'denied.bin'),
      idempotency_key: randomUUID(),
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    call('commands_exec', {
      executable: process.execPath,
      args: ['-v'],
      cwd: extra,
      wait_ms: 10000,
      idempotency_key: randomUUID(),
    }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(call('files_read', { paths: [path.join(outside, 'same.txt')] }), {
    code: 'SCOPE_DENIED',
  });
  await assert.rejects(call('files_list', { path: outside }), { code: 'SCOPE_DENIED' });
});

test('missing, linked, replaced and detached roots never silently fall back to external access', async (t) => {
  const { call, host, extra, second, outside, file } = await setup(t, 'full_access');
  const created = await call('changes_apply', apply(path.join(extra, 'new.txt')));
  const moved = extra + '-moved';
  await fs.rename(extra, moved);
  assert.deepEqual((await call('workspace_info')).extra_roots, [
    { path: extra, missing: true },
    { path: second, missing: false },
  ]);
  for (const [tool, args] of [
    ['files_list', { path: extra }],
    ['files_read', { paths: [file] }],
    ['rules_read', { path: file }],
    ['git_status', { path: extra }],
    ['changes_restore', restore(created.id)],
    ['changes_preview', { files: [change(file)] }],
  ] as const)
    await assert.rejects(call(tool, args), { code: 'NOT_FOUND' });
  assert.equal((await call('files_stat', { paths: [file] })).entries[0].error.code, 'NOT_FOUND');
  assert.equal((await call('changes_apply', apply(file))).result.error.code, 'NOT_FOUND');
  await assert.rejects(fs.stat(extra), { code: 'ENOENT' });
  await fs.symlink(outside, extra, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(call('files_read', { paths: [file] }), { code: 'PATH_UNSUPPORTED' });
  await fs.unlink(extra);
  await fs.mkdir(extra);
  await fs.writeFile(path.join(extra, 'new.txt'), 'updated');
  await assert.rejects(call('changes_restore', restore(created.id)), { code: 'CHECKOUT_MOVED' });
  host.config.workspace.extra_roots = [second];
  await assert.rejects(call('changes_restore', restore(created.id)), { code: 'SCOPE_DENIED' });
  assert.equal(await fs.readFile(path.join(extra, 'new.txt'), 'utf8'), 'updated');
  assert.equal((await call('files_list', { path: second })).external, false);
});

test('git_status and git_diff route to the selected root and stay inside it', async (t) => {
  const { call, extra, file, outside } = await setup(t, 'read_only');
  const git = (...args: string[]) =>
    promisify(execFile)('git', ['-C', extra, ...args], { windowsHide: true });
  await git('init', '-q');
  await git('add', 'same.txt');
  await git(
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=project',
    'commit',
    '-qm',
    'base',
  );
  await fs.writeFile(file, 'modified in additional repo\n');
  const status = await call('git_status', { path: extra });
  assert.equal(status.root, extra);
  assert.match(status.text, /same\.txt/);
  for (const path of [extra, file]) {
    const diff = await call('git_diff', { path, staged: false });
    assert.equal(diff.root, extra);
    assert.match(diff.text, /modified in additional repo/);
  }
  await assert.rejects(call('git_status', { path: outside }), { code: 'SCOPE_DENIED' });
  await assert.rejects(call('git_diff', { path: path.join(extra, '.git', 'config') }), {
    code: 'SCOPE_DENIED',
  });
});

test('management file APIs require an exact registered selector and return relative paths with their root', async (t) => {
  const { rpc, root, extra, file, outside } = await setup(t);
  const preview = await rpc('files.preview', { root: extra, path: 'same.txt' });
  assert.equal(preview.root, extra);
  assert.equal(preview.path, 'same.txt');
  assert.equal((await rpc('files.list')).root, root);
  assert.equal((await rpc('files.list', { root: extra })).root, extra);
  const located = await rpc('files.locate', { root: extra, name: 'same.txt' });
  assert.equal(located.root, extra);
  assert.deepEqual(located.matches, ['same.txt']);
  const batch = await rpc('files.locate_batch', { root: extra, names: ['same.txt'] });
  assert.equal(batch.root, extra);
  assert.deepEqual(batch.items[0].matches, ['same.txt']);
  const write = {
    path: 'same.txt',
    content: 'saved',
    expected_sha256: hash(await fs.readFile(file)),
    idempotency_key: randomUUID(),
  };
  const saved = await rpc('files.write', { root: extra, ...write });
  assert.equal(saved.path, 'same.txt');
  assert.equal(saved.root, extra);
  assert.equal(await fs.readFile(file, 'utf8'), 'saved');
  assert.equal(await fs.readFile(path.join(root, 'same.txt'), 'utf8'), 'marker project');
  for (const [method, args] of [
    ['files.preview', { path: 'same.txt' }],
    ['files.write', write],
    ['files.list', {}],
    ['files.locate', { name: 'same.txt' }],
    ['files.locate_batch', { names: ['same.txt'] }],
    ['files.open_external', { path: 'same.txt', action: 'default' }],
  ] as const) {
    for (const invalid of [outside, extra + path.sep, root])
      await assert.rejects(rpc(method, { root: invalid, ...args }), { code: 'SCOPE_DENIED' });
  }
  await assert.rejects(
    rpc('files.preview', { root: extra, path: path.join(outside, 'same.txt') }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    rpc('files.open_external', { root: extra, path: '../same.txt', action: 'default' }),
    { code: 'SCOPE_DENIED' },
  );
  await fs.rename(extra, extra + '-missing');
  await assert.rejects(rpc('files.list', { root: extra }), { code: 'NOT_FOUND' });
});
