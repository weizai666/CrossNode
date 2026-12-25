import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SLASH_SKILL_LOCAL_SOURCES,
  discoverSlashSkills,
} from '../packages/extensions/src/local-import.ts';
import { MAX_SKILL_FILE_BYTES } from '../packages/extensions/src/contracts.ts';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import type { Backend } from '../packages/coordinator/src/backend.ts';
import { isIdempotentReadMethod } from '../packages/client/src/index.ts';

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeSkill(dir: string, content: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8');
  return path.resolve(dir);
}

test('discoverSlashSkills scans all 5 local sources, env overrides, gemini subdirs, project dirs, and 2-level nesting', async (t) => {
  const root = await tempDir(t, 'crossnode-slash-all-');
  const home = path.join(root, 'home');
  const projectRoot = path.join(root, 'project');
  const customCodexHome = path.join(root, 'custom-codex');
  const customClaudeDir = path.join(root, 'custom-claude');
  const customDshHome = path.join(root, 'custom-dsh');
  const customGeminiHome = path.join(root, 'custom-gemini');

  await writeSkill(
    path.join(home, '.agents', 'skills', 'agents-root-skill'),
    `---\nname: /agents-root-skill\ndescription: From ~/.agents/skills\nversion: 1.0.0\n---\n# Body\n`,
  );
  // Large sibling file should NOT block lightweight slash scanning (readSkillDirectoryFiles must not run).
  await fs.writeFile(
    path.join(home, '.agents', 'skills', 'agents-root-skill', 'huge-asset.bin'),
    Buffer.alloc(2 * 1024 * 1024, 1),
  );

  await writeSkill(
    path.join(home, '.agent', 'skills', 'legacy-agent-only'),
    `---\nname: Legacy Agent Only\ndescription: Only under ~/.agent/skills\n---\nBody\n`,
  );
  await writeSkill(
    path.join(projectRoot, '.agent', 'skills', 'proj-agent-skill'),
    `# Project Agent Skill\n\nScoped to the project .agent directory.\n`,
  );

  await writeSkill(
    path.join(customCodexHome, 'skills', 'codex-env-skill'),
    `---\nname: codex-env-skill\ndescription: From CODEX_HOME\n---\n`,
  );
  await writeSkill(
    path.join(projectRoot, '.codex', 'skills', 'proj-codex-skill'),
    `---\nname: proj-codex-skill\ndescription: Project codex skill\n---\n`,
  );

  await writeSkill(
    path.join(customClaudeDir, 'skills', 'team-group', 'claude-nested-skill'),
    `---\nname: claude-nested-skill\ndescription: Nested 2-level Claude skill\n---\n`,
  );
  await writeSkill(
    path.join(customDshHome, 'skills', 'dsh-env-skill'),
    `---\nname: dsh-env-skill\ndescription: From DSH_HOME\n---\n`,
  );

  // All .gemini discovery locations
  await writeSkill(
    path.join(customGeminiHome, 'skills', 'gemini-direct'),
    `---\nname: gemini-direct\ndescription: Direct gemini skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'antigravity', 'skills', 'gemini-agy'),
    `---\nname: gemini-agy\ndescription: Antigravity skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'antigravity', 'global_skills', 'gemini-global'),
    `---\nname: gemini-global\ndescription: Antigravity global skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'antigravity-cli', 'skills', 'gemini-cli'),
    `---\nname: gemini-cli\ndescription: Antigravity CLI skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'config', 'plugins', 'gemini-api', 'skills', 'gemini-api-cli'),
    `---\nname: gemini-api-cli\ndescription: Plugin gemini-api skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'config', 'plugins', 'gdrive', 'skills', 'gdrive-helper'),
    `---\nname: gdrive-helper\ndescription: Plugin gdrive skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'antigravity', 'builtin', 'skills', 'agy-builtin'),
    `---\nname: agy-builtin\ndescription: Antigravity builtin skill\n---\n`,
  );
  await writeSkill(
    path.join(customGeminiHome, 'crossnode', 'builtin', 'skills', 'crossnode-builtin'),
    `---\nname: crossnode-builtin\ndescription: Crossnode builtin skill\n---\n`,
  );
  await writeSkill(
    path.join(projectRoot, '.gemini', 'skills', 'proj-gemini-skill'),
    `---\nname: proj-gemini-skill\ndescription: Project gemini skill\n---\n`,
  );

  const result = await discoverSlashSkills({
    home,
    projectRoot,
    env: {
      CODEX_HOME: customCodexHome,
      CLAUDE_CONFIG_DIR: customClaudeDir,
      DSH_HOME: customDshHome,
      GEMINI_HOME: customGeminiHome,
    },
  });

  assert.deepEqual(result.scanned_sources, [...SLASH_SKILL_LOCAL_SOURCES]);

  const byName = new Map(result.skills.map((s) => [s.name, s]));
  // Sorted alphabetically by name.localeCompare
  const names = result.skills.map((s) => s.name);
  assert.deepEqual(
    names,
    [...names].sort((a, b) => a.localeCompare(b)),
  );

  // Leading slash stripped + version preserved + large sibling file tolerated
  const agentsRoot = byName.get('agents-root-skill')!;
  assert.ok(agentsRoot);
  assert.equal(agentsRoot.id, 'agents-root-skill');
  assert.equal(agentsRoot.source, 'agents');
  assert.equal(agentsRoot.source_label, '.agents');
  assert.deepEqual(agentsRoot.sources, ['agents']);
  assert.deepEqual(agentsRoot.source_labels, ['.agents']);
  assert.equal(agentsRoot.version, '1.0.0');
  assert.equal(agentsRoot.project_scoped, false);

  // Frontmatter name with spaces falls back to sanitized folder id; .agent label preserved
  const legacyAgent = byName.get('legacy-agent-only')!;
  assert.ok(legacyAgent);
  assert.equal(legacyAgent.id, 'legacy-agent-only');
  assert.equal(legacyAgent.source, 'agents');
  assert.equal(legacyAgent.source_label, '.agent');
  assert.deepEqual(legacyAgent.source_labels, ['.agent']);
  assert.equal(legacyAgent.version, undefined);
  assert.equal(legacyAgent.project_scoped, false);

  // Project-scoped .agent skill + fallback markdown description
  const projAgent = byName.get('proj-agent-skill')!;
  assert.ok(projAgent);
  assert.equal(projAgent.source, 'agents');
  assert.equal(projAgent.source_label, '.agent');
  assert.equal(projAgent.project_scoped, true);
  assert.match(projAgent.description, /Scoped to the project \.agent directory/);

  // Env-overridden codex/claude/dsh and project-scoped codex
  assert.equal(byName.get('codex-env-skill')?.source, 'codex');
  assert.equal(byName.get('codex-env-skill')?.source_label, '.codex');
  assert.equal(byName.get('codex-env-skill')?.project_scoped, false);
  assert.equal(byName.get('proj-codex-skill')?.project_scoped, true);
  assert.equal(byName.get('claude-nested-skill')?.source, 'claude');
  assert.equal(byName.get('claude-nested-skill')?.source_label, '.claude');
  assert.equal(byName.get('dsh-env-skill')?.source, 'dsh');
  assert.equal(byName.get('dsh-env-skill')?.source_label, '.dsh');

  // All .gemini locations
  for (const geminiName of [
    'gemini-direct',
    'gemini-agy',
    'gemini-global',
    'gemini-cli',
    'gemini-api-cli',
    'gdrive-helper',
    'agy-builtin',
    'crossnode-builtin',
    'proj-gemini-skill',
  ]) {
    const entry = byName.get(geminiName);
    assert.ok(entry, `Expected ${geminiName} to be discovered`);
    assert.equal(entry.source, 'gemini');
    assert.equal(entry.source_label, '.gemini');
    assert.deepEqual(entry.sources, ['gemini']);
    assert.deepEqual(entry.source_labels, ['.gemini']);
  }
  assert.equal(byName.get('proj-gemini-skill')?.project_scoped, true);
  assert.equal(byName.get('gemini-api-cli')?.project_scoped, false);
});

