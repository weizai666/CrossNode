import { mutate, read, toApiError, type Params, type Procedure } from './lib-api.ts';
import { t } from './lib-i18n.ts';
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
  const stripped = decoded.replace(/\.git$/i, '').trim().replace(/[. ]+$/, '');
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

export function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value.trim());
}

/** Sync Add Project dialog tab only when initialMode prop genuinely changed while idle. */
export function resolveAddProjectModeSync<T extends string>(
  prevInitialMode: T,
  nextInitialMode: T,
  busy: boolean,
): T | null {
  if (prevInitialMode === nextInitialMode || busy) return null;
  return nextInitialMode;
}

function defaultWindowsPlatform(): boolean {
  if (typeof process !== 'undefined' && typeof process.platform === 'string') {
    return process.platform === 'win32';
  }
  if (typeof navigator !== 'undefined') {
    return /win/i.test(navigator.userAgent || navigator.platform || '');
  }
  return false;
}

export function validateDirectoryNameInput(
  raw: string,
  options: { windows?: boolean } = {},
): 'empty' | 'invalid' | 'ok' {
  if (!raw) return 'empty';
  const trimmed = raw.trim();
  if (!trimmed) return 'empty';
  if (trimmed === '.' || trimmed === '..' || /[\\/\x00-\x1f:]/.test(raw)) return 'invalid';
  const checkWindows = options.windows ?? defaultWindowsPlatform();
  if (checkWindows && /[. ]$/.test(raw)) return 'invalid';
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

export const CLONE_PHASES = [
  'preparing',
  'connecting',
  'enumerating',
  'counting',
  'compressing',
  'receiving',
  'resolving',
  'checking_out',
  'publishing',
  'cancelling',
] as const;

export type ClonePhase = (typeof CLONE_PHASES)[number];

const CLONE_PHASE_SET = new Set<string>(CLONE_PHASES);

export interface CloneStatusResult {
  clone_id: string;
  active: boolean;
  phase: ClonePhase | null;
  percent: number | null;
  indeterminate: boolean;
  current: number | null;
  total: number | null;
  received_bytes: number | null;
  bytes_per_second: number | null;
  started_at: string | null;
  updated_at: string | null;
  seq: number;
}

export interface CloneProgressState {
  cloneId: string;
  status: 'starting' | 'running' | 'cancelling';
  phase: ClonePhase | null;
  percent: number | null;
  indeterminate: boolean;
  current: number | null;
  total: number | null;
  receivedBytes: number | null;
  bytesPerSecond: number | null;
  startedAtMs: number;
  lastProgressAtMs: number;
  seq: number;
  pollingUnsupported: boolean;
}

export type CloneStatusReader = (
  method: string,
  params: { clone_id: string },
  signal?: AbortSignal,
) => Promise<unknown>;

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function finitePercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function normalizeCloneStatusResult(raw: unknown, fallbackCloneId: string): CloneStatusResult {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const clone_id =
    typeof rec.clone_id === 'string' && rec.clone_id.trim().length > 0
      ? rec.clone_id
      : fallbackCloneId;
  const active = rec.active === true;
  const rawPhase = typeof rec.phase === 'string' && CLONE_PHASE_SET.has(rec.phase) ? (rec.phase as ClonePhase) : null;
  const percent = active ? finitePercent(rec.percent) : null;
  const indeterminate = active ? (rec.indeterminate === true || percent === null) : false;
  const seqRaw = finiteNonNegative(rec.seq);
  return {
    clone_id,
    active,
    phase: active ? rawPhase : null,
    percent: indeterminate ? null : percent,
    indeterminate,
    current: active ? finiteNonNegative(rec.current) : null,
    total: active ? finiteNonNegative(rec.total) : null,
    received_bytes: active ? finiteNonNegative(rec.received_bytes) : null,
    bytes_per_second: active ? finiteNonNegative(rec.bytes_per_second) : null,
    started_at: active ? isoOrNull(rec.started_at) : null,
    updated_at: active ? isoOrNull(rec.updated_at) : null,
    seq: active && seqRaw !== null ? Math.floor(seqRaw) : 0,
  };
}

export function createInitialCloneProgress(cloneId: string, nowMs = Date.now()): CloneProgressState {
  return {
    cloneId,
    status: 'starting',
    phase: null,
    percent: null,
    indeterminate: true,
    current: null,
    total: null,
    receivedBytes: null,
    bytesPerSecond: null,
    startedAtMs: nowMs,
    lastProgressAtMs: nowMs,
    seq: 0,
    pollingUnsupported: false,
  };
}

/**
 * Apply a `projects.clone_status` snapshot onto the active clone state.
 * - Mismatched `clone_id`, inactive snapshots, and stale/duplicate `seq` are ignored.
 * - Never settles success/failure; only the authoritative `projects.clone` RPC decides outcome.
 */
export function applyCloneStatusUpdate(
  prev: CloneProgressState,
  snapshot: CloneStatusResult,
  nowMs = Date.now(),
): CloneProgressState {
  if (snapshot.clone_id !== prev.cloneId) return prev;
  if (!snapshot.active) return prev;
  if (snapshot.seq <= prev.seq) return prev;
  const phase = snapshot.phase;
  const isPublishing = phase === 'publishing';
  const isCancelling = phase === 'cancelling' || (prev.status === 'cancelling' && !isPublishing);
  const determinate = !isCancelling && !snapshot.indeterminate && snapshot.percent !== null;
  return {
    ...prev,
    status: isCancelling ? 'cancelling' : 'running',
    phase: isCancelling ? 'cancelling' : phase,
    percent: determinate ? snapshot.percent : null,
    indeterminate: !determinate,
    current: isCancelling ? null : snapshot.current,
    total: isCancelling ? null : snapshot.total,
    receivedBytes: isCancelling ? null : snapshot.received_bytes,
    bytesPerSecond: isCancelling ? null : snapshot.bytes_per_second,
    lastProgressAtMs: nowMs,
    seq: snapshot.seq,
  };
}

export function clonePhaseLabel(phase: ClonePhase | null): string {
  switch (phase) {
    case 'preparing':
      return t('正在准备目标目录…', 'Preparing destination folder…');
    case 'connecting':
      return t('正在连接远程仓库…', 'Connecting to remote repository…');
    case 'enumerating':
      return t('正在枚举远端对象…', 'Enumerating remote objects…');
    case 'counting':
      return t('正在统计对象…', 'Counting objects…');
    case 'compressing':
      return t('远端正在压缩对象…', 'Compressing remote objects…');
    case 'receiving':
      return t('正在下载对象…', 'Receiving objects…');
    case 'resolving':
      return t('正在解压与合并增量…', 'Resolving deltas…');
    case 'checking_out':
      return t('正在检出工作区文件…', 'Checking out files…');
    case 'publishing':
      return t('正在完成目录写入与项目注册…', 'Finalizing folder and registering project…');
    case 'cancelling':
      return t('正在中止克隆并清理临时目录…', 'Cancelling clone and cleaning up…');
    default:
      return t('正在连接远程仓库…', 'Connecting to remote repository…');
  }
}

export function formatCloneBytes(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatCloneRate(bytesPerSecond: number | null | undefined): string | null {
  if (typeof bytesPerSecond !== 'number' || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return null;
  }
  const formatted = formatCloneBytes(bytesPerSecond);
  return formatted ? `${formatted}/s` : null;
}

export function formatCloneElapsed(elapsedMs: number): string {
  const totalSeconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

function formatInteger(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function formatCloneCount(
  current: number | null | undefined,
  total: number | null | undefined,
): string | null {
  const hasCurrent = typeof current === 'number' && Number.isFinite(current) && current >= 0;
  const hasTotal = typeof total === 'number' && Number.isFinite(total) && total > 0;
  if (hasCurrent && hasTotal) {
    return `${formatInteger(current)} / ${formatInteger(total)}`;
  }
  if (hasCurrent && current > 0) {
    return formatInteger(current);
  }
  return null;
}

export interface CloneStatusPollerHandle {
  stop: () => void;
}

export function startCloneStatusPolling(options: {
  cloneId: string;
  poll: (cloneId: string, signal: AbortSignal) => Promise<CloneStatusResult>;
  onSnapshot: (snapshot: CloneStatusResult) => void;
  onUnsupported?: () => void;
  intervalMs?: number;
  initialDelayMs?: number;
}): CloneStatusPollerHandle {
  const intervalMs = options.intervalMs ?? 400;
  const initialDelayMs = options.initialDelayMs ?? 200;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void tick();
    }, delayMs);
  };

  const tick = async () => {
    if (stopped) return;
    const reqController = new AbortController();
    controller = reqController;
    let nextDelay = intervalMs;
    try {
      const snapshot = await options.poll(options.cloneId, reqController.signal);
      if (stopped || reqController.signal.aborted) return;
      options.onSnapshot(snapshot);
    } catch (caught) {
      if (stopped || reqController.signal.aborted) return;
      const err = toApiError(caught, null, false);
      if (err.code === 'INVALID_REQUEST' || err.code === 'NOT_FOUND') {
        stopped = true;
        options.onUnsupported?.();
        return;
      }
      // Transient polling errors never disturb the authoritative projects.clone RPC.
      nextDelay = Math.max(intervalMs, 800);
    } finally {
      if (controller === reqController) controller = null;
    }
    schedule(nextDelay);
  };

  schedule(initialDelayMs);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (controller) {
        controller.abort();
        controller = null;
      }
    },
  };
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

/**
 * Safe narrow wrapper for `projects.clone_status` that type-checks both before and after
 * `projects.clone_status` is added to the shared client Procedure union.
 */
export async function getProjectCloneStatus(
  cloneId: string,
  signal?: AbortSignal,
  reader?: CloneStatusReader,
): Promise<CloneStatusResult> {
  const raw = reader
    ? await reader('projects.clone_status', { clone_id: cloneId }, signal)
    : await read(
        'projects.clone_status' as unknown as Procedure,
        { clone_id: cloneId } as never,
        signal,
      );
  return normalizeCloneStatusResult(raw, cloneId);
}
