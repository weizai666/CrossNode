import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { newId, read, toApiError } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import { t, useLocale } from './lib-i18n.ts';
import {
  MAX_EXTRA_ROOTS,
  cancelProjectClone,
  cloneProjectAsNew,
  cloneProjectRoot,
  deriveDirectoryNameFromGitUrl,
  folderName,
  hasInlineUrlCredentials,
  joinPreviewPath,
  normalizePathKey,
  readRememberedCloneParentDir,
  registerProject,
  validateDirectoryNameInput,
  validateGitUrlInput,
  writeRememberedCloneParentDir,
} from './lib-project-roots.ts';
import { toast } from './lib-store.ts';
import type { Project } from './lib-types.ts';
import { ContextMenu } from './ui-context-menu.tsx';
import { Segmented, isAbsolutePath } from './ui-forms.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Field, Notice, useAction } from './ui-kit.tsx';
import './styles-projects.css';

export type AddProjectMode = 'browse' | 'clone';

export function AddProjectMenuButton({
  onSelect,
  variant = 'primary',
  small,
  disabled,
  iconOnly,
  className,
  label,
}: {
  onSelect: (mode: AddProjectMode) => void;
  variant?: 'primary' | 'quiet';
  small?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  className?: string;
  label?: string;
}) {
  useLocale();
  const [menu, setMenu] = useState<{ anchor: { x: number; y: number }; origin: HTMLButtonElement } | null>(null);
  const text = label ?? t('添加项目', 'Add project');
  const open = (origin: HTMLButtonElement) => {
    const rect = origin.getBoundingClientRect();
    setMenu({ anchor: { x: iconOnly ? rect.left : rect.right, y: rect.bottom + 4 }, origin });
  };
  return (
    <>
      {iconOnly ? (
        <button
          type="button"
          className={className ?? 'chat-list-section-act'}
          disabled={disabled}
          title={text}
          aria-label={text}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(event) => {
            event.stopPropagation();
            if (menu) setMenu(null);
            else open(event.currentTarget);
          }}
        >
          <Icon name="plus" size={14} />
        </button>
      ) : (
        <Button
          variant={variant}
          small={small}
          icon="plus"
          disabled={disabled}
          className={['project-add-trigger', className].filter(Boolean).join(' ')}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(event) => {
            event.stopPropagation();
            if (menu) setMenu(null);
            else open(event.currentTarget);
          }}
        >
          <span>{text}</span>
          <Icon name="chev" size={13} className="project-add-trigger-chev" />
        </Button>
      )}
      {menu ? (
        <ContextMenu
          anchor={menu.anchor}
          label={text}
          returnFocus={menu.origin}
          onClose={() => setMenu(null)}
          header={{ title: t('添加项目', 'Add project') }}
          groups={[
            [
              {
                id: 'browse-folder',
                label: t('浏览文件夹…', 'Browse folder…'),
                icon: <Icon name="folder" size={16} />,
                onSelect: () => onSelect('browse'),
              },
              {
                id: 'clone-url',
                label: t('从 URL 克隆…', 'Clone from URL…'),
                icon: <Icon name="globe" size={16} />,
                onSelect: () => onSelect('clone'),
              },
            ],
          ]}
        />
      ) : null}
    </>
  );
}

function PickerStatusHint({
  loading,
  error,
}: {
  loading: boolean;
  error: unknown;
}) {
  useLocale();
  if (error) {
    return (
      <span className="hint">
        {t(
          '暂时无法检测本机文件夹选择器，可直接输入完整路径。',
          'Could not check local folder picker availability; enter the full path directly.',
        )}
      </span>
    );
  }
  if (loading) {
    return (
      <span className="hint">
        {t('正在检测本机文件夹选择器，也可以直接输入完整路径。', 'Checking local folder picker; you can also enter the full path directly.')}
      </span>
    );
  }
  return null;
}

