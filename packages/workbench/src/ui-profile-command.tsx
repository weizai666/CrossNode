import { useEffect, useRef, useState } from 'react';
import {
  buildCommandPreview,
  DEFAULT_PROVIDER_COMMAND,
  detectCustomArgOverrides,
  formatCustomArgs,
  isAntigravityBinaryName,
  isBareCommandName,
  normalizeCustomArgsForProvider,
  parseCustomArgs,
  validateCustomArgs,
} from '../../agent-host/src/agent-custom-args.ts';
import { mutate, type Params } from './lib-api.ts';
import { t as agentT, useLocale } from './lib-i18n.ts';
import type { NodeRecord, Profile } from './lib-types.ts';
import { isAbsolutePath } from './ui-forms.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, useAction } from './ui-kit.tsx';
import './styles-agent-form.css';

function nodeDefaultExecutable(
  provider: Profile['provider'],
  node?: NodeRecord | null,
): string | undefined {
  if (!node) return undefined;
  switch (provider) {
    case 'claude':
      return node.remote_claude;
    case 'codex':
      return node.remote_codex;
    case 'dsh':
      return node.remote_dsh;
    case 'minimax':
      return node.remote_minimax;
    case 'zcode':
      return node.remote_zcode;
    case 'grok':
      return node.remote_grok;
    case 'pi':
      return node.remote_pi;
    default:
      return undefined;
  }
}

export function validateCommandInput(
  provider: Profile['provider'],
  rawExecutable: string,
  _hasNodeWrapper = false,
): string | null {
  const trimmed = rawExecutable.trim();
  if (!trimmed) return null;
  if (!(isAbsolutePath(trimmed) || isBareCommandName(trimmed))) {
    return agentT(
      '命令请填写绝对路径或裸命令名，不要包含空格或参数',
      'Enter an absolute path or bare command name without spaces or flags',
    );
  }
  if (provider === 'antigravity' && !isAntigravityBinaryName(trimmed)) {
    return agentT(
      'Antigravity 命令必须为 agy（或 agy / agy.exe 的绝对路径）',
      'Antigravity command must be "agy" (or an absolute path to agy / agy.exe)',
    );
  }
  return null;
}

export function validateArgsText(
  provider: Profile['provider'],
  rawArgsText: string,
): {
  args: string[];
  error: string | null;
  overrides: ReturnType<typeof detectCustomArgOverrides>;
} {
  const parsed = parseCustomArgs(rawArgsText);
  if (!parsed.ok) {
    const localized =
      parsed.error === 'UNCLOSED_QUOTE'
        ? agentT('参数中存在未闭合的引号', 'Unclosed quote in custom arguments')
        : parsed.error === 'CONTROL_CHAR'
          ? agentT(
              '参数不能包含换行或控制字符',
              'Custom arguments cannot contain newlines or control characters',
            )
          : parsed.error === 'TOO_MANY_ARGS'
            ? agentT('自定义参数数量超出上限', 'Too many custom arguments')
            : agentT('单个参数长度超出上限', 'A custom argument exceeds the maximum length');
    return {
      args: [],
      error: localized,
      overrides: detectCustomArgOverrides(provider, []),
    };
  }
  const checked = validateCustomArgs(provider, parsed.args);
  if (!checked.valid) {
    let localized: string;
    if (checked.blockedArg === '--') {
      localized = agentT(
        '自定义参数不能包含 "--"（选项终止符），以免干扰受管启动参数',
        'Custom arguments cannot contain "--" (end-of-options separator)',
      );
    } else if (provider === 'antigravity') {
      localized =
        checked.blockedArg && !checked.blockedArg.startsWith('-')
          ? agentT(
              'Antigravity 必须以 "agy acp" 启动，不能在 acp 前添加或替换子命令 "{0}"',
              'Antigravity must run as "agy acp"; positional subcommand "{0}" is not allowed',
              { 0: checked.blockedArg },
            )
          : agentT(
              'Antigravity 不允许覆盖协议或隔离标志 "{0}"',
              'Antigravity does not allow overriding protocol or isolation flag "{0}"',
              { 0: checked.blockedArg ?? '' },
            );
    } else if (checked.blockedArg && !checked.blockedArg.startsWith('-')) {
      localized = agentT(
        '不允许添加或替换子命令 "{0}"',
        checked.reason ?? 'Positional subcommand "{0}" is not allowed',
        { 0: checked.blockedArg },
      );
    } else if (checked.blockedArg) {
      localized = agentT(
        '不允许覆盖受管协议或隔离标志 "{0}"',
        checked.reason ?? 'Disallowed protocol or isolation flag "{0}"',
        { 0: checked.blockedArg },
      );
    } else {
      localized = agentT(
        '自定义参数不符合要求',
        checked.reason ?? 'Invalid custom arguments',
      );
    }
    return {
      args: checked.normalized,
      error: localized,
      overrides: detectCustomArgOverrides(provider, checked.normalized),
    };
  }
  return {
    args: checked.normalized,
    error: null,
    overrides: detectCustomArgOverrides(provider, checked.normalized),
  };
}

