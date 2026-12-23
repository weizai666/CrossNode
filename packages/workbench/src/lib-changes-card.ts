import { folderName, normalizePathKey } from './lib-project-roots.ts';

export type ChangeDiffLine = {kind: 'file' | 'hunk' | 'add' | 'del' | 'context' | 'meta'; text: string; before: number | null; after: number | null};

/** Only unified hunk headers establish file line numbers. Edit fragments have none. */
export function changeDiffLines(diff: string, fragment = false): ChangeDiffLine[] {
  let before: number | null = null, after: number | null = null, inHunk = false;
  let beforeRemaining = 0, afterRemaining = 0;
  return diff.replace(/\n$/, '').split('\n').map(text => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      before = Number(hunk[1]); after = Number(hunk[3]);
      beforeRemaining = Number(hunk[2] ?? 1); afterRemaining = Number(hunk[4] ?? 1);
      inHunk = beforeRemaining > 0 || afterRemaining > 0;
      if (!inHunk) before = after = null;
      return {kind: 'hunk', text, before: null, after: null};
    }
    if (text.startsWith('diff ') || text.startsWith('Index:') || text.startsWith('===')) {
      before = after = null; inHunk = false;
      return {kind: 'file', text, before: null, after: null};
    }
    if (!inHunk && (text.startsWith('---') || text.startsWith('+++')))
      return {kind: 'file', text, before: null, after: null};
    if (text.startsWith('\\')) return {kind: 'meta', text, before: null, after: null};
    const kind = text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'context';
    const line: ChangeDiffLine = {kind, text, before: fragment || kind === 'add' ? null : before, after: fragment || kind === 'del' ? null : after};
    if (inHunk && kind !== 'add' && before !== null) { before++; beforeRemaining--; }
    if (inHunk && kind !== 'del' && after !== null) { after++; afterRemaining--; }
    if (inHunk && beforeRemaining <= 0 && afterRemaining <= 0) {
      inHunk = false; before = after = null;
    }
    return line;
  });
}

export function changePathParts(path: string) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return {directory: path.slice(0, separator + 1), name: path.slice(separator + 1) || path};
}

export interface ChangeFileRootLike {
  root?: string | null;
}

export interface ChangeFileRootGroup<T extends ChangeFileRootLike> {
  /** '' for the primary folder, or the exact registered additional root path. */
  key: string;
  /** Exact registered additional root path, or null for the primary folder. */
  root: string | null;
  primary: boolean;
  /** Short folder display name; empty when primary root path is unavailable. */
  label: string;
  /** Full directory path for tooltips, or null when unavailable. */
  fullPath: string | null;
  files: T[];
}

export interface GroupedChangeFiles<T extends ChangeFileRootLike> {
  /** True when files span at least one additional folder (or when `forceGrouped` is true). */
  grouped: boolean;
  groups: ChangeFileRootGroup<T>[];
}

function normalizeChangeFileRoot(root: string | null | undefined, primaryKey: string | null): string | null {
  if (typeof root !== 'string') return null;
  const trimmed = root.trim();
  if (!trimmed) return null;
  if (primaryKey && normalizePathKey(trimmed) === primaryKey) return null;
  return trimmed;
}

/**
 * Groups conversation change entries by root folder.
 * Single-root conversations (no entry has an additional `root`) stay flat (`grouped: false`)
 * unless `forceGrouped` is set (for example when rendering a collapsed slice of a multi-root list).
 */
export function groupChangeFilesByRoot<T extends ChangeFileRootLike>(
  files: readonly T[],
  primaryRoot?: string | null,
  forceGrouped = false,
): GroupedChangeFiles<T> {
  const cleanPrimary = primaryRoot?.trim() || null;
  const primaryKey = cleanPrimary ? normalizePathKey(cleanPrimary) : null;
  const primaryLabel = cleanPrimary ? folderName(cleanPrimary) : '';

  const primaryFiles: T[] = [];
  const extraOrder: string[] = [];
  const extraByRoot = new Map<string, T[]>();

  for (const file of files) {
    const extraRoot = normalizeChangeFileRoot(file.root, primaryKey);
    if (!extraRoot) {
      primaryFiles.push(file);
    } else {
      let bucket = extraByRoot.get(extraRoot);
      if (!bucket) {
        bucket = [];
        extraByRoot.set(extraRoot, bucket);
        extraOrder.push(extraRoot);
      }
      bucket.push(file);
    }
  }

  const grouped = forceGrouped || extraOrder.length > 0;
  if (!grouped) {
    return {
      grouped: false,
      groups: files.length > 0
        ? [{ key: '', root: null, primary: true, label: primaryLabel, fullPath: cleanPrimary, files: [...files] }]
        : [],
    };
  }

  const groups: ChangeFileRootGroup<T>[] = [];
  if (primaryFiles.length > 0) {
    groups.push({
      key: '',
      root: null,
      primary: true,
      label: primaryLabel,
      fullPath: cleanPrimary,
      files: primaryFiles,
    });
  }
  for (const extraRoot of extraOrder) {
    groups.push({
      key: extraRoot,
      root: extraRoot,
      primary: false,
      label: folderName(extraRoot) || extraRoot,
      fullPath: extraRoot,
      files: extraByRoot.get(extraRoot)!,
    });
  }
  return { grouped: true, groups };
}

/** Reopening a file drawer must reuse an unconfirmed restore rather than create another write. */
export function pendingRestoreIntent<T extends {method: string; params: unknown}>(intents: readonly T[], projectId: string, operationId: string): T | undefined {
  return intents.find(intent => {
    if (intent.method !== 'tools.invoke') return false;
    const params = intent.params as {project_id?: string; request?: {tool?: string; arguments?: {operation_id?: string; idempotency_key?: string}}} | null;
    return params?.project_id === projectId && params.request?.tool === 'changes_restore' &&
      params.request.arguments?.operation_id === operationId && typeof params.request.arguments.idempotency_key === 'string';
  });
}
