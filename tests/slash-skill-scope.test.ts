import assert from 'node:assert/strict';
import { test } from 'node:test';
import { client } from '../packages/workbench/src/lib-api.ts';
import {
  buildComposerSkillSlashCommands,
  type LocalSlashSkillLike,
} from '../packages/workbench/src/lib-composer-slash.ts';
import { getLocale, setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  DEFAULT_SLASH_SKILL_SCOPE,
  SLASH_SKILL_LOCAL_SOURCES,
  SLASH_SKILL_SOURCE_OPTIONS,
  SLASH_SKILL_SOURCES,
  enabledLocalSlashSkillSources,
  excludedSlashSkillSources,
  getSlashSkillScope,
  hydrateSlashSkillScope,
  normalizeSlashSkillScope,
  resetSlashSkillScope,
  resetSlashSkillScopeForTest,
  setSlashSkillSourceEnabled,
  slashSkillScopeSummary,
  slashSkillSourceShortLabel,
  type SlashSkillScopeMap,
} from '../packages/workbench/src/lib-slash-skill-scope.ts';

test('normalizeSlashSkillScope, enabledLocalSlashSkillSources, and excludedSlashSkillSources handle defaults and partial patches', () => {
  assert.deepEqual(normalizeSlashSkillScope(), DEFAULT_SLASH_SKILL_SCOPE);
  assert.deepEqual(normalizeSlashSkillScope(null), DEFAULT_SLASH_SKILL_SCOPE);
  assert.notEqual(normalizeSlashSkillScope(), DEFAULT_SLASH_SKILL_SCOPE);

  const withoutCodex = normalizeSlashSkillScope({ codex: false });
  assert.deepEqual(withoutCodex, {
    agents: true,
    codex: false,
    claude: true,
    dsh: true,
    gemini: true,
    imported: true,
  });
  assert.deepEqual(enabledLocalSlashSkillSources(withoutCodex), [
    'agents',
    'claude',
    'dsh',
    'gemini',
  ]);
  assert.deepEqual(excludedSlashSkillSources(withoutCodex), ['codex']);

  const allOff = normalizeSlashSkillScope({
    agents: false,
    codex: false,
    claude: false,
    dsh: false,
    gemini: false,
    imported: false,
  });
  assert.deepEqual(enabledLocalSlashSkillSources(allOff), []);
  assert.deepEqual(excludedSlashSkillSources(allOff), [...SLASH_SKILL_SOURCES]);

  // Malformed values fall back safely to true
  const malformed = normalizeSlashSkillScope({
    codex: 'false' as unknown as boolean,
    dsh: false,
  });
  assert.equal(malformed.codex, true);
  assert.equal(malformed.dsh, false);

  assert.equal(SLASH_SKILL_LOCAL_SOURCES.length, 5);
  assert.equal(SLASH_SKILL_SOURCE_OPTIONS.length, 6);
  assert.deepEqual(
    SLASH_SKILL_SOURCE_OPTIONS.map((opt) => opt.id),
    [...SLASH_SKILL_SOURCES],
  );
});

