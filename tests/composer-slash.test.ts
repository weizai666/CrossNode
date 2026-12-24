import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeComposerSlash,
  buildExtensionSkillSlashCommands,
  buildInlineSlashSegments,
  buildInlineSlashText,
  buildStagedSlashSegments,
  buildStagedSlashText,
  composerSegmentsHaveSlash,
  filterSlashCommands,
  formatNativeSlashPayload,
  parseSentSlashCommand,
  slashCommandAcceptsArgs,
  slashCommandSupportsChip,
  slashMatchesCommand,
  slashMatchRank,
  type SlashCommandDescriptor,
} from '../packages/workbench/src/lib-composer-slash.ts';
import { mentionQuoteItem, type ComposerSegment } from '../packages/workbench/src/lib-quote.ts';

const commands: SlashCommandDescriptor[] = [
  { name: 'plan', acceptsArgument: true },
  { name: 'boost', acceptsArgument: true, stageArgument: true, nativeInput: true },
  { name: 'btw', acceptsArgument: true, requiresArgument: true },
  { name: 'compact' },
  { name: 'new', aliases: ['clear'] },
];

test('leading slash before existing CJK or English text matches in prefix mode at caret', () => {
  const cjk = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/再详细给我剖析一下',
    legacyQuotes: [],
    selection: { start: 1, end: 1 },
    commands,
  });
  assert.equal(cjk.matched, true);
  assert.equal(cjk.chipActive, false);
  assert.equal(cjk.matchMode, 'prefix');
  assert.equal(cjk.query, '');
  assert.equal(cjk.exactFilter, false);
  assert.equal(cjk.hasTrailingContent, true);
  assert.equal(cjk.restText, '再详细给我剖析一下');

  const cjkFiltered = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/pl再详细给我剖析一下',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(cjkFiltered.matched, true);
  assert.equal(cjkFiltered.query, 'pl');
  assert.equal(cjkFiltered.exactFilter, false);
  assert.equal(cjkFiltered.restText, '再详细给我剖析一下');

  const english = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plrefactor auth',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(english.matched, true);
  assert.equal(english.query, 'pl');
  assert.equal(english.restText, 'refactor auth');
  assert.equal(english.exactFilter, false);
});

test('typing / before a sentence starting with a command name does not prematurely hijack it into a chip', () => {
  const beforePlanWord = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan the migration carefully',
    legacyQuotes: [],
    selection: { start: 1, end: 1 },
    commands,
  });
  assert.equal(beforePlanWord.chipActive, false);
  assert.equal(beforePlanWord.matched, true);
  assert.equal(beforePlanWord.matchMode, 'prefix');
  assert.equal(beforePlanWord.query, '');
  assert.equal(beforePlanWord.restText, 'plan the migration carefully');

  // Once caret is at/after `/plan `, chip mode activates normally.
  const asChip = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan the migration carefully',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands,
  });
  assert.equal(asChip.chipActive, true);
  assert.equal(asChip.chipCommand?.name, 'plan');
  assert.equal(asChip.chipArgsText, 'the migration carefully');
  assert.equal(asChip.args, 'the migration carefully');
});

test('leading slash before inline quotes opens popup and stages chip without losing quotes', () => {
  const q1 = { id: 'q1', text: '非 self 的内置子 Agent 默认 mcpServers: []' };
  const q2 = { id: 'q2', text: 'Crossnode 这边的错位在于：即使用户真实项目有 Git' };
  const baseQuotes: ComposerSegment[] = [
    { type: 'quote', quote: q1 },
    { type: 'text', text: ' 再详细给我剖析一下这部分内容；\n' },
    { type: 'quote', quote: q2 },
    { type: 'text', text: ' 这部分有办法解决么' },
  ];

  // Typed `/` (or `/ `) before inline quotes
  for (const [prefix, caret] of [
    ['/', 1],
    ['/ ', 2],
  ] as const) {
    const state = analyzeComposerSlash({
      useRichQuotes: true,
      segments: [{ type: 'text', text: prefix }, ...baseQuotes],
      text: '',
      legacyQuotes: [],
      selection: { start: caret, end: caret },
      commands,
    });
    assert.equal(state.matched, true);
    assert.equal(state.chipActive, false);
    assert.equal(state.query, '');
    assert.equal(state.exactFilter, false);
    assert.equal(state.hasTrailingContent, true);
    assert.equal(state.hasTrailingQuotes, true);
    assert.equal(state.restSegments.length, 4);
  }

  // Moving caret into the trailing body after `/ ` closes the popup instead of staying stuck open
  const movedIntoBody = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [{ type: 'text', text: '/ ' }, ...baseQuotes],
    text: '',
    legacyQuotes: [],
    selection: { start: 8, end: 8 },
    commands,
  });
  assert.equal(movedIntoBody.matched, false);

  // Staging `/plan ` preserves both quote segments intact and activates chip mode
  const staged = buildStagedSlashSegments('plan', baseQuotes);
  const chipState = analyzeComposerSlash({
    useRichQuotes: true,
    segments: staged,
    text: '',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands,
  });
  assert.equal(chipState.chipActive, true);
  assert.equal(chipState.chipCommand?.name, 'plan');
  assert.equal(chipState.chipSegments.length, 4);
  assert.equal(chipState.hasTrailingQuotes, true);
  assert.match(chipState.args, /^> 非 self 的内置子 Agent/);
  assert.match(chipState.args, /> Crossnode 这边的错位在于/);
  assert.match(chipState.args, /这部分有办法解决么$/);

  // Native slash payload separates leading blockquote cleanly with a blank line
  const nativePayload = formatNativeSlashPayload('boost', chipState.args, chipState.hasTrailingQuotes);
  assert.ok(nativePayload.startsWith('/boost\n\n> 非 self'));
});

