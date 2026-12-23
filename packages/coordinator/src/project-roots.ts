import fs from 'node:fs';
import path from 'node:path';
import { fail, type HostConfig } from '../../contracts/src/index.ts';
import type { AgentProfile } from '../../agent-host/src/profile.ts';
import { missingWorkspaceRoot, overlaps } from '../../p0-host/src/workspace-roots.ts';
import type { Backend } from './backend.ts';

export async function checkProjectStorage(backend: Backend, roots: string[]) {
  const conflicts = (location: string) => roots.some((root) => overlaps(root, location));
  if (conflicts(path.dirname(backend.root)))
    fail('INVALID_CONFIG', 'Choose a project folder separate from Crossnode state storage.');
  for (const vault of [
    backend.nodes.credentialVault!.directory,
    path.join(backend.connectionServiceDirectory, 'ssh-credentials'),
  ])
    if (conflicts(vault))
      fail('SCOPE_DENIED', 'A project must not expose local saved SSH authentication storage.');
  for (const row of backend.db.prepare('SELECT config_json FROM agent_profile_revisions').all()) {
    const profile = JSON.parse(String(row.config_json)) as AgentProfile;
    for (const location of await backend.agentStoragePaths(profile))
      if (conflicts(location))
        fail(
          'SCOPE_DENIED',
          'A project must not expose native Agent configuration or history, including archived references.',
        );
  }
}

export function workspacePaths(workspace: HostConfig['workspace']) {
  return [workspace.root, ...(workspace.extra_roots ?? [])];
}

type Provider = 'github' | 'gitlab' | 'gitee' | 'bitbucket' | 'other';
const providers = new Map<string, Provider>([
  ['github.com', 'github'],
  ['gitlab.com', 'gitlab'],
  ['gitee.com', 'gitee'],
  ['bitbucket.org', 'bitbucket'],
]);

/** Never project embedded credentials or signed query strings into RPC results. */
export function gitOrigin(value: string) {
  const empty = { remote_url: null, provider: null, repo: null };
  if (!value || /[\x00-\x1f]/.test(value)) return empty;
  let remote_url: string, host: string, pathname: string;
  if (/^[a-z]+:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return empty;
    }
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return empty;
    if (url.protocol !== 'ssh:' || url.username !== 'git') url.username = '';
    url.password = url.search = url.hash = '';
    remote_url = url.href;
    host = url.hostname;
    pathname = url.pathname;
  } else {
    const scp = /^(?:([^@/:]+)@)?([\w.-]+):([^?#]+)(?:[?#].*)?$/.exec(value);
    if (!scp || /^[a-z]:[\\/]/i.test(value)) return empty;
    host = scp[2]!;
    pathname = scp[3]!;
    remote_url = (scp[1] === 'git' ? 'git@' : '') + host + ':' + pathname;
  }
  const repo = pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  return { remote_url, provider: providers.get(host.toLowerCase()) ?? 'other', repo: repo || null };
}

type GitInfo = ReturnType<typeof gitOrigin>;
const originCache = new Map<string, { stamp: string; git: GitInfo }>();

function regularText(file: string, max: number) {
  const stat = fs.lstatSync(file);
  return stat.isFile() && stat.size <= max ? fs.readFileSync(file, 'utf8') : '';
}

// Project summaries are synchronous. Read only the local origin, without executing
// Git, following config includes, or fetching the network on the project list path.
function repository(root: string): GitInfo | null {
  try {
    if (!fs.lstatSync(root).isDirectory()) return null;
    const dot = path.join(root, '.git');
    const entry = fs.lstatSync(dot);
    let directory = dot;
    if (entry.isFile()) {
      const pointer = /^gitdir: (.+)$/m.exec(regularText(dot, 4096))?.[1]?.trim();
      if (!pointer) return null;
      const gitdir = path.resolve(root, pointer);
      if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(gitdir)) return null;
      // A linked worktree can point at its parent repository's .git/worktrees/<id>.
      if (path.basename(path.dirname(gitdir)) !== 'worktrees') return null;
      directory = path.dirname(path.dirname(gitdir));
      if (path.basename(directory) !== '.git' || !fs.lstatSync(directory).isDirectory())
        return null;
      const backlink = regularText(path.join(gitdir, 'gitdir'), 4096).trim();
      if (!backlink || path.relative(path.resolve(gitdir, backlink), dot)) return null;
    } else if (!entry.isDirectory()) return null;
    if (!fs.lstatSync(path.join(directory, 'HEAD')).isFile()) return null;
    const file = path.join(directory, 'config');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 1024 * 1024) return gitOrigin('');
    const stamp = [stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size].join(':');
    const saved = originCache.get(file);
    if (saved?.stamp === stamp) return saved.git;
    let origin = false;
    let git: GitInfo = gitOrigin('');
    for (const line of regularText(file, 1024 * 1024).split(/\r?\n/)) {
      if (line.trimStart().startsWith('[')) origin = /^\s*\[remote\s+"origin"\s*\]/i.test(line);
      else if (origin) {
        const url = /^\s*url\s*=\s*(?:"([^"]+)"|([^\s]+))/i.exec(line);
        if (url) {
          git = gitOrigin(url[1] ?? url[2] ?? '');
          break;
        }
      }
    }
    if (originCache.size >= 512) originCache.clear();
    originCache.set(file, { stamp, git });
    return git;
  } catch {
    // Unavailable metadata must never block listing or removing a project.
    return null;
  }
}

export function projectRoots(workspace: HostConfig['workspace']) {
  return workspacePaths(workspace).map((root, i) => {
    const missing = missingWorkspaceRoot(root);
    return {
      path: root,
      primary: i === 0,
      ...(missing ? { missing: true } : {}),
      git: missing ? null : repository(root),
    };
  });
}