function useCloneRunner(
  action: ReturnType<typeof useAction>,
  onClose: () => void,
) {
  const activeCloneIdRef = useRef<string | null>(null);
  const cancelSentForRef = useRef<string | null>(null);
  const closeAfterCancelRef = useRef(false);
  const mountedRef = useRef(true);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pendingId = activeCloneIdRef.current;
      if (pendingId && cancelSentForRef.current !== pendingId) {
        cancelSentForRef.current = pendingId;
        void cancelProjectClone(pendingId).catch(() => {});
      }
    };
  }, []);

  const requestCancel = async (closeAfter: boolean) => {
    const cloneId = activeCloneIdRef.current;
    if (!cloneId) {
      if (closeAfter) onClose();
      return;
    }
    if (closeAfter) closeAfterCancelRef.current = true;
    // Synchronous guard prevents duplicate clone_cancel calls on rapid double-click, Esc + X, or unmount races.
    if (cancelSentForRef.current === cloneId) return;
    cancelSentForRef.current = cloneId;
    setCancelling(true);
    try {
      await cancelProjectClone(cloneId);
    } catch {
      if (cancelSentForRef.current === cloneId && activeCloneIdRef.current === cloneId) {
        cancelSentForRef.current = null;
      }
      if (mountedRef.current) {
        setCancelling(false);
        toast(t('取消请求未能送达，请重试', 'Could not send cancel request; try again'), 'bad');
      }
    }
  };

  const runClone = async <T,>(
    work: (cloneId: string) => Promise<T>,
    successMessage: string,
    onSuccess: (result: T) => void,
  ) => {
    // Synchronous guard prevents concurrent clone requests before React commits action.busy.
    if (activeCloneIdRef.current || action.busy) return;
    const cloneId = newId('clone');
    activeCloneIdRef.current = cloneId;
    cancelSentForRef.current = null;
    closeAfterCancelRef.current = false;
    setCancelling(false);
    let cancelled = false;
    let output: T | undefined;
    try {
      await action.run('clone', async () => {
        try {
          output = await work(cloneId);
          return output;
        } catch (caught) {
          const err = toApiError(caught, null, true);
          if (err.code === 'CANCELLED') {
            cancelled = true;
            return null;
          }
          throw err;
        }
      });
    } finally {
      if (activeCloneIdRef.current === cloneId) {
        activeCloneIdRef.current = null;
        cancelSentForRef.current = null;
      }
      if (mountedRef.current) setCancelling(false);
    }
    if (!mountedRef.current) return;
    if (cancelled) {
      toast(t('已取消克隆', 'Clone cancelled'), 'info');
      if (closeAfterCancelRef.current) onClose();
      return;
    }
    if (output !== undefined) {
      toast(successMessage, 'ok');
      onSuccess(output);
    }
  };

  return { cancelling, requestCancel, runClone };
}