test('editing in the middle of an existing command token replaces the whole token', () => {
  const midToken = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan',
    legacyQuotes: [],
    selection: { start: 3, end: 3 },
    commands,
  });
  assert.equal(midToken.matched, true);
  assert.equal(midToken.query, 'pl');
  assert.equal(midToken.restText, '');
  assert.equal(midToken.hasTrailingContent, false);
});

test('no-argument command with trailing args stays matched for warning and rejects args', () => {
  const compactWithArgs = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/compact foo',
    legacyQuotes: [],
    selection: { start: 12, end: 12 },
    commands,
  });
  assert.equal(compactWithArgs.matched, true);
  assert.equal(compactWithArgs.chipActive, false);
  assert.equal(compactWithArgs.query, 'compact');
  assert.equal(compactWithArgs.exactFilter, true);
  assert.equal(compactWithArgs.args, 'foo');
  const filtered = commands.filter((cmd) => slashMatchesCommand(cmd, compactWithArgs.query, compactWithArgs.exactFilter));
  assert.deepEqual(filtered.map((c) => c.name), ['compact']);
  assert.equal(slashCommandAcceptsArgs(filtered[0]!, compactWithArgs.args), false);
});

test('parseSentSlashCommand extracts leading known/advertised commands and ignores paths or mid-sentence tokens', () => {
  const boostZh = parseSentSlashCommand(
    '/boost 我们今天的任务是给cross node设计一个类似/swarm的多agent协作功能',
    [{ name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' }],
    'zh-CN',
  );
  assert.deepEqual(boostZh, {
    name: 'boost',
    canonical: 'boost',
    description: '深度思考、多视角规划与严谨验证模式',
    rest: '我们今天的任务是给cross node设计一个类似/swarm的多agent协作功能',
    separatedByNewline: false,
  });

  const boostEn = parseSentSlashCommand(
    '/boost design multi-agent orchestration',
    [{ name: 'boost', description: 'Invoke the Boost multi-agent orchestrator for complex tasks.' }],
    'en',
  );
  assert.equal(boostEn?.description, 'Invoke the Boost multi-agent orchestrator for complex tasks.');
  assert.equal(boostEn?.rest, 'design multi-agent orchestration');

  const solo = parseSentSlashCommand('/grill-me', undefined, 'zh-CN');
  assert.deepEqual(solo, {
    name: 'grill-me',
    canonical: 'grill-me',
    description: '通过交互追问对齐需求细节与边界方案',
    rest: '',
    separatedByNewline: false,
  });

  const withQuote = parseSentSlashCommand('/boost\n\n> quoted text\n\nfollow-up', undefined, 'en');
  assert.equal(withQuote?.name, 'boost');
  assert.equal(withQuote?.separatedByNewline, true);
  assert.equal(withQuote?.rest, '> quoted text\n\nfollow-up');

  const custom = parseSentSlashCommand(
    '/deploy-preview check staging',
    [{ name: 'deploy-preview', description: 'Deploy a preview build to staging.' }],
    'zh-CN',
  );
  assert.equal(custom?.name, 'deploy-preview');
  assert.equal(custom?.description, 'Deploy a preview build to staging.');
  assert.equal(custom?.rest, 'check staging');

  assert.equal(parseSentSlashCommand('/usr/bin/env python3'), null);
  assert.equal(parseSentSlashCommand('/api/v1/users 报错了'), null);
  assert.equal(parseSentSlashCommand('/tmp 目录下有什么'), null);
  assert.equal(parseSentSlashCommand('我们设计一个类似/swarm的功能'), null);
});

test('inline non-leading slash triggers after spaces, newlines, CJK, punctuation, and atomic quote/mention segments', () => {
  const extendedCommands: SlashCommandDescriptor[] = [
    ...commands,
    { name: 'swarm', acceptsArgument: true, requiresArgument: true },
    { name: 'code-review', acceptsArgument: true, stageArgument: true, nativeInput: true },
  ];

  // 1) After space at end of text (trims redundant trailing space before `/`)
  const afterSpaceEnd = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我分析 /pl',
    legacyQuotes: [],
    selection: { start: 8, end: 8 },
    commands: extendedCommands,
  });
  assert.equal(afterSpaceEnd.matched, true);
  assert.equal(afterSpaceEnd.matchMode, 'inline');
  assert.equal(afterSpaceEnd.query, 'pl');
  assert.equal(afterSpaceEnd.triggerStart, 5);
  assert.equal(afterSpaceEnd.triggerEnd, 8);
  assert.equal(afterSpaceEnd.restText, '帮我分析');
  assert.equal(afterSpaceEnd.restCaretOffset, 4);
  assert.equal(afterSpaceEnd.hasTrailingContent, true);
  assert.equal(afterSpaceEnd.exactFilter, false);

  // 2) After English word + space
  const afterEnglishSpace = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: 'hello /code-review',
    legacyQuotes: [],
    selection: { start: 18, end: 18 },
    commands: extendedCommands,
  });
  assert.equal(afterEnglishSpace.matched, true);
  assert.equal(afterEnglishSpace.matchMode, 'inline');
  assert.equal(afterEnglishSpace.query, 'code-review');
  assert.equal(afterEnglishSpace.restText, 'hello');
  assert.equal(afterEnglishSpace.restCaretOffset, 5);

  // 3) Directly attached to CJK (mid-sentence and end-of-text)
  const cjkEnd = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我用/boost',
    legacyQuotes: [],
    selection: { start: 9, end: 9 },
    commands: extendedCommands,
  });
  assert.equal(cjkEnd.matched, true);
  assert.equal(cjkEnd.matchMode, 'inline');
  assert.equal(cjkEnd.query, 'boost');
  assert.equal(cjkEnd.triggerStart, 3);
  assert.equal(cjkEnd.triggerEnd, 9);
  assert.equal(cjkEnd.restText, '帮我用');
  assert.equal(cjkEnd.restCaretOffset, 3);

  const cjkMid = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我用/pl审查',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands: extendedCommands,
  });
  assert.equal(cjkMid.matched, true);
  assert.equal(cjkMid.matchMode, 'inline');
  assert.equal(cjkMid.query, 'pl');
  assert.equal(cjkMid.restText, '帮我用审查');
  assert.equal(cjkMid.restCaretOffset, 3);

  // 4) After CJK/ASCII punctuation and brackets
  for (const sample of ['请看，/plan', '请看,/plan', '（/boost', '(/plan']) {
    const res = analyzeComposerSlash({
      useRichQuotes: false,
      segments: [],
      text: sample,
      legacyQuotes: [],
      selection: { start: sample.length, end: sample.length },
      commands: extendedCommands,
    });
    assert.equal(res.matched, true, `expected match for ${sample}`);
    assert.equal(res.matchMode, 'inline');
  }

  // 5) After newline: preserves newline and cleans line-start / line-end horizontal spaces
  const afterNewlineEnd = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '第一行\n/swarm',
    legacyQuotes: [],
    selection: { start: 10, end: 10 },
    commands: extendedCommands,
  });
  assert.equal(afterNewlineEnd.matched, true);
  assert.equal(afterNewlineEnd.matchMode, 'inline');
  assert.equal(afterNewlineEnd.query, 'swarm');
  assert.equal(afterNewlineEnd.restText, '第一行\n');
  assert.equal(afterNewlineEnd.restCaretOffset, 4);

  const afterNewlineBeforeText = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '第一行\n/pl 第二行',
    legacyQuotes: [],
    selection: { start: 7, end: 7 },
    commands: extendedCommands,
  });
  assert.equal(afterNewlineBeforeText.matched, true);
  assert.equal(afterNewlineBeforeText.restText, '第一行\n第二行');
  assert.equal(afterNewlineBeforeText.restCaretOffset, 4);

  const endOfFirstLine = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '第一行 /pl\n第二行',
    legacyQuotes: [],
    selection: { start: 7, end: 7 },
    commands: extendedCommands,
  });
  assert.equal(endOfFirstLine.matched, true);
  assert.equal(endOfFirstLine.restText, '第一行\n第二行');
  assert.equal(endOfFirstLine.restCaretOffset, 3);

  // 6) Mid-sentence whitespace collapse & mid-token continuation absorption
  const midTokenEdit = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我 /pl' + 'an 一下',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands: extendedCommands,
  });
  assert.equal(midTokenEdit.matched, true);
  assert.equal(midTokenEdit.matchMode, 'inline');
  assert.equal(midTokenEdit.query, 'pl');
  assert.equal(midTokenEdit.triggerStart, 3);
  assert.equal(midTokenEdit.triggerEnd, 8);
  assert.equal(midTokenEdit.restText, '帮我 一下');
  assert.equal(midTokenEdit.restCaretOffset, 3);
  assert.equal(buildStagedSlashText('plan', midTokenEdit.restText), '/plan 帮我 一下');

  // Non-command continuation is NOT absorbed
  const nonCommandCont = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我 /plrefactor',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands: extendedCommands,
  });
  assert.equal(nonCommandCont.matched, true);
  assert.equal(nonCommandCont.triggerEnd, 6);
  assert.equal(nonCommandCont.restText, '帮我 refactor');
  assert.equal(nonCommandCont.restCaretOffset, 3);

  // 7) After inline quote and `@Agent` mention capsule without losing atomic segments
  const q1 = { id: 'q1', text: '第一段引用' };
  const q2 = { id: 'q2', text: '第二段引用' };
  const codex = mentionQuoteItem('m1', { profileId: 'p1', provider: 'codex', name: 'Codex' });

  const rightAfterQuote = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [
      { type: 'quote', quote: q1 },
      { type: 'text', text: '/plan' },
    ],
    text: '',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands: extendedCommands,
  });
  assert.equal(rightAfterQuote.matched, true);
  assert.equal(rightAfterQuote.matchMode, 'inline');
  assert.equal(rightAfterQuote.query, 'plan');
  assert.equal(rightAfterQuote.triggerStart, 1);
  assert.equal(rightAfterQuote.triggerEnd, 6);
  assert.equal(rightAfterQuote.restSegments.length, 1);
  assert.equal(rightAfterQuote.restSegments[0]?.type, 'quote');
  assert.equal(rightAfterQuote.restCaretOffset, 1);
  assert.equal(rightAfterQuote.hasTrailingQuotes, true);

  const betweenMentionAndQuote = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [
      { type: 'quote', quote: codex },
      { type: 'text', text: ' 帮我 /sw 审查 ' },
      { type: 'quote', quote: q2 },
    ],
    text: '',
    legacyQuotes: [],
    selection: { start: 8, end: 8 },
    commands: extendedCommands,
  });
  assert.equal(betweenMentionAndQuote.matched, true);
  assert.equal(betweenMentionAndQuote.matchMode, 'inline');
  assert.equal(betweenMentionAndQuote.query, 'sw');
  assert.equal(betweenMentionAndQuote.restCaretOffset, 5);
  assert.equal(betweenMentionAndQuote.hasTrailingQuotes, true);
  const staged = buildStagedSlashSegments('swarm', betweenMentionAndQuote.restSegments);
  const stagedChip = analyzeComposerSlash({
    useRichQuotes: true,
    segments: staged,
    text: '',
    legacyQuotes: [],
    selection: { start: '/swarm '.length + betweenMentionAndQuote.restCaretOffset, end: '/swarm '.length + betweenMentionAndQuote.restCaretOffset },
    commands: extendedCommands,
  });
  assert.equal(stagedChip.chipActive, true);
  assert.equal(stagedChip.chipCommand?.name, 'swarm');
  assert.equal(stagedChip.args, '@Codex 帮我 审查\n\n> 第二段引用');

  assert.equal(composerSegmentsHaveSlash([{ type: 'quote', quote: q1 }, { type: 'text', text: '/plan' }]), true);
  assert.equal(composerSegmentsHaveSlash([{ type: 'quote', quote: q1 }, { type: 'text', text: 'hello' }]), false);
});