test('discoverSlashSkills skips .system, .git, node_modules, empty SKILL.md, and oversized SKILL.md', async (t) => {
  const home = await tempDir(t, 'crossnode-slash-skip-');
  const agentsSkills = path.join(home, '.agents', 'skills');

  await writeSkill(
    path.join(agentsSkills, 'valid-skill'),
    `---\nname: valid-skill\ndescription: Valid\n---\n`,
  );
  await writeSkill(
    path.join(agentsSkills, '.system', 'sys-skill'),
    `---\nname: sys-skill\ndescription: Should skip .system level 1\n---\n`,
  );
  await writeSkill(
    path.join(agentsSkills, 'group', '.system', 'sys-nested'),
    `---\nname: sys-nested\ndescription: Should skip .system level 2\n---\n`,
  );
  await writeSkill(
    path.join(agentsSkills, '.git', 'git-skill'),
    `---\nname: git-skill\ndescription: Should skip .git\n---\n`,
  );
  await writeSkill(
    path.join(agentsSkills, 'node_modules', 'nm-skill'),
    `---\nname: nm-skill\ndescription: Should skip node_modules\n---\n`,
  );
  await writeSkill(
    path.join(agentsSkills, 'group', 'node_modules', 'nm-nested'),
    `---\nname: nm-nested\ndescription: Should skip nested node_modules\n---\n`,
  );
  await writeSkill(path.join(agentsSkills, 'empty-file'), '');
  await writeSkill(path.join(agentsSkills, 'whitespace-only'), '   \n\t\r\n  ');
  await writeSkill(
    path.join(agentsSkills, 'too-big'),
    `---\nname: too-big\ndescription: Huge\n---\n` + 'x'.repeat(MAX_SKILL_FILE_BYTES + 128),
  );

  const result = await discoverSlashSkills({ home, env: {}, sources: ['agents'] });
  assert.deepEqual(
    result.skills.map((s) => s.name),
    ['valid-skill'],
  );
});

