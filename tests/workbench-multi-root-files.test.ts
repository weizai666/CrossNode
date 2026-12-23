import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalFileRefKey,
  fileRefKey,
  joinRootDisplayPath,
  matchFilePathToProjectRoot,
  normalizeFileRefForRoots,
  resolveFrom,
  type ProjectRootDescriptor,
} from '../packages/workbench/src/lib-file-refs.ts';
import {
  FileLocateCache,
  type FileLocateScope,
} from '../packages/workbench/src/lib-file-locate-cache.ts';
import { groupChangeFilesByRoot } from '../packages/workbench/src/lib-changes-card.ts';

test('matchFilePathToProjectRoot resolves Windows/POSIX/UNC paths with strict directory boundaries', () => {
  const roots: ProjectRootDescriptor[] = [
    { path: 'H:\\Ledger', primary: true },
    { path: 'H:/minimind', primary: false },
    { path: '/srv/workspace/app', primary: true },
    { path: '/srv/workspace/extra', primary: false },
  ];

  // Primary Windows root (case-insensitive, mixed slashes) -> omits `root`.
  const primaryHit = matchFilePathToProjectRoot('h:/ledger/src/App.tsx', roots);
  assert.ok(primaryHit);
  assert.equal(primaryHit.root, undefined);
  assert.equal(primaryHit.relativePath, 'src/App.tsx');

  // Additional Windows root -> preserves exact registered root string and original relative casing.
  const extraHit = matchFilePathToProjectRoot('H:\\MiniMind\\Trainer\\Loop.py', roots);
  assert.ok(extraHit);
  assert.equal(extraHit.root, 'H:/minimind');
  assert.equal(extraHit.relativePath, 'Trainer/Loop.py');

  // Prefix sibling directory MUST NOT match (boundary check).
  assert.equal(matchFilePathToProjectRoot('H:\\Ledger2\\src\\index.ts', roots), null);
  assert.equal(matchFilePathToProjectRoot('H:/minimind-v2/train.py', roots), null);

  // Path traversal escaping the root MUST NOT match.
  assert.equal(matchFilePathToProjectRoot('H:/minimind/../secret.txt', roots), null);
  assert.equal(matchFilePathToProjectRoot('H:/minimind/a/../../secret.txt', roots), null);

  // Internal '..' staying inside the root resolves cleanly.
  const normalizedInside = matchFilePathToProjectRoot('H:/minimind/a/../src/model.py', roots);
  assert.ok(normalizedInside);
  assert.equal(normalizedInside.root, 'H:/minimind');
  assert.equal(normalizedInside.relativePath, 'src/model.py');

  // POSIX paths stay case-sensitive.
  const posixExtra = matchFilePathToProjectRoot('/srv/workspace/extra/lib/util.ts', roots);
  assert.ok(posixExtra);
  assert.equal(posixExtra.root, '/srv/workspace/extra');
  assert.equal(posixExtra.relativePath, 'lib/util.ts');
  assert.equal(matchFilePathToProjectRoot('/srv/workspace/Extra/lib/util.ts', roots), null);

  // Relative paths return null.
  assert.equal(matchFilePathToProjectRoot('src/App.tsx', roots), null);
});

test('normalizeFileRefForRoots canonicalizes extra roots, strips primary root, and preserves external paths', () => {
  const roots: ProjectRootDescriptor[] = [
    { path: 'H:/Ledger', primary: true },
    { path: 'H:/minimind', primary: false },
  ];

  // Absolute path inside additional root keeps line/endLine and gets exact registered root.
  const fromExtraAbs = normalizeFileRefForRoots(
    { path: 'h:\\minimind\\docs\\guide.md', line: 12, endLine: 20 },
    roots,
  );
  assert.deepEqual(fromExtraAbs, {
    path: 'docs/guide.md',
    root: 'H:/minimind',
    line: 12,
    endLine: 20,
  });

  // Absolute path inside primary root (without explicit `root`) preserves original path and omits `root`
  // so FileChip tooltips and files.preview requests stay unchanged for primary absolute deliverables.
  const primaryDeliverable = 'H:\\Ledger\\demo\\测试 报告_1.pptx';
  const fromPrimaryAbs = normalizeFileRefForRoots({ path: primaryDeliverable, line: 3 }, roots);
  assert.deepEqual(fromPrimaryAbs, { path: primaryDeliverable, line: 3 });
  assert.equal('root' in fromPrimaryAbs, false);

  // Explicit root matching primary is stripped; explicit extra root with variant slashes is canonicalized.
  const strippedPrimary = normalizeFileRefForRoots(
    { path: 'src/main.ts', root: 'h:\\ledger\\' },
    roots,
  );
  assert.deepEqual(strippedPrimary, { path: 'src/main.ts' });
  assert.equal('root' in strippedPrimary, false);

  const canonicalExtra = normalizeFileRefForRoots(
    { path: 'src/train.py', root: 'h:\\minimind\\' },
    roots,
  );
  assert.deepEqual(canonicalExtra, { path: 'src/train.py', root: 'H:/minimind' });

  // Truly external path stays untouched.
  const external = normalizeFileRefForRoots({ path: 'C:/Windows/System32/drivers/etc/hosts' }, roots);
  assert.deepEqual(external, { path: 'C:/Windows/System32/drivers/etc/hosts' });

  // fileRefKey / canonicalFileRefKey separate identical relative paths across different roots
  // while deduplicating absolute vs relative primary paths internally without mutating ref.path.
  assert.notEqual(
    fileRefKey({ path: 'src/index.ts' }),
    fileRefKey({ path: 'src/index.ts', root: 'H:/minimind' }),
  );
  assert.equal(
    canonicalFileRefKey({ path: 'H:\\Ledger\\src\\index.ts' }, roots),
    canonicalFileRefKey({ path: 'src/index.ts' }, roots),
  );
  assert.notEqual(
    canonicalFileRefKey({ path: 'H:\\Ledger\\src\\index.ts' }, roots),
    canonicalFileRefKey({ path: 'src/index.ts', root: 'H:/minimind' }, roots),
  );

  // resolveFrom preserves root on relative links.
  assert.deepEqual(
    resolveFrom('docs/guides', { path: '../README.md', root: 'H:/minimind' }),
    { path: 'docs/README.md', root: 'H:/minimind' },
  );

  // joinRootDisplayPath respects root separator style.
  assert.equal(joinRootDisplayPath('H:\\minimind', 'src/train.py'), 'H:\\minimind\\src\\train.py');
  assert.equal(joinRootDisplayPath('H:/minimind', 'src/train.py'), 'H:/minimind/src/train.py');
});