test('inline slash blocks URLs, paths, slash compounds, dates, comments, range selections, and active leading chips', () => {
  const blockedCases: Array<{ label: string; text: string; caret: number }> = [
    { label: 'https:// right after second slash', text: 'visit https://', caret: 14 },
    { label: 'https:// path segment', text: 'visit https://example.com/plan', caret: 30 },
    { label: 'http:// url', text: 'open http://localhost/plan', caret: 26 },
    { label: 'relative file path', text: 'inspect src/app.ts', caret: 18 },
    { label: 'dot-slash path', text: 'run ./plan', caret: 10 },
    { label: 'parent-slash path', text: 'open ../plan', caret: 12 },
    { label: 'tilde home path', text: 'check ~/plan', caret: 12 },
    { label: 'windows path with forward slash', text: 'path C:\\a/plan', caret: 14 },
    { label: 'absolute multi-segment path at end', text: 'check /etc/hosts', caret: 16 },
    { label: 'inline /etc|/hosts mid-path', text: 'check /etc/hosts', caret: 10 },
    { label: 'inline /api|/v1 mid-path', text: 'call /api/v1', caret: 9 },
    { label: 'leading /etc|/hosts mid-path', text: '/etc/hosts', caret: 4 },
    { label: 'leading /api|/v1 mid-path', text: '/api/v1', caret: 4 },
    { label: 'english slash compound', text: 'use and/or here', caret: 10 },
    { label: 'date with slashes', text: 'date 2026/12/24', caret: 15 },
    { label: 'fraction with slash', text: 'ratio 1/2', caret: 9 },
    { label: 'spaced slash expression', text: 'A / B', caret: 4 },
    { label: 'leading double-slash at index 1', text: '// comment', caret: 1 },
    { label: 'leading double-slash at index 2', text: '// comment', caret: 2 },
    { label: 'inline double-slash comment at index 1', text: 'code // plan', caret: 6 },
    { label: 'inline double-slash comment at index 2', text: 'code // plan', caret: 7 },
    { label: 'hyphen before slash', text: 'foo-/plan', caret: 9 },
    { label: 'underscore before slash', text: 'foo_/plan', caret: 9 },
  ];

  for (const item of blockedCases) {
    const state = analyzeComposerSlash({
      useRichQuotes: false,
      segments: [],
      text: item.text,
      legacyQuotes: [],
      selection: { start: item.caret, end: item.caret },
      commands,
    });
    assert.equal(state.matched, false, `should NOT trigger for ${item.label}: "${item.text}"@${item.caret}`);
  }

  // Non-collapsed selection does not trigger inline slash
  const rangeSelected = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我 /plan 一下',
    legacyQuotes: [],
    selection: { start: 3, end: 8 },
    commands,
  });
  assert.equal(rangeSelected.matched, false);

  // Null selection does not trigger inline slash
  const nullSelection = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '帮我 /plan',
    legacyQuotes: [],
    selection: null,
    commands,
  });
  assert.equal(nullSelection.matched, false);

  // Already active leading chip must stay in chip mode and never re-trigger inline slash
  const withActiveChip = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan 帮我用/boost',
    legacyQuotes: [],
    selection: { start: 15, end: 15 },
    commands,
  });
  assert.equal(withActiveChip.chipActive, true);
  assert.equal(withActiveChip.chipCommand?.name, 'plan');
  assert.equal(withActiveChip.matchMode, 'full');
  assert.equal(withActiveChip.chipInlineTrigger, null);
});

