import { useId, useState, type MouseEvent } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import {
  SLASH_SKILL_SOURCES,
  SLASH_SKILL_SOURCE_OPTIONS,
  excludedSlashSkillSources,
  resetSlashSkillScope,
  setSlashSkillSourceEnabled,
  slashSkillScopeSummary,
  slashSkillSourceShortLabel,
  useSlashSkillScope,
  type SlashSkillScopeMap,
  type SlashSkillSource,
} from './lib-slash-skill-scope.ts';
import { Icon } from './ui-icons.tsx';
import { Button } from './ui-kit.tsx';

const preventFocusLoss = (event: MouseEvent<HTMLElement>) => {
  event.preventDefault();
};

export function SlashSkillScopeSettings() {
  const locale = useLocale();
  const scope = useSlashSkillScope();
  const excluded = excludedSlashSkillSources(scope);
  const hasExcluded = excluded.length > 0;

  return (
    <section
      className="settings-card settings-skill-scope"
      aria-labelledby="settings-slash-skill-scope"
    >
      <div className="settings-card-head settings-card-head-border">
        <div className="settings-skill-scope-head-copy">
          <h2 className="h2" id="settings-slash-skill-scope">
            {t('斜杠命令 Skill 查询范围', 'Slash-command Skill scope')}
          </h2>
          <p>
            {t(
              '选择在对话框输入 / 时自动扫描的 Skill 来源目录；关闭某一项即可排除对应目录（如排除 .codex）。',
              'Choose which skill directories are scanned when typing / in the composer. Turn off any source to exclude it (for example, .codex).',
            )}
          </p>
        </div>
        {hasExcluded ? (
          <div className="settings-actions">
            <Button small variant="quiet" onClick={resetSlashSkillScope}>
              {t('恢复全部', 'Reset all')}
            </Button>
          </div>
        ) : null}
      </div>

      {SLASH_SKILL_SOURCE_OPTIONS.map((option) => {
        const enabled = scope[option.id];
        const title = option.title(locale);
        const switchLabel = t('斜杠命令查询来源：{0}', 'Slash-command skill source: {0}', {
          0: title,
        });

        return (
          <div
            key={option.id}
            className="settings-row settings-skill-scope-row"
            data-source={option.id}
            data-enabled={enabled ? '1' : '0'}
          >
            <div className="settings-row-copy settings-skill-scope-copy">
              <div className="settings-skill-scope-title-row">
                <span
                  className="settings-skill-scope-name"
                  data-kind={option.id === 'imported' ? 'imported' : 'local'}
                >
                  {title}
                </span>
                <code className="settings-skill-scope-paths">{option.pathsHint}</code>
              </div>
              <p className="settings-skill-scope-desc">{option.description(locale)}</p>
            </div>
            <div className="memory-switch-wrap settings-skill-scope-control">
              <span className="memory-switch-label">
                {enabled ? t('已启用', 'Included') : t('已排除', 'Excluded')}
              </span>
              <button
                type="button"
                className="memory-switch"
                role="switch"
                aria-label={switchLabel}
                aria-checked={enabled}
                onClick={() => setSlashSkillSourceEnabled(option.id, !enabled)}
              >
                <span aria-hidden="true" className="memory-switch-thumb" />
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function SlashSkillScopeBar({
  scope,
  loading,
  onToggle,
  onReset,
  onExpandedChange,
}: {
  scope: SlashSkillScopeMap;
  loading?: boolean;
  onToggle: (source: SlashSkillSource, enabled: boolean) => void;
  onReset: () => void;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const drawerId = useId();
  const excluded = excludedSlashSkillSources(scope);
  const hasExcluded = excluded.length > 0;
  const summary = slashSkillScopeSummary(scope, locale);

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    onExpandedChange?.(next);
  };

  return (
    <div
      className="chat-slash-scope"
      data-expanded={expanded ? '1' : '0'}
      data-filtered={hasExcluded ? '1' : '0'}
      data-loading={loading ? '1' : '0'}
      onMouseDown={preventFocusLoss}
    >
      <div className="chat-slash-scope-head" onMouseDown={preventFocusLoss}>
        <div
          className="chat-slash-scope-status"
          data-filtered={hasExcluded ? '1' : '0'}
          data-loading={loading ? '1' : '0'}
        >
          <span
            className="chat-slash-scope-dot"
            aria-hidden="true"
            data-filtered={hasExcluded ? '1' : '0'}
          />
          <span className="chat-slash-scope-summary">{summary}</span>
          {loading ? (
            <span className="chat-slash-scope-loading" aria-live="polite">
              {t('扫描中…', 'Scanning…')}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="chat-slash-scope-toggle"
          aria-expanded={expanded}
          aria-controls={drawerId}
          onMouseDown={preventFocusLoss}
          onClick={toggleExpanded}
        >
          <span>{t('范围', 'Scope')}</span>
          <Icon name="chev" size={11} className="chat-slash-scope-chev" />
        </button>
      </div>

      {expanded ? (
        <div
          id={drawerId}
          className="chat-slash-scope-drawer"
          role="group"
          aria-label={t('Skill 来源范围', 'Skill source scope')}
          onMouseDown={preventFocusLoss}
        >
          {SLASH_SKILL_SOURCES.map((source) => {
            const enabled = scope[source];
            const label = slashSkillSourceShortLabel(source, locale);
            const title = enabled
              ? t('点击排除 {0}', 'Click to exclude {0}', { 0: label })
              : t('点击包含 {0}', 'Click to include {0}', { 0: label });

            return (
              <button
                key={source}
                type="button"
                className="chat-slash-scope-chip"
                aria-pressed={enabled}
                data-source={source}
                data-enabled={enabled ? '1' : '0'}
                title={title}
                onMouseDown={preventFocusLoss}
                onClick={() => onToggle(source, !enabled)}
              >
                <span className="chat-slash-scope-chip-dot" aria-hidden="true" />
                <span className="chat-slash-scope-chip-label">{label}</span>
              </button>
            );
          })}
          {hasExcluded ? (
            <button
              type="button"
              className="chat-slash-scope-reset"
              onMouseDown={preventFocusLoss}
              onClick={onReset}
            >
              {t('恢复全部', 'Reset')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
