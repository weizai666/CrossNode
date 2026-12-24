import { useEffect, useState, type KeyboardEvent } from 'react';
import { read } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import { t, useLocale } from './lib-i18n.ts';
import {
  MAX_EXTRA_ROOTS,
  addProjectRoot,
  extraRootCountOf,
  folderName,
  gitProviderLabel,
  gitRepoDisplayText,
  gitRepoWebUrl,
  normalizePathKey,
  projectRootsOf,
  removeProjectRoot,
} from './lib-project-roots.ts';
import type { Project, ProjectRootEntry } from './lib-types.ts';
import { ContextMenu, type ContextMenuItem } from './ui-context-menu.tsx';
import { isAbsolutePath } from './ui-forms.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Field, useAction } from './ui-kit.tsx';
import { CloneProjectDialog } from './ui-project-add.tsx';
import './styles-projects.css';

function RootCard({
  entry,
  busy,
  removing,
  onRemove,
}: {
  entry: ProjectRootEntry;
  busy: boolean;
  removing: boolean;
  onRemove: (path: string) => void;
}) {
  useLocale();
  const title = folderName(entry.path) || entry.path;
  const git = entry.git;
  const isMissing = entry.missing === true;
  const repoText = git ? gitRepoDisplayText(git) : null;
  const webUrl = git ? gitRepoWebUrl(git) : null;

  return (
    <article
      className="project-root-card"
      data-primary={entry.primary ? '1' : undefined}
      data-missing={isMissing ? '1' : undefined}
    >
      <span
        className="project-root-icon"
        data-git={!isMissing && git ? '1' : undefined}
        data-missing={isMissing ? '1' : undefined}
        aria-hidden="true"
      >
        <Icon name={isMissing ? 'alert' : git ? 'branch' : 'folder'} size={18} />
      </span>
      <div className="project-root-info">
        <div className="project-root-head">
          <h3 className="project-root-name">{title}</h3>
          {git ? (
            <span className="project-root-badge" data-kind="git">
              Git
            </span>
          ) : null}
          {entry.primary ? (
            <span className="project-root-badge" data-kind="primary">
              {t('初始', 'Primary')}
            </span>
          ) : null}
          {isMissing ? (
            <span className="project-root-badge" data-kind="missing">
              {t('已丢失', 'Missing')}
            </span>
          ) : null}
        </div>
        {git ? (
          <div className="project-root-git">
            <Icon name="globe" size={13} className="project-root-git-globe" />
            <span className="project-root-provider">{gitProviderLabel(git.provider)}</span>
            {repoText ? (
              <>
                <span className="project-root-sep" aria-hidden="true">
                  ·
                </span>
                {webUrl ? (
                  <a
                    className="project-root-repo-link"
                    href={webUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={webUrl}
                  >
                    <span>{repoText}</span>
                    <Icon name="external" size={13} />
                  </a>
                ) : (
                  <span className="project-root-repo-text">{repoText}</span>
                )}
              </>
            ) : (
              <>
                <span className="project-root-sep" aria-hidden="true">
                  ·
                </span>
                <span className="project-root-repo-muted">
                  {t('本地 Git 仓库', 'Local Git repository')}
                </span>
              </>
            )}
          </div>
        ) : null}
        <p className="project-root-path mono" title={entry.path}>
          {entry.path}
        </p>
      </div>
      <div className="project-root-actions">
        <Button
          small
          variant="quiet"
          iconOnly
          icon="trash"
          className="project-root-delete"
          busy={removing}
          disabled={entry.primary || busy}
          title={
            entry.primary
              ? t('主文件夹不可移除', 'Primary folder cannot be removed')
              : isMissing
                ? t('从项目中移除此已丢失的文件夹', 'Remove this missing folder from the project')
                : t('从项目中移除此文件夹（不会删除磁盘文件）', 'Remove this folder from the project (keeps files on disk)')
          }
          onClick={() => {
            if (!entry.primary) onRemove(entry.path);
          }}
        >
          {entry.primary
            ? t('主文件夹不可移除', 'Primary folder cannot be removed')
            : t('移除文件夹：', 'Remove folder: ') + title}
        </Button>
      </div>
    </article>
  );
}

export function ProjectRootsDialog({
  project,
  onClose,
  onUpdated,
}: {
  project: Project;
  onClose: () => void;
  onUpdated: (project: Project) => void;
}) {
  useLocale();
  const action = useAction();
  const picker = useFeature('local_file_picker');
  const [current, setCurrent] = useState<Project>(project);
  const [addMenu, setAddMenu] = useState<{
    anchor: { x: number; y: number };
    align: 'start' | 'end';
    origin: HTMLButtonElement;
  } | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [cloneOpen, setCloneOpen] = useState(false);

  useEffect(() => {
    setCurrent(project);
  }, [project]);

  const roots = projectRootsOf(current);
  const extraCount = extraRootCountOf(current);
  const gitCount = roots.filter((item) => item.git !== null).length;
  const atLimit = extraCount >= MAX_EXTRA_ROOTS;
  const busy = !!action.busy;

  const applyUpdated = (updated: Project | undefined) => {
    if (!updated) return;
    setCurrent(updated);
    onUpdated(updated);
  };

  const commitAddRoot = async (rootPath: string): Promise<'ok' | 'validation' | 'rpc_error'> => {
    const trimmed = rootPath.trim();
    if (!trimmed) return 'validation';
    if (!isAbsolutePath(trimmed)) {
      setManualError(t('请输入文件夹的完整路径', 'Enter the full folder path'));
      return 'validation';
    }
    const key = normalizePathKey(trimmed);
    if (roots.some((item) => normalizePathKey(item.path) === key)) {
      setManualError(t('该文件夹已关联到此项目', 'This folder is already linked to this project'));
      return 'validation';
    }
    if (atLimit) {
      setManualError(
        t('最多可添加 {0} 个附加文件夹', 'You can add up to {0} additional folders', { 0: MAX_EXTRA_ROOTS }),
      );
      return 'validation';
    }
    setManualError(null);
    const updated = await action.run(
      'add-root',
      () =>
        addProjectRoot(
          { project_id: current.id, root: trimmed },
          t('添加文件夹 ', 'Add folder ') + (folderName(trimmed) || trimmed),
        ),
      t('已添加附加文件夹', 'Additional folder added'),
    );
    if (updated) {
      applyUpdated(updated);
      setManualPath('');
      setManualOpen(false);
      return 'ok';
    }
    return 'rpc_error';
  };

  const handleBrowseFolder = async () => {
    if (busy || atLimit) return;
    if (picker.flag !== true) {
      setManualOpen(true);
      setManualError(null);
      return;
    }
    const selected = await action.run('browse-root', () => read('system.select_file', { kind: 'directory' }));
    if (!selected) {
      // If picker failed, expose the manual input form so the user still has an immediate path forward.
      setManualOpen(true);
      return;
    }
    if (!selected.cancelled && selected.path) {
      const outcome = await commitAddRoot(selected.path);
      if (outcome === 'validation') {
        setManualPath(selected.path);
        setManualOpen(true);
      }
    }
  };

  const handleBrowseIntoManual = async () => {
    if (busy || atLimit) return;
    const selected = await action.run('browse-manual', () => read('system.select_file', { kind: 'directory' }));
    if (selected && !selected.cancelled && selected.path) {
      setManualPath(selected.path);
      setManualError(null);
    }
  };

  const handleRemoveRoot = async (rootPath: string) => {
    if (busy) return;
    const updated = await action.run(
      'remove:' + rootPath,
      () =>
        removeProjectRoot(
          { project_id: current.id, root: rootPath },
          t('移除文件夹 ', 'Remove folder ') + (folderName(rootPath) || rootPath),
        ),
      t('已移除附加文件夹', 'Additional folder removed'),
    );
    if (updated) applyUpdated(updated);
  };

  const onManualKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (manualPath.trim()) void commitAddRoot(manualPath);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      setManualOpen(false);
      setManualError(null);
    }
  };

  if (cloneOpen) {
    return (
      <CloneProjectDialog
        project={current}
        onClose={() => setCloneOpen(false)}
        onDone={(updated) => {
          setCloneOpen(false);
          applyUpdated(updated);
        }}
      />
    );
  }

  const countLabel =
    gitCount === roots.length && gitCount > 0
      ? t('{0} 个仓库', gitCount === 1 ? '{0} repository' : '{0} repositories', { 0: gitCount })
      : gitCount > 0
        ? t('{0} 个文件夹 · {1} 个 Git 仓库', '{0} folders · {1} Git repos', {
            0: roots.length,
            1: gitCount,
          })
        : t('{0} 个文件夹', roots.length === 1 ? '{0} folder' : '{0} folders', { 0: roots.length });

  const addMenuGroups: ContextMenuItem[][] = [
    [
      {
        id: 'browse-folder',
        label: t('浏览文件夹…', 'Browse folder…'),
        icon: <Icon name="folder" size={16} />,
        onSelect: () => void handleBrowseFolder(),
      },
      {
        id: 'clone-url',
        label: t('从 URL 克隆…', 'Clone from URL…'),
        icon: <Icon name="globe" size={16} />,
        onSelect: () => {
          action.clear();
          setManualOpen(false);
          setManualError(null);
          setCloneOpen(true);
        },
      },
    ],
    ...(picker.flag === true
      ? [
          [
            {
              id: 'manual-path',
              label: t('输入文件夹路径…', 'Enter folder path…'),
              icon: <Icon name="rename" size={16} />,
              onSelect: () => {
                setManualOpen(true);
                setManualError(null);
              },
            },
          ],
        ]
      : []),
  ];

  return (
    <Dialog
      open
      wide
      className="project-roots-dialog"
      title={t('仓库与文件夹', 'Repositories & folders')}
      description={`${current.name} · ${countLabel}`}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <span className="grow project-roots-footer-note">
            {t('移除文件夹不会删除磁盘上的文件。', 'Removing a folder does not delete files on disk.')}
          </span>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t('关闭', 'Close')}
          </Button>
        </>
      }
    >
      <div className="project-roots-toolbar">
        <div className="project-roots-toolbar-copy">
          <div className="project-roots-toolbar-title">
            <strong>{t('仓库与文件夹', 'Repositories & folders')}</strong>
            <span className="project-extra-count" title={t('附加文件夹上限', 'Additional folder limit')}>
              {t('附加 {0}/{1}', 'Extra {0}/{1}', { 0: extraCount, 1: MAX_EXTRA_ROOTS })}
            </span>
          </div>
          <p>
            {t(
              'Agent 可以读写以下文件夹中的文件。附加文件夹与主文件夹权限相同。',
              'Agents can read and write files in these folders. Additional folders share the same permissions as the primary folder.',
            )}
          </p>
        </div>
        <Button
          variant="primary"
          small
          icon="plus"
          className="project-add-trigger"
          busy={action.busy === 'add-root' || action.busy === 'browse-root'}
          disabled={busy || atLimit}
          title={
            atLimit
              ? t('已达到 15 个附加文件夹上限', 'Maximum of 15 additional folders reached')
              : t('添加仓库或文件夹', 'Add repository or folder')
          }
          aria-haspopup="menu"
          aria-expanded={!!addMenu}
          onClick={(event) => {
            event.stopPropagation();
            if (addMenu) {
              setAddMenu(null);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            const toolbarRect = event.currentTarget.closest('.project-roots-toolbar')?.getBoundingClientRect();
            const alignEnd = !toolbarRect || rect.left - toolbarRect.left >= toolbarRect.right - rect.right;
            setAddMenu({
              anchor: { x: alignEnd ? rect.right : rect.left, y: rect.bottom + 4 },
              align: alignEnd ? 'end' : 'start',
              origin: event.currentTarget,
            });
          }}
        >
          <span>{t('添加', 'Add')}</span>
          <Icon name="chev" size={13} className="project-add-trigger-chev" />
        </Button>
      </div>

      {manualOpen ? (
        <div className="project-roots-inline-add">
          <Field
            label={t('添加本地文件夹', 'Add local folder')}
            group
            error={manualError ?? undefined}
            hint={
              picker.error
                ? t(
                    '暂时无法使用系统文件夹选择器，请直接输入完整路径。',
                    'System folder picker is unavailable; enter the full path directly.',
                  )
                : picker.loading
                  ? t('正在检测系统文件夹选择器，也可以直接输入完整路径。', 'Checking system folder picker; you can also enter the full path directly.')
                  : undefined
            }
          >
            <div className="project-path-row">
              <input
                className="input mono"
                aria-label={t('本地文件夹完整路径', 'Full local folder path')}
                value={manualPath}
                onChange={(event) => {
                  setManualPath(event.target.value);
                  if (manualError) setManualError(null);
                }}
                onKeyDown={onManualKeyDown}
                placeholder="D:\Projects\another-repo"
                autoFocus
                disabled={busy}
              />
              {picker.flag === true ? (
                <Button
                  iconOnly
                  icon="folder"
                  busy={action.busy === 'browse-manual'}
                  disabled={busy}
                  title={t('选择文件夹', 'Choose folder')}
                  onClick={() => void handleBrowseIntoManual()}
                >
                  {t('选择文件夹', 'Choose folder')}
                </Button>
              ) : null}
              <Button
                variant="primary"
                small
                busy={action.busy === 'add-root'}
                disabled={busy || !manualPath.trim()}
                title={!manualPath.trim() ? t('请先输入文件夹完整路径', 'Enter a full folder path first') : undefined}
                onClick={() => void commitAddRoot(manualPath)}
              >
                {t('添加', 'Add')}
              </Button>
              <Button
                variant="quiet"
                small
                disabled={busy}
                onClick={() => {
                  setManualOpen(false);
                  setManualError(null);
                }}
              >
                {t('取消', 'Cancel')}
              </Button>
            </div>
          </Field>
        </div>
      ) : null}

      <ErrorNote error={action.error} onDismiss={action.clear} />

      <div className="project-roots-list" role="list" aria-label={t('已关联的仓库与文件夹', 'Linked repositories and folders')}>
        {roots.map((entry) => (
          <div key={entry.path} role="listitem">
            <RootCard
              entry={entry}
              busy={busy}
              removing={action.busy === 'remove:' + entry.path}
              onRemove={(rootPath) => void handleRemoveRoot(rootPath)}
            />
          </div>
        ))}
      </div>

      {addMenu ? (
        <ContextMenu
          anchor={addMenu.anchor}
          align={addMenu.align}
          label={t('添加仓库或文件夹', 'Add repository or folder')}
          returnFocus={addMenu.origin}
          onClose={() => setAddMenu(null)}
          groups={addMenuGroups}
        />
      ) : null}
    </Dialog>
  );
}
