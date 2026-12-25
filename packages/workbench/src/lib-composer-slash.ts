import { t as tr, toTraditionalZh, type Locale } from './lib-i18n.ts';
import {
  composerSegmentsHasContent,
  composerSegmentsLength,
  composerSegmentsPlainText,
  composerSegmentsQuotes,
  formatComposerSegments,
  formatQuotedMessage,
  normalizeComposerSegments,
  sliceComposerSegments,
  type ComposerQuoteItem,
  type ComposerSegment,
  type ComposerSelectionRange,
} from './lib-quote.ts';

export interface SlashCommandDescriptor {
  name: string;
  aliases?: string[];
  /** Additional searchable terms (e.g. extension ID + display name) matched during non-exact fuzzy filtering. */
  searchTerms?: readonly string[];
  /** When true, selecting the item inserts `/<name> ` inline at the trigger range instead of promoting to a leading chip or executing an RPC. */
  inlineInsert?: boolean;
  disabled?: boolean;
  acceptsArgument?: boolean;
  requiresArgument?: boolean;
  stageArgument?: boolean;
  preserveArgument?: boolean;
  nativeInput?: boolean | ((argument: string) => boolean);
}

export interface ComposerInlineSlashTrigger {
  query: string;
  /** Full-document model offset of the trigger `/`. */
  triggerStart: number;
  /** Full-document model offset immediately after the matched `/query` token (including absorbed continuation). */
  triggerEnd: number;
}

export interface ComposerSlashState<T extends SlashCommandDescriptor> {
  chipActive: boolean;
  chipCommand: T | undefined;
  chipRawName: string;
  chipPrefixLength: number;
  chipArgsText: string;
  chipSegments: ComposerSegment[];
  /** Active inline `/` trigger inside an active leading chip's body (for `inlineInsert` skills), or null. */
  chipInlineTrigger: ComposerInlineSlashTrigger | null;
  matched: boolean;
  matchMode: 'prefix' | 'full' | 'inline' | null;
  query: string;
  args: string;
  restText: string;
  restSegments: ComposerSegment[];
  hasTrailingContent: boolean;
  hasTrailingQuotes: boolean;
  exactFilter: boolean;
  /** Model offset of the trigger `/` when matched, or null. */
  triggerStart: number | null;
  /** Model offset immediately after the matched `/query` token (including absorbed continuation), or null. */
  triggerEnd: number | null;
  /** Caret model offset inside `restSegments` / `restText` after removing the matched `/query` token. */
  restCaretOffset: number;
}

const SLASH_TOKEN_SEP_RE = /[-_:.]/;

function matchesTokenPrefix(candidate: string, query: string): boolean {
  for (let i = 1; i < candidate.length; i++) {
    if (SLASH_TOKEN_SEP_RE.test(candidate[i - 1]!) && !SLASH_TOKEN_SEP_RE.test(candidate[i]!)) {
      if (candidate.startsWith(query, i)) return true;
    }
  }
  return false;
}

/**
 * Computes a match rank for a slash command against `query` (lower is better, `null` = no match):
 * - `exact === true`: strict exact match against `name` / `aliases` only (rank 0).
 * - `exact === false`:
 *   - empty query -> 0 (preserves original list order)
 *   - 0: exact match on `name` / `aliases` / `searchTerms`
 *   - 1: prefix match
 *   - 2: token-prefix match (after `-`, `_`, `:`, `.`)
 *   - 3: substring match
 */
export function slashMatchRank(
  command: Pick<SlashCommandDescriptor, 'name' | 'aliases' | 'searchTerms'>,
  query: string,
  exact: boolean,
): number | null {
  const normalized = query.toLowerCase();
  if (exact) {
    const exactNames = [command.name, ...(command.aliases ?? [])];
    return exactNames.some((name) => name.toLowerCase() === normalized) ? 0 : null;
  }
  if (!normalized) return 0;
  const candidates = [
    command.name,
    ...(command.aliases ?? []),
    ...(command.searchTerms ?? []),
  ];
  let best: number | null = null;
  for (const raw of candidates) {
    const candidate = raw.toLowerCase();
    if (!candidate) continue;
    let rank: number | null = null;
    if (candidate === normalized) {
      rank = 0;
    } else if (candidate.startsWith(normalized)) {
      rank = 1;
    } else if (matchesTokenPrefix(candidate, normalized)) {
      rank = 2;
    } else if (candidate.includes(normalized)) {
      rank = 3;
    }
    if (rank !== null && (best === null || rank < best)) {
      best = rank;
      if (best === 0) break;
    }
  }
  return best;
}

export function slashMatchesCommand(
  command: Pick<SlashCommandDescriptor, 'name' | 'aliases' | 'searchTerms'>,
  query: string,
  exact: boolean,
): boolean {
  return slashMatchRank(command, query, exact) !== null;
}

/** Filters and stably sorts slash commands by match rank (exact > prefix > token-prefix > substring). */
export function filterSlashCommands<
  T extends Pick<SlashCommandDescriptor, 'name' | 'aliases' | 'searchTerms'>,
>(commands: readonly T[], query: string, exact: boolean): T[] {
  const normalized = query.toLowerCase();
  if (!exact && !normalized) return [...commands];
  const ranked: Array<{ command: T; rank: number }> = [];
  for (const command of commands) {
    const rank = slashMatchRank(command, normalized, exact);
    if (rank !== null) ranked.push({ command, rank });
  }
  if (!exact && ranked.length > 1) {
    ranked.sort((a, b) => a.rank - b.rank);
  }
  return ranked.map((entry) => entry.command);
}

export function slashCommandSupportsChip(command: SlashCommandDescriptor): boolean {
  if (command.inlineInsert) return false;
  return Boolean(
    command.acceptsArgument ||
      command.preserveArgument ||
      command.requiresArgument ||
      command.nativeInput,
  );
}

export function slashCommandAcceptsArgs(command: SlashCommandDescriptor, args: string): boolean {
  if (command.inlineInsert) return true;
  return Boolean(
    command.acceptsArgument ||
      command.preserveArgument ||
      (typeof command.nativeInput === 'function' ? command.nativeInput(args) : command.nativeInput),
  );
}

export function hasLeadingSlash(text: string): boolean {
  return /^\s*\//.test(text);
}