test('slashSkillSourceShortLabel and slashSkillScopeSummary support zh-CN, zh-TW, and en locales', () => {
  assert.equal(slashSkillSourceShortLabel('agents', 'zh-CN'), '.agents');
  assert.equal(slashSkillSourceShortLabel('codex', 'en'), '.codex');
  assert.equal(slashSkillSourceShortLabel('claude', 'zh-CN'), '.claude');
  assert.equal(slashSkillSourceShortLabel('dsh', 'zh-CN'), '.dsh');
  assert.equal(slashSkillSourceShortLabel('gemini', 'zh-CN'), '.gemini');
  assert.equal(slashSkillSourceShortLabel('imported', 'zh-CN'), '已导入');
  assert.equal(slashSkillSourceShortLabel('imported', 'zh-TW'), '已匯入');
  assert.equal(slashSkillSourceShortLabel('imported', 'en'), 'Imported');

  const allOn = normalizeSlashSkillScope();
  assert.equal(slashSkillScopeSummary(allOn, 'zh-CN'), '全部来源');
  assert.equal(slashSkillScopeSummary(allOn, 'zh-TW'), '全部來源');
  assert.equal(slashSkillScopeSummary(allOn, 'en'), 'All sources');

  const excludeOne = normalizeSlashSkillScope({ codex: false });
  assert.equal(slashSkillScopeSummary(excludeOne, 'zh-CN'), '已排除 .codex');
  assert.equal(slashSkillScopeSummary(excludeOne, 'zh-TW'), '已排除 .codex');
  assert.equal(slashSkillScopeSummary(excludeOne, 'en'), 'Excluded .codex');

  const excludeTwo = normalizeSlashSkillScope({ codex: false, dsh: false });
  assert.equal(slashSkillScopeSummary(excludeTwo, 'zh-CN'), '已排除 .codex、.dsh');
  assert.equal(slashSkillScopeSummary(excludeTwo, 'en'), 'Excluded .codex, .dsh');

  const excludeImported = normalizeSlashSkillScope({ imported: false });
  assert.equal(slashSkillScopeSummary(excludeImported, 'zh-CN'), '已排除 已导入');
  assert.equal(slashSkillScopeSummary(excludeImported, 'zh-TW'), '已排除 已匯入');
  assert.equal(slashSkillScopeSummary(excludeImported, 'en'), 'Excluded Imported');

  const excludeThree = normalizeSlashSkillScope({ codex: false, dsh: false, gemini: false });
  assert.equal(slashSkillScopeSummary(excludeThree, 'zh-CN'), '已选 3/6');
  assert.equal(slashSkillScopeSummary(excludeThree, 'zh-TW'), '已選 3/6');
  assert.equal(slashSkillScopeSummary(excludeThree, 'en'), '3/6 active');

  const allOff: SlashSkillScopeMap = {
    agents: false,
    codex: false,
    claude: false,
    dsh: false,
    gemini: false,
    imported: false,
  };
  assert.equal(slashSkillScopeSummary(allOff, 'zh-CN'), '已关闭全部 Skill');
  assert.equal(slashSkillScopeSummary(allOff, 'zh-TW'), '已關閉全部 Skill');
  assert.equal(slashSkillScopeSummary(allOff, 'en'), 'All skills off');
});

test('hydrateSlashSkillScope respects local edits and set/reset persist expected RPC payloads', async () => {
  resetSlashSkillScopeForTest();
  assert.deepEqual(getSlashSkillScope(), DEFAULT_SLASH_SKILL_SCOPE);

  const calls: Array<{ method: string; params: unknown }> = [];
  const originalCall = client.call.bind(client);
  (client as unknown as { call: (method: string, params: unknown) => Promise<unknown> }).call =
    async (method, params) => {
      calls.push({ method, params });
      return {};
    };

  try {
    hydrateSlashSkillScope({ codex: false, dsh: false });
    assert.equal(getSlashSkillScope().codex, false);
    assert.equal(getSlashSkillScope().dsh, false);
    assert.equal(getSlashSkillScope().agents, true);

    // User toggles codex back on; late bootstrap must not revert codex, while untouched claude still hydrates
    setSlashSkillSourceEnabled('codex', true);
    assert.equal(getSlashSkillScope().codex, true);

    hydrateSlashSkillScope({ codex: false, claude: false });
    assert.equal(getSlashSkillScope().codex, true);
    assert.equal(getSlashSkillScope().claude, false);

    // Reset restores all 6 sources and persists full patch
    resetSlashSkillScope();
    assert.deepEqual(getSlashSkillScope(), DEFAULT_SLASH_SKILL_SCOPE);

    // Drain serialized writes microtask queue
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(calls, [
      { method: 'system.preferences.set', params: { slash_skill_sources: { codex: true } } },
      {
        method: 'system.preferences.set',
        params: {
          slash_skill_sources: {
            agents: true,
            codex: true,
            claude: true,
            dsh: true,
            gemini: true,
            imported: true,
          },
        },
      },
    ]);
  } finally {
    (client as unknown as { call: typeof originalCall }).call = originalCall;
    resetSlashSkillScopeForTest();
  }
});

