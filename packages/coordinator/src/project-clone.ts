import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { terminateOwned } from '../../agent-host/src/owned-process.ts';
import { CrossnodeError, fail, MAX_EXTRA_ROOTS, publicError } from '../../contracts/src/index.ts';
import {
  markRequestRejected,
  recordRequestOutcome,
  requestErrorOutcome,
} from '../../contracts/src/request-outcome.ts';
import { Files } from '../../p0-host/src/files.ts';
import { overlaps } from '../../p0-host/src/workspace-roots.ts';
import type { Backend } from './backend.ts';
import type { procedures } from './contracts.ts';
import {
  CloneJob,
  GitProgressParser,
  inactiveClone,
  type GitProgress,
  type CloneStatusResult,
} from './project-clone-progress.ts';
import { checkProjectStorage, workspacePaths } from './project-roots.ts';

type CloneInput = ReturnType<(typeof procedures)['projects.clone']['parse']>;
type Publish = (
  method: 'projects.register' | 'projects.add_root',
  params: object,
) => Promise<unknown>;

export function cloneDirectory(url: string, name?: string) {
  const invalid = () =>
    fail('INVALID_ARGUMENT', 'Use an HTTP, HTTPS, SSH or git@host:path repository URL.');
  if (/[\x00-\x20\\\x7f]/.test(url)) return invalid();
  const scp = /^git@([\w.-]+|\[[\da-fA-F:]+\]):(.+)$/.exec(url);
  let repository;
  if (scp && !scp[1]!.startsWith('-')) repository = scp[2]!;
  else {
    if (!/^(?:https?|ssh):\/\/[^/]/i.test(url)) return invalid();
    try {
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.hostname.startsWith('-')) return invalid();
      repository = decodeURIComponent(parsed.pathname);
    } catch {
      return invalid();
    }
  }
  const leaf = name ?? path.posix.basename(repository).replace(/\.git$/i, '');
  if (
    !leaf ||
    leaf === '.' ||
    leaf === '..' ||
    /[\\/\x00-\x1f:]/.test(leaf) ||
    (process.platform === 'win32' && /[. ]$/.test(leaf))
  )
    fail('INVALID_ARGUMENT', 'Choose one folder name inside the selected parent directory.');
  return leaf;
}

function checkCancelled(signal: AbortSignal) {
  if (!signal.aborted) return;
  if (signal.reason?.name === 'TimeoutError')
    fail(
      'CLONE_TIMEOUT',
      'Git clone exceeded 30 minutes. Check the destination and connection before retrying.',
    );
  fail('CANCELLED', 'Git clone was cancelled.');
}

export function cloneEnvironment(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const ssh = url.startsWith('git@') || /^ssh:\/\//i.test(url);
  return {
    ...env,
    LANG: 'C',
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
    GIT_ALLOW_PROTOCOL: 'http:https:ssh',
    ...(ssh && env.GIT_SSH_COMMAND === undefined
      ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }
      : {}),
  };
}

function gitStartError(error: NodeJS.ErrnoException) {
  return error.code === 'ENOENT'
    ? new CrossnodeError(
        'GIT_NOT_FOUND',
        'Install Git on this machine and make git available on PATH.',
      )
    : new CrossnodeError('CLONE_FAILED', 'Unable to start Git. Check the local Git installation.');
}

function startGit(url: string, directory: string) {
  try {
    return spawn(
      'git',
      ['-c', 'protocol.ext.allow=never', 'clone', '--progress', '--', url, directory],
      {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
        detached: process.platform !== 'win32',
        env: cloneEnvironment(url),
      },
    );
  } catch (error) {
    throw gitStartError(error as NodeJS.ErrnoException);
  }
}

export async function cloneGit(
  url: string,
  directory: string,
  signal: AbortSignal,
  callbacks?: { started: () => void; progress: (update: GitProgress) => void },
) {
  checkCancelled(signal);
  const child = startGit(url, directory);
  const parser = new GitProgressParser((update) => callbacks?.progress(update));
  child.stderr.on('data', (chunk: Buffer) => parser.write(chunk));
  child.stderr.on('error', () => {
    // Progress is optional. The child status still determines the result.
  });
  const abort = () => {
    void terminateOwned(child).catch(() => {
      child.kill('SIGKILL');
    });
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('spawn', () => callbacks?.started());
      child.once('error', (error) => reject(gitStartError(error)));
      // Exit can precede the final stderr chunk. Drain it before publication.
      child.once('close', resolve);
    });
    parser.end();
    checkCancelled(signal);
    if (code !== 0)
      fail(
        'CLONE_FAILED',
        'Git clone exited with ' + code + '. Check the URL, network and local Git credentials.',
      );
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

type Stage = 'parent' | 'storage' | 'destination' | 'staging' | 'git' | 'rename' | 'registration';