test('filterSlashCommands ranks exact > prefix > token-prefix > substring and preserves strict exact mode', () => {
  const catalog: SlashCommandDescriptor[] = [
    { name: 'aplane', inlineInsert: true },
    { name: 'my-plan', inlineInsert: true },
    { name: 'planner', inlineInsert: true },
    { name: 'plan', acceptsArgument: true },
    { name: 'new', aliases: ['clear'] },
    { name: 'affiliate-article-writer', inlineInsert: true },
    { name: 'lovebichon-article-writer', inlineInsert: true },
    { name: 'anime-2d-h3-pipeline', inlineInsert: true },
    { name: 'minimax-h3-video-reverse', inlineInsert: true },
    { name: 'h3-prompt', inlineInsert: true },
    { name: 'code-review', inlineInsert: true },
    { name: 'my_skill:v2.0', inlineInsert: true },
    {
      name: 'apifox-success-case-builder-2',
      searchTerms: ['apifox-success-case-builder-2', 'apifox-success-case-builder'],
      inlineInsert: true,
    },
  ];

  // Empty query preserves exact original ordering (built-ins before skills)
  assert.deepEqual(
    filterSlashCommands(catalog, '', false).map((c) => c.name),
    catalog.map((c) => c.name),
  );

  // Multi-level rank ordering for 'plan': exact (0) > prefix (1) > token-prefix (2) > substring (3)
  assert.deepEqual(
    filterSlashCommands(catalog, 'plan', false).map((c) => c.name),
    ['plan', 'planner', 'my-plan', 'aplane'],
  );
  assert.equal(slashMatchRank(catalog[3]!, 'plan', false), 0);
  assert.equal(slashMatchRank(catalog[2]!, 'plan', false), 1);
  assert.equal(slashMatchRank(catalog[1]!, 'plan', false), 2);
  assert.equal(slashMatchRank(catalog[0]!, 'plan', false), 3);

  // Token-prefix queries after '-', '_', ':', '.'
  assert.deepEqual(
    filterSlashCommands(catalog, 'writer', false).map((c) => c.name),
    ['affiliate-article-writer', 'lovebichon-article-writer'],
  );
  assert.deepEqual(
    filterSlashCommands(catalog, 'h3', false).map((c) => c.name),
    ['h3-prompt', 'anime-2d-h3-pipeline', 'minimax-h3-video-reverse'],
  );
  assert.deepEqual(
    filterSlashCommands(catalog, 'review', false).map((c) => c.name),
    ['code-review'],
  );
  assert.deepEqual(
    filterSlashCommands(catalog, 'v2', false).map((c) => c.name),
    ['my_skill:v2.0'],
  );
  assert.deepEqual(
    filterSlashCommands(catalog, 'apifox-success-case-builder', false).map((c) => c.name),
    ['apifox-success-case-builder-2'],
  );

  // Exact mode strictly matches only name / aliases (never prefix, token-prefix, substring, or searchTerms)
  assert.deepEqual(
    filterSlashCommands(catalog, 'plan', true).map((c) => c.name),
    ['plan'],
  );
  assert.deepEqual(
    filterSlashCommands(catalog, 'clear', true).map((c) => c.name),
    ['new'],
  );
  assert.deepEqual(filterSlashCommands(catalog, 'writer', true), []);
  assert.deepEqual(filterSlashCommands(catalog, 'apifox-success-case-builder', true), []);
});

