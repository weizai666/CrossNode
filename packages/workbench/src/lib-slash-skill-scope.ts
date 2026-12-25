import { useSyncExternalStore } from 'react';
import { client } from './lib-api.ts';
import { getLocale, t, type Locale } from './lib-i18n.ts';
import { toast } from './lib-store.ts';

export const SLASH_SKILL_LOCAL_SOURCES = ['agents', 'codex', 'claude', 'dsh', 'gemini'] as const;
export type SlashSkillLocalSource = (typeof SLASH_SKILL_LOCAL_SOURCES)[number];
export const SLASH_SKILL_SOURCES = [
  'agents',
  'codex',
  'claude',
  'dsh',
  'gemini',
  'imported',
] as const;
export type SlashSkillSource = (typeof SLASH_SKILL_SOURCES)[number];
export type SlashSkillScopeMap = Record<SlashSkillSource, boolean>;
export type SlashSkillScopePatch = Partial<Record<SlashSkillSource, boolean>>;

export const DEFAULT_SLASH_SKILL_SCOPE: SlashSkillScopeMap = {
  agents: true,
  codex: true,
  claude: true,
  dsh: true,
  gemini: true,
  imported: true,
};

export interface SlashSkillSourceOption {
  id: SlashSkillSource;
  title: (locale?: Locale) => string;
  pathsHint: string;
  description: (locale?: Locale) => string;
}

const STORAGE_PREFIX = 'crossnode.slash-skill-scope.';
const storageKey = (source: SlashSkillSource) => STORAGE_PREFIX + source;

let values: SlashSkillScopeMap = { ...DEFAULT_SLASH_SKILL_SCOPE };
const subscribers = new Set<() => void>();
const edited = new Set<SlashSkillSource>();
let writes = Promise.resolve();

function fillTemplate(text: string, vars?: Record<string, string | number>): string {
  return vars
    ? text.replace(/\{([\w]+)\}/g, (match, key: string) =>
        Object.hasOwn(vars, key) ? String(vars[key]) : match,
      )
    : text;
}

function localizedText(
  locale: Locale | undefined,
  zhCn: string,
  zhTw: string,
  en: string,
  vars?: Record<string, string | number>,
): string {
  const activeLocale = locale ?? getLocale();
  const template = activeLocale === 'en' ? en : activeLocale === 'zh-TW' ? zhTw : zhCn;
  return fillTemplate(template, vars);
}

function publishPatch(patch: SlashSkillScopePatch): void {
  let changed = false;
  let next = values;
  for (const source of SLASH_SKILL_SOURCES) {
    const value = patch[source];
    if (typeof value === 'boolean' && next[source] !== value) {
      if (!changed) {
        next = { ...values };
        changed = true;
      }
      next[source] = value;
    }
  }
  if (!changed) return;
  values = next;
  subscribers.forEach((notify) => notify());
}

function cachePatch(patch: SlashSkillScopePatch): void {
  publishPatch(patch);
  if (typeof window === 'undefined') return;
  for (const source of SLASH_SKILL_SOURCES) {
    const value = patch[source];
    if (typeof value !== 'boolean') continue;
    try {
      localStorage.setItem(storageKey(source), String(value));
    } catch {
      /* memory and server still work */
    }
  }
}

function persistSlashSkillScopePatch(patch: SlashSkillScopePatch): void {
  writes = writes.then(async () => {
    try {
      await client.call('system.preferences.set', { slash_skill_sources: patch });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('crossnode:preferences-changed'));
      }
    } catch {
      toast(
        t(
          'Skill 查询范围已在当前窗口生效，未能同步到工作台。',
          'Skill scope changed here but could not sync to the workbench.',
        ),
      );
    }
  });
}