test('discoverSlashSkills filters by sources, orders scanned_sources canonically, and handles empty sources without fs access', async (t) => {
  const home = await tempDir(t, 'crossnode-slash-filter-');
  await writeSkill(
    path.join(home, '.agents', 'skills', 'shared-skill'),
    `---\nname: shared-skill\ndescription: Shared across agents and codex\n---\n`,
  );
  await writeSkill(
    path.join(home, '.codex', 'skills', 'shared-skill'),
    `---\nname: shared-skill\ndescription: Codex copy\n---\n`,
  );
  await writeSkill(
    path.join(home, '.codex', 'skills', 'codex-only'),
    `---\nname: codex-only\ndescription: Only in codex\n---\n`,
  );
  await writeSkill(
    path.join(home, '.claude', 'skills', 'claude-only'),
    `---\nname: claude-only\ndescription: Only in claude\n---\n`,
  );
  await writeSkill(
    path.join(home, '.gemini', 'skills', 'gemini-only'),
    `---\nname: gemini-only\ndescription: Only in gemini\n---\n`,
  );

  // Exclude codex; pass unsorted & duplicated sources to verify canonical dedup
  const filtered = await discoverSlashSkills({
    home,
    env: {},
    sources: ['gemini', 'claude', 'agents', 'gemini'],
  });
  assert.deepEqual(filtered.scanned_sources, ['agents', 'claude', 'gemini']);
  assert.equal(
    filtered.skills.some((s) => s.name === 'codex-only'),
    false,
  );
  assert.deepEqual(
    filtered.skills.map((s) => s.name),
    ['claude-only', 'gemini-only', 'shared-skill'],
  );
  const shared = filtered.skills.find((s) => s.name === 'shared-skill')!;
  assert.deepEqual(shared.sources, ['agents']);
  assert.deepEqual(shared.source_labels, ['.agents']);

  // Explicit empty sources returns immediately without accessing filesystem
  const empty = await discoverSlashSkills({
    home: path.join(home, 'does-not-exist-\0-invalid'),
    env: {},
    sources: [],
  });
  assert.deepEqual(empty, { skills: [], scanned_sources: [] });
});