test('inlineInsert skills never activate chips, accept surrounding text, and insert cleanly in place', () => {
  const skillCmd: SlashCommandDescriptor = {
    name: 'wrangler',
    inlineInsert: true,
    searchTerms: ['wrangler'],
  };
  const apifoxCmd: SlashCommandDescriptor = {
    name: 'apifox-cli',
    inlineInsert: true,
    searchTerms: ['apifox-cli'],
  };
  const mixedCommands: SlashCommandDescriptor[] = [...commands, skillCmd, apifoxCmd];

  assert.equal(slashCommandSupportsChip(skillCmd), false);
  assert.equal(slashCommandAcceptsArgs(skillCmd, '部署 worker'), true);

  // Leading `/wrangler ` or `/wrangler deploy` does not trigger chip or re-open full-text menu
  for (const [text, selection] of [
    ['/wrangler ', { start: 10, end: 10 }],
    ['/wrangler 帮我部署', { start: 14, end: 14 }],
    ['/wrangler 帮我部署', null],
  ] as const) {
    const state = analyzeComposerSlash({
      useRichQuotes: false,
      segments: [],
      text,
      legacyQuotes: [],
      selection,
      commands: mixedCommands,
    });
    assert.equal(state.chipActive, false);
    assert.equal(state.matched, false, `must not re-trigger for "${text}"`);
  }

  // Moving caret back inside `/wran|gler 帮我部署` still allows editing the token
  const editLeadingSkill = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/wrangler 帮我部署',
    legacyQuotes: [],
    selection: { start: 5, end: 5 },
    commands: mixedCommands,
  });
  assert.equal(editLeadingSkill.matched, true);
  assert.equal(editLeadingSkill.matchMode, 'prefix');
  assert.equal(editLeadingSkill.triggerStart, 0);
  assert.equal(editLeadingSkill.triggerEnd, 9);

  // Plain-text inline replacements: beginning, mid-sentence with trailing space, CJK direct, multiple skills
  assert.deepEqual(buildInlineSlashText('/apif', 0, 5, 'apifox-cli'), {
    text: '/apifox-cli ',
    caret: 12,
  });
  assert.deepEqual(buildInlineSlashText('请用 /apif 检查', 3, 8, 'apifox-cli'), {
    text: '请用 /apifox-cli 检查',
    caret: 15,
  });
  assert.deepEqual(buildInlineSlashText('请用/apif检查', 2, 7, 'apifox-cli'), {
    text: '请用/apifox-cli 检查',
    caret: 14,
  });
  const afterFirst = buildInlineSlashText('先用 /wr', 3, 6, 'wrangler');
  assert.deepEqual(afterFirst, { text: '先用 /wrangler ', caret: 13 });
  const secondDraft = afterFirst.text + '再用 /apif';
  const afterSecond = buildInlineSlashText(secondDraft, 16, 21, 'apifox-cli');
  assert.deepEqual(afterSecond, {
    text: '先用 /wrangler 再用 /apifox-cli ',
    caret: 28,
  });

  // Rich-segment inline replacement preserves quotes and mentions with exact caret
  const q1 = { id: 'q-inline-skill', text: '接口返回 500' };
  const mention = mentionQuoteItem('m-codex', {
    profileId: 'p-codex',
    provider: 'codex',
    name: 'Codex',
  });
  const richDoc: ComposerSegment[] = [
    { type: 'quote', quote: mention },
    { type: 'text', text: ' 请用 /apif ' },
    { type: 'quote', quote: q1 },
  ];
  const richRes = buildInlineSlashSegments(richDoc, 5, 10, 'apifox-cli');
  assert.deepEqual(richRes.segments, [
    { type: 'quote', quote: mention },
    { type: 'text', text: ' 请用 /apifox-cli ' },
    { type: 'quote', quote: q1 },
  ]);
  assert.equal(richRes.caret, 17);
});