if (typeof window !== 'undefined') {
  const initialPatch: SlashSkillScopePatch = {};
  for (const source of SLASH_SKILL_SOURCES) {
    try {
      const saved = localStorage.getItem(storageKey(source));
      if (saved === 'true' || saved === 'false') {
        initialPatch[source] = saved === 'true';
      }
    } catch {
      /* storage may be unavailable in a webview */
    }
  }
  publishPatch(initialPatch);

  window.addEventListener('storage', (event) => {
    const source = SLASH_SKILL_SOURCES.find((item) => storageKey(item) === event.key);
    if (!source || (event.newValue !== 'true' && event.newValue !== 'false')) return;
    edited.add(source);
    publishPatch({ [source]: event.newValue === 'true' });
  });
}

export function normalizeSlashSkillScope(patch?: SlashSkillScopePatch | null): SlashSkillScopeMap {
  const next: SlashSkillScopeMap = { ...DEFAULT_SLASH_SKILL_SCOPE };
  if (!patch || typeof patch !== 'object') return next;
  for (const source of SLASH_SKILL_SOURCES) {
    const value = patch[source];
    if (typeof value === 'boolean') {
      next[source] = value;
    }
  }
  return next;
}

export function getSlashSkillScope(): SlashSkillScopeMap {
  return values;
}

export function hydrateSlashSkillScope(prefs?: SlashSkillScopePatch | null): void {
  if (!prefs || typeof prefs !== 'object') return;
  // A late bootstrap response must not undo a click in this or another window.
  const patch: SlashSkillScopePatch = {};
  for (const source of SLASH_SKILL_SOURCES) {
    const value = prefs[source];
    if (typeof value === 'boolean' && !edited.has(source)) {
      patch[source] = value;
    }
  }
  cachePatch(patch);
}

export function setSlashSkillSourceEnabled(source: SlashSkillSource, enabled: boolean): void {
  edited.add(source);
  cachePatch({ [source]: enabled });
  persistSlashSkillScopePatch({ [source]: enabled });
}

export function resetSlashSkillScope(): void {
  const allEnabled: SlashSkillScopeMap = {
    agents: true,
    codex: true,
    claude: true,
    dsh: true,
    gemini: true,
    imported: true,
  };
  for (const source of SLASH_SKILL_SOURCES) {
    edited.add(source);
  }
  cachePatch(allEnabled);
  persistSlashSkillScopePatch(allEnabled);
}

function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

export function useSlashSkillScope(): SlashSkillScopeMap {
  return useSyncExternalStore(subscribe, getSlashSkillScope, () => DEFAULT_SLASH_SKILL_SCOPE);
}

export function enabledLocalSlashSkillSources(scope: SlashSkillScopeMap): SlashSkillLocalSource[] {
  return SLASH_SKILL_LOCAL_SOURCES.filter((source) => scope[source] === true);
}

export function excludedSlashSkillSources(scope: SlashSkillScopeMap): SlashSkillSource[] {
  return SLASH_SKILL_SOURCES.filter((source) => scope[source] === false);
}

export function slashSkillSourceShortLabel(source: SlashSkillSource, locale?: Locale): string {
  switch (source) {
    case 'agents':
      return '.agents';
    case 'codex':
      return '.codex';
    case 'claude':
      return '.claude';
    case 'dsh':
      return '.dsh';
    case 'gemini':
      return '.gemini';
    case 'imported':
      return localizedText(locale, '已导入', '已匯入', 'Imported');
  }
}