test('discoverSlashSkills merges cross-source duplicates, symlinks, and .gemini builtin copies while preserving same-root distinct folders', async (t) => {
  const root = await tempDir(t, 'crossnode-slash-merge-');
  const home = path.join(root, 'home');
  const projectRoot = path.join(root, 'project');

  // 1. Cross-source same name + project-scoped flag aggregation
  const agentsSharedPath = await writeSkill(
    path.join(home, '.agents', 'skills', 'deploy-helper'),
    `---\nname: deploy-helper\ndescription: Deploy helper\n---\n`,
  );
  const codexSharedPath = await writeSkill(
    path.join(projectRoot, '.codex', 'skills', 'deploy-helper'),
    `---\nname: deploy-helper\ndescription: Project codex deploy helper\nversion: 2.1.0\n---\n`,
  );
  const dshSharedPath = await writeSkill(
    path.join(home, '.dsh', 'skills', 'deploy-helper'),
    `---\nname: deploy-helper\ndescription: DSH deploy helper\n---\n`,
  );

  // 2. Multiple .gemini builtin copies deduplicate into a single .gemini entry
  const agyBuiltinPath = await writeSkill(
    path.join(home, '.gemini', 'antigravity', 'builtin', 'skills', 'antigravity_guide'),
    `---\nname: antigravity-guide\ndescription: Antigravity guide\n---\n`,
  );
  const agyCliBuiltinPath = await writeSkill(
    path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills', 'antigravity_guide'),
    `---\nname: antigravity-guide\ndescription: Antigravity guide\n---\n`,
  );
  const crossnodeBuiltinPath = await writeSkill(
    path.join(home, '.gemini', 'crossnode', 'builtin', 'skills', 'antigravity_guide'),
    `---\nname: antigravity-guide\ndescription: Antigravity guide\n---\n`,
  );

  // 3. Same skill in both .agents and .agent prefers .agents label
  const dotAgentsPath = await writeSkill(
    path.join(home, '.agents', 'skills', 'dual-agent'),
    `---\nname: dual-agent\ndescription: Dual agent skill\n---\n`,
  );
  const dotAgentPath = await writeSkill(
    path.join(home, '.agent', 'skills', 'dual-agent'),
    `---\nname: dual-agent\ndescription: Dual agent legacy copy\n---\n`,
  );

  // 4. Same root, different folder names declaring the same frontmatter name stay distinct
  await writeSkill(
    path.join(home, '.agents', 'skills', 'same-fm-v1'),
    `---\nname: shared-fm\ndescription: First variant\n---\n`,
  );
  await writeSkill(
    path.join(home, '.agents', 'skills', 'same-fm-v2'),
    `---\nname: shared-fm\ndescription: Second variant\n---\n`,
  );

  // 5. Symlink/junction across sources pointing to the same real directory merges into one entry
  const symlinkTarget = await writeSkill(
    path.join(home, '.agents', 'skills', 'linked-skill'),
    `---\nname: linked-skill\ndescription: Linked across agents and claude\n---\n`,
  );
  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  await fs.mkdir(claudeSkillsDir, { recursive: true });
  const symlinkPath = path.join(claudeSkillsDir, 'linked-skill-alias');
  await fs.symlink(symlinkTarget, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');

  const result = await discoverSlashSkills({ home, projectRoot, env: {} });
  const byName = new Map(result.skills.map((s) => [s.name, s]));

  // Verify cross-source merge
  const deploy = byName.get('deploy-helper')!;
  assert.ok(deploy);
  assert.equal(deploy.source, 'agents');
  assert.equal(deploy.source_label, '.agents');
  assert.deepEqual(deploy.sources, ['agents', 'codex', 'dsh']);
  assert.deepEqual(deploy.source_labels, ['.agents', '.codex', '.dsh']);
  assert.equal(deploy.project_scoped, true);
  assert.equal(deploy.version, '2.1.0');
  assert.deepEqual(deploy.source_paths, [agentsSharedPath, codexSharedPath, dshSharedPath]);

  // Verify .gemini builtin copies deduped to one .gemini entry
  const guideEntries = result.skills.filter((s) => s.name === 'antigravity-guide');
  assert.equal(guideEntries.length, 1);
  const guide = guideEntries[0]!;
  assert.equal(guide.source, 'gemini');
  assert.equal(guide.source_label, '.gemini');
  assert.deepEqual(guide.sources, ['gemini']);
  assert.deepEqual(guide.source_labels, ['.gemini']);
  assert.deepEqual(guide.source_paths, [agyBuiltinPath, agyCliBuiltinPath, crossnodeBuiltinPath]);

  // Verify .agents preferred over .agent while preserving both paths
  const dual = byName.get('dual-agent')!;
  assert.ok(dual);
  assert.equal(dual.source, 'agents');
  assert.equal(dual.source_label, '.agents');
  assert.deepEqual(dual.sources, ['agents']);
  assert.deepEqual(dual.source_labels, ['.agents']);
  assert.deepEqual(dual.source_paths, [dotAgentsPath, dotAgentPath]);

  // Verify same-root distinct folders with same frontmatter name are NOT lost
  const variant1 = result.skills.find((s) => s.id === 'same-fm-v1');
  const variant2 = result.skills.find((s) => s.id === 'same-fm-v2');
  assert.ok(variant1);
  assert.ok(variant2);
  assert.equal(variant1.name, 'shared-fm');
  assert.equal(variant2.name, 'same-fm-v2');

  // Verify symlink merged into single entry
  const linked = byName.get('linked-skill')!;
  assert.ok(linked);
  assert.equal(byName.has('linked-skill-alias'), false);
  assert.deepEqual(linked.sources, ['agents', 'claude']);
  assert.deepEqual(linked.source_labels, ['.agents', '.claude']);
  assert.deepEqual(linked.source_paths, [symlinkTarget, path.resolve(symlinkPath)]);
});

test('WorkbenchPreferences persists slash_skill_sources with partial updates and degrades safely on invalid rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const prefs = new WorkbenchPreferences(db);

    // Default: slash_skill_sources omitted when no entries saved
    const initial = prefs.get();
    assert.equal(initial.slash_skill_sources, undefined);

    // Save a single exclusion (e.g. exclude .codex)
    const afterCodexOff = prefs.set(
      'zh-CN',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { codex: false },
    );
    assert.deepEqual(afterCodexOff.slash_skill_sources, { codex: false });

    // Partial update preserves previous keys and unrelated preferences
    const afterPartial = prefs.set(
      'en',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { markdown: true },
      { gemini: false, imported: false },
    );
    assert.equal(afterPartial.locale, 'en');
    assert.deepEqual(afterPartial.word_wrap, { markdown: true });
    assert.deepEqual(afterPartial.slash_skill_sources, {
      codex: false,
      gemini: false,
      imported: false,
    });

    // Legacy 1-arg set preserves slash_skill_sources
    const afterLocaleOnly = prefs.set('zh-TW');
    assert.equal(afterLocaleOnly.locale, 'zh-TW');
    assert.deepEqual(afterLocaleOnly.slash_skill_sources, {
      codex: false,
      gemini: false,
      imported: false,
    });

    // Re-enabling codex updates only codex
    const afterCodexOn = prefs.set(
      'zh-TW',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { codex: true },
    );
    assert.deepEqual(afterCodexOn.slash_skill_sources, {
      codex: true,
      gemini: false,
      imported: false,
    });

    // Corrupted SQLite row is ignored safely
    db.prepare(
      'INSERT INTO workbench_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    ).run('slash_skill_sources.claude', 'not-a-bool');
    assert.equal(prefs.get().slash_skill_sources?.claude, undefined);
  } finally {
    db.close();
  }
});

