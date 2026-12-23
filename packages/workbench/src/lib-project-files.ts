import { mutate, read, type Data, type Params } from './lib-api.ts';

export type ProjectFileListResult = Data<'files.list'>;
export type ProjectFilePreviewResult = Data<'files.preview'>;
export type ProjectFileLocateResult = Data<'files.locate'>;
export type ProjectFileLocateBatchResult = Data<'files.locate_batch'>;
export type ProjectFileOpenExternalResult = Data<'files.open_external'>;
export type OpenTaskBrowserProjectFileParams = Params<'task_browsers.open_file'> & {
  root?: string;
};

function withOptionalRoot<T extends Record<string, unknown>>(
  params: T,
  root?: string | null,
): T & { root?: string } {
  return root ? { ...params, root } : params;
}

export function listProjectFiles(
  params: {
    project_id: string;
    workspace_id?: string | null;
    path: string;
    root?: string | null;
  },
  signal?: AbortSignal,
): Promise<ProjectFileListResult> {
  const payload = withOptionalRoot(
    {
      project_id: params.project_id,
      ...(params.workspace_id ? { workspace_id: params.workspace_id } : {}),
      path: params.path,
    },
    params.root,
  );
  return read('files.list', payload, signal);
}

export function previewProjectFile(
  params: {
    project_id: string;
    workspace_id?: string | null;
    path: string;
    root?: string | null;
  },
  signal?: AbortSignal,
): Promise<ProjectFilePreviewResult> {
  const payload = withOptionalRoot(
    {
      project_id: params.project_id,
      ...(params.workspace_id ? { workspace_id: params.workspace_id } : {}),
      path: params.path,
    },
    params.root,
  );
  return read('files.preview', payload, signal);
}

export function locateProjectFile(
  params: {
    project_id: string;
    workspace_id?: string | null;
    name: string;
    root?: string | null;
  },
  signal?: AbortSignal,
): Promise<ProjectFileLocateResult> {
  const payload = withOptionalRoot(
    {
      project_id: params.project_id,
      ...(params.workspace_id ? { workspace_id: params.workspace_id } : {}),
      name: params.name,
    },
    params.root,
  );
  return read('files.locate', payload, signal);
}

export function locateProjectFilesBatch(
  params: {
    project_id: string;
    workspace_id?: string | null;
    names: string[];
    limit?: number;
    root?: string | null;
  },
  signal?: AbortSignal,
): Promise<ProjectFileLocateBatchResult> {
  const payload = withOptionalRoot(
    {
      project_id: params.project_id,
      ...(params.workspace_id ? { workspace_id: params.workspace_id } : {}),
      names: params.names,
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
    },
    params.root,
  );
  return read('files.locate_batch', payload, signal);
}

export function openExternalProjectFile(
  params: {
    project_id: string;
    workspace_id?: string | null;
    path: string;
    action: 'default' | 'reveal' | 'editor';
    line?: number;
    root?: string | null;
  },
  signal?: AbortSignal,
): Promise<ProjectFileOpenExternalResult> {
  const payload = withOptionalRoot(
    {
      project_id: params.project_id,
      ...(params.workspace_id ? { workspace_id: params.workspace_id } : {}),
      path: params.path,
      action: params.action,
      ...(params.line ? { line: params.line } : {}),
    },
    params.root,
  );
  return read('files.open_external', payload, signal);
}

export function openTaskBrowserProjectFile(
  params: OpenTaskBrowserProjectFileParams,
  label: string,
  meta?: { project_id?: string },
): Promise<Data<'task_browsers.open_file'>> {
  const { root, ...rest } = params;
  const payload = root ? { ...rest, root } : rest;
  return mutate(
    'task_browsers.open_file',
    payload as Params<'task_browsers.open_file'>,
    label,
    meta,
  );
}