export function slashSkillScopeSummary(scope: SlashSkillScopeMap, locale?: Locale): string {
  const activeLocale = locale ?? getLocale();
  const excluded = excludedSlashSkillSources(scope);
  if (excluded.length === 0) {
    return localizedText(activeLocale, '全部来源', '全部來源', 'All sources');
  }
  if (excluded.length === SLASH_SKILL_SOURCES.length) {
    return localizedText(activeLocale, '已关闭全部 Skill', '已關閉全部 Skill', 'All skills off');
  }
  if (excluded.length <= 2) {
    const separator = activeLocale === 'en' ? ', ' : '、';
    const labels = excluded.map((source) => slashSkillSourceShortLabel(source, activeLocale));
    return localizedText(activeLocale, '已排除 {0}', '已排除 {0}', 'Excluded {0}', {
      0: labels.join(separator),
    });
  }
  const activeCount = SLASH_SKILL_SOURCES.length - excluded.length;
  return localizedText(activeLocale, '已选 {0}/{1}', '已選 {0}/{1}', '{0}/{1} active', {
    0: activeCount,
    1: SLASH_SKILL_SOURCES.length,
  });
}

export const SLASH_SKILL_SOURCE_OPTIONS: readonly SlashSkillSourceOption[] = [
  {
    id: 'agents',
    title: () => '.agents / .agent',
    pathsHint: '~/.agents/skills · ~/.agent/skills',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '扫描用户目录与当前项目下的 .agents/skills、.agent/skills。',
        '掃描使用者目錄與目前專案下的 .agents/skills、.agent/skills。',
        'Scans user and project .agents/skills and .agent/skills directories.',
      ),
  },
  {
    id: 'codex',
    title: () => '.codex',
    pathsHint: '~/.codex/skills · $CODEX_HOME/skills',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '扫描 Codex 用户目录（含 CODEX_HOME）与当前项目 .codex/skills。',
        '掃描 Codex 使用者目錄（含 CODEX_HOME）與目前專案 .codex/skills。',
        'Scans Codex user skills (including CODEX_HOME) and project .codex/skills.',
      ),
  },
  {
    id: 'claude',
    title: () => '.claude',
    pathsHint: '~/.claude/skills · $CLAUDE_CONFIG_DIR/skills',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '扫描 Claude 用户目录（含 CLAUDE_CONFIG_DIR）与当前项目 .claude/skills。',
        '掃描 Claude 使用者目錄（含 CLAUDE_CONFIG_DIR）與目前專案 .claude/skills。',
        'Scans Claude user skills (including CLAUDE_CONFIG_DIR) and project .claude/skills.',
      ),
  },
  {
    id: 'dsh',
    title: () => '.dsh',
    pathsHint: '~/.dsh/skills · $DSH_HOME/skills',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '扫描 DeepSeek Harness 用户目录（含 DSH_HOME）与当前项目 .dsh/skills。',
        '掃描 DeepSeek Harness 使用者目錄（含 DSH_HOME）與目前專案 .dsh/skills。',
        'Scans DeepSeek Harness user skills (including DSH_HOME) and project .dsh/skills.',
      ),
  },
  {
    id: 'gemini',
    title: () => '.gemini',
    pathsHint: '~/.gemini/skills · ~/.gemini/antigravity/skills · plugins/*/skills',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '扫描 Gemini / Antigravity、插件与内置 Skills，以及当前项目 .gemini/skills。',
        '掃描 Gemini / Antigravity、外掛與內建 Skills，以及目前專案 .gemini/skills。',
        'Scans Gemini / Antigravity, plugin, and built-in skills plus project .gemini/skills.',
      ),
  },
  {
    id: 'imported',
    title: (locale?: Locale) =>
      localizedText(locale, '已导入扩展', '已匯入擴充', 'Imported extensions'),
    pathsHint: 'Crossnode Extensions',
    description: (locale?: Locale) =>
      localizedText(
        locale,
        '包含已在 Crossnode 扩展库中安装并分配给当前项目的 Skill。',
        '包含已在 Crossnode 擴充庫中安裝並分配給目前專案的 Skill。',
        'Includes skills installed in the Crossnode extension library and assigned to this project.',
      ),
  },
];

/** Test-only helper to restore module state between isolated unit tests. */
export function resetSlashSkillScopeForTest(): void {
  values = { ...DEFAULT_SLASH_SKILL_SCOPE };
  edited.clear();
  writes = Promise.resolve();
}