test('Zod contracts enforce system.preferences.set slash_skill_sources and extensions.slash_skills bidirectionally', () => {
  // system.preferences.set — valid inputs
  assert.equal(
    procedures['system.preferences.set'].safeParse({
      slash_skill_sources: { codex: false },
    }).success,
    true,
  );
  assert.equal(
    procedures['system.preferences.set'].safeParse({
      slash_skill_sources: {
        agents: true,
        codex: false,
        claude: true,
        dsh: true,
        gemini: false,
        imported: true,
      },
    }).success,
    true,
  );

  // system.preferences.set — invalid inputs
  assert.equal(
    procedures['system.preferences.set'].safeParse({ slash_skill_sources: {} }).success,
    false,
  );
  assert.equal(
    procedures['system.preferences.set'].safeParse({
      slash_skill_sources: { unknown_source: false },
    }).success,
    false,
  );
  assert.equal(
    procedures['system.preferences.set'].safeParse({
      slash_skill_sources: { codex: 'false' },
    }).success,
    false,
  );

  // extensions.slash_skills — valid inputs
  assert.equal(procedures['extensions.slash_skills'].safeParse({}).success, true);
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ project_id: 'proj_1' }).success,
    true,
  );
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ sources: [] }).success,
    true,
  );
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({
      project_id: 'proj_1',
      sources: ['agents', 'claude', 'dsh', 'gemini'],
    }).success,
    true,
  );

  // extensions.slash_skills — invalid inputs
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ sources: ['codex', 'codex'] }).success,
    false,
  );
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ sources: ['imported'] }).success,
    false,
  );
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ sources: ['unknown'] }).success,
    false,
  );
  assert.equal(
    procedures['extensions.slash_skills'].safeParse({ extra_field: true }).success,
    false,
  );
});

