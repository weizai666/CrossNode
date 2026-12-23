import { useLocale, t } from './lib-i18n.ts';
import { useState } from 'react';
import { mutate } from './lib-api.ts';
import { extraRootCountOf, projectRootsOf } from './lib-project-roots.ts';
import type { Project } from './lib-types.ts';
import { Pebble } from './ui-avatar.tsx';
import { useProjectColors } from './lib-project-colors.ts';
import { Icon } from './ui-icons.tsx';
import { Button, Empty, ErrorNote, useAction } from './ui-kit.tsx';
import { useApp } from './view-shell.tsx';
import { useScratchChat } from './ui-scratch-chat.ts';
import { ProjectActionDialog, ProjectRowMenu, ProjectSettingsDialog, type ProjectAction } from './ui-project-actions.tsx';
import { AddProjectMenuButton, OpenProjectDialog, type AddProjectMode } from './ui-project-add.tsx';
import { ProjectRootsDialog } from './ui-project-roots.tsx';
import './styles-projects.css';

export function ProjectsView() {
  useLocale();
  const { projects, project, route, go, reloadProjects, projectLifecycle } = useApp();
  const projectColors = useProjectColors(projects);
  const action = useAction();
  const scratch = useScratchChat();
  const [management, setManagement] = useState<Project | null>(null);
  const [settingsProject, setSettingsProject] = useState<Project | null>(null);
  const [rootsTarget, setRootsTarget] = useState<Project | null>(null);

  const openMode: AddProjectMode | null =
    route.item === 'new' ? 'browse' : route.item === 'clone' ? 'clone' : null;
  const openAddDialog = (mode: AddProjectMode) =>
    go({ view: 'projects', item: mode === 'clone' ? 'clone' : 'new' });

  const rootsProject = rootsTarget
    ? (projects.find((item) => item.id === rootsTarget.id) ?? rootsTarget)
    : null;

  const enter = async (target: Project) => {
    if (action.busy) return;
    if (!target.open) {
      const opened = await action.run(
        target.id,
        () => mutate('projects.open', { project_id: target.id }, t('打开项目 ', 'Open project ') + target.name),
        t('项目已打开', 'Project opened'),
      );
      if (!opened) return;
      projectLifecycle?.restored(target.id);
      reloadProjects();
    }
    go({ project: target.id, view: 'sessions', item: null });
  };

  const manage = (target: Project, kind: ProjectAction) => {
    if (kind === 'open') {
      void enter(target);
      return;
    }
    if (kind === 'roots') {
      setRootsTarget(target);
      return;
    }
    if (kind === 'settings') {
      setSettingsProject(target);
      return;
    }
    setManagement(target);
  };

  const managed = (target: Project) => {
    setManagement(null);
    if (projectLifecycle) {
      projectLifecycle.removed(target.id);
      return;
    }
    reloadProjects();
    if (target.id === project?.id) {
      go({
        project: projects.find((item) => item.id !== target.id && item.open)?.id ?? null,
        view: 'projects',
        item: null,
      });
    }
  };

  const modalOpen = !!management || !!settingsProject || !!rootsProject;

  return (
    <div className="page projects-page">
      <header className="page-head">
        <div className="titles">
          <h1 className="h1">{t('项目管理', 'Projects')}</h1>
          <p className="lede">
            {projects.length}
            {t('个项目', ' projects')}
          </p>
        </div>
        <AddProjectMenuButton onSelect={openAddDialog} disabled={!!action.busy} />
      </header>
      <ErrorNote error={action.error} />
      {projects.length ? (
        <section className="project-catalog" aria-label={t('项目列表', 'Project list')}>
          {projects.map((target) => {
            const extraCount = extraRootCountOf(target);
            const allRootPaths = extraCount > 0 ? projectRootsOf(target).map((item) => item.path).join('\n') : target.root;
            return (
              <article
                className="project-catalog-item"
                key={target.id}
                aria-label={target.name}
                data-current={target.id === project?.id || undefined}
              >
                <span className="project-catalog-avatar" aria-hidden="true">
                  <Pebble
                    seedId={target.id}
                    tone={projectColors[target.id]}
                    state={target.open ? 'standby' : 'paused'}
                    size={40}
                  />
                </span>
                <div className="project-catalog-info">
                  <div className="project-catalog-title">
                    <h2>{target.name}</h2>
                    {target.id === project?.id && <span className="tag">{t('当前项目', 'Current')}</span>}
                    {extraCount > 0 ? (
                      <button
                        type="button"
                        className="tag project-roots-tag"
                        title={
                          t('管理仓库与文件夹', 'Manage repositories & folders') + '\n' + allRootPaths
                        }
                        disabled={!!action.busy || modalOpen}
                        onClick={() => setRootsTarget(target)}
                      >
                        <Icon name="folder" size={12} />
                        <span>
                          {t(
                            '+{0} 个文件夹',
                            extraCount === 1 ? '+1 folder' : '+{0} folders',
                            { 0: extraCount },
                          )}
                        </span>
                      </button>
                    ) : null}
                  </div>
                  <p className="project-catalog-root mono" title={allRootPaths}>
                    {target.root}
                  </p>
                  <div className="project-catalog-meta">
                    <span>
                      {t('执行节点', 'Execution node ')}
                      <span className="mono">{target.node_id}</span>
                    </span>
                    <span className="project-catalog-status" data-open={target.open}>
                      <i aria-hidden="true" />
                      {target.open ? t('已打开', 'Open') : t('已关闭', 'Closed')}
                    </span>
                  </div>
                </div>
                <div className="project-catalog-actions">
                  <Button
                    small
                    variant={target.open ? 'quiet' : 'primary'}
                    icon={target.open ? 'chev' : 'play'}
                    busy={action.busy === target.id}
                    disabled={!!action.busy}
                    onClick={() => void enter(target)}
                  >
                    {target.open ? t('进入项目', 'Go to project') : t('打开项目', 'Open project')}
                  </Button>
                  <ProjectRowMenu
                    project={target}
                    onAction={manage}
                    disabled={!!action.busy || modalOpen}
                  />
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        <div className="panel pad">
          <Empty
            title={t('还没有项目', 'No projects yet')}
            action={
              <div className="row" style={{ justifyContent: 'center' }}>
                <AddProjectMenuButton onSelect={openAddDialog} />
                <Button busy={scratch.busy} disabled={!scratch.available} onClick={scratch.start}>
                  {t('直接开始对话', 'Start a chat')}
                </Button>
              </div>
            }
          >
            {t(
              '选择一个项目文件夹或从 Git URL 克隆仓库，开始工作；也可以不选文件夹，直接在「No folder」里聊。',
              'Choose a project folder or clone from a Git URL to get started, or start a chat without one in No folder.',
            )}
          </Empty>
          <ErrorNote error={scratch.error} />
        </div>
      )}
      {openMode ? (
        <OpenProjectDialog
          initialMode={openMode}
          onClose={() => go({ view: 'projects', item: null })}
          onDone={(id) => {
            projectLifecycle?.restored(id);
            reloadProjects();
            go({ project: id, view: 'sessions', item: null });
          }}
        />
      ) : null}
      {rootsProject ? (
        <ProjectRootsDialog
          key={rootsProject.id}
          project={rootsProject}
          onClose={() => setRootsTarget(null)}
          onUpdated={(updated) => {
            setRootsTarget(updated);
            reloadProjects();
          }}
        />
      ) : null}
      {management ? (
        <ProjectActionDialog
          key={management.id}
          project={management}
          onClose={() => setManagement(null)}
          onSuccess={managed}
          onStart={(target) => projectLifecycle?.removing(target.id)}
          onFailure={(target, error) => projectLifecycle?.removalFailed(target.id, error.uncertain)}
        />
      ) : null}
      {settingsProject ? (
        <ProjectSettingsDialog
          key={settingsProject.id}
          project={settingsProject}
          onClose={() => setSettingsProject(null)}
          onSaved={() => {
            setSettingsProject(null);
            reloadProjects();
          }}
        />
      ) : null}
    </div>
  );
}