function CloneFields({
  url,
  setUrl,
  parentDir,
  setParentDir,
  directoryName,
  setDirectoryName,
  projectName,
  setProjectName,
  showProjectName,
  disabled,
  browsingParent,
  onBrowseParent,
  pickerFlag,
  pickerLoading,
  pickerError,
  cloning,
  autoFocusUrl,
}: {
  url: string;
  setUrl: (value: string) => void;
  parentDir: string;
  setParentDir: (value: string) => void;
  directoryName: string;
  setDirectoryName: (value: string) => void;
  projectName?: string;
  setProjectName?: (value: string) => void;
  showProjectName: boolean;
  disabled: boolean;
  browsingParent: boolean;
  onBrowseParent: () => void;
  pickerFlag: boolean | null;
  pickerLoading: boolean;
  pickerError: unknown;
  cloning: boolean;
  autoFocusUrl?: boolean;
}) {
  useLocale();
  const parentInputId = useId();
  const urlState = validateGitUrlInput(url);
  const parentAbsolute = isAbsolutePath(parentDir.trim());
  const dirState = validateDirectoryNameInput(directoryName);
  const derivedDir = deriveDirectoryNameFromGitUrl(url);
  const effectiveDir = directoryName.trim() || derivedDir;
  const previewPath = parentAbsolute && effectiveDir ? joinPreviewPath(parentDir, effectiveDir) : '';

  return (
    <div className="stack">
      <Field
        label={t('Git 网址', 'Git URL')}
        error={
          url.trim() && urlState === 'unsupported'
            ? t(
                '仅支持 https://、http://、ssh:// 或 git@host:owner/repo 格式的远程仓库地址',
                'Use a remote Git URL with https://, http://, ssh://, or git@host:owner/repo',
              )
            : undefined
        }
        hint={
          urlState === 'ok' && hasInlineUrlCredentials(url)
            ? t(
                '凭据会被 git 写入仓库的 .git/config，建议改用凭据管理器或 SSH',
                'Credentials will be written by git to the repository .git/config. Prefer a credential helper or SSH.',
              )
            : undefined
        }
      >
        <input
          className="input mono"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://github.com/user/repo.git"
          autoFocus={autoFocusUrl}
          disabled={disabled}
        />
      </Field>

      <div className="field">
        <label className="project-field-label" htmlFor={parentInputId}>
          {t('父文件夹', 'Parent folder')}
        </label>
        <div className="project-path-row">
          <input
            id={parentInputId}
            className="input mono"
            value={parentDir}
            onChange={(event) => setParentDir(event.target.value)}
            placeholder="D:\Projects"
            disabled={disabled}
          />
          {pickerFlag === true ? (
            <Button
              iconOnly
              icon="folder"
              busy={browsingParent}
              disabled={disabled}
              title={t('选择父文件夹', 'Choose parent folder')}
              onClick={onBrowseParent}
            >
              {t('选择父文件夹', 'Choose parent folder')}
            </Button>
          ) : null}
        </div>
        {parentDir.trim() && !parentAbsolute ? (
          <span className="err">{t('请输入父文件夹的完整路径', 'Enter the full path of the parent folder')}</span>
        ) : previewPath ? (
          <span className="hint">
            <span className="project-clone-preview">
              {t('克隆目录：', 'Clone target: ')}
              <span className="mono">{previewPath}</span>
            </span>
          </span>
        ) : null}
        {pickerFlag !== true ? <PickerStatusHint loading={pickerLoading} error={pickerError} /> : null}
      </div>

      <Field
        label={t('目录名（可选）', 'Directory name (optional)')}
        error={
          dirState === 'invalid'
            ? t('目录名不能包含路径分隔符，也不能为 . 或 ..', 'Directory name cannot contain path separators or be . or ..')
            : undefined
        }
      >
        <input
          className="input mono"
          value={directoryName}
          onChange={(event) => setDirectoryName(event.target.value)}
          maxLength={100}
          placeholder={derivedDir || t('默认从 Git 地址推导', 'Derived from Git URL')}
          disabled={disabled}
        />
      </Field>

      {showProjectName && setProjectName ? (
        <Field label={t('项目名称（可选）', 'Project name (optional)')}>
          <input
            className="input"
            value={projectName ?? ''}
            onChange={(event) => setProjectName(event.target.value)}
            maxLength={100}
            placeholder={effectiveDir || t('默认使用目录名', 'Defaults to the directory name')}
            disabled={disabled}
          />
        </Field>
      ) : null}

      {cloning ? (
        <Notice
          tone="active"
          icon="globe"
          title={t('正在从远程仓库克隆…', 'Cloning repository…')}
        >
          {t(
            '大型仓库可能需要几分钟，请耐心等待。点击「取消」可中止克隆并清理新建目录。',
            'Larger repositories may take a few minutes. Click Cancel to abort and clean up the new folder.',
          )}
        </Notice>
      ) : null}
    </div>
  );
}