const renameLocks = process.platform === 'win32' ? ['EPERM', 'EBUSY', 'EACCES'] : [];

function parentNotDirectory() {
  return new CrossnodeError(
    'CLONE_PARENT_NOT_DIRECTORY',
    '[parent] The parent path contains a file. Choose a folder instead.',
  );
}

function cloneError(error: unknown, stage: Stage) {
  if (error instanceof CrossnodeError) return error;
  const io = error as NodeJS.ErrnoException | null;
  const code = io?.code ?? '';
  if (!io?.syscall && typeof io?.errno !== 'number' && !/^E[A-Z0-9]+$|^ERR_FS_/.test(code))
    return error;
  const failure = (name: string, message: string) =>
    new CrossnodeError(name, '[' + stage + '] ' + message);
  if (stage === 'parent') {
    if (code === 'ENOENT')
      return failure(
        'CLONE_PARENT_NOT_FOUND',
        'Check that the drive is available and choose an existing parent folder.',
      );
    if (code === 'ENOTDIR') return parentNotDirectory();
  }
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return failure('CLONE_NO_SPACE', 'Free up disk space or check the storage quota.');
  const renameBlocked =
    stage === 'rename' && (code === 'ENOTEMPTY' || code === 'EEXIST' || renameLocks.includes(code));
  if (code === 'EBUSY' || renameBlocked)
    return failure(
      'CLONE_DESTINATION_BUSY',
      'Check the destination folder and close programs using it.',
    );
  if (code === 'EACCES' || code === 'EPERM')
    return failure('CLONE_ACCESS_DENIED', 'Check folder access and write permissions.');
  return failure('CLONE_IO_FAILED', 'Check the local drive and folder availability.');
}

async function openParent(directory: string) {
  try {
    return await Files.open(directory);
  } catch (error) {
    // Windows may report ENOENT even when an ancestor is a regular file.
    // Diagnose only local paths and never accept a link rejected by Files.open.
    const code = (error as NodeJS.ErrnoException).code;
    if (
      (code === 'ENOENT' || code === 'PATH_UNSUPPORTED') &&
      (process.platform !== 'win32' || /^[a-zA-Z]:[\\/]/.test(directory))
    ) {
      let current = path.resolve(directory);
      for (;;) {
        const stat = await fs.lstat(current).catch(() => undefined);
        if (stat?.isFile()) throw parentNotDirectory();
        const parent = path.dirname(current);
        if (stat || parent === current || code !== 'ENOENT') break;
        current = parent;
      }
    }
    throw error;
  }
}

// Windows indexers and scanners can hold a just-closed checkout briefly.
// Retry only a failed local operation, never the clone or the registration.
const backoff = [100, 200, 300, 500, 700];

async function retryBusy(action: () => Promise<void>, retryable: string[], signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    if (signal) checkCancelled(signal);
    try {
      return await action();
    } catch (error) {
      if (
        attempt >= backoff.length ||
        !retryable.includes((error as NodeJS.ErrnoException).code ?? '')
      )
        throw error;
      await delay(backoff[attempt], undefined, { signal }).catch((cause) => {
        if (signal) checkCancelled(signal);
        throw cause;
      });
    }
  }
}

async function removeOwned(backend: Backend, directory: string, identity: string) {
  await retryBusy(async () => {
    // Recheck ownership before each removal. A replacement belongs to the user.
    const current = await Files.open(directory).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!current) return;
    if (current.rootIdentity !== identity) fail('CLONE_IO_FAILED', 'The staging folder changed.');
    // Registration may have committed before an error, or another operation
    // may have registered the folder during backoff. A failed probe is unsafe.
    const registered = backend.db
      .prepare('SELECT config_json FROM projects')
      .all()
      .some((row) =>
        workspacePaths(JSON.parse(String(row.config_json)).workspace).some(
          (root) => path.relative(root, directory) === '',
        ),
      );
    if (registered) fail('CLONE_IO_FAILED', 'The destination is already registered.');
    await fs.rm(directory, { recursive: true, force: true });
  }, ['EBUSY', 'EPERM', 'ENOTEMPTY']);
}

export class ProjectClones {
  private active = new Map<string, CloneJob>();
  private targets = new Set<string>();

  status(id: string): CloneStatusResult {
    const job = this.active.get(id);
    return job ? { ...job.snapshot } : inactiveClone(id);
  }

  cancel(id: string) {
    const job = this.active.get(id);
    if (!job || job.snapshot.phase === 'publishing' || job.snapshot.phase === 'cancelling')
      return { cancelled: false };
    job.controller.abort();
    return { cancelled: true };
  }