test('buildComposerSkillSlashCommands merges multi-source local and imported skills, filters excluded sources, preserves .agent label, and skips built-in conflicts', async () => {
  const prevLocale = getLocale();
  try {
    await setLocale('zh-CN');

    const localSkills: LocalSlashSkillLike[] = [
      {
        id: 'codex-only',
        name: 'codex-only',
        description: 'Only available in .codex',
        source: 'codex',
        source_label: '.codex',
        sources: ['codex'],
        source_labels: ['.codex'],
      },
      {
        id: 'shared-deploy',
        name: 'shared-deploy',
        description: '',
        source: 'codex',
        source_label: '.codex',
        sources: ['agents', 'codex'],
        source_labels: ['.agent', '.codex'],
        project_scoped: true,
      },
      {
        id: 'shared-deploy',
        name: 'shared-deploy',
        description: 'Deploy helper from dsh',
        source: 'dsh',
        source_label: '.dsh',
        sources: ['dsh'],
        source_labels: ['.dsh'],
      },
      {
        id: 'agent-dot-only',
        name: 'agent-dot-only',
        description: 'Lives in .agent directory',
        source: 'agents',
        source_label: '.agent',
      },
      {
        id: 'gemini-tool',
        name: 'gemini-tool',
        description: 'Gemini plugin skill',
        source: 'gemini',
        source_label: '.gemini',
      },
      {
        id: 'grill-me',
        name: 'grill-me',
        description: 'Collides with built-in command',
        source: 'agents',
        source_label: '.agents',
      },
      {
        id: 'clear',
        name: 'clear',
        description: 'Collides with /new alias',
        source: 'claude',
        source_label: '.claude',
      },
    ];

    const preview = {
      snapshot: null,
      preview_extensions: [
        {
          definition: {
            id: 'mcp-github',
            kind: 'mcp',
            enabled: true,
            metadata: { name: 'github' },
          },
        },
        {
          definition: {
            id: 'disabled-imported',
            kind: 'skill',
            enabled: false,
            metadata: { name: 'disabled-imported', description: 'Disabled skill' },
          },
        },
        {
          definition: {
            id: 'ext-agent-dot-only',
            kind: 'skill',
            enabled: true,
            metadata: {
              name: 'agent-dot-only',
              description: 'Imported copy of agent-dot-only',
              version: '1.0.0',
            },
          },
        },
        {
          definition: {
            id: 'imported-only-skill',
            kind: 'skill',
            enabled: true,
            metadata: {
              name: 'imported-only-skill',
              description: 'Installed only in Crossnode library',
              version: '2.0.0',
            },
          },
        },
        {
          definition: {
            id: 'codex-only',
            kind: 'skill',
            enabled: true,
            metadata: {
              name: 'codex-only',
              description: 'Also imported copy of codex-only',
            },
          },
        },
      ],
    };

    const existingCommands = [{ name: 'new', aliases: ['clear'] }, { name: 'grill-me' }];

    // 1. All sources enabled
    const allBuilt = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: DEFAULT_SLASH_SKILL_SCOPE,
      blocked: false,
    });

    assert.deepEqual(
      allBuilt.map((item) => item.name),
      ['agent-dot-only', 'codex-only', 'gemini-tool', 'imported-only-skill', 'shared-deploy'],
    );

    // Merged multi-source local skill preserves .agent label, canonical order, first non-empty desc, and project_scoped
    const shared = allBuilt.find((item) => item.name === 'shared-deploy')!;
    assert.deepEqual(shared.sourceBadges, [
      { id: 'agents', label: '.agent' },
      { id: 'codex', label: '.codex' },
      { id: 'dsh', label: '.dsh' },
    ]);
    assert.equal(shared.badge, '.agent · .codex · .dsh');
    assert.equal(shared.description, 'Deploy helper from dsh');
    assert.equal(shared.sourceSummary, '来源：.agent · .codex · .dsh（含项目目录）');

    // Local skill also present in preview is NOT duplicated; retains local badges, marks imported in sourceSummary, keeps preview ID argumentHint
    const agentDot = allBuilt.find((item) => item.name === 'agent-dot-only')!;
    assert.deepEqual(agentDot.sourceBadges, [{ id: 'agents', label: '.agent' }]);
    assert.equal(agentDot.sourceSummary, '来源：.agent · 已导入');
    assert.equal(agentDot.argumentHint, 'ext-agent-dot-only');
    assert.ok(agentDot.searchTerms.includes('ext-agent-dot-only'));
    assert.ok(agentDot.searchTerms.includes('agent-dot-only'));

    // Imported-only skill has imported badge & Crossnode sourceSummary
    const importedOnly = allBuilt.find((item) => item.name === 'imported-only-skill')!;
    assert.deepEqual(importedOnly.sourceBadges, [{ id: 'imported', label: '已导入' }]);
    assert.equal(importedOnly.badge, '已导入');
    assert.equal(importedOnly.sourceSummary, '来源：已导入（Crossnode 扩展）');
    assert.equal(importedOnly.argumentHint, '插入 Skill 引用');

    // 2. Exclude .codex (with imported still on): codex-only falls back to imported-only; shared-deploy drops .codex
    const withoutCodex = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: normalizeSlashSkillScope({ codex: false }),
      blocked: false,
    });
    const sharedWithoutCodex = withoutCodex.find((item) => item.name === 'shared-deploy')!;
    assert.deepEqual(sharedWithoutCodex.sourceBadges, [
      { id: 'agents', label: '.agent' },
      { id: 'dsh', label: '.dsh' },
    ]);
    assert.equal(sharedWithoutCodex.sourceSummary, '来源：.agent · .dsh（含项目目录）');

    const codexViaImported = withoutCodex.find((item) => item.name === 'codex-only')!;
    assert.deepEqual(codexViaImported.sourceBadges, [{ id: 'imported', label: '已导入' }]);
    assert.equal(codexViaImported.sourceSummary, '来源：已导入（Crossnode 扩展）');

    // 3. Exclude .codex AND imported: codex-only and imported-only-skill disappear completely
    const withoutCodexAndImported = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: normalizeSlashSkillScope({ codex: false, imported: false }),
      blocked: true,
    });
    assert.deepEqual(
      withoutCodexAndImported.map((item) => item.name),
      ['agent-dot-only', 'gemini-tool', 'shared-deploy'],
    );
    assert.ok(withoutCodexAndImported.every((item) => item.disabled === true));
    assert.equal(
      withoutCodexAndImported.find((item) => item.name === 'agent-dot-only')!.sourceSummary,
      '来源：.agent',
    );

    // 4. All sources off returns empty array
    const allOff = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: {
        agents: false,
        codex: false,
        claude: false,
        dsh: false,
        gemini: false,
        imported: false,
      },
      blocked: false,
    });
    assert.deepEqual(allOff, []);

    // 5. Dynamic English localization
    await setLocale('en');
    const builtEn = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: DEFAULT_SLASH_SKILL_SCOPE,
      blocked: false,
    });
    assert.equal(
      builtEn.find((item) => item.name === 'shared-deploy')!.sourceSummary,
      'Source: .agent · .codex · .dsh (incl. project)',
    );
    assert.equal(
      builtEn.find((item) => item.name === 'agent-dot-only')!.sourceSummary,
      'Source: .agent · Imported',
    );
    const importedOnlyEn = builtEn.find((item) => item.name === 'imported-only-skill')!;
    assert.deepEqual(importedOnlyEn.sourceBadges, [{ id: 'imported', label: 'Imported' }]);
    assert.equal(importedOnlyEn.badge, 'Imported');
    assert.equal(importedOnlyEn.sourceSummary, 'Source: Imported (Crossnode)');
    assert.equal(importedOnlyEn.argumentHint, 'Insert skill reference');

    // 6. Dynamic Traditional Chinese localization
    await setLocale('zh-TW');
    const builtTw = buildComposerSkillSlashCommands({
      localSkills,
      preview,
      existingCommands,
      scope: DEFAULT_SLASH_SKILL_SCOPE,
      blocked: false,
    });
    const importedOnlyTw = builtTw.find((item) => item.name === 'imported-only-skill')!;
    assert.equal(importedOnlyTw.badge, '已匯入');
    assert.deepEqual(importedOnlyTw.sourceBadges, [{ id: 'imported', label: '已匯入' }]);
    assert.equal(
      builtTw.find((item) => item.name === 'agent-dot-only')!.sourceSummary,
      '來源：.agent · 已匯入',
    );
  } finally {
    await setLocale(prevLocale);
  }
});

test('buildComposerSkillSlashCommands handles empty/malformed inputs and pure local .codex exclusion', async () => {
  const prevLocale = getLocale();
  try {
    await setLocale('en');
    assert.deepEqual(
      buildComposerSkillSlashCommands({
        localSkills: null,
        preview: null,
        existingCommands: [],
        scope: DEFAULT_SLASH_SKILL_SCOPE,
        blocked: false,
      }),
      [],
    );

    const localOnly: LocalSlashSkillLike[] = [
      { id: 'only-codex', name: 'only-codex', source: 'codex', source_label: '.codex' },
      { id: 'only-claude', name: 'only-claude', source: 'claude', source_label: '.claude' },
    ];
    const filtered = buildComposerSkillSlashCommands({
      localSkills: localOnly,
      preview: null,
      existingCommands: [],
      scope: normalizeSlashSkillScope({ codex: false }),
      blocked: false,
    });
    assert.deepEqual(
      filtered.map((item) => item.name),
      ['only-claude'],
    );
    assert.equal(filtered[0]!.sourceSummary, 'Source: .claude');
  } finally {
    await setLocale(prevLocale);
  }
});