export function ProfileCommandEditor({
  profile,
  node,
  onSaved,
}: {
  profile: Profile;
  node?: NodeRecord | null;
  onSaved: (updated?: Profile) => void;
}) {
  useLocale();
  const archived = !!profile.archived_at;
  const remote = profile.node_id !== 'local';
  const isAntigravity = profile.provider === 'antigravity';
  const hasNodeWrapper = profile.executable_args.length > 0;
  const nodeDefault = nodeDefaultExecutable(profile.provider, node);
  const action = useAction();

  const savedExecutable = profile.executable ?? '';
  const savedArgs = normalizeCustomArgsForProvider(profile.provider, profile.custom_args);
  const savedArgsText = formatCustomArgs(savedArgs);

  const [expanded, setExpanded] = useState(false);
  const [executable, setExecutable] = useState(savedExecutable);
  const [argsText, setArgsText] = useState(savedArgsText);
  const lastSyncRef = useRef(`${profile.id}:${profile.revision}`);

  useEffect(() => {
    const syncKey = `${profile.id}:${profile.revision}`;
    if (lastSyncRef.current !== syncKey) {
      lastSyncRef.current = syncKey;
      setExecutable(profile.executable ?? '');
      setArgsText(
        formatCustomArgs(normalizeCustomArgsForProvider(profile.provider, profile.custom_args)),
      );
    }
  }, [profile.id, profile.revision, profile.executable, profile.provider, profile.custom_args]);

  const cmdError = validateCommandInput(profile.provider, executable, hasNodeWrapper);
  const argsCheck = validateArgsText(profile.provider, argsText);
  const problem = cmdError ?? argsCheck.error;

  const previewCommand = buildCommandPreview({
    provider: profile.provider,
    executable: executable.trim() || nodeDefault || DEFAULT_PROVIDER_COMMAND[profile.provider],
    executable_args: profile.executable_args,
    custom_args: argsCheck.args,
  });

  const normalizedExec = executable.trim();
  const dirty =
    normalizedExec !== savedExecutable ||
    JSON.stringify(argsCheck.args) !== JSON.stringify(savedArgs);

  const resetExecutable =
    hasNodeWrapper && !isAntigravity
      ? savedExecutable
      : remote && nodeDefault
        ? ''
        : DEFAULT_PROVIDER_COMMAND[profile.provider];
  const canReset = normalizedExec !== resetExecutable || argsText.trim().length > 0;

  const handleReset = () => {
    setExecutable(resetExecutable);
    setArgsText('');
  };

  const handleSave = () => {
    if (archived || action.busy || problem || !dirty) return;
    const {
      revision: _revision,
      created_at: _created,
      updated_at: _updated,
      archived_at: _archived,
      executable: _oldExecutable,
      custom_args: _oldCustomArgs,
      ...base
    } = profile;
    const nextProfile: Params<'agent_profiles.update'>['profile'] = {
      ...base,
      ...(isAntigravity ? { executable_args: [] } : {}),
      ...(normalizedExec ? { executable: normalizedExec } : {}),
      ...(argsCheck.args.length ? { custom_args: argsCheck.args } : {}),
    };
    void action
      .run(
        'command',
        () =>
          mutate(
            'agent_profiles.update',
            { id: profile.id, expected_revision: profile.revision, profile: nextProfile },
            agentT('更新命令与参数', 'Update command and arguments'),
          ),
        agentT('已保存，新会话生效', 'Saved for new conversations'),
      )
      .then((result) => {
        if (result) onSaved(result);
      });
  };

  const hasOverrides =
    !isAntigravity &&
    (argsCheck.overrides.overridesPermission ||
      argsCheck.overrides.overridesModel ||
      argsCheck.overrides.overridesEffort);

  return (
    <section
      className="agents-cmd-card"
      data-expanded={expanded ? '1' : undefined}
      aria-label={agentT('命令与参数', 'Command and arguments')}
    >
      <button
        type="button"
        className="agents-cmd-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <Icon name="chev" size={13} className="agents-cmd-chev" />
        <span className="agents-cmd-head-copy">
          <span className="agents-cmd-title">
            {agentT('启动命令与参数', 'Launch command & arguments')}
          </span>
          <span className="agents-cmd-preview mono" title={previewCommand}>
            {previewCommand}
          </span>
        </span>
        {savedArgs.length > 0 ? (
          <span className="agents-cmd-badge">{agentT('已自定义', 'Custom')}</span>
        ) : null}
      </button>
      {expanded ? (
        <div className="agents-cmd-body">
          <div className="agents-cmd-field">
            <label className="agents-cmd-label" htmlFor={`cmd-exec-${profile.id}`}>
              {agentT('命令', 'Command')}
            </label>
            <input
              id={`cmd-exec-${profile.id}`}
              className="input mono"
              value={executable}
              disabled={archived || !!action.busy}
              onChange={(e) => setExecutable(e.target.value)}
              placeholder={
                isAntigravity
                  ? 'agy'
                  : remote && nodeDefault
                    ? agentT('留空继承节点默认路径', 'Leave blank to inherit node path')
                    : DEFAULT_PROVIDER_COMMAND[profile.provider]
              }
            />
          </div>
          <div className="agents-cmd-field">
            <label className="agents-cmd-label" htmlFor={`cmd-args-${profile.id}`}>
              {agentT('参数', 'Arguments')}
            </label>
            <div className="agents-cmd-args-row">
              {isAntigravity ? (
                <div className="agents-cmd-input-group">
                  <span
                    className="agents-cmd-prefix mono"
                    data-locked-prefix="acp"
                    title={agentT(
                      'Antigravity 固定子命令（不可修改）',
                      'Locked Antigravity subcommand',
                    )}
                  >
                    acp
                  </span>
                  <input
                    id={`cmd-args-${profile.id}`}
                    className="input mono agents-cmd-prefixed-input"
                    value={argsText}
                    disabled={archived || !!action.busy}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder={agentT(
                      '可选附加参数（例如 --agent default）',
                      'Optional extra flags (e.g. --agent default)',
                    )}
                  />
                </div>
              ) : (
                <input
                  id={`cmd-args-${profile.id}`}
                  className="input mono"
                  style={{ flex: 1, minWidth: 0 }}
                  value={argsText}
                  disabled={archived || !!action.busy}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder={
                    profile.provider === 'codex'
                      ? '-c model_reasoning_effort=xhigh'
                      : profile.provider === 'claude'
                        ? '--effort high'
                        : agentT('可选附加启动参数', 'Optional extra CLI arguments')
                  }
                />
              )}
              {!archived ? (
                <Button
                  small
                  variant="quiet"
                  disabled={!!action.busy || !canReset}
                  onClick={handleReset}
                >
                  {agentT('重置', 'Reset')}
                </Button>
              ) : null}
            </div>
            {isAntigravity ? (
              <p className="agents-cmd-hint">
                {agentT(
                  'Antigravity 始终固定通过 agy acp 启动（粘贴以 acp 开头的参数会自动去重），不开放会破坏协议或隔离的标志。',
                  'Antigravity always runs via "agy acp" (a leading "acp" is automatically deduplicated); protocol and isolation flags cannot be overridden.',
                )}
              </p>
            ) : hasOverrides ? (
              <p className="agents-cmd-warn" role="status">
                {agentT(
                  '这些自定义参数可能覆盖智能体的权限、模型或推理设置，CrossNode 将不会重复添加冲突的 CLI 标志。',
                  "These custom arguments may override the Agent's permission, model, or reasoning settings; CrossNode will not add conflicting CLI flags.",
                )}
              </p>
            ) : (
              <p className="agents-cmd-hint">
                {agentT(
                  '自定义参数仅作用于会话启动与连接测试，不影响版本探测、账号或额度读取。',
                  'Custom arguments apply only to conversation launches and connection tests, not version, account, or quota checks.',
                )}
              </p>
            )}
            {problem ? (
              <p className="agents-cmd-error" role="alert">
                {problem}
              </p>
            ) : null}
          </div>
          {!archived ? (
            <div className="agents-cmd-actions">
              <span className="agents-cmd-hint" style={{ margin: 0 }}>
                {agentT(
                  '保存后对新会话生效；重置仅恢复命令与参数。',
                  'Applies to new conversations; Reset restores command and arguments only.',
                )}
              </span>
              <Button
                small
                variant="primary"
                disabled={!!problem || !dirty}
                busy={action.busy === 'command'}
                onClick={handleSave}
              >
                {agentT('保存命令', 'Save command')}
              </Button>
            </div>
          ) : null}
          {action.error ? <ErrorNote error={action.error} onRetry={() => onSaved()} /> : null}
        </div>
      ) : null}
    </section>
  );
}