test('active leading chip supports inline skill triggers in its body while preserving chip and URL/path guards', () => {
  const mixedCommands: SlashCommandDescriptor[] = [
    ...commands,
    { name: 'swarm', acceptsArgument: true, requiresArgument: true },
    { name: 'apifox-cli', inlineInsert: true },
    { name: 'affiliate-article-writer', inlineInsert: true },
    { name: 'minimax-h3-video-reverse', inlineInsert: true },
  ];

  // 1) Immediately at the start of chip body: `/swarm /apif`
  const atBodyStart = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/swarm /apif',
    legacyQuotes: [],
    selection: { start: 12, end: 12 },
    commands: mixedCommands,
  });
  assert.equal(atBodyStart.chipActive, true);
  assert.equal(atBodyStart.chipCommand?.name, 'swarm');
  assert.equal(atBodyStart.chipPrefixLength, 7);
  assert.deepEqual(atBodyStart.chipInlineTrigger, {
    query: 'apif',
    triggerStart: 7,
    triggerEnd: 12,
  });

  // 2) Mid-sentence inside chip body + inline insert keeps chip prefix and avoids double space
  const midBody = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/swarm 请用 /writer 写稿',
    legacyQuotes: [],
    selection: { start: 17, end: 17 },
    commands: mixedCommands,
  });
  assert.equal(midBody.chipActive, true);
  assert.deepEqual(midBody.chipInlineTrigger, {
    query: 'writer',
    triggerStart: 10,
    triggerEnd: 17,
  });
  const replaced = buildInlineSlashText(
    '/swarm 请用 /writer 写稿',
    midBody.chipInlineTrigger!.triggerStart,
    midBody.chipInlineTrigger!.triggerEnd,
    'affiliate-article-writer',
  );
  assert.equal(replaced.text, '/swarm 请用 /affiliate-article-writer 写稿');
  assert.equal(replaced.caret, 36);
  assert.equal(replaced.caret - midBody.chipPrefixLength, 29);

  // 3) CJK direct attachment inside `/plan ` chip body
  const cjkInsidePlan = analyzeComposerSlash({
    useRichQuotes: false,
    segments: [],
    text: '/plan 用/h3分析',
    legacyQuotes: [],
    selection: { start: 10, end: 10 },
    commands: mixedCommands,
  });
  assert.equal(cjkInsidePlan.chipActive, true);
  assert.equal(cjkInsidePlan.chipCommand?.name, 'plan');
  assert.deepEqual(cjkInsidePlan.chipInlineTrigger, {
    query: 'h3',
    triggerStart: 7,
    triggerEnd: 10,
  });

  // 4) Rich segments with `@Agent` capsule inside `/swarm ` chip body
  const mention = mentionQuoteItem('m-1', {
    profileId: 'p-codex',
    provider: 'codex',
    name: 'Codex',
  });
  const swarmRich: ComposerSegment[] = [
    { type: 'text', text: '/swarm ' },
    { type: 'quote', quote: mention },
    { type: 'text', text: ' 用/apif吧' },
  ];
  const richInsideSwarm = analyzeComposerSlash({
    useRichQuotes: true,
    segments: swarmRich,
    text: '',
    legacyQuotes: [],
    selection: { start: 15, end: 15 },
    commands: mixedCommands,
  });
  assert.equal(richInsideSwarm.chipActive, true);
  assert.equal(richInsideSwarm.chipCommand?.name, 'swarm');
  assert.deepEqual(richInsideSwarm.chipInlineTrigger, {
    query: 'apif',
    triggerStart: 10,
    triggerEnd: 15,
  });
  const richInserted = buildInlineSlashSegments(
    swarmRich,
    richInsideSwarm.chipInlineTrigger!.triggerStart,
    richInsideSwarm.chipInlineTrigger!.triggerEnd,
    'apifox-cli',
  );
  assert.deepEqual(richInserted.segments, [
    { type: 'text', text: '/swarm ' },
    { type: 'quote', quote: mention },
    { type: 'text', text: ' 用/apifox-cli 吧' },
  ]);
  assert.equal(richInserted.caret, 22);

  // 5) URL, path, and double-slash guards still block inline trigger inside active chip
  for (const [text, caret] of [
    ['/swarm 访问 https://example.com/apif', 34],
    ['/swarm 检查 src/apif', 18],
    ['/swarm //comment', 9],
    ['/swarm /etc/hosts', 11],
    ['/swarm /etc/hosts', 17],
  ] as const) {
    const blocked = analyzeComposerSlash({
      useRichQuotes: false,
      segments: [],
      text,
      legacyQuotes: [],
      selection: { start: caret, end: caret },
      commands: mixedCommands,
    });
    assert.equal(blocked.chipActive, true);
    assert.equal(blocked.chipInlineTrigger, null, `must block chip inline trigger for "${text}"@${caret}`);
  }
});