  async run(backend: Backend, input: CloneInput, publish: Publish) {
    const id = input.clone_id ?? randomUUID();
    if (this.active.has(id)) {
      const error = new CrossnodeError('BUSY', 'This clone is already in progress.');
      markRequestRejected(error);
      throw error;
    }
    const job = new CloneJob(id);
    const signal = AbortSignal.any([
      job.controller.signal,
      backend.shutdownSignal,
      AbortSignal.timeout(30 * 60_000),
    ]);
    this.active.set(id, job);
    const cancelling = () => {
      if (job.snapshot.phase !== 'publishing') job.update('cancelling');
    };
    signal.addEventListener('abort', cancelling, { once: true });
    let stage: Stage = 'parent';
    let locked: string | undefined;
    let temporary: string | undefined;
    let createdIdentity: string | undefined;
    // Changes outside the owned staging folder cannot be undone by removing it.
    let effects = false;
    try {
      checkCancelled(signal);
      const leaf = cloneDirectory(input.url, input.directory_name);
      const parent = await openParent(input.parent_dir);
      const target = path.join(parent.root, leaf);
      const key = process.platform === 'win32' ? target.toLowerCase() : target;
      if (this.targets.has(key)) fail('BUSY', 'Another clone is writing to this folder.');
      this.targets.add(key);
      locked = key;
      stage = 'storage';
      if (input.project_id) {
        if (backend.isProjectRemoved(input.project_id))
          fail('NOT_FOUND', 'Open the removed project before cloning into it.');
        const current = backend.config(input.project_id);
        if ((current.workspace.extra_roots?.length ?? 0) >= MAX_EXTRA_ROOTS)
          fail('INVALID_ARGUMENT', 'Remove an extra folder before cloning another.');
        if (
          workspacePaths(current.workspace).some((root) => overlaps(root, target)) ||
          overlaps(current.state_dir, target)
        )
          fail(
            'INVALID_CONFIG',
            'Choose a destination separate from the project folders and state.',
          );
      } else if (
        backend.db.prepare('SELECT 1 FROM projects WHERE id=?').get(input.id!) &&
        !backend.isProjectRemoved(input.id!)
      ) {
        fail('VERSION_CONFLICT', 'Project ID is already registered.');
      }
      await checkProjectStorage(backend, [target]);
      stage = 'destination';
      const existing = await fs.lstat(target).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (existing) {
        await Files.open(target);
        if ((await fs.readdir(target)).length)
          fail('DIRECTORY_NOT_EMPTY', 'Choose a new or empty destination folder.');
      }
      checkCancelled(signal);
      // Stage new repositories in an owned sibling. An existing empty folder
      // belongs to the user, so never recursively clean it on failure.
      if (!existing) {
        stage = 'staging';
        temporary = await fs.mkdtemp(path.join(parent.root, '.crossnode-clone-'));
        createdIdentity = (await Files.open(temporary)).rootIdentity;
      }
      checkCancelled(signal);
      stage = 'git';
      job.update('connecting');
      await cloneGit(input.url, temporary ?? target, signal, {
        started: () => {
          effects = !!existing;
        },
        progress: (update) => {
          if (!signal.aborted) job.update(update);
        },
      });
      return await backend.publishClone(async () => {
        checkCancelled(signal);
        job.update('publishing');
        if (temporary) {
          stage = 'rename';
          const source = temporary;
          await retryBusy(
            async () => {
              if ((await Files.open(source)).rootIdentity !== createdIdentity)
                fail(
                  'CLONE_IO_FAILED',
                  '[rename] The staging folder changed. Check the destination.',
                );
              checkCancelled(signal);
              await fs.rename(source, target);
            },
            renameLocks,
            signal,
          );
          temporary = target;
        }
        stage = 'registration';
        try {
          const result = input.project_id
            ? await publish('projects.add_root', { project_id: input.project_id, root: target })
            : await publish('projects.register', {
                id: input.id,
                name: input.name ?? leaf.slice(0, 100),
                root: target,
              });
          temporary = undefined;
          return result;
        } catch (error) {
          if (requestErrorOutcome(error) !== 'rejected') effects = true;
          throw error;
        }
      });
    } catch (error) {
      let failure = cloneError(error, stage);
      if (temporary) {
        let cleaned = false;
        if (createdIdentity) {
          try {
            await removeOwned(backend, temporary, createdIdentity);
            cleaned = true;
          } catch {
            // Keep the primary failure, including a cancellation or timeout.
          }
        }
        if (!cleaned) {
          effects = true;
          const safe = publicError(failure);
          failure = new CrossnodeError(
            safe.code,
            safe.message +
              ' [cleanup] Cleanup could not be confirmed. Check the destination before retrying.',
          );
        }
      }
      // An inner preflight rejection cannot undo earlier writes into a
      // user-owned directory, or a staging folder we failed to remove.
      recordRequestOutcome(failure, effects ? 'unknown' : 'rejected');
      throw failure;
    } finally {
      signal.removeEventListener('abort', cancelling);
      this.active.delete(id);
      if (locked) this.targets.delete(locked);
    }
  }
}
