import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { terminateOwned } from '../../agent-host/src/owned-process.ts';
import { CrossnodeError, fail, MAX_EXTRA_ROOTS } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { Files } from '../../p0-host/src/files.ts';
import { overlaps } from '../../p0-host/src/workspace-roots.ts';
import type { Backend } from './backend.ts';
import type { procedures } from './contracts.ts';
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

export function cloneEnvironment(url: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const ssh = url.startsWith('git@') || /^ssh:\/\//i.test(url);
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
    GIT_ALLOW_PROTOCOL: 'http:https:ssh',
    ...(ssh && env.GIT_SSH_COMMAND === undefined ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } : {}),
  };
}

export async function cloneGit(url: string, directory: string, signal: AbortSignal) {
  checkCancelled(signal);
  const child = spawn('git', ['-c', 'protocol.ext.allow=never', 'clone', '--', url, directory], {
    // A remote can echo credentials or arbitrary text. Do not persist raw output.
    shell: false,
    windowsHide: true,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
    env: cloneEnvironment(url),
  });
  const abort = () => {
    void terminateOwned(child).catch(() => {
      child.kill('SIGKILL');
    });
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', (error: NodeJS.ErrnoException) => {
        reject(
          error.code === 'ENOENT'
            ? new CrossnodeError(
                'GIT_NOT_FOUND',
                'Install Git on this machine and make git available on PATH.',
              )
            : new CrossnodeError(
                'CLONE_FAILED',
                'Unable to start Git. Check the local Git installation.',
              ),
        );
      });
      child.once('exit', resolve);
    });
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

export class ProjectClones {
  private active = new Map<string, AbortController>();
  private targets = new Set<string>();

  cancel(id: string) {
    const job = this.active.get(id);
    if (!job || job.signal.aborted) return { cancelled: false };
    job.abort();
    return { cancelled: true };
  }

  async run(backend: Backend, input: CloneInput, publish: Publish) {
    const id = input.clone_id ?? randomUUID();
    if (this.active.has(id)) fail('BUSY', 'This clone is already in progress.');
    const job = new AbortController();
    this.active.set(id, job);
    const signal = AbortSignal.any([
      job.signal,
      backend.shutdownSignal,
      AbortSignal.timeout(30 * 60_000),
    ]);
    let locked: string | undefined;
    let temporary: string | undefined;
    let createdIdentity: string | undefined;
    let effects = false;
    try {
      const leaf = cloneDirectory(input.url, input.directory_name);
      const parent = await Files.open(input.parent_dir);
      const target = path.join(parent.root, leaf);
      const key = process.platform === 'win32' ? target.toLowerCase() : target;
      if (this.targets.has(key)) fail('BUSY', 'Another clone is writing to this folder.');
      this.targets.add(key);
      locked = key;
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
        temporary = await fs.mkdtemp(path.join(parent.root, '.crossnode-clone-'));
        createdIdentity = (await Files.open(temporary)).rootIdentity;
      } else effects = true;
      await cloneGit(input.url, temporary ?? target, signal);
      return await backend.publishClone(async () => {
        checkCancelled(signal);
        this.active.delete(id);
        if (temporary) {
          await fs.rename(temporary, target);
          temporary = target;
          effects = true;
        }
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
          // A late error could follow a committed registration. Never delete
          // a directory already referenced by this or another project.
          if (temporary) {
            const owned = temporary;
            temporary = undefined;
            const registered = backend.db
              .prepare('SELECT id FROM projects')
              .all()
              .some((row) =>
                workspacePaths(backend.config(String(row.id)).workspace).some(
                  (root) => path.relative(root, owned) === '',
                ),
              );
            if (!registered) temporary = owned;
          }
          throw error;
        }
      });
    } catch (error) {
      if (!effects) markRequestRejected(error);
      throw error;
    } finally {
      if (this.active.get(id) === job) this.active.delete(id);
      if (locked) this.targets.delete(locked);
      if (temporary && createdIdentity) {
        const current = await Files.open(temporary).catch(() => undefined);
        if (current?.rootIdentity === createdIdentity)
          await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
}
