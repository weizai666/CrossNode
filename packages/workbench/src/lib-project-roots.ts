import { mutate, type Params, type Procedure } from './lib-api.ts';
import type { Project, ProjectGitProvider, ProjectRootEntry, ProjectRootGit } from './lib-types.ts';

export const MAX_EXTRA_ROOTS = 15;

const CLONE_PARENT_DIR_KEY = 'crossnode.clone.parentDir';

export function folderName(value: string): string {
  const trimmed = value.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  return trimmed.split(/[\\/]/).pop()?.slice(0, 100) ?? '';
}

export function normalizePathKey(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:\/?$/.test(normalized)) {
    return normalized[0].toLowerCase() + ':/';
  }
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '');
  }
  if (/^[A-Za-z]:\//.test(normalized) || /^\/\//.test(normalized)) {
    return normalized.toLowerCase();
  }
  return normalized;
}

export function projectRootsOf(project: Pick<Project, 'root' | 'roots'>): ProjectRootEntry[] {
  if (Array.isArray(project.roots) && project.roots.length > 0) {
    const primaries = project.roots.filter((item) => item.primary);
    const extras = project.roots.filter((item) => !item.primary);
    return [...primaries, ...extras];
  }
  return project.root ? [{ path: project.root, primary: true, git: null }] : [];
}

export function extraRootCountOf(project: Pick<Project, 'root' | 'roots'>): number {
  return projectRootsOf(project).filter((item) => !item.primary).length;
}

export function deriveDirectoryNameFromGitUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const cleaned = trimmed.replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (!cleaned) return '';
  const scpMatch = /^git@[^/\s:]+:(.+)$/.exec(cleaned);
  const tailSource = scpMatch ? scpMatch[1] : cleaned;
  const segments = tailSource.split('/').filter(Boolean);
  const last = segments.pop() ?? '';
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    decoded = last;
  }
  const stripped = decoded.replace(/\.git$/i, '').trim();
  if (!stripped || stripped === '.' || stripped === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(stripped)) {
    return '';
  }
  return stripped.slice(0, 100);
}

export function validateGitUrlInput(raw: string): 'empty' | 'unsupported' | 'ok' {
  const trimmed = raw.trim();
  if (!trimmed) return 'empty';
  if (trimmed.startsWith('-') || /\s/.test(trimmed)) return 'unsupported';
  if (/^(?:ext::|file:)/i.test(trimmed)) return 'unsupported';
  if (/^https?:\/\/[^/\s]+(?:\/.+)?$/i.test(trimmed)) return 'ok';
  if (/^ssh:\/\/[^/\s]+(?:\/.+)?$/i.test(trimmed)) return 'ok';
  if (/^git@[^/\s:]+:[^\s]+$/.test(trimmed)) return 'ok';
  return 'unsupported';
}

export function hasInlineUrlCredentials(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^https?:\/\/[^/\s@]+@/i.test(trimmed)) return true;
  if (/^ssh:\/\/[^/\s@:]+:[^/\s@]+@/i.test(trimmed)) return true;
  return false;
}

export function validateDirectoryNameInput(raw: string): 'empty' | 'invalid' | 'ok' {
  const trimmed = raw.trim();
  if (!trimmed) return 'empty';
  if (trimmed === '.' || trimmed === '..' || /[\\/]/.test(trimmed)) return 'invalid';
  return 'ok';
}

export function joinPreviewPath(parentDir: string, dirName: string): string {
  const parent = parentDir.trim();
  const name = dirName.trim();
  if (!parent || !name) return '';
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  const base = parent.replace(/[\\/]+$/, '');
  return `${base}${sep}${name}`;
}

export function gitProviderLabel(provider: ProjectGitProvider | null | undefined): string {
  switch (provider) {
    case 'github':
      return 'GitHub';
    case 'gitlab':
      return 'GitLab';
    case 'gitee':
      return 'Gitee';
    case 'bitbucket':
      return 'Bitbucket';
    default:
      return 'Git';
  }
}

const PROVIDER_ORIGINS: Record<Exclude<ProjectGitProvider, 'other'>, string> = {
  github: 'https://github.com',
  gitlab: 'https://gitlab.com',
  gitee: 'https://gitee.com',
  bitbucket: 'https://bitbucket.org',
};

function sanitizeHttpGitUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    parsed.username = '';
    parsed.password = '';
    parsed.pathname = parsed.pathname.replace(/\.git\/?$/i, '').replace(/\/+$/, '');
    return parsed.toString();
  } catch {
    return null;
  }
}

