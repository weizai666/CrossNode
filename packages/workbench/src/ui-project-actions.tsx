import { useEffect, useId, useRef, useState } from 'react';
import { mutate, toApiError, type ApiError } from './lib-api.ts';
import { t, useLocale } from './lib-i18n.ts';
import type { Project, ProjectSandboxMode } from './lib-types.ts';
import { ContextMenu } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Field, Notice, Select, useAction } from './ui-kit.tsx';
import './styles-projects.css';

export type ProjectAction = 'open' | 'roots' | 'settings' | 'remove';

type SandboxModeOption = '' | ProjectSandboxMode;

function normalizeSandboxMode(mode: Project['sandbox_mode']): SandboxModeOption {
  return mode === 'unrestricted' ||
    mode === 'host_contained' ||
    mode === 'workspace_sandbox' ||
    mode === 'strict_offline'
    ? mode
    : '';
}

function sandboxModeHint(mode: SandboxModeOption): string | undefined {
  switch (mode) {
    case 'unrestricted':
      return undefined;
    case 'host_contained':
      return t(
        '命令以宿主机进程约束方式运行（Swarm 成员同样生效）；可避免 Windows 下 esbuild、node --test 或 Playwright 报 spawn EPERM，工作区外写保护与敏感路径限制保留。',
        'Commands run with host process containment (including Swarm workers); avoids Windows spawn EPERM for esbuild, node --test, and Playwright while keeping external write and sensitive-path protections active.',
      );
    case 'workspace_sandbox':
      return t(
        '命令在工作区受限令牌/沙箱内运行（Swarm 成员同样生效），限制写入工作区外路径，敏感路径与凭据保护保留。',
        'Commands run inside a workspace-restricted token/sandbox (including Swarm workers), restricting writes outside the workspace while keeping sensitive-path and credential protections active.',
      );
    case 'strict_offline':
      return t(
        '命令在严格离线沙箱内运行（Swarm 成员同样生效），隔离网络并限制写入工作区外路径，敏感路径与凭据保护保留。',
        'Commands run inside a strict offline sandbox (including Swarm workers), isolating network access and external writes while keeping sensitive-path and credential protections active.',
      );
    default:
      return t(
        '按会话权限自动选择：会话完全访问使用宿主隔离，其余使用工作区受限令牌。Windows 下若 esbuild、node --test 或 Playwright 报 spawn EPERM，可切换为「宿主隔离 (host_contained)」（Swarm 成员同样生效，工作区外写保护保留）。',
        'Selected automatically per session: host_contained in full-access sessions, workspace_sandbox otherwise. On Windows, switch to Host contained if esbuild, node --test, or Playwright hits spawn EPERM (applies to Swarm workers; external write protections remain active).',
      );
  }
}

export function ProjectRowMenu({ project, onAction, disabled, onOpenChange, onBack, hideOpen }: {
  project: Project;
  /** Sidebar folders open projects automatically, so they omit the explicit open item. */
  hideOpen?: boolean;
  onAction: (project: Project, action: ProjectAction) => void;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  onBack?: () => void;
}) {
  useLocale();
  const [menu, setMenu] = useState<{ anchor: { x: number; y: number }; origin: HTMLButtonElement } | null>(null);
  const notify = useRef(onOpenChange);
  notify.current = onOpenChange;
  useEffect(() => () => notify.current?.(false), []);
  const close = () => { setMenu(null); notify.current?.(false); };
  const open = (origin: HTMLButtonElement) => {
    const rect = origin.getBoundingClientRect();
    notify.current?.(true);
    setMenu({ anchor: { x: rect.right, y: rect.bottom + 4 }, origin });
  };
  return <>
    <button type="button" className="project-more" disabled={disabled}
      aria-label={t('项目操作：', 'Project actions: ') + project.name} title={t('项目操作', 'Project actions')}
      aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => { event.stopPropagation(); if (menu) close(); else open(event.currentTarget); }}
      onKeyDown={event => {
        if (['Enter', ' '].includes(event.key)) event.stopPropagation();
        if (['ArrowDown', 'ArrowUp', 'ContextMenu'].includes(event.key) || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault(); event.stopPropagation(); open(event.currentTarget);
        } else if (event.key === 'ArrowLeft' && onBack) {
          event.preventDefault(); event.stopPropagation(); onBack();
        }
      }}>
      <Icon name="more" size={16} />
    </button>
    {menu && <ContextMenu anchor={menu.anchor} label={t('项目操作：', 'Project actions: ') + project.name}
      returnFocus={menu.origin} onClose={close} groups={[
        [
          ...(project.open || hideOpen
            ? []
            : [{ id: 'open', label: t('打开项目', 'Open project'),
                icon: <Icon name="play" size={16}/>, onSelect: () => onAction(project, 'open') }]),
          { id: 'roots', label: t('仓库与文件夹…', 'Repositories & folders…'),
            icon: <Icon name="folder" size={16}/>, onSelect: () => onAction(project, 'roots') },
          { id: 'settings', label: t('项目设置…', 'Project settings…'),
            icon: <Icon name="system" size={16}/>, onSelect: () => onAction(project, 'settings') },
        ],
        [{ id: 'remove', label: t('移除项目…', 'Remove project…'), danger: true,
          icon: <Icon name="trash" size={16}/>, onSelect: () => onAction(project, 'remove') }],
      ]}/>}
  </>;
}

