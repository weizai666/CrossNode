import { toTraditionalZh, type Locale } from './lib-i18n.ts';
import {
  composerSegmentsHasContent,
  composerSegmentsPlainText,
  composerSegmentsQuotes,
  formatComposerSegments,
  formatQuotedMessage,
  normalizeComposerSegments,
  type ComposerQuoteItem,
  type ComposerSegment,
  type ComposerSelectionRange,
} from './lib-quote.ts';

export interface SlashCommandDescriptor {
  name: string;
  aliases?: string[];
  disabled?: boolean;
  acceptsArgument?: boolean;
  requiresArgument?: boolean;
  stageArgument?: boolean;
  preserveArgument?: boolean;
  nativeInput?: boolean | ((argument: string) => boolean);
}

export interface ComposerSlashState<T extends SlashCommandDescriptor> {
  chipActive: boolean;
  chipCommand: T | undefined;
  chipRawName: string;
  chipPrefixLength: number;
  chipArgsText: string;
  chipSegments: ComposerSegment[];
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

export function slashMatchesCommand(
  command: Pick<SlashCommandDescriptor, 'name' | 'aliases'>,
  query: string,
  exact: boolean,
): boolean {
  const names = [command.name, ...(command.aliases ?? [])].map((name) => name.toLowerCase());
  return exact ? names.includes(query) : names.some((name) => name.startsWith(query));
}

export function slashCommandSupportsChip(command: SlashCommandDescriptor): boolean {
  return Boolean(
    command.acceptsArgument ||
      command.preserveArgument ||
      command.requiresArgument ||
      command.nativeInput,
  );
}

export function slashCommandAcceptsArgs(command: SlashCommandDescriptor, args: string): boolean {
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
      return {
        chipActive: true,
        chipCommand,
        chipRawName,
        chipPrefixLength: chipPrefix.length,
        chipArgsText: chipRestFirst,
        chipSegments,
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
    let segStart = 0;
    for (let segIndex = 0; segIndex < docSegments.length; segIndex++) {
      const seg = docSegments[segIndex]!;
      const segLen = seg.type === 'text' ? seg.text.length : 1;
      const segEnd = segStart + segLen;
      if (seg.type === 'text' && collapsedCaret > segStart && collapsedCaret <= segEnd) {
        const segText = seg.text;
        const localCaret = collapsedCaret - segStart;
        let pos = localCaret;
        while (pos > 0 && INLINE_SLASH_QUERY_CHAR_RE.test(segText[pos - 1]!)) {
          pos -= 1;
        }
        if (pos > 0 && segText[pos - 1] === '/') {
          const slashLocalIdx = pos - 1;
          const isLeadingPos = segIndex === 0 && /^\s*$/.test(segText.slice(0, slashLocalIdx));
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
              const prevSegs = docSegments.slice(0, segIndex);
              const nextSegs = docSegments.slice(segIndex + 1);
              let cleanBefore = segText.slice(0, slashLocalIdx);
              let cleanAfter = segText.slice(tokenEndLocal);
              const beforeEndsSpace = /[ \t]$/.test(cleanBefore);
              const afterStartsSpace = /^[ \t]/.test(cleanAfter);
              const atLineOrDocEnd =
                cleanAfter.startsWith('\n') || (cleanAfter.length === 0 && nextSegs.length === 0);

              if (beforeEndsSpace && afterStartsSpace) {
                const beforeIsLineIndent = /(?:^|\n)[ \t]+$/.test(cleanBefore);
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
                matched: true,
                matchMode: 'inline',
                query,
                args,
                restText,
                restSegments,
                hasTrailingContent,
                hasTrailingQuotes: hasRichQuotes || hasLegacyQuotes,
                exactFilter: false,
                triggerStart: segStart + slashLocalIdx,
                triggerEnd: segStart + tokenEndLocal,
                restCaretOffset,
              };
            }
          }
        }
        break;
      }
      segStart = segEnd;
    }
  }

  // 4) Full-text fallback (leading `/` only):
  // - Always allowed when `selection === null` (e.g. programmatic fill or before selection sync).
  // - When caret is known and outside the prefix (Branch 2 didn't match), only match when a
  //   non-empty command token is present with whitespace (e.g. `/compact foo` no-arg warning)
  //   or without trailing content (e.g. `|/plan`), never when caret moved into body after `/ `.
  const fullMatch = leadSlash ? firstText.match(/^\s*\/([a-zA-Z0-9_:-]*)(?:\s+([\s\S]*))?$/) : null;
  if (fullMatch && leadSlash) {
    const query = (fullMatch[1] ?? '').toLowerCase();
    const hasSpace = /^\s*\/[a-zA-Z0-9_:-]*\s/.test(firstText);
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

  return emptySlashState<T>();
}