export function gitRepoWebUrl(git: ProjectRootGit | null | undefined): string | null {
  if (!git) return null;
  if (git.remote_url && /^https?:\/\//i.test(git.remote_url.trim())) {
    const sanitized = sanitizeHttpGitUrl(git.remote_url.trim());
    if (sanitized) return sanitized;
  }
  if (
    git.provider &&
    git.provider !== 'other' &&
    git.repo &&
    /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(git.repo.trim())
  ) {
    return `${PROVIDER_ORIGINS[git.provider]}/${git.repo.trim()}`;
  }
  if (git.remote_url) {
    const trimmed = git.remote_url.trim();
    const scp = /^[^/\s@]+@([A-Za-z0-9.-]+):([A-Za-z0-9._/-]+)$/.exec(trimmed);
    if (scp) {
      const repoPath = scp[2].replace(/^\/+/, '').replace(/\.git\/?$/i, '');
      if (repoPath) return sanitizeHttpGitUrl(`https://${scp[1]}/${repoPath}`);
    }
    const ssh = /^ssh:\/\/(?:[^/\s@]+@)?([A-Za-z0-9.-]+)(?::\d+)?\/([A-Za-z0-9._/-]+)$/i.exec(trimmed);
    if (ssh) {
      const repoPath = ssh[2].replace(/^\/+/, '').replace(/\.git\/?$/i, '');
      if (repoPath) return sanitizeHttpGitUrl(`https://${ssh[1]}/${repoPath}`);
    }
  }
  return null;
}

export function gitRepoDisplayText(git: ProjectRootGit): string | null {
  if (git.repo?.trim()) return git.repo.trim();
  if (git.remote_url?.trim()) {
    const trimmed = git.remote_url.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return sanitizeHttpGitUrl(trimmed) ?? trimmed;
    }
    return trimmed;
  }
  return null;
}

export function readRememberedCloneParentDir(): string {
  try {
    return localStorage.getItem(CLONE_PARENT_DIR_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeRememberedCloneParentDir(dir: string): void {
  const trimmed = dir.trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(CLONE_PARENT_DIR_KEY, trimmed);
  } catch {
    /* ignore storage failures */
  }
}

export interface RegisterProjectParams {
  id: string;
  name: string;
  root: string;
  extra_roots?: string[];
}

export interface RegisterProjectResult {
  id: string;
  root: string;
  open: boolean;
}

export interface AddProjectRootParams {
  project_id: string;
  root: string;
}

export interface RemoveProjectRootParams {
  project_id: string;
  root: string;
}

export interface CloneNewProjectParams {
  url: string;
  parent_dir: string;
  directory_name?: string;
  id: string;
  name?: string;
  clone_id?: string;
}

export interface CloneProjectRootParams {
  url: string;
  parent_dir: string;
  directory_name?: string;
  project_id: string;
  clone_id?: string;
}

export interface CloneCancelResult {
  cancelled: boolean;
}

export function registerProject(
  params: RegisterProjectParams,
  label: string,
): Promise<RegisterProjectResult> {
  const payload = params.extra_roots?.length
    ? { id: params.id, name: params.name, root: params.root, extra_roots: params.extra_roots }
    : { id: params.id, name: params.name, root: params.root };
  return mutate(
    'projects.register',
    payload as Params<'projects.register'>,
    label,
  ) as Promise<RegisterProjectResult>;
}

export function addProjectRoot(
  params: AddProjectRootParams,
  label: string,
): Promise<Project> {
  return mutate(
    'projects.add_root' as Procedure,
    params as never,
    label,
    { project_id: params.project_id },
  ) as Promise<Project>;
}

export function removeProjectRoot(
  params: RemoveProjectRootParams,
  label: string,
): Promise<Project> {
  return mutate(
    'projects.remove_root' as Procedure,
    params as never,
    label,
    { project_id: params.project_id },
  ) as Promise<Project>;
}

export function cloneProjectAsNew(
  params: CloneNewProjectParams,
  label: string,
): Promise<RegisterProjectResult> {
  const payload: Record<string, unknown> = {
    url: params.url,
    parent_dir: params.parent_dir,
    id: params.id,
  };
  if (params.directory_name?.trim()) payload.directory_name = params.directory_name.trim();
  if (params.name?.trim()) payload.name = params.name.trim();
  if (params.clone_id?.trim()) payload.clone_id = params.clone_id.trim();
  return mutate(
    'projects.clone' as Procedure,
    payload as never,
    label,
  ) as Promise<RegisterProjectResult>;
}

export function cloneProjectRoot(
  params: CloneProjectRootParams,
  label: string,
): Promise<Project> {
  const payload: Record<string, unknown> = {
    url: params.url,
    parent_dir: params.parent_dir,
    project_id: params.project_id,
  };
  if (params.directory_name?.trim()) payload.directory_name = params.directory_name.trim();
  if (params.clone_id?.trim()) payload.clone_id = params.clone_id.trim();
  return mutate(
    'projects.clone' as Procedure,
    payload as never,
    label,
    { project_id: params.project_id },
  ) as Promise<Project>;
}

export function cancelProjectClone(cloneId: string): Promise<CloneCancelResult> {
  return mutate(
    'projects.clone_cancel' as Procedure,
    { clone_id: cloneId } as never,
    'Cancel repository clone',
  ) as Promise<CloneCancelResult>;
}