export function ProjectActionDialog({ project, onClose, onStart, onSuccess, onFailure }: {
  project: Project;
  onClose: () => void;
  onStart?: (project: Project) => void;
  onSuccess: (project: Project) => void;
  onFailure?: (project: Project, error: ApiError) => void;
}) {
  useLocale();
  const action = useAction();
  const submit = async () => {
    if (action.busy || action.error?.uncertain) return;
    let failure: ApiError | undefined;
    onStart?.(project);
    const result = await action.run('remove', async () => {
      try {
        return await mutate('projects.remove', { project_id: project.id }, t('移除项目 ', 'Remove project ') + project.name);
      } catch (caught) { failure = toApiError(caught, null, true); throw failure; }
    }, t('项目已移除', 'Project removed'));
    if (result) onSuccess(project);
    else if (failure) onFailure?.(project, failure);
  };
  return <Dialog open title={t('移除项目？', 'Remove project?')}
    onClose={() => { if (!action.busy) onClose(); }} onSubmit={() => void submit()}
    footer={<>
      <Button variant="quiet" disabled={!!action.busy} onClick={onClose}>{t('取消', 'Cancel')}</Button>
      <Button type="submit" variant="danger" busy={!!action.busy} disabled={!!action.busy || !!action.error?.uncertain}>
        {t('移除项目', 'Remove project')}
      </Button>
    </>}>
    <div className="project-action-target"><strong>{project.name}</strong><span className="mono">{project.root}</span></div>
    <p>{t('仅从项目列表中移除，文件和历史记录都会保留。再次打开此文件夹即可恢复。', 'Remove this project from the list. Files and history are preserved. Open this folder again to restore it.')}</p>
    <ErrorNote error={action.error} title={action.error?.code === 'BUSY'
      ? t('请先结束此项目运行中的会话、命令或服务', 'Finish this project’s running chats, commands, or services first')
      : undefined}/>
  </Dialog>;
}