/** Clone a Git repository and attach it as an additional root of an existing project. */
export function CloneProjectDialog({
  project,
  onClose,
  onDone,
}: {
  project: Project;
  onClose: () => void;
  onDone: (updated: Project) => void;
}) {
  useLocale();
  const action = useAction();
  const picker = useFeature('local_file_picker');
  const [url, setUrl] = useState('');
  const [parentDir, setParentDir] = useState(() => readRememberedCloneParentDir());
  const [directoryName, setDirectoryName] = useState('');
  const { cancelling, requestCancel, runClone } = useCloneRunner(action, onClose);

  const cloning = action.busy === 'clone';
  const busy = !!action.busy;
  const locked = busy || !!action.error?.uncertain;
  const urlOk = validateGitUrlInput(url) === 'ok';
  const parentOk = isAbsolutePath(parentDir.trim());
  const dirOk = validateDirectoryNameInput(directoryName) !== 'invalid';
  const canSubmit = urlOk && parentOk && dirOk;

  const submitDisabledReason = !url.trim()
    ? t('请先输入 Git 网址', 'Enter a Git URL first')
    : !urlOk
      ? t('Git 网址格式不受支持', 'Git URL format is not supported')
      : !parentDir.trim()
        ? t('请先选择或输入父文件夹', 'Choose or enter a parent folder first')
        : !parentOk
          ? t('父文件夹必须是完整路径', 'Parent folder must be an absolute path')
          : !dirOk
            ? t('目录名无效', 'Directory name is invalid')
            : undefined;

  const browseParent = async () => {
    if (locked) return;
    const selected = await action.run('browse-parent', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) setParentDir(selected.path);
  };

  const submit = async () => {
    if (locked || !canSubmit) return;
    const trimmedUrl = url.trim();
    const trimmedParent = parentDir.trim();
    const trimmedDir = directoryName.trim();
    writeRememberedCloneParentDir(trimmedParent);
    await runClone(
      (cloneId) =>
        cloneProjectRoot(
          {
            url: trimmedUrl,
            parent_dir: trimmedParent,
            directory_name: trimmedDir || undefined,
            project_id: project.id,
            clone_id: cloneId,
          },
          t('克隆仓库并添加到项目 ', 'Clone repository into project ') + project.name,
        ),
      t('仓库已克隆并添加到项目', 'Repository cloned and added to project'),
      onDone,
    );
  };

  const handleClose = () => {
    if (cloning) {
      void requestCancel(true);
      return;
    }
    if (!busy) onClose();
  };

  return (
    <Dialog
      open
      title={t('从 URL 克隆', 'Clone from URL')}
      description={t(
        '输入 Git URL 并选择克隆位置，克隆完成后作为附加文件夹加入「{0}」。',
        'Enter a Git URL and parent folder. The cloned repository will be added to {0}.',
        { 0: project.name },
      )}
      onClose={handleClose}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button
            variant="quiet"
            busy={cloning && cancelling}
            disabled={cloning ? cancelling : busy}
            onClick={() => {
              if (cloning) void requestCancel(false);
              else onClose();
            }}
          >
            {cloning && cancelling ? t('正在取消…', 'Cancelling…') : t('取消', 'Cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={cloning}
            disabled={!canSubmit || locked}
            title={locked ? undefined : submitDisabledReason}
          >
            {cloning ? t('正在克隆…', 'Cloning…') : t('克隆', 'Clone')}
          </Button>
        </>
      }
    >
      <CloneFields
        url={url}
        setUrl={setUrl}
        parentDir={parentDir}
        setParentDir={setParentDir}
        directoryName={directoryName}
        setDirectoryName={setDirectoryName}
        showProjectName={false}
        disabled={locked}
        browsingParent={action.busy === 'browse-parent'}
        onBrowseParent={() => void browseParent()}
        pickerFlag={picker.flag}
        pickerLoading={picker.loading}
        pickerError={picker.error}
        cloning={cloning}
        autoFocusUrl
      />
      <ErrorNote error={action.error} onDismiss={action.clear} />
    </Dialog>
  );
}

/** Open an existing local folder (with optional extra folders) or clone a Git URL as a new project. */
export function OpenProjectDialog({
  initialMode = 'browse',
  onClose,
  onDone,
}: {
  initialMode?: AddProjectMode;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  useLocale();
  const primaryInputId = useId();
  const [projectId] = useState(() => newId('project'));
  const [mode, setMode] = useState<AddProjectMode>(initialMode);
  const action = useAction();
  const picker = useFeature('local_file_picker');

  // Browse folder mode state
  const [root, setRoot] = useState('');
  const [name, setName] = useState('');
  const [extraRoots, setExtraRoots] = useState<string[]>([]);
  const [extraDraft, setExtraDraft] = useState('');
  const [extraError, setExtraError] = useState<string | null>(null);

  // Clone from URL mode state
  const [cloneUrl, setCloneUrl] = useState('');
  const [parentDir, setParentDir] = useState(() => readRememberedCloneParentDir());
  const [directoryName, setDirectoryName] = useState('');
  const [cloneProjectName, setCloneProjectName] = useState('');
  const { cancelling, requestCancel, runClone } = useCloneRunner(action, onClose);

  useEffect(() => {
    if (!action.busy) setMode(initialMode);
  }, [initialMode, action.busy]);

  const cloning = action.busy === 'clone';
  const busy = !!action.busy;
  const locked = busy || !!action.error?.uncertain;

  // Browse validation
  const trimmedRoot = root.trim();
  const absolute = isAbsolutePath(trimmedRoot);
  const primaryKey = absolute ? normalizePathKey(trimmedRoot) : '';
  const extraMatchesPrimary = Boolean(
    primaryKey && extraRoots.some((item) => normalizePathKey(item) === primaryKey),
  );
  const displayName = name.trim() || folderName(root) || t('未命名项目', 'Untitled project');

  const tryAddExtra = (candidate: string): boolean => {
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    if (!isAbsolutePath(trimmed)) {
      setExtraError(t('请输入附加文件夹的完整路径', 'Enter the full path of the additional folder'));
      return false;
    }
    if (extraRoots.length >= MAX_EXTRA_ROOTS) {
      setExtraError(
        t('最多可添加 {0} 个附加文件夹', 'You can add up to {0} additional folders', { 0: MAX_EXTRA_ROOTS }),
      );
      return false;
    }
    const key = normalizePathKey(trimmed);
    if (primaryKey && key === primaryKey) {
      setExtraError(t('该路径已是主文件夹', 'This folder is already the primary folder'));
      return false;
    }
    if (extraRoots.some((item) => normalizePathKey(item) === key)) {
      setExtraError(t('该文件夹已在附加列表中', 'This folder is already in the list'));
      return false;
    }
    setExtraRoots((prev) => [...prev, trimmed]);
    setExtraDraft('');
    setExtraError(null);
    return true;
  };

  const browsePrimary = async () => {
    if (locked) return;
    const selected = await action.run('browse', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) setRoot(selected.path);
  };

  const browseExtra = async () => {
    if (locked || extraRoots.length >= MAX_EXTRA_ROOTS) return;
    const selected = await action.run('browse-extra', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) {
      tryAddExtra(selected.path);
    }
  };

  const browseParent = async () => {
    if (locked) return;
    const selected = await action.run('browse-parent', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) setParentDir(selected.path);
  };

  const onExtraKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && extraDraft.trim()) {
      event.preventDefault();
      tryAddExtra(extraDraft);
    }
  };

  // Clone validation
  const cloneUrlOk = validateGitUrlInput(cloneUrl) === 'ok';
  const parentOk = isAbsolutePath(parentDir.trim());
  const dirOk = validateDirectoryNameInput(directoryName) !== 'invalid';
  const canSubmitClone = cloneUrlOk && parentOk && dirOk;

  const submitBrowse = async () => {
    if (locked || !absolute || extraMatchesPrimary) return;
    let finalExtras = extraRoots;
    if (extraDraft.trim()) {
      const trimmed = extraDraft.trim();
      if (!isAbsolutePath(trimmed)) {
        setExtraError(t('请输入附加文件夹的完整路径', 'Enter the full path of the additional folder'));
        return;
      }
      if (extraRoots.length >= MAX_EXTRA_ROOTS) {
        setExtraError(
          t('最多可添加 {0} 个附加文件夹', 'You can add up to {0} additional folders', { 0: MAX_EXTRA_ROOTS }),
        );
        return;
      }
      const key = normalizePathKey(trimmed);
      if (key === primaryKey) {
        setExtraError(t('该路径已是主文件夹', 'This folder is already the primary folder'));
        return;
      }
      if (extraRoots.some((item) => normalizePathKey(item) === key)) {
        setExtraError(t('该文件夹已在附加列表中', 'This folder is already in the list'));
        return;
      }
      finalExtras = [...extraRoots, trimmed];
      setExtraRoots(finalExtras);
      setExtraDraft('');
      setExtraError(null);
    }
    const result = await action.run(
      'register',
      () =>
        registerProject(
          {
            id: projectId,
            name: displayName,
            root: trimmedRoot,
            extra_roots: finalExtras.length ? finalExtras : undefined,
          },
          t('打开项目 ', 'Open project ') + displayName,
        ),
      t('项目已打开', 'Project opened'),
    );
    if (result) onDone(result.id);
  };

  const submitClone = async () => {
    if (locked || !canSubmitClone) return;
    const trimmedUrl = cloneUrl.trim();
    const trimmedParent = parentDir.trim();
    const trimmedDir = directoryName.trim();
    const trimmedName = cloneProjectName.trim();
    const derived = trimmedName || trimmedDir || deriveDirectoryNameFromGitUrl(trimmedUrl) || t('新项目', 'New project');
    writeRememberedCloneParentDir(trimmedParent);
    await runClone(
      (cloneId) =>
        cloneProjectAsNew(
          {
            url: trimmedUrl,
            parent_dir: trimmedParent,
            directory_name: trimmedDir || undefined,
            id: projectId,
            name: trimmedName || undefined,
            clone_id: cloneId,
          },
          t('克隆项目 ', 'Clone project ') + derived,
        ),
      t('仓库已克隆并打开', 'Repository cloned and opened'),
      (result) => onDone(result.id),
    );
  };

  const handleClose = () => {
    if (cloning) {
      void requestCancel(true);
      return;
    }
    if (!busy) onClose();
  };

  const browseSubmitDisabledReason = !trimmedRoot
    ? t('请先选择或输入主文件夹路径', 'Choose or enter a primary folder path first')
    : !absolute
      ? t('主文件夹必须是完整路径', 'Primary folder must be an absolute path')
      : extraMatchesPrimary
        ? t('附加文件夹中存在与主文件夹重复的路径，请先移除', 'Remove the duplicate folder matching the primary folder')
        : undefined;

  const cloneSubmitDisabledReason = !cloneUrl.trim()
    ? t('请先输入 Git 网址', 'Enter a Git URL first')
    : !cloneUrlOk
      ? t('Git 网址格式不受支持', 'Git URL format is not supported')
      : !parentDir.trim()
        ? t('请先选择或输入父文件夹', 'Choose or enter a parent folder first')
        : !parentOk
          ? t('父文件夹必须是完整路径', 'Parent folder must be an absolute path')
          : !dirOk
            ? t('目录名无效', 'Directory name is invalid')
            : undefined;

  const isBrowse = mode === 'browse';
  const atLimit = extraRoots.length >= MAX_EXTRA_ROOTS;

  return (
    <Dialog
      open
      title={isBrowse ? t('打开项目', 'Open project') : t('从 URL 克隆', 'Clone from URL')}
      description={
        isBrowse
          ? t(
              '选择此电脑上已有的项目文件夹，可按需同时关联多个附加文件夹。',
              'Choose an existing project folder on this computer, with optional additional folders.',
            )
          : t(
              '输入 Git URL 并选择克隆位置，克隆完成后自动打开为项目。',
              'Enter a Git URL and choose where to clone it. It will open as a project once cloned.',
            )
      }
      subHeader={
        <div className="project-mode-bar" data-disabled={busy ? '1' : undefined}>
          <Segmented
            label={t('添加项目方式', 'Add project method')}
            value={mode}
            onChange={(next) => {
              if (busy) return;
              action.clear();
              setExtraError(null);
              setMode(next);
            }}
            options={[
              [
                'browse',
                <span className="project-mode-opt">
                  <Icon name="folder" size={14} />
                  {t('浏览文件夹', 'Browse folder')}
                </span>,
              ],
              [
                'clone',
                <span className="project-mode-opt">
                  <Icon name="globe" size={14} />
                  {t('从 URL 克隆', 'Clone from URL')}
                </span>,
              ],
            ]}
          />
        </div>
      }
      onClose={handleClose}
      onSubmit={() => void (isBrowse ? submitBrowse() : submitClone())}
      footer={
        <>
          <Button
            variant="quiet"
            busy={cloning && cancelling}
            disabled={cloning ? cancelling : busy}
            onClick={() => {
              if (cloning) void requestCancel(false);
              else onClose();
            }}
          >
            {cloning && cancelling ? t('正在取消…', 'Cancelling…') : t('取消', 'Cancel')}
          </Button>
          {isBrowse ? (
            <Button
              type="submit"
              variant="primary"
              busy={action.busy === 'register'}
              disabled={!absolute || extraMatchesPrimary || locked}
              title={locked ? undefined : browseSubmitDisabledReason}
            >
              {t('打开项目', 'Open project')}
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              busy={cloning}
              disabled={!canSubmitClone || locked}
              title={locked ? undefined : cloneSubmitDisabledReason}
            >
              {cloning ? t('正在克隆…', 'Cloning…') : t('克隆', 'Clone')}
            </Button>
          )}
        </>
      }
    >
      {isBrowse ? (
        <div className="stack">
          <div className="field">
            <label className="project-field-label" htmlFor={primaryInputId}>
              {t('项目文件夹', 'Project folder')}
            </label>
            <div className="project-path-row">
              <input
                id={primaryInputId}
                className="input mono"
                value={root}
                onChange={(event) => setRoot(event.target.value)}
                placeholder="D:\Projects\my-project"
                autoFocus
                disabled={locked}
              />
              {picker.flag === true ? (
                <Button
                  iconOnly
                  icon="folder"
                  busy={action.busy === 'browse'}
                  disabled={locked}
                  title={t('选择文件夹', 'Choose folder')}
                  onClick={() => void browsePrimary()}
                >
                  {t('选择文件夹', 'Choose folder')}
                </Button>
              ) : null}
            </div>
            {trimmedRoot && !absolute ? (
              <span className="err">{t('请输入文件夹的完整路径', 'Enter the full folder path')}</span>
            ) : null}
            {picker.flag !== true ? <PickerStatusHint loading={picker.loading} error={picker.error} /> : null}
          </div>

          <Field
            label={
              <span className="project-extra-label">
                <span>{t('附加文件夹（可选）', 'Additional folders (optional)')}</span>
                <span className="project-extra-count">
                  {extraRoots.length}/{MAX_EXTRA_ROOTS}
                </span>
              </span>
            }
            group
            error={
              extraError ??
              (extraMatchesPrimary
                ? t('附加列表中包含与主文件夹重复的路径，请先移除', 'Remove the duplicate entry matching the primary folder')
                : undefined)
            }
            hint={t(
              'Agent 可以同时读写附加文件夹。最多可添加 15 个，创建后也可在「仓库与文件夹」中随时增删。',
              'Agents can also read and write additional folders (up to 15). You can manage them later in Repositories & folders.',
            )}
          >
            {extraRoots.length > 0 ? (
              <ul className="project-extra-list" aria-label={t('已添加的附加文件夹', 'Added additional folders')}>
                {extraRoots.map((item, index) => {
                  const collides = Boolean(primaryKey && normalizePathKey(item) === primaryKey);
                  return (
                    <li
                      key={`${normalizePathKey(item)}-${index}`}
                      className="project-extra-item"
                      data-conflict={collides ? '1' : undefined}
                    >
                      <span className="project-extra-icon" aria-hidden="true">
                        <Icon name="folder" size={14} />
                      </span>
                      <span className="project-extra-text">
                        <strong>{folderName(item) || item}</strong>
                        <span className="mono" title={item}>
                          {item}
                        </span>
                      </span>
                      <Button
                        small
                        variant="quiet"
                        iconOnly
                        icon="trash"
                        disabled={locked}
                        title={t('移除此附加文件夹', 'Remove this additional folder')}
                        onClick={() => {
                          setExtraRoots((prev) => prev.filter((_, i) => i !== index));
                          setExtraError(null);
                        }}
                      >
                        {t('移除', 'Remove')}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            <div className="project-path-row">
              <input
                className="input mono"
                aria-label={t('附加文件夹路径', 'Additional folder path')}
                value={extraDraft}
                onChange={(event) => {
                  setExtraDraft(event.target.value);
                  if (extraError) setExtraError(null);
                }}
                onKeyDown={onExtraKeyDown}
                placeholder={
                  atLimit
                    ? t('已达到 15 个附加文件夹上限', 'Maximum of 15 additional folders reached')
                    : t('输入附加文件夹完整路径后点击添加', 'Enter a full folder path and click Add')
                }
                disabled={locked || atLimit}
              />
              {picker.flag === true ? (
                <Button
                  iconOnly
                  icon="folder"
                  busy={action.busy === 'browse-extra'}
                  disabled={locked || atLimit}
                  title={
                    atLimit
                      ? t('最多可添加 15 个附加文件夹', 'Up to 15 additional folders can be added')
                      : t('浏览并添加附加文件夹', 'Browse and add an additional folder')
                  }
                  onClick={() => void browseExtra()}
                >
                  {t('选择附加文件夹', 'Choose additional folder')}
                </Button>
              ) : null}
              <Button
                variant="quiet"
                icon="plus"
                disabled={locked || atLimit || !extraDraft.trim()}
                title={
                  atLimit
                    ? t('最多可添加 15 个附加文件夹', 'Up to 15 additional folders can be added')
                    : !extraDraft.trim()
                      ? t('请先输入文件夹路径', 'Enter a folder path first')
                      : t('添加到附加文件夹列表', 'Add to additional folders list')
                }
                onClick={() => tryAddExtra(extraDraft)}
              >
                {t('添加', 'Add')}
              </Button>
            </div>
          </Field>

          <Field label={t('项目名称（可选）', 'Project name (optional)')}>
            <input
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder={folderName(root) || t('默认使用文件夹名称', 'Defaults to the folder name')}
              disabled={locked}
            />
          </Field>
        </div>
      ) : (
        <CloneFields
          url={cloneUrl}
          setUrl={setCloneUrl}
          parentDir={parentDir}
          setParentDir={setParentDir}
          directoryName={directoryName}
          setDirectoryName={setDirectoryName}
          projectName={cloneProjectName}
          setProjectName={setCloneProjectName}
          showProjectName
          disabled={locked}
          browsingParent={action.busy === 'browse-parent'}
          onBrowseParent={() => void browseParent()}
          pickerFlag={picker.flag}
          pickerLoading={picker.loading}
          pickerError={picker.error}
          cloning={cloning}
          autoFocusUrl
        />
      )}
      <ErrorNote error={action.error} onDismiss={action.clear} />
    </Dialog>
  );
}