test('FileLocateCache isolates roots, resolves across primary + extra roots, and tolerates failing extra roots', async () => {
  const calls: Array<{ scope: FileLocateScope; names: string[] }> = [];
  const cache = new FileLocateCache({
    locateBatch: async (scope, names) => {
      calls.push({ scope, names: [...names] });
      if (scope.root === 'H:/broken') {
        throw Object.assign(new Error('Root missing'), { code: 'NOT_FOUND' });
      }
      if (scope.root === 'H:/minimind') {
        return {
          items: names.map((name) => ({
            name,
            matches:
              name === 'train.py'
                ? ['scripts/train.py']
                : name === 'shared.ts'
                  ? ['extra/shared.ts']
                  : [],
          })),
        };
      }
      return {
        items: names.map((name) => ({
          name,
          matches: name === 'shared.ts' ? ['src/shared.ts'] : [],
        })),
      };
    },
  });

  const base = { projectId: 'proj-1', workspaceId: null };
  const extras = ['H:/broken', 'H:/minimind'];

  // Cold peek is undefined.
  assert.equal(cache.peekAcrossRoots(base, extras, 'train.py'), undefined);

  // Primary wins when file exists in both primary and extra root (does not even query extras).
  const shared = await cache.locateAcrossRoots(base, extras, 'shared.ts');
  assert.deepEqual(shared, { path: 'src/shared.ts' });
  assert.equal('root' in shared!, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.scope.root, undefined);

  // Miss in primary falls through to extra roots, tolerating H:/broken failure and hitting H:/minimind.
  const extraOnly = await cache.locateAcrossRoots(base, extras, 'train.py');
  assert.deepEqual(extraOnly, { path: 'scripts/train.py', root: 'H:/minimind' });

  // Invalidate single file in extra root does not evict primary cache.
  cache.invalidateFile({ ...base, root: 'H:/minimind' }, 'scripts/train.py');
  assert.deepEqual(cache.peek(base, 'shared.ts'), ['src/shared.ts']);
  assert.equal(cache.peek({ ...base, root: 'H:/minimind' }, 'train.py'), undefined);

  // Negative miss cached across healthy roots, then cleared across all roots by invalidateMisses(projectId, workspaceId).
  const healthyExtras = ['H:/minimind'];
  assert.equal(await cache.locateAcrossRoots(base, healthyExtras, 'nope.ts'), null);
  assert.equal(cache.peekAcrossRoots(base, healthyExtras, 'nope.ts'), null);
  cache.invalidateMisses('proj-1', null);
  assert.equal(cache.peek(base, 'nope.ts'), undefined);
  assert.equal(cache.peek({ ...base, root: 'H:/minimind' }, 'nope.ts'), undefined);
  assert.deepEqual(cache.peek(base, 'shared.ts'), ['src/shared.ts']);
});

test('groupChangeFilesByRoot stays flat for single-root changes and groups primary-first for multi-root changes', () => {
  const single = groupChangeFilesByRoot(
    [
      { id: '1', path: 'src/a.ts' },
      { id: '2', path: 'README.md', root: null },
    ],
    'H:/Ledger',
  );
  assert.equal(single.grouped, false);
  assert.equal(single.groups.length, 1);
  assert.equal(single.groups[0]!.files.length, 2);

  const multi = groupChangeFilesByRoot(
    [
      { id: '1', path: 'scripts/train.py', root: 'H:/minimind' },
      { id: '2', path: 'src/app.ts' },
      { id: '3', path: 'src/other.ts', root: 'h:\\ledger\\' },
      { id: '4', path: 'docs/readme.md', root: 'H:/shared-docs' },
      { id: '5', path: 'scripts/eval.py', root: 'H:/minimind' },
    ],
    'H:/Ledger',
  );
  assert.equal(multi.grouped, true);
  assert.equal(multi.groups.length, 3);
  assert.deepEqual(
    multi.groups.map((g) => ({
      primary: g.primary,
      root: g.root,
      label: g.label,
      ids: g.files.map((f) => f.id),
    })),
    [
      { primary: true, root: null, label: 'Ledger', ids: ['2', '3'] },
      { primary: false, root: 'H:/minimind', label: 'minimind', ids: ['1', '5'] },
      { primary: false, root: 'H:/shared-docs', label: 'shared-docs', ids: ['4'] },
    ],
  );

  // Only extra-root changes omit empty primary group.
  const extraOnly = groupChangeFilesByRoot(
    [{ id: '1', path: 'train.py', root: 'H:/minimind' }],
    'H:/Ledger',
  );
  assert.equal(extraOnly.grouped, true);
  assert.equal(extraOnly.groups.length, 1);
  assert.equal(extraOnly.groups[0]!.primary, false);
  assert.equal(extraOnly.groups[0]!.root, 'H:/minimind');
});