test('backend-dispatch wires system.preferences.set slash_skill_sources and extensions.slash_skills', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const preferences = new WorkbenchPreferences(db);
    const calls: Array<{ input: unknown; projectRoot?: string }> = [];
    const mockBackend = {
      preferences,
      config: (projectId: string) =>
        projectId === 'local_proj'
          ? { node_id: 'local', workspace: { root: '/local/workspace' } }
          : { node_id: 'remote_node_1', workspace: { root: '/remote/workspace' } },
      extensions: {
        discoverSlashSkills: async (input: unknown, projectRoot?: string) => {
          calls.push({ input, projectRoot });
          return { skills: [], scanned_sources: [] };
        },
      },
    } as unknown as Backend;

    const updated = (await dispatchManagementProcedure(mockBackend, 'system.preferences.set', {
      slash_skill_sources: { codex: false, gemini: true },
    })) as { slash_skill_sources?: Record<string, boolean> };
    assert.deepEqual(updated.slash_skill_sources, { codex: false, gemini: true });

    await dispatchManagementProcedure(mockBackend, 'extensions.slash_skills', {
      project_id: 'local_proj',
      sources: ['agents', 'claude'],
    });
    await dispatchManagementProcedure(mockBackend, 'extensions.slash_skills', {
      project_id: 'remote_proj',
      sources: ['agents'],
    });
    await dispatchManagementProcedure(mockBackend, 'extensions.slash_skills', {});

    assert.deepEqual(calls, [
      { input: { project_id: 'local_proj', sources: ['agents', 'claude'] }, projectRoot: '/local/workspace' },
      { input: { project_id: 'remote_proj', sources: ['agents'] }, projectRoot: undefined },
      { input: {}, projectRoot: undefined },
    ]);
    assert.equal(isIdempotentReadMethod('extensions.slash_skills'), true);
  } finally {
    db.close();
  }
});