export function ProjectSettingsDialog({ project, onClose, onSaved }: {
  project: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  useLocale();
  const action = useAction();
  const sandboxHelpId = useId();
  const envHintId = useId();
  const [sandboxMode, setSandboxMode] = useState<SandboxModeOption>(() => normalizeSandboxMode(project.sandbox_mode));
  const [allowEnv, setAllowEnv] = useState<boolean>(() => Boolean(project.allow_project_env_files));
  const isUnrestricted = sandboxMode === 'unrestricted';
  const modeHint = sandboxModeHint(sandboxMode);
  const envHint = isUnrestricted
    ? t(
        '已由「完全访问」覆盖，可直接访问宿主机任意 .env 及敏感文件。',
        'Covered by Full access — direct access to any host .env and sensitive files is already enabled.',
      )
    : t(
        '默认屏蔽 .env*（仅放行 .env.example 等模板）；开启后仅限当前项目内直接访问，仍不出现在批量搜索中，项目外凭据与私钥始终屏蔽。',
        'Blocked by default (templates like .env.example remain allowed). When enabled, applies only to direct access inside this project; bulk search, external credentials, and private keys stay protected.',
      );
  const submit = async () => {
    if (action.busy) return;
    const nextSandboxMode: ProjectSandboxMode | null = sandboxMode || null;
    const payload = {
      project_id: project.id,
      sandbox_mode: nextSandboxMode,
      allow_project_env_files: allowEnv,
    };
    let saved: Project | undefined;
    await action.run('settings', async () => {
      const updated: unknown = await mutate(
        'projects.update_settings',
        payload,
        t('更新项目设置 ', 'Update project settings ') + project.name,
      );
      const fallback: Project = {
        ...project,
        sandbox_mode: nextSandboxMode,
        allow_project_env_files: allowEnv,
      };
      saved = updated && typeof updated === 'object'
        ? { ...fallback, ...(updated as Partial<Project>) }
        : fallback;
      return saved;
    }, t('项目设置已保存', 'Project settings saved'));
    if (saved) {
      onSaved(saved);
      onClose();
    }
  };
  return <Dialog open title={t('项目设置', 'Project settings')}
    description={t('配置当前项目的命令沙箱与敏感文件访问策略。', 'Configure command sandbox and sensitive file access for this project.')}
    onClose={() => { if (!action.busy) onClose(); }} onSubmit={() => void submit()}
    footer={<>
      <Button variant="quiet" disabled={!!action.busy} onClick={onClose}>{t('取消', 'Cancel')}</Button>
      <Button type="submit" variant="primary" busy={!!action.busy} disabled={!!action.busy}>
        {t('保存设置', 'Save settings')}
      </Button>
    </>}>
    <div className="project-action-target"><strong>{project.name}</strong><span className="mono">{project.root}</span></div>
    <div className="project-settings-sandbox">
      <Field
        label={t('命令执行沙箱', 'Command execution sandbox')}
        hint={modeHint ? <span id={sandboxHelpId}>{modeHint}</span> : undefined}
      >
        <Select
          className="select"
          value={sandboxMode}
          disabled={!!action.busy}
          aria-describedby={sandboxHelpId}
          onChange={event => setSandboxMode(event.target.value as SandboxModeOption)}
        >
          <option value="">{t('自动（默认：会话完全访问用宿主隔离，其余用工作区沙箱）', 'Auto (host_contained in full-access sessions, workspace_sandbox otherwise)')}</option>
          <option value="unrestricted">{t('完全访问 (unrestricted)', 'Full access (unrestricted)')}</option>
          <option value="host_contained">{t('宿主隔离 (host_contained)', 'Host contained (host_contained)')}</option>
          <option value="workspace_sandbox">{t('工作区受限令牌 (workspace_sandbox)', 'Workspace sandbox (workspace_sandbox)')}</option>
          <option value="strict_offline">{t('严格离线沙箱 (strict_offline)', 'Strict offline (strict_offline)')}</option>
        </Select>
      </Field>
      {isUnrestricted ? (
        <div id={sandboxHelpId} className="project-settings-risk" aria-live="polite">
          <Notice
            tone="wait"
            title={t('完全访问生效范围与风险', 'Full access scope and risk')}
          >
            <p className="project-settings-risk-text">
              {t(
                '允许访问与执行宿主机任意位置文件，解除命令沙箱、环境变量裁剪与敏感路径限制；非只读会话与 Swarm Worker 免审批直通，本地原生 Agent 同步无沙箱运行。',
                'Allows accessing and running files anywhere on the host, lifting command sandboxing, environment trimming, and sensitive-path restrictions. Non-read-only sessions and Swarm workers bypass external-write approval, and local native agents run unsandboxed.',
              )}
            </p>
            <p className="project-settings-risk-note">
              {t(
                '仍保留保护：read_only / plan 回合保持只读；Crossnode 自身状态目录（state_dir）保留防误毁保护。',
                'Retained protections: read_only / plan turns remain read-only, and Crossnode’s own state directory (state_dir) stays protected.',
              )}
            </p>
          </Notice>
        </div>
      ) : null}
    </div>
    <div className="project-settings-env" data-overridden={isUnrestricted ? '1' : undefined}>
      <Field
        label={t('允许访问项目内 .env 文件', 'Allow project .env files')}
        group
        hint={<span id={envHintId}>{envHint}</span>}
      >
        <label
          className={`check project-settings-check${isUnrestricted ? ' is-disabled' : ''}`}
          data-disabled={isUnrestricted ? '1' : undefined}
          title={
            isUnrestricted
              ? t(
                  '已由「完全访问」覆盖；切回其他模式后恢复可编辑并保留原勾选状态。',
                  'Covered by Full access; switch back to another mode to edit (previous selection is preserved).',
                )
              : undefined
          }
        >
          <input
            type="checkbox"
            checked={allowEnv}
            disabled={!!action.busy || isUnrestricted}
            aria-describedby={envHintId}
            onChange={event => setAllowEnv(event.target.checked)}
          />
          <span>{t('允许 Agent 读写当前项目内的 .env* 文件', 'Allow agents to read and edit project .env* files')}</span>
        </label>
      </Field>
    </div>
    <ErrorNote error={action.error} onDismiss={action.clear} />
  </Dialog>;
}
