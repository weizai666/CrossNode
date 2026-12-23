import path from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { fail, type HostConfig, type Grant } from '../../contracts/src/index.ts';
import { Files, inside } from './files.ts';

export function overlaps(a: string, b: string) {
  return inside(a, b) || inside(b, a);
}

/** Only genuine absence is recoverable. A dangling link, unreadable path
 * or replacement file must still go through normal directory validation. */
export function missingWorkspaceRoot(root: string) {
  try {
    return lstatSync(root, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

/** Shared by standalone Host configuration and the local project registry. */
export async function validateWorkspaceRoots(
  primary: string,
  state: string,
  additions: string[] = [],
  retained: string[] = [],
) {
  const roots = [primary];
  if (overlaps(primary, state))
    fail('INVALID_CONFIG', 'State and workspace must be separate, non-overlapping directories.');
  for (const [index, directory] of [...retained, ...additions].entries()) {
    let root: string;
    try {
      root = (await Files.open(directory)).root;
    } catch (error) {
      if (index >= retained.length || (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
          !missingWorkspaceRoot(directory)) throw error;
      root = path.resolve(directory);
    }
    if (overlaps(root, state) || roots.some((other) => overlaps(other, root)))
      fail(
        'INVALID_CONFIG',
        'Choose separate project folders outside each other and the state directory.',
      );
    roots.push(root);
  }
  return roots.slice(1);
}

export function isWorkspaceJailed(grant: Grant): boolean {
  return grant.workspace_jailed === true && grant.id !== 'local-owner';
}

/** A folder may have been replaced by a junction since the project was opened.
 * Omit unavailable folders from new launches, keeping them removable in settings. */
export function projectExtraRoots(config: HostConfig, grant: Grant): string[] {
  if (isWorkspaceJailed(grant)) return [];
  return (config.workspace.extra_roots ?? []).filter((root) => {
    try {
      return lstatSync(root).isDirectory() && path.relative(root, realpathSync.native(root)) === '';
    } catch {
      return false;
    }
  });
}