export function composerSegmentsHaveSlash(segments: readonly ComposerSegment[]): boolean {
  return segments.some((seg) => seg.type === 'text' && seg.text.includes('/'));
}

export function buildStagedSlashSegments(
  commandName: string,
  restSegments: readonly ComposerSegment[],
): ComposerSegment[] {
  return normalizeComposerSegments([
    { type: 'text', text: '/' + commandName + ' ' },
    ...restSegments,
  ]);
}

export function buildStagedSlashText(commandName: string, restText: string): string {
  return '/' + commandName + ' ' + restText;
}

/**
 * Replaces `[triggerStart, triggerEnd)` in plain text with `/<commandName> ` (avoiding a
 * duplicate space if a space already follows `triggerEnd`) and returns the new caret offset.
 */
export function buildInlineSlashText(
  text: string,
  triggerStart: number,
  triggerEnd: number,
  commandName: string,
): { text: string; caret: number } {
  const start = Math.max(0, Math.min(triggerStart, text.length));
  const end = Math.max(start, Math.min(triggerEnd, text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);
  const hasFollowingSpace = after.startsWith(' ');
  const inserted = hasFollowingSpace ? '/' + commandName : '/' + commandName + ' ';
  return {
    text: before + inserted + after,
    caret: start + 1 + commandName.length + 1,
  };
}

/**
 * Replaces `[triggerStart, triggerEnd)` in rich segments with `/<commandName> ` (avoiding a
 * duplicate space if a space already follows `triggerEnd`) while preserving quotes and mentions.
 */
export function buildInlineSlashSegments(
  segments: readonly ComposerSegment[],
  triggerStart: number,
  triggerEnd: number,
  commandName: string,
): { segments: ComposerSegment[]; caret: number } {
  const total = composerSegmentsLength(segments);
  const start = Math.max(0, Math.min(triggerStart, total));
  const end = Math.max(start, Math.min(triggerEnd, total));
  const before = sliceComposerSegments(segments, 0, start);
  const after = sliceComposerSegments(segments, end, total);
  const afterFirst = after[0];
  const hasFollowingSpace = afterFirst?.type === 'text' && afterFirst.text.startsWith(' ');
  const inserted = hasFollowingSpace ? '/' + commandName : '/' + commandName + ' ';
  return {
    segments: normalizeComposerSegments([
      ...before,
      { type: 'text', text: inserted },
      ...after,
    ]),
    caret: start + 1 + commandName.length + 1,
  };
}

export interface SentSlashCommandInfo {
  name: string;
  aliases?: readonly string[];
  description?: string;
}

export interface ParsedSentSlashCommand {
  name: string;
  canonical: string;
  description?: string;
  rest: string;
  separatedByNewline: boolean;
}

/** Shared bilingual labels for known native workflow and built-in slash commands. */
export const KNOWN_SLASH_COMMAND_LABELS: Record<string, { zh: string; en: string }> = {
  'code-review': { zh: '审查当前改动、PR、分支或指定路径', en: 'Review diff, PR, branch, or path' },
  'security-review': { zh: '对当前分支的待提交改动做安全审查', en: 'Security review of pending branch changes' },
  simplify: { zh: '检查改动代码的复用、简化与效率优化', en: 'Review changed code for reuse, simplification, and efficiency' },
  verify: { zh: '实际运行并验证代码改动是否符合预期', en: 'Verify that a code change works as expected' },
  batch: { zh: '规划并并行执行大规模批量代码修改', en: 'Plan and execute a large-scale change in parallel' },
  'deep-research': { zh: '多源检索与交叉核验的深度研究模式', en: 'Multi-source deep research with verification' },
  debug: { zh: '启用调试诊断并排查当前会话问题', en: 'Enable debug logging and diagnose issues' },
  init: { zh: '扫描代码库并初始化 CLAUDE.md 项目说明', en: 'Initialize CLAUDE.md with codebase documentation' },
  recap: { zh: '立即生成当前会话的一句话进度回顾', en: 'Generate a concise session recap now' },
  loop: { zh: '按固定时间间隔周期运行提示或命令', en: 'Run a prompt or command on a recurring interval' },
  'grill-me': { zh: '通过交互追问对齐需求细节与边界方案', en: 'Align on requirements and edge cases via interactive interview' },
  learn: { zh: '将本次会话总结的规范或技巧沉淀下来', en: 'Capture reusable guidelines or workflows from this session' },
  boost: { zh: '深度思考、多视角规划与严谨验证模式', en: 'Invoke the Boost multi-agent orchestrator for complex tasks.' },
  btw: { zh: '顺便提一个支线问题而不打断主任务', en: 'Ask a quick side question without derailing the active task' },
  'antigravity-guide': { zh: '查阅 Antigravity 官方使用与配置参考', en: 'Open the built-in Antigravity guide and reference' },
  plan: { zh: '先分析并制定方案', en: 'Analyze and plan before implementing' },
  goal: { zh: '设定持续推进的长期目标任务', en: 'Run a persistent goal-driven task until completion' },
  compact: { zh: '压缩当前会话上下文以释放窗口空间', en: 'Compact conversation context to free up context window' },
  diff: { zh: '查看本次会话改动的文件差异', en: 'View file changes in this conversation' },
  context: { zh: '查看当前会话上下文用量明细', en: 'Inspect current conversation context usage' },
  model: { zh: '切换当前会话使用的模型', en: 'Switch the model for this conversation' },
  effort: { zh: '调整当前会话的思考强度', en: 'Adjust thinking effort for this conversation' },
  rename: { zh: '重命名当前会话标题', en: 'Rename this conversation' },
  new: { zh: '基于当前项目开启新会话', en: 'Start a new conversation' },
  swarm: { zh: '启动多 Agent 协作编队共同完成任务', en: 'Coordinate a multi-agent swarm to collaborate on a task' },
  teamwork: { zh: '组建自主协作的多 Agent 团队处理大型任务', en: 'Run a team of autonomous agents collaborating on a large project' },
  schedule: { zh: '创建定时提醒或周期性自动任务', en: 'Schedule a one-shot timer or recurring task' },
  browser: { zh: '通过浏览器访问、检索或交互网页应用', en: 'Browse the web or interact with web applications' },
  review: { zh: '审查当前改动或指定代码', en: 'Review current changes or specified code' },
  fast: { zh: '切换快速响应模式', en: 'Toggle fast response mode' },
  ultracode: { zh: '切换 Ultracode 动态工作流编排（仅本次会话）', en: 'Toggle Ultracode dynamic workflow orchestration (session-only)' },
  advisor: { zh: '配置或切换顾问模型', en: 'Configure or switch the advisor model' },
};

const SENT_SLASH_COMMAND_RE = /^[ \t]*\/([A-Za-z][A-Za-z0-9_:-]{0,63})(?:([ \t]+|\r?\n+)([\s\S]*))?$/;

export function describeKnownSlashCommand(
  name: string,
  locale: Locale,
  customDescription?: string,
): string | undefined {
  const custom = customDescription?.trim();
  const known = KNOWN_SLASH_COMMAND_LABELS[name.toLowerCase()];
  if (locale === 'en') {
    return custom || known?.en;
  }
  if (known?.zh) {
    return locale === 'zh-TW' ? toTraditionalZh(known.zh) : known.zh;
  }
  return custom;
}

/**
 * Extracts a leading `/command` invocation from a sent user message so the transcript can render
 * it as an inline command control with hover description while leaving mid-sentence `/...` tokens
 * and filesystem/API paths untouched.
 */
export function parseSentSlashCommand(
  text: string,
  commands?: readonly SentSlashCommandInfo[],
  locale: Locale = 'zh-CN',
): ParsedSentSlashCommand | null {
  const match = text.match(SENT_SLASH_COMMAND_RE);
  if (!match) return null;
  const rawName = match[1]!;
  const lower = rawName.toLowerCase();
  const matched = commands?.find((cmd) => {
    const names = [cmd.name, ...(cmd.aliases ?? [])];
    return names.some((candidate) => candidate.toLowerCase() === lower);
  });
  const canonical = matched ? matched.name.toLowerCase() : lower;
  if (!matched && !KNOWN_SLASH_COMMAND_LABELS[canonical]) return null;
  const sep = match[2] ?? '';
  const rest = match[3] ?? '';
  const description = describeKnownSlashCommand(canonical, locale, matched?.description);
  return {
    name: rawName,
    canonical,
    description,
    rest,
    separatedByNewline: sep.includes('\n'),
  };
}

export function formatNativeSlashPayload(
  commandName: string,
  args: string,
  hasQuotes: boolean,
): string {
  if (!args) return '/' + commandName;
  const separator = hasQuotes && args.startsWith('>') ? '\n\n' : ' ';
  return '/' + commandName + separator + args;
}

const INLINE_SLASH_QUERY_CHAR_RE = /[a-zA-Z0-9_:-]/;
// Characters that immediately precede `/` in URLs, filesystem paths, comments, dates, fractions,
// or Latin slash-compounds (e.g. `https://`, `src/app.ts`, `./a`, `../b`, `~/x`, `C:\a/b`,
// `and/or`, `2026/12/24`, `1/2`, `//`). Whitespace, newlines, CJK, punctuation, brackets, and
// atomic quote/`@Agent` segments are allowed to precede an inline `/` command trigger.
const INLINE_SLASH_PREV_BLOCK_RE = /[A-Za-z0-9._~:/\\-]/;

function emptySlashState<T extends SlashCommandDescriptor>(): ComposerSlashState<T> {
  return {
    chipActive: false,
    chipCommand: undefined,
    chipRawName: '',
    chipPrefixLength: 0,
    chipArgsText: '',
    chipSegments: [],
    chipInlineTrigger: null,
    matched: false,
    matchMode: null,
    query: '',
    args: '',
    restText: '',
    restSegments: [],
    hasTrailingContent: false,
    hasTrailingQuotes: false,
    exactFilter: false,
    triggerStart: null,
    triggerEnd: null,
    restCaretOffset: 0,
  };
}

interface ScannedInlineSlashMatch {
  query: string;
  segIndex: number;
  segStart: number;
  slashLocalIdx: number;
  tokenEndLocal: number;
  triggerStart: number;
  triggerEnd: number;
}

function scanInlineSlashTrigger<T extends SlashCommandDescriptor>(
  docSegments: readonly ComposerSegment[],
  localCollapsedCaret: number,
  commands: readonly T[],
  baseOffset: number,
  allowLeadingPos: boolean,
): ScannedInlineSlashMatch | null {
  let segStart = 0;
  for (let segIndex = 0; segIndex < docSegments.length; segIndex++) {
    const seg = docSegments[segIndex]!;
    const segLen = seg.type === 'text' ? seg.text.length : 1;
    const segEnd = segStart + segLen;
    if (seg.type === 'text' && localCollapsedCaret > segStart && localCollapsedCaret <= segEnd) {
      const segText = seg.text;
      const localCaret = localCollapsedCaret - segStart;
      let pos = localCaret;
      while (pos > 0 && INLINE_SLASH_QUERY_CHAR_RE.test(segText[pos - 1]!)) {
        pos -= 1;
      }
      if (pos > 0 && segText[pos - 1] === '/') {
        const slashLocalIdx = pos - 1;
        const isLeadingPos =
          !allowLeadingPos && segIndex === 0 && /^\s*$/.test(segText.slice(0, slashLocalIdx));
        const blockedByPrev =
          slashLocalIdx > 0 && INLINE_SLASH_PREV_BLOCK_RE.test(segText[slashLocalIdx - 1]!);
        if (!isLeadingPos && !blockedByPrev) {
          const between = segText.slice(pos, localCaret);
          const query = between.toLowerCase();
          let tokenEndLocal = localCaret;
          if (query.length > 0) {
            const afterCaret = segText.slice(localCaret);
            const tokenCont = afterCaret.match(/^[a-zA-Z0-9_:-]+/);
            if (tokenCont) {
              const combinedToken = (between + tokenCont[0]).toLowerCase();
              if (commands.some((cmd) => slashMatchesCommand(cmd, combinedToken, false))) {
                tokenEndLocal = localCaret + tokenCont[0].length;
              }
            }
          }
          if (segText[tokenEndLocal] !== '/') {
            return {
              query,
              segIndex,
              segStart,
              slashLocalIdx,
              tokenEndLocal,
              triggerStart: baseOffset + segStart + slashLocalIdx,
              triggerEnd: baseOffset + segStart + tokenEndLocal,
            };
          }
        }
      }
      break;
    }
    segStart = segEnd;
  }
  return null;
}

export function analyzeComposerSlash<T extends SlashCommandDescriptor>(input: {
  useRichQuotes: boolean;
  segments: readonly ComposerSegment[];
  text: string;
  legacyQuotes: readonly ComposerQuoteItem[];
  selection: ComposerSelectionRange | null;
  commands: readonly T[];
}): ComposerSlashState<T> {
  const { useRichQuotes, segments, text, legacyQuotes, selection, commands } = input;
  const docSegments: readonly ComposerSegment[] = useRichQuotes
    ? segments
    : text
      ? [{ type: 'text', text }]
      : [];
  if (!docSegments.length) return emptySlashState<T>();

  const firstSeg = docSegments[0];
  const firstText = firstSeg?.type === 'text' ? firstSeg.text : '';
  const trailingSegs = docSegments.slice(1);
  const collapsedCaret =
    selection && selection.start === selection.end ? selection.start : null;

  // 1) Active `/cmd ` chip at the start of the composer.
  // Require selection to be null or at/after the `/cmd ` prefix so typing `/` at index 0
  // before an English sentence like "plan the migration" opens the slash menu instead of
  // silently hijacking the word "plan" into a chip.
  const chipMatch = firstText ? firstText.match(/^(\s*\/([a-zA-Z0-9_:-]+)\s)([\s\S]*)$/) : null;
  if (chipMatch) {
    const chipPrefix = chipMatch[1]!;
    const chipRawName = chipMatch[2]!;
    const chipRestFirst = chipMatch[3]!;
    const chipCommand = commands.find(
      (command) =>
        slashMatchesCommand(command, chipRawName.toLowerCase(), true) &&
        slashCommandSupportsChip(command),
    );
    if (chipCommand && (selection === null || selection.start >= chipPrefix.length)) {
      const chipSegments = normalizeComposerSegments([
        ...(chipRestFirst ? [{ type: 'text' as const, text: chipRestFirst }] : []),
        ...trailingSegs,
      ]);
      const restFirstTrimmedLead = chipRestFirst.replace(/^\s+/, '');
      const restSegments = normalizeComposerSegments([
        ...(restFirstTrimmedLead ? [{ type: 'text' as const, text: restFirstTrimmedLead }] : []),
        ...trailingSegs,
      ]);
      const hasRichQuotes = useRichQuotes && composerSegmentsQuotes(chipSegments).length > 0;
      const hasLegacyQuotes = !useRichQuotes && legacyQuotes.length > 0;
      const args = useRichQuotes
        ? formatComposerSegments(chipSegments)
        : hasLegacyQuotes
          ? formatQuotedMessage(legacyQuotes, restFirstTrimmedLead.trim())
          : restFirstTrimmedLead;
      const hasTrailingContent = useRichQuotes
        ? composerSegmentsHasContent(chipSegments)
        : Boolean(restFirstTrimmedLead.trim()) || hasLegacyQuotes;
      let chipInlineTrigger: ComposerInlineSlashTrigger | null = null;
      if (collapsedCaret !== null && collapsedCaret > chipPrefix.length) {
        const inlineCommands = commands.filter((cmd) => cmd.inlineInsert);
        if (inlineCommands.length > 0) {
          const scanned = scanInlineSlashTrigger(
            chipSegments,
            collapsedCaret - chipPrefix.length,
            inlineCommands,
            chipPrefix.length,
            true,
          );
          if (scanned) {
            chipInlineTrigger = {
              query: scanned.query,
              triggerStart: scanned.triggerStart,
              triggerEnd: scanned.triggerEnd,
            };
          }
        }
      }
      return {
        chipActive: true,
        chipCommand,
        chipRawName,
        chipPrefixLength: chipPrefix.length,
        chipArgsText: chipRestFirst,
        chipSegments,
        chipInlineTrigger,
        matched: true,
        matchMode: 'full',
        query: chipRawName.toLowerCase(),
        args,
        restText: restFirstTrimmedLead,
        restSegments,
        hasTrailingContent,
        hasTrailingQuotes: hasRichQuotes || hasLegacyQuotes,
        exactFilter: true,
        triggerStart: chipPrefix.indexOf('/'),
        triggerEnd: chipPrefix.length,
        restCaretOffset: 0,
      };
    }
  }

  const leadSlash = firstText ? firstText.match(/^(\s*)\//) : null;

  // 2) Caret-prefix mode: user is typing `/` or `/query` at the start of the composer
  // (including right before existing CJK/English text or inline quotes).
  if (leadSlash) {
    const slashIdx = leadSlash[1]!.length;
    const afterSlash = slashIdx + 1;
    if (collapsedCaret !== null && collapsedCaret >= afterSlash && collapsedCaret <= firstText.length) {
      const between = firstText.slice(afterSlash, collapsedCaret);
      const isQueryChars = /^[a-zA-Z0-9_:-]*$/.test(between);
      const isSpaceOnly = !isQueryChars && /^[ \t]+$/.test(between);
      if (isQueryChars || isSpaceOnly) {
        const query = isSpaceOnly ? '' : between.toLowerCase();
        let tailStart = collapsedCaret;

        // When editing inside an existing command token (e.g. `/pl|an`), keep replacing the full
        // command token rather than leaving the suffix (`an`) behind as trailing arguments.
        if (!isSpaceOnly && query.length > 0) {
          const afterCaret = firstText.slice(collapsedCaret);
          const tokenCont = afterCaret.match(/^[a-zA-Z0-9_:-]+/);
          if (tokenCont) {
            const combinedToken = (between + tokenCont[0]).toLowerCase();
            if (commands.some((cmd) => slashMatchesCommand(cmd, combinedToken, false))) {
              tailStart = collapsedCaret + tokenCont[0].length;
            }
          }
        }

        // Suffix path guard: do not trigger inside multi-segment paths or `//` (e.g. `/etc|/hosts`, `/api|/v1`).
        if (isSpaceOnly || firstText[tailStart] !== '/') {
          const restFirstRaw = firstText.slice(tailStart).replace(/^[ \t]+/, '');
          const restSegments = normalizeComposerSegments([
            ...(restFirstRaw ? [{ type: 'text' as const, text: restFirstRaw }] : []),
            ...trailingSegs,
          ]);
          const hasRichQuotes = useRichQuotes && composerSegmentsQuotes(restSegments).length > 0;
          const hasLegacyQuotes = !useRichQuotes && legacyQuotes.length > 0;
          const args = useRichQuotes
            ? formatComposerSegments(restSegments)
            : hasLegacyQuotes
              ? formatQuotedMessage(legacyQuotes, restFirstRaw.trim())
              : restFirstRaw;
          const hasTrailingContent = useRichQuotes
            ? composerSegmentsHasContent(restSegments)
            : Boolean(restFirstRaw.trim()) || hasLegacyQuotes;

          return {
            chipActive: false,
            chipCommand: undefined,
            chipRawName: '',
            chipPrefixLength: 0,
            chipArgsText: '',
            chipSegments: [],
            chipInlineTrigger: null,
            matched: true,
            matchMode: 'prefix',
            query,
            args,
            restText: restFirstRaw,
            restSegments,
            hasTrailingContent,
            hasTrailingQuotes: hasRichQuotes || hasLegacyQuotes,
            exactFilter: false,
            triggerStart: slashIdx,
            triggerEnd: tailStart,
            restCaretOffset: 0,
          };
        }
      }
    }
  }

  // 3) Inline mode: user is typing `/` or `/query` at a non-leading caret position inside any text
  // segment (after whitespace, newline, CJK, punctuation, or an inline quote/`@Agent` segment).
  if (collapsedCaret !== null) {
    const scanned = scanInlineSlashTrigger(docSegments, collapsedCaret, commands, 0, false);
    if (scanned) {
      const { query, segIndex, segStart, slashLocalIdx, tokenEndLocal, triggerStart, triggerEnd } =
        scanned;
      const seg = docSegments[segIndex]!;
      const segText = seg.type === 'text' ? seg.text : '';
      const prevSegs = docSegments.slice(0, segIndex);
      const nextSegs = docSegments.slice(segIndex + 1);
      let cleanBefore = segText.slice(0, slashLocalIdx);
      let cleanAfter = segText.slice(tokenEndLocal);
      const beforeEndsSpace = /[ \t]$/.test(cleanBefore);
      const afterStartsSpace = /^[ \t]/.test(cleanAfter);
      const atLineOrDocEnd =
        cleanAfter.startsWith('\n') || (cleanAfter.length === 0 && nextSegs.length === 0);

      if (beforeEndsSpace && afterStartsSpace) {
        const beforeIsLineIndent =
          segIndex === 0 ? /(?:^|\n)[ \t]+$/.test(cleanBefore) : /\n[ \t]+$/.test(cleanBefore);
        cleanBefore = beforeIsLineIndent ? cleanBefore : cleanBefore.replace(/[ \t]+$/, ' ');
        cleanAfter = cleanAfter.replace(/^[ \t]+/, '');
      } else if (beforeEndsSpace && atLineOrDocEnd) {
        cleanBefore = cleanBefore.replace(/[ \t]+$/, '');
      } else if (afterStartsSpace && cleanBefore.endsWith('\n')) {
        cleanAfter = cleanAfter.replace(/^[ \t]+/, '');
      }

      const mergedSegText = cleanBefore + cleanAfter;
      const restSegments = normalizeComposerSegments([
        ...prevSegs,
        ...(mergedSegText ? [{ type: 'text' as const, text: mergedSegText }] : []),
        ...nextSegs,
      ]);
      const restCaretOffset = segStart + cleanBefore.length;
      const restText = useRichQuotes ? composerSegmentsPlainText(restSegments) : mergedSegText;
      const hasRichQuotes = useRichQuotes && composerSegmentsQuotes(restSegments).length > 0;
      const hasLegacyQuotes = !useRichQuotes && legacyQuotes.length > 0;
      const args = useRichQuotes
        ? formatComposerSegments(restSegments)
        : hasLegacyQuotes
          ? formatQuotedMessage(legacyQuotes, mergedSegText.trim())
          : mergedSegText;
      const hasTrailingContent = useRichQuotes
        ? composerSegmentsHasContent(restSegments)
        : Boolean(mergedSegText.trim()) || hasLegacyQuotes;

      return {
        chipActive: false,
        chipCommand: undefined,
        chipRawName: '',
        chipPrefixLength: 0,
        chipArgsText: '',
        chipSegments: [],
        chipInlineTrigger: null,
        matched: true,
        matchMode: 'inline',
        query,
        args,
        restText,
        restSegments,
        hasTrailingContent,
        hasTrailingQuotes: hasRichQuotes || hasLegacyQuotes,
        exactFilter: false,
        triggerStart,
        triggerEnd,
        restCaretOffset,
      };
    }
  }

  // 4) Full-text fallback (leading `/` only):
  // - Always allowed when `selection === null` (e.g. programmatic fill or before selection sync).
  // - When caret is known and outside the prefix (Branch 2 didn't match), only match when a
  //   non-empty command token is present with whitespace (e.g. `/compact foo` no-arg warning)
  //   or without trailing content (e.g. `|/plan`), never when caret moved into body after `/ `.
  // - Inline-insert extension skills followed by whitespace (e.g. `/wrangler ` or `/wrangler deploy`)
  //   must NOT re-open the slash menu or block plain-text sending.
  const fullMatch = leadSlash ? firstText.match(/^\s*\/([a-zA-Z0-9_:-]*)(?:\s+([\s\S]*))?$/) : null;
  if (fullMatch && leadSlash) {
    const query = (fullMatch[1] ?? '').toLowerCase();
    const hasSpace = /^\s*\/[a-zA-Z0-9_:-]*\s/.test(firstText);
    const matchesInlineSkillWithSpace =
      hasSpace &&
      query.length > 0 &&
      commands.some((cmd) => cmd.inlineInsert && slashMatchesCommand(cmd, query, true)) &&
      !commands.some((cmd) => !cmd.inlineInsert && slashMatchesCommand(cmd, query, true));
    if (!matchesInlineSkillWithSpace) {
      const restFirstRaw = (fullMatch[2] ?? '').replace(/^[ \t]+/, '');
      const restSegments = normalizeComposerSegments([
        ...(restFirstRaw ? [{ type: 'text' as const, text: restFirstRaw }] : []),
        ...trailingSegs,
      ]);
      const hasRichQuotes = useRichQuotes && composerSegmentsQuotes(restSegments).length > 0;
      const hasLegacyQuotes = !useRichQuotes && legacyQuotes.length > 0;
      const args = useRichQuotes
        ? formatComposerSegments(restSegments)
        : hasLegacyQuotes
          ? formatQuotedMessage(legacyQuotes, restFirstRaw.trim())
          : restFirstRaw;
      const hasTrailingContent = useRichQuotes
        ? composerSegmentsHasContent(restSegments)
        : Boolean(restFirstRaw.trim()) || hasLegacyQuotes;
      if (selection === null || (query.length > 0 && (hasSpace || !hasTrailingContent))) {
        const exactFilter = query.length > 0 && hasSpace && hasTrailingContent;
        const slashIdx = leadSlash[1]!.length;

        return {
          chipActive: false,
          chipCommand: undefined,
          chipRawName: '',
          chipPrefixLength: 0,
          chipArgsText: '',
          chipSegments: [],
          chipInlineTrigger: null,
          matched: true,
          matchMode: 'full',
          query,
          args,
          restText: restFirstRaw,
          restSegments,
          hasTrailingContent,
          hasTrailingQuotes: hasRichQuotes || hasLegacyQuotes,
          exactFilter,
          triggerStart: slashIdx,
          triggerEnd: slashIdx + 1 + query.length,
          restCaretOffset: 0,
        };
      }
    }
  }

  return emptySlashState<T>();
}

export interface ExtensionSkillPreviewLike {
  snapshot?: {
    extensions?: ReadonlyArray<{
      definition?: {
        id?: string;
        kind?: string;
        enabled?: boolean;
        metadata?: { name?: string; description?: string; version?: string };
      };
    }>;
  } | null;
  preview_extensions?: ReadonlyArray<{
    definition?: {
      id?: string;
      kind?: string;
      enabled?: boolean;
      metadata?: { name?: string; description?: string; version?: string };
    };
  }> | null;
}

export interface SlashCommandSourceBadge {
  id: 'agents' | 'codex' | 'claude' | 'dsh' | 'gemini' | 'imported';
  label: string;
}

export interface LocalSlashSkillLike {
  id: string;
  name: string;
  description?: string;
  version?: string;
  source: 'agents' | 'codex' | 'claude' | 'dsh' | 'gemini';
  source_label?: string;
  sources?: ReadonlyArray<'agents' | 'codex' | 'claude' | 'dsh' | 'gemini'>;
  source_labels?: ReadonlyArray<string>;
  source_paths?: ReadonlyArray<string>;
  project_scoped?: boolean;
}

export interface ExtensionSkillSlashItem extends SlashCommandDescriptor {
  name: string;
  searchTerms: string[];
  badge: string;
  sourceBadges?: SlashCommandSourceBadge[];
  sourceSummary?: string;
  inlineInsert: true;
  description: string;
  argumentHint: string;
  disabled: boolean;
  run: () => boolean;
}

function clipSkillDescription(raw: string | undefined, version: string | undefined): string {
  const normalized = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return version ? `Skill v${version}` : 'Skill';
  if (normalized.length <= 220) return normalized;
  return normalized.slice(0, 219).trimEnd() + '…';
}

/**
 * Projects enabled Crossnode skill extensions into inline-insertable composer slash items,
 * deduplicating against built-in/native commands and disambiguating shared display names by ID.
 */
export function buildExtensionSkillSlashCommands(
  preview: ExtensionSkillPreviewLike | null | undefined,
  existingCommands: ReadonlyArray<Pick<SlashCommandDescriptor, 'name' | 'aliases'>>,
  options: { blocked: boolean },
): ExtensionSkillSlashItem[] {
  const records = Array.isArray(preview?.snapshot?.extensions)
    ? preview.snapshot.extensions
    : Array.isArray(preview?.preview_extensions)
      ? preview.preview_extensions
      : [];
  if (!records.length) return [];

  const existingNames = new Set<string>();
  for (const command of existingCommands) {
    existingNames.add(command.name.toLowerCase());
    for (const alias of command.aliases ?? []) {
      existingNames.add(alias.toLowerCase());
    }
  }

  type SkillCandidate = {
    id: string;
    metaName: string;
    preferredName: string;
    description: string;
  };
  const candidates: SkillCandidate[] = [];
  for (const record of records) {
    const def = record?.definition;
    if (!def || def.kind !== 'skill' || def.enabled === false) continue;
    const id = typeof def.id === 'string' ? def.id.trim() : '';
    if (!id) continue;
    const metaName = typeof def.metadata?.name === 'string' ? def.metadata.name.trim() : '';
    const cleanMetaName = metaName.replace(/^\/+/, '');
    const preferredName = cleanMetaName && !/\s/.test(cleanMetaName) ? cleanMetaName : id;
    candidates.push({
      id,
      metaName,
      preferredName,
      description: clipSkillDescription(def.metadata?.description, def.metadata?.version),
    });
  }

  // Deterministic ordering so an extension whose ID matches its display name keeps the canonical name
  // when multiple extensions share the same `metadata.name`.
  candidates.sort((a, b) => {
    const aExact = a.id.toLowerCase() === a.preferredName.toLowerCase() ? 0 : 1;
    const bExact = b.id.toLowerCase() === b.preferredName.toLowerCase() ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return a.id.localeCompare(b.id);
  });

  const usedSkillNames = new Set<string>();
  const out: ExtensionSkillSlashItem[] = [];
  for (const candidate of candidates) {
    const preferredKey = candidate.preferredName.toLowerCase();
    if (existingNames.has(preferredKey)) continue;
    let resolvedName = candidate.preferredName;
    let resolvedKey = preferredKey;
    if (usedSkillNames.has(resolvedKey)) {
      resolvedName = candidate.id;
      resolvedKey = candidate.id.toLowerCase();
      if (existingNames.has(resolvedKey) || usedSkillNames.has(resolvedKey)) continue;
    }
    usedSkillNames.add(resolvedKey);

    const searchTerms: string[] = [];
    const seenTerms = new Set<string>();
    for (const term of [candidate.id, candidate.metaName]) {
      const key = term.toLowerCase();
      if (term && !seenTerms.has(key)) {
        seenTerms.add(key);
        searchTerms.push(term);
      }
    }

    out.push({
      name: resolvedName,
      searchTerms,
      badge: 'Skill',
      inlineInsert: true,
      description: candidate.description,
      argumentHint:
        candidate.id !== resolvedName
          ? candidate.id
          : tr('插入 Skill 引用', 'Insert skill reference'),
      disabled: options.blocked,
      run: () => true,
    });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

const LOCAL_SLASH_SOURCE_ORDER = ['agents', 'codex', 'claude', 'dsh', 'gemini'] as const;
type LocalSlashSourceId = (typeof LOCAL_SLASH_SOURCE_ORDER)[number];
const LOCAL_SLASH_SOURCE_SET = new Set<string>(LOCAL_SLASH_SOURCE_ORDER);

const DEFAULT_LOCAL_SOURCE_LABEL: Record<LocalSlashSourceId, string> = {
  agents: '.agents',
  codex: '.codex',
  claude: '.claude',
  dsh: '.dsh',
  gemini: '.gemini',
};

function isLocalSlashSourceId(value: unknown): value is LocalSlashSourceId {
  return typeof value === 'string' && LOCAL_SLASH_SOURCE_SET.has(value);
}

function inferLocalSourceFromLabel(label: string): LocalSlashSourceId | null {
  const normalized = label.trim().toLowerCase();
  if (normalized === '.agents' || normalized === '.agent') return 'agents';
  if (normalized === '.codex') return 'codex';
  if (normalized === '.claude') return 'claude';
  if (normalized === '.dsh') return 'dsh';
  if (normalized === '.gemini') return 'gemini';
  return null;
}

function extractEnabledLocalBadges(
  skill: LocalSlashSkillLike,
  scope: Readonly<Record<LocalSlashSourceId | 'imported', boolean>>,
): Map<LocalSlashSourceId, string> {
  const badges = new Map<LocalSlashSourceId, string>();
  const rawSources =
    Array.isArray(skill.sources) && skill.sources.length > 0
      ? skill.sources.filter(isLocalSlashSourceId)
      : isLocalSlashSourceId(skill.source)
        ? [skill.source]
        : [];
  if (!rawSources.length) return badges;

  const rawLabels = Array.isArray(skill.source_labels)
    ? skill.source_labels.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
    : [];
  const alignedLabels =
    Array.isArray(skill.sources) &&
    Array.isArray(skill.source_labels) &&
    skill.sources.length === skill.source_labels.length;

  const inferredLabels = new Map<LocalSlashSourceId, string>();
  if (!alignedLabels && rawLabels.length > 0) {
    for (const rawLabel of rawLabels) {
      const inferred = inferLocalSourceFromLabel(rawLabel);
      if (inferred && !inferredLabels.has(inferred)) {
        inferredLabels.set(inferred, rawLabel.trim());
      }
    }
  }

  for (const src of rawSources) {
    if (!scope[src] || badges.has(src)) continue;
    let label = '';
    if (alignedLabels) {
      const idx = skill.sources!.indexOf(src);
      const candidate = idx >= 0 ? skill.source_labels![idx] : undefined;
      if (typeof candidate === 'string' && candidate.trim()) {
        label = candidate.trim();
      }
    } else if (inferredLabels.has(src)) {
      label = inferredLabels.get(src)!;
    }
    if (
      !label &&
      skill.source === src &&
      typeof skill.source_label === 'string' &&
      skill.source_label.trim()
    ) {
      label = skill.source_label.trim();
    }
    badges.set(src, label || DEFAULT_LOCAL_SOURCE_LABEL[src]);
  }
  return badges;
}

function appendUniqueSearchTerm(
  terms: string[],
  seen: Set<string>,
  raw: string | undefined,
): void {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return;
  const key = value.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  terms.push(value);
}

/**
 * Merges multi-directory local skills and imported Crossnode skill extensions into
 * deduplicated composer slash items filtered by `scope`, attaching source badges and summaries.
 */
export function buildComposerSkillSlashCommands(input: {
  localSkills?: ReadonlyArray<LocalSlashSkillLike> | null;
  preview?: ExtensionSkillPreviewLike | null;
  existingCommands: ReadonlyArray<Pick<SlashCommandDescriptor, 'name' | 'aliases'>>;
  scope: Readonly<Record<'agents' | 'codex' | 'claude' | 'dsh' | 'gemini' | 'imported', boolean>>;
  blocked: boolean;
}): ExtensionSkillSlashItem[] {
  const { localSkills, preview, existingCommands, scope, blocked } = input;

  const existingNames = new Set<string>();
  for (const command of existingCommands) {
    existingNames.add(command.name.toLowerCase());
    for (const alias of command.aliases ?? []) {
      existingNames.add(alias.toLowerCase());
    }
  }

  type LocalMergedEntry = {
    name: string;
    id: string;
    rawDescription: string;
    version: string | undefined;
    badges: Map<LocalSlashSourceId, string>;
    projectScoped: boolean;
    alsoImported: boolean;
    previewArgumentHint: string | null;
    searchTerms: string[];
    seenTerms: Set<string>;
  };

  const localMap = new Map<string, LocalMergedEntry>();

  if (Array.isArray(localSkills)) {
    for (const skill of localSkills) {
      if (!skill || typeof skill !== 'object') continue;
      const enabledBadges = extractEnabledLocalBadges(skill, scope);
      if (enabledBadges.size === 0) continue;

      const id = typeof skill.id === 'string' ? skill.id.trim() : '';
      const rawName = typeof skill.name === 'string' ? skill.name.trim() : '';
      const cleanName = rawName.replace(/^\/+/, '');
      const resolvedName =
        cleanName && !/\s/.test(cleanName) ? cleanName : id.replace(/^\/+/, '');
      if (!resolvedName) continue;

      const resolvedKey = resolvedName.toLowerCase();
      if (existingNames.has(resolvedKey)) continue;

      const normalizedDesc =
        typeof skill.description === 'string'
          ? skill.description.replace(/\s+/g, ' ').trim()
          : '';
      const version =
        typeof skill.version === 'string' && skill.version.trim()
          ? skill.version.trim()
          : undefined;

      const existing = localMap.get(resolvedKey);
      if (existing) {
        for (const [src, label] of enabledBadges) {
          if (!existing.badges.has(src)) {
            existing.badges.set(src, label);
          }
        }
        if (!existing.rawDescription && normalizedDesc) {
          existing.rawDescription = normalizedDesc;
        }
        if (!existing.version && version) {
          existing.version = version;
        }
        if (skill.project_scoped) {
          existing.projectScoped = true;
        }
        appendUniqueSearchTerm(existing.searchTerms, existing.seenTerms, id);
        appendUniqueSearchTerm(existing.searchTerms, existing.seenTerms, rawName);
      } else {
        const searchTerms: string[] = [];
        const seenTerms = new Set<string>();
        appendUniqueSearchTerm(searchTerms, seenTerms, id);
        appendUniqueSearchTerm(searchTerms, seenTerms, rawName);
        if (!searchTerms.length) {
          appendUniqueSearchTerm(searchTerms, seenTerms, resolvedName);
        }
        localMap.set(resolvedKey, {
          name: resolvedName,
          id: id || resolvedName,
          rawDescription: normalizedDesc,
          version,
          badges: enabledBadges,
          projectScoped: Boolean(skill.project_scoped),
          alsoImported: false,
          previewArgumentHint: null,
          searchTerms,
          seenTerms,
        });
      }
    }
  }

  const importedOnlyItems: ExtensionSkillSlashItem[] = [];
  const importedLabel = tr('已导入', 'Imported');

  if (scope.imported) {
    const records = Array.isArray(preview?.snapshot?.extensions)
      ? preview.snapshot.extensions
      : Array.isArray(preview?.preview_extensions)
        ? preview.preview_extensions
        : [];

    type PreviewCandidate = {
      id: string;
      metaName: string;
      preferredName: string;
      rawDescription: string;
      version: string | undefined;
    };

    const candidates: PreviewCandidate[] = [];
    for (const record of records) {
      const def = record?.definition;
      if (!def || def.kind !== 'skill' || def.enabled === false) continue;
      const id = typeof def.id === 'string' ? def.id.trim() : '';
      if (!id) continue;
      const metaName = typeof def.metadata?.name === 'string' ? def.metadata.name.trim() : '';
      const cleanMetaName = metaName.replace(/^\/+/, '');
      const preferredName = cleanMetaName && !/\s/.test(cleanMetaName) ? cleanMetaName : id;
      const rawDescription =
        typeof def.metadata?.description === 'string'
          ? def.metadata.description.replace(/\s+/g, ' ').trim()
          : '';
      const version =
        typeof def.metadata?.version === 'string' && def.metadata.version.trim()
          ? def.metadata.version.trim()
          : undefined;
      candidates.push({
        id,
        metaName,
        preferredName,
        rawDescription,
        version,
      });
    }

    candidates.sort((a, b) => {
      const aExact = a.id.toLowerCase() === a.preferredName.toLowerCase() ? 0 : 1;
      const bExact = b.id.toLowerCase() === b.preferredName.toLowerCase() ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return a.id.localeCompare(b.id);
    });

    const usedPreviewNames = new Set<string>();
    for (const candidate of candidates) {
      const preferredKey = candidate.preferredName.toLowerCase();
      if (existingNames.has(preferredKey)) continue;
      let resolvedName = candidate.preferredName;
      let resolvedKey = preferredKey;
      if (usedPreviewNames.has(resolvedKey)) {
        resolvedName = candidate.id;
        resolvedKey = candidate.id.toLowerCase();
        if (existingNames.has(resolvedKey) || usedPreviewNames.has(resolvedKey)) continue;
      }
      usedPreviewNames.add(resolvedKey);

      const localEntry = localMap.get(resolvedKey);
      if (localEntry) {
        localEntry.alsoImported = true;
        if (!localEntry.rawDescription && candidate.rawDescription) {
          localEntry.rawDescription = candidate.rawDescription;
        }
        if (!localEntry.version && candidate.version) {
          localEntry.version = candidate.version;
        }
        if (candidate.id !== resolvedName && !localEntry.previewArgumentHint) {
          localEntry.previewArgumentHint = candidate.id;
        }
        appendUniqueSearchTerm(localEntry.searchTerms, localEntry.seenTerms, candidate.id);
        appendUniqueSearchTerm(localEntry.searchTerms, localEntry.seenTerms, candidate.metaName);
        continue;
      }

      const searchTerms: string[] = [];
      const seenTerms = new Set<string>();
      appendUniqueSearchTerm(searchTerms, seenTerms, candidate.id);
      appendUniqueSearchTerm(searchTerms, seenTerms, candidate.metaName);

      importedOnlyItems.push({
        name: resolvedName,
        searchTerms,
        badge: importedLabel,
        sourceBadges: [{ id: 'imported', label: importedLabel }],
        sourceSummary: tr(
          '来源：已导入（Crossnode 扩展）',
          'Source: Imported (Crossnode)',
        ),
        inlineInsert: true,
        description: clipSkillDescription(candidate.rawDescription, candidate.version),
        argumentHint:
          candidate.id !== resolvedName
            ? candidate.id
            : tr('插入 Skill 引用', 'Insert skill reference'),
        disabled: blocked,
        run: () => true,
      });
    }
  }

  const out: ExtensionSkillSlashItem[] = [...importedOnlyItems];

  for (const entry of localMap.values()) {
    const sourceBadges: SlashCommandSourceBadge[] = [];
    for (const src of LOCAL_SLASH_SOURCE_ORDER) {
      const label = entry.badges.get(src);
      if (label) {
        sourceBadges.push({ id: src, label });
      }
    }
    const labels = sourceBadges.map((item) => item.label);
    let sourceSummary = tr('来源：{0}', 'Source: {0}', { 0: labels.join(' · ') });
    if (entry.projectScoped) {
      sourceSummary += tr('（含项目目录）', ' (incl. project)');
    }
    if (entry.alsoImported) {
      sourceSummary += ' · ' + importedLabel;
    }

    const argumentHint =
      entry.previewArgumentHint ??
      (entry.id && entry.id !== entry.name
        ? entry.id
        : tr('插入 Skill 引用', 'Insert skill reference'));

    out.push({
      name: entry.name,
      searchTerms: entry.searchTerms,
      badge: labels.join(' · '),
      sourceBadges,
      sourceSummary,
      inlineInsert: true,
      description: clipSkillDescription(entry.rawDescription, entry.version),
      argumentHint,
      disabled: blocked,
      run: () => true,
    });
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