test('inline slash collapses double spaces after an inline quote while preserving real newline indents', () => {
  const q1 = { id: 'q-space', text: '上下文引用' };
  const afterQuoteDoubleSpace = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [
      { type: 'quote', quote: q1 },
      { type: 'text', text: '  /pl  foo' },
    ],
    text: '',
    legacyQuotes: [],
    selection: { start: 6, end: 6 },
    commands,
  });
  assert.equal(afterQuoteDoubleSpace.matched, true);
  assert.equal(afterQuoteDoubleSpace.matchMode, 'inline');
  assert.deepEqual(afterQuoteDoubleSpace.restSegments, [
    { type: 'quote', quote: q1 },
    { type: 'text', text: ' foo' },
  ]);
  assert.equal(afterQuoteDoubleSpace.restCaretOffset, 2);

  // Real newline indent inside segIndex > 0 stays preserved
  const afterQuoteNewlineIndent = analyzeComposerSlash({
    useRichQuotes: true,
    segments: [
      { type: 'quote', quote: q1 },
      { type: 'text', text: ' intro\n  /pl  foo' },
    ],
    text: '',
    legacyQuotes: [],
    selection: { start: 13, end: 13 },
    commands,
  });
  assert.equal(afterQuoteNewlineIndent.matched, true);
  assert.deepEqual(afterQuoteNewlineIndent.restSegments, [
    { type: 'quote', quote: q1 },
    { type: 'text', text: ' intro\n  foo' },
  ]);
});

test('buildExtensionSkillSlashCommands filters enabled skills, resolves duplicates, skips built-ins, and degrades safely', () => {
  const longDesc = 'A'.repeat(260);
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
          id: 'disabled-skill',
          kind: 'skill',
          enabled: false,
          metadata: { name: 'disabled-skill', description: 'Should be skipped', version: '1.0.0' },
        },
      },
      {
        definition: {
          id: 'grill-me',
          kind: 'skill',
          enabled: true,
          metadata: { name: 'grill-me', description: 'Collides with native command', version: '1.0.0' },
        },
      },
      {
        definition: {
          id: 'clear',
          kind: 'skill',
          enabled: true,
          metadata: { name: 'clear', description: 'Collides with /new alias', version: '1.0.0' },
        },
      },
      {
        definition: {
          id: 'apifox-success-case-builder-2',
          kind: 'skill',
          enabled: true,
          metadata: {
            name: 'apifox-success-case-builder',
            description: 'Duplicate display name copy',
            version: '1.2.0',
          },
        },
      },
      {
        definition: {
          id: 'apifox-success-case-builder',
          kind: 'skill',
          enabled: true,
          metadata: {
            name: 'apifox-success-case-builder',
            description: 'Primary case builder',
            version: '1.0.0',
          },
        },
      },
      {
        definition: {
          id: 'spaced-skill',
          kind: 'skill',
          enabled: true,
          metadata: {
            name: 'My Spaced Skill',
            description: '',
            version: '2.3.4',
          },
        },
      },
      {
        definition: {
          id: 'ext-custom-01',
          kind: 'skill',
          enabled: true,
          metadata: {
            name: 'custom-helper',
            description: 'Custom helper skill',
            version: '1.0.0',
          },
        },
      },
      {
        definition: {
          id: 'wrangler',
          kind: 'skill',
          enabled: true,
          metadata: {
            name: 'wrangler',
            description: longDesc,
            version: '1.0.0',
          },
        },
      },
    ],
  };

  const built = buildExtensionSkillSlashCommands(
    preview,
    [
      { name: 'new', aliases: ['clear'] },
      { name: 'grill-me' },
    ],
    { blocked: false },
  );

  assert.deepEqual(
    built.map((item) => item.name),
    [
      'apifox-success-case-builder',
      'apifox-success-case-builder-2',
      'custom-helper',
      'spaced-skill',
      'wrangler',
    ],
  );

  const dup = built.find((item) => item.name === 'apifox-success-case-builder-2')!;
  assert.equal(dup.badge, 'Skill');
  assert.equal(dup.inlineInsert, true);
  assert.equal(dup.disabled, false);
  assert.deepEqual(dup.searchTerms, ['apifox-success-case-builder-2', 'apifox-success-case-builder']);

  const custom = built.find((item) => item.name === 'custom-helper')!;
  assert.equal(custom.argumentHint, 'ext-custom-01');
  assert.deepEqual(custom.searchTerms, ['ext-custom-01', 'custom-helper']);

  const spaced = built.find((item) => item.name === 'spaced-skill')!;
  assert.equal(spaced.description, 'Skill v2.3.4');
  assert.deepEqual(spaced.searchTerms, ['spaced-skill', 'My Spaced Skill']);

  const wrangler = built.find((item) => item.name === 'wrangler')!;
  assert.equal(wrangler.description.length, 220);
  assert.ok(wrangler.description.endsWith('…'));

  // Blocked flag propagates to disabled
  const blockedItems = buildExtensionSkillSlashCommands(preview, [], { blocked: true });
  assert.ok(blockedItems.every((item) => item.disabled === true));

  // Malformed / null / empty payloads degrade cleanly to []
  assert.deepEqual(buildExtensionSkillSlashCommands(null, [], { blocked: false }), []);
  assert.deepEqual(buildExtensionSkillSlashCommands(undefined, [], { blocked: false }), []);
  assert.deepEqual(buildExtensionSkillSlashCommands({} as any, [], { blocked: false }), []);
});
