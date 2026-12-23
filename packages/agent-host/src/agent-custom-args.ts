export type AgentProviderId =
  'claude' | 'codex' | 'dsh' | 'antigravity' | 'minimax' | 'zcode' | 'grok' | 'pi';

export const MAX_CUSTOM_ARGS = 64;
export const MAX_CUSTOM_ARG_LENGTH = 2048;

export const BARE_COMMAND_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const ANTIGRAVITY_NODE_HARNESS_TEST_ENV = 'CROSSNODE_TEST_ALLOW_ANTIGRAVITY_NODE_HARNESS';
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const ANTIGRAVITY_BINARY_PATTERN = /^agy(?:\.exe)?$/i;
const NODE_BINARY_PATTERN = /^node(?:\.exe)?$/i;
const JS_WRAPPER_PATTERN = /\.(?:js|mjs|cjs)$/i;

function isAntigravityNodeHarnessTestEnabled(): boolean {
  try {
    return (
      typeof process !== 'undefined' &&
      process?.env?.[ANTIGRAVITY_NODE_HARNESS_TEST_ENV] === '1'
    );
  } catch {
    return false;
  }
}

export type ParseCustomArgsResult =
  | { ok: true; args: string[] }
  | {
      ok: false;
      error: 'UNCLOSED_QUOTE' | 'CONTROL_CHAR' | 'TOO_MANY_ARGS' | 'ARG_TOO_LONG';
      message: string;
    };

/**
 * Quote-aware CLI argument parser that preserves Windows backslashes outside quotes.
 * Single quotes are literal; inside double quotes only `\"` and `\\` are unescaped.
 */
export function parseCustomArgs(input: string): ParseCustomArgsResult {
  if (CONTROL_CHAR_PATTERN.test(input)) {
    return {
      ok: false,
      error: 'CONTROL_CHAR',
      message: 'Custom arguments cannot contain control characters or newlines.',
    };
  }
  const args: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        if (current.length > MAX_CUSTOM_ARG_LENGTH) {
          return {
            ok: false,
            error: 'ARG_TOO_LONG',
            message: `Each custom argument must be at most ${MAX_CUSTOM_ARG_LENGTH} characters.`,
          };
        }
        args.push(current);
        if (args.length > MAX_CUSTOM_ARGS) {
          return {
            ok: false,
            error: 'TOO_MANY_ARGS',
            message: `At most ${MAX_CUSTOM_ARGS} custom arguments are supported.`,
          };
        }
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote !== null) {
    return {
      ok: false,
      error: 'UNCLOSED_QUOTE',
      message: 'Unclosed quote in custom arguments.',
    };
  }
  if (hasToken) {
    if (current.length > MAX_CUSTOM_ARG_LENGTH) {
      return {
        ok: false,
        error: 'ARG_TOO_LONG',
        message: `Each custom argument must be at most ${MAX_CUSTOM_ARG_LENGTH} characters.`,
      };
    }
    args.push(current);
    if (args.length > MAX_CUSTOM_ARGS) {
      return {
        ok: false,
        error: 'TOO_MANY_ARGS',
        message: `At most ${MAX_CUSTOM_ARGS} custom arguments are supported.`,
      };
    }
  }
  return { ok: true, args };
}

/** Format an argument array back into a round-trippable CLI string. */
export function formatCustomArgs(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return '';
  return args
    .map((arg) => {
      if (arg === '') return '""';
      if (!/[\s"']/.test(arg)) return arg;
      if (!arg.includes('"') && !arg.includes('\\')) return `"${arg}"`;
      if (!arg.includes("'")) return `'${arg}'`;
      const escaped = arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      return `"${escaped}"`;
    })
    .join(' ');
}

export function isBareCommandName(value: string): boolean {
  return BARE_COMMAND_PATTERN.test(value);
}

export function executableBasename(value: string): string {
  const trimmed = value.trim().replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function isAntigravityBinaryName(executable: string): boolean {
  return ANTIGRAVITY_BINARY_PATTERN.test(executableBasename(executable));
}

/**
 * Isolated fake-ACP test harnesses invoke `node <script.mjs>` via
 * `executable_args`. In production and in the browser UI this is strictly
 * disabled; it is enabled only when `CROSSNODE_TEST_ALLOW_ANTIGRAVITY_NODE_HARNESS=1`
 * is explicitly set by a test process.
 */
export function isNodeWrapperHarness(
  executable: string | undefined,
  executableArgs?: readonly string[],
): boolean {
  if (!isAntigravityNodeHarnessTestEnabled()) return false;
  if (!executable || !executableArgs || executableArgs.length !== 1) return false;
  return (
    NODE_BINARY_PATTERN.test(executableBasename(executable)) &&
    JS_WRAPPER_PATTERN.test(executableArgs[0]!)
  );
}

export function isValidAntigravityExecutable(
  executable: string | undefined,
  executableArgs?: readonly string[],
): boolean {
  const hasExecutableArgs = Boolean(executableArgs && executableArgs.length > 0);
  if (!executable) return !hasExecutableArgs;
  if (isAntigravityBinaryName(executable)) return !hasExecutableArgs;
  return isNodeWrapperHarness(executable, executableArgs);
}

/**
 * Strip provider-owned leading protocol subcommand duplicates when normalizing
 * user input (for Antigravity, any leading `acp` tokens are stripped
 * case-insensitively so the spawned argv is always `agy acp ...`).
 */
export function normalizeCustomArgsForProvider(
  provider: AgentProviderId,
  args: readonly string[] | undefined,
): string[] {
  if (!args || args.length === 0) return [];
  const next = [...args];
  if (provider === 'antigravity') {
    while (next.length > 0 && next[0]!.toLowerCase() === 'acp') {
      next.shift();
    }
  }
  return next;
}

const ANTIGRAVITY_BLOCKED_FLAG =
  /^--?(?:dangerously-skip-permissions|gemini[-_]dir|app[-_]data[-_]dir|include[-_]default[-_]customizations|disable[-_]telemetry|config|permission|permission[-_]mode|mode|login|p|print|print[-_]timeout|disable[-_]slash[-_]commands|output[-_]format|stdio|worker|cli[-_]dir[-_]name|cli[-_]log[-_]file|log[-_]file)(?:=|$)/i;

const CLAUDE_BLOCKED_FLAG =
  /^-(?:p)$|^--(?:print|output-format|input-format|resume|resume-session-at|resume-drops-turn|fork-session|session-id|replay-user-messages|include-partial-messages|mcp-config|strict-mcp-config|permission-prompt-tool|restricted)(?:=|$)/i;

const CODEX_BLOCKED_FLAG =
  /^--(?:listen|startup-sign-out|startup-oauth|print-startup-config)(?:=|$)/i;

const CODEX_SUBCOMMANDS = new Set([
  'app-server',
  'agents',
  'exec',
  'e',
  'review',
  'login',
  'logout',
  'mcp',
  'plugin',
  'remote-control',
  'app',
  'completion',
  'update',
  'doctor',
  'sandbox',
  'debug',
  'resume',
  'queue',
  'archive',
  'delete',
  'migrate-rollouts',
  'migrate-nfs-db',
  'unarchive',
  'fork',
  'exec-server',
  'features',
  'help',
  'daemon',
  'proxy',
  'generate-ts',
  'generate-json-schema',
]);

const DSH_BLOCKED_FLAG = /^--(?:profile|home|dump-config)(?:=|$)/i;

const MINIMAX_BLOCKED_FLAG =
  /^--(?:no-ptc|dangerously-skip-permissions|permission-mode|yolo|allow-dangerously-skip-permissions)(?:=|$)/i;

const ZCODE_BLOCKED_FLAG =
  /^--(?:stdio|surface|cwd|dangerously-skip-permissions|permission-mode|yolo|allow-dangerously-skip-permissions)(?:=|$)/i;

const GROK_BLOCKED_FLAG = /^--(?:no-leader)(?:=|$)/i;

const PI_BLOCKED_FLAG =
  /^--(?:approve|no-approve|no-extensions|no-mcp|no-builtin-tools|no-tools|tools|exclude-tools|mode|extension|agent-dir|session-dir|session|no-session|yolo|dangerously-skip-permissions)(?:=|$)/i;

export interface CustomArgsValidationResult {
  valid: boolean;
  normalized: string[];
  reason?: string;
  blockedArg?: string;
}

/**
 * Single source of truth for validating `custom_args` across UI, schema,
 * persistence, preview, and spawn guards.
 */
export function validateCustomArgs(
  provider: AgentProviderId,
  rawArgs: readonly string[] | undefined,
): CustomArgsValidationResult {
  if (!rawArgs || rawArgs.length === 0) {
    return { valid: true, normalized: [] };
  }
  if (rawArgs.length > MAX_CUSTOM_ARGS) {
    return {
      valid: false,
      normalized: [],
      reason: `At most ${MAX_CUSTOM_ARGS} custom arguments are supported.`,
    };
  }
  for (const arg of rawArgs) {
    if (typeof arg !== 'string' || arg.length === 0 || arg.length > MAX_CUSTOM_ARG_LENGTH) {
      return {
        valid: false,
        normalized: [],
        reason: `Each custom argument must be 1–${MAX_CUSTOM_ARG_LENGTH} characters.`,
      };
    }
    if (CONTROL_CHAR_PATTERN.test(arg)) {
      return {
        valid: false,
        normalized: [],
        reason: 'Custom arguments cannot contain control characters or newlines.',
      };
    }
  }

  const normalized = normalizeCustomArgsForProvider(provider, rawArgs);
  if (normalized.length === 0) {
    return { valid: true, normalized: [] };
  }

  for (const arg of normalized) {
    if (arg === '--') {
      return {
        valid: false,
        normalized,
        blockedArg: '--',
        reason:
          'Custom arguments cannot contain "--" (end-of-options separator) because it interferes with managed CLI arguments.',
      };
    }
  }

  if (provider === 'antigravity') {
    if (!normalized[0]!.startsWith('-')) {
      return {
        valid: false,
        normalized,
        blockedArg: normalized[0],
        reason:
          'Antigravity must always run as "agy acp"; positional subcommands before or replacing "acp" are not allowed.',
      };
    }
    for (const arg of normalized) {
      if (ANTIGRAVITY_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `Antigravity custom arguments cannot override protocol or isolation flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'claude') {
    for (const arg of normalized) {
      if (CLAUDE_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `Claude Code custom arguments cannot override protocol flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'codex') {
    if (!normalized[0]!.startsWith('-')) {
      return {
        valid: false,
        normalized,
        blockedArg: normalized[0],
        reason: `Codex runs via "app-server"; positional subcommand "${normalized[0]}" is not allowed.`,
      };
    }
    for (let i = 0; i < normalized.length; i++) {
      const arg = normalized[i]!;
      if (CODEX_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `Codex custom arguments cannot override protocol flag "${arg}".`,
        };
      }
      // Reject subcommand tokens that aren't values to a preceding flag.
      if (!arg.startsWith('-') && CODEX_SUBCOMMANDS.has(arg)) {
        const prev = i > 0 ? normalized[i - 1]! : '';
        const takesValue =
          /^-(?:c|m|p|s|C|a|i)$|^--(?:config|enable|disable|log-dir|model|profile|sandbox|cd|add-dir|ask-for-approval|image|local-provider|remote|remote-auth-token-env|env|startup-client-info)$/.test(
            prev,
          );
        if (!takesValue) {
          return {
            valid: false,
            normalized,
            blockedArg: arg,
            reason: `Codex runs via "app-server"; subcommand "${arg}" cannot be added in custom arguments.`,
          };
        }
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'dsh') {
    for (const arg of normalized) {
      if (DSH_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `DeepSeek Harness custom arguments cannot override "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'minimax') {
    if (normalized[0] === 'acp' || !normalized[0]!.startsWith('-')) {
      return {
        valid: false,
        normalized,
        blockedArg: normalized[0],
        reason: `MiniMax runs via "acp"; positional argument "${normalized[0]}" is not allowed.`,
      };
    }
    for (const arg of normalized) {
      if (MINIMAX_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `MiniMax custom arguments cannot override protocol or permission flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'zcode') {
    if (normalized[0] === 'app-server' || !normalized[0]!.startsWith('-')) {
      return {
        valid: false,
        normalized,
        blockedArg: normalized[0],
        reason: `ZCode runs via "app-server"; positional argument "${normalized[0]}" is not allowed.`,
      };
    }
    for (const arg of normalized) {
      if (ZCODE_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `ZCode custom arguments cannot override protocol or permission flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'grok') {
    if (normalized[0] === 'agent' || normalized[0] === 'stdio' || !normalized[0]!.startsWith('-')) {
      return {
        valid: false,
        normalized,
        blockedArg: normalized[0],
        reason: `Grok runs via "agent --no-leader stdio"; positional argument "${normalized[0]}" is not allowed.`,
      };
    }
    for (const arg of normalized) {
      if (GROK_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `Grok custom arguments cannot override protocol flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  if (provider === 'pi') {
    for (const arg of normalized) {
      if (PI_BLOCKED_FLAG.test(arg)) {
        return {
          valid: false,
          normalized,
          blockedArg: arg,
          reason: `Pi custom arguments cannot override protocol or isolation flag "${arg}".`,
        };
      }
    }
    return { valid: true, normalized };
  }

  return { valid: true, normalized };
}

export interface CustomArgOverrides {
  overridesPermission: boolean;
  overridesModel: boolean;
  overridesEffort: boolean;
  codexConfigKeys: Set<string>;
}

/**
 * Inspect custom args for flags that overlap with CrossNode-generated
 * permission, model, or reasoning-effort CLI flags.
 */
export function detectCustomArgOverrides(
  provider: AgentProviderId,
  args: readonly string[] | undefined,
): CustomArgOverrides {
  const result: CustomArgOverrides = {
    overridesPermission: false,
    overridesModel: false,
    overridesEffort: false,
    codexConfigKeys: new Set<string>(),
  };
  if (!args || args.length === 0) return result;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (provider === 'claude') {
      if (
        /^--(?:permission-mode|dangerously-skip-permissions|allow-dangerously-skip-permissions)(?:=|$)/.test(
          arg,
        )
      ) {
        result.overridesPermission = true;
      }
      if (/^--model(?:=|$)/.test(arg)) {
        result.overridesModel = true;
      }
      if (/^--effort(?:=|$)/.test(arg)) {
        result.overridesEffort = true;
      }
    } else if (provider === 'codex') {
      if (
        /^-(?:a|s)$|^--(?:ask-for-approval|sandbox|full-auto|approve-for-me|dangerously-bypass-approvals-and-sandbox)(?:=|$)/.test(
          arg,
        )
      ) {
        result.overridesPermission = true;
      }
      if (/^-m$|^--model(?:=|$)/.test(arg)) {
        result.overridesModel = true;
      }
      if (arg === '-c' || arg === '--config') {
        const pair = args[i + 1];
        if (pair && pair.includes('=')) {
          const key = pair.slice(0, pair.indexOf('=')).trim();
          if (key) {
            result.codexConfigKeys.add(key);
            if (key === 'model_reasoning_effort') result.overridesEffort = true;
            if (key === 'model') result.overridesModel = true;
            if (key === 'approval_policy' || key === 'sandbox_mode')
              result.overridesPermission = true;
          }
        }
      } else if (/^(?:-c|--config)=/.test(arg)) {
        const pair = arg.slice(arg.indexOf('=') + 1);
        if (pair.includes('=')) {
          const key = pair.slice(0, pair.indexOf('=')).trim();
          if (key) {
            result.codexConfigKeys.add(key);
            if (key === 'model_reasoning_effort') result.overridesEffort = true;
            if (key === 'model') result.overridesModel = true;
            if (key === 'approval_policy' || key === 'sandbox_mode')
              result.overridesPermission = true;
          }
        }
      }
    } else {
      if (
        /^--(?:dangerously-skip-permissions|permission-mode|yolo|sandbox|ask-for-approval)(?:=|$)/i.test(
          arg,
        )
      ) {
        result.overridesPermission = true;
      }
      if (/^(?:-m|--model)(?:=|$)/i.test(arg)) {
        result.overridesModel = true;
      }
      if (/^--(?:effort|reasoning-effort|thought-level)(?:=|$)/i.test(arg)) {
        result.overridesEffort = true;
      }
    }
  }
  return result;
}

const CODEX_APP_SERVER_ONLY_VALUE_FLAGS = new Set(['--log-dir', '--startup-client-info']);
const CODEX_APP_SERVER_ONLY_BOOL_FLAGS = new Set(['--analytics-default-enabled']);
const CODEX_ROOT_VALUE_FLAGS = new Set([
  '-m',
  '--model',
  '-a',
  '--ask-for-approval',
  '-s',
  '--sandbox',
  '-p',
  '--profile',
  '-C',
  '--cd',
  '--add-dir',
  '-i',
  '--image',
  '--local-provider',
  '--remote',
  '--remote-auth-token-env',
  '--env',
]);

/**
 * Partition Codex custom args into root options (before `app-server`, e.g.
 * `--dangerously-bypass-approvals-and-sandbox`, `-a`, `-s`, `-m`, `--search`)
 * and `app-server` options (after `app-server --listen stdio://`, e.g. `-c`,
 * `--config`, `--enable`, `--disable`, `--log-dir`).
 */
export function partitionCodexCustomArgs(args: readonly string[] | undefined): {
  beforeAppServer: string[];
  afterAppServer: string[];
} {
  const beforeAppServer: string[] = [];
  const afterAppServer: string[] = [];
  if (!args || args.length === 0) return { beforeAppServer, afterAppServer };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (
      arg === '-c' ||
      arg === '--config' ||
      arg === '--enable' ||
      arg === '--disable' ||
      CODEX_APP_SERVER_ONLY_VALUE_FLAGS.has(arg)
    ) {
      afterAppServer.push(arg);
      if (i + 1 < args.length) {
        afterAppServer.push(args[++i]!);
      }
      continue;
    }
    if (
      /^(?:-c|--config|--enable|--disable|--log-dir|--startup-client-info)=/.test(arg) ||
      CODEX_APP_SERVER_ONLY_BOOL_FLAGS.has(arg)
    ) {
      afterAppServer.push(arg);
      continue;
    }
    beforeAppServer.push(arg);
    if (CODEX_ROOT_VALUE_FLAGS.has(arg) && i + 1 < args.length) {
      beforeAppServer.push(args[++i]!);
    }
  }
  return { beforeAppServer, afterAppServer };
}

export const DEFAULT_PROVIDER_COMMAND: Readonly<Record<AgentProviderId, string>> = Object.freeze({
  claude: 'claude',
  codex: 'codex',
  dsh: 'dsh',
  antigravity: 'agy',
  minimax: 'mcode',
  zcode: 'zcode',
  grok: 'grok',
  pi: 'pi',
});

export const PROVIDER_PROTOCOL_PREFIX: Readonly<Record<AgentProviderId, readonly string[]>> =
  Object.freeze({
    claude: [],
    codex: ['app-server'],
    dsh: [],
    antigravity: ['acp'],
    minimax: ['acp'],
    zcode: ['app-server'],
    grok: ['agent', 'stdio'],
    pi: ['--mode', 'rpc'],
  });

/**
 * Human-readable single-line launch command preview for Agent cards, overview,
 * and editor forms. Hides internal isolation flags (`--gemini-dir`, `--mcp-config`,
 * `--output-format stream-json`, etc.) while keeping the effective command,
 * protocol entry (always `agy acp` for Antigravity), and user custom args clear.
 */
export function buildCommandPreview(input: {
  provider: AgentProviderId;
  executable?: string | null;
  executable_args?: readonly string[];
  custom_args?: readonly string[];
  model?: string | null;
  reasoning_effort?: string | null;
}): string {
  const provider = input.provider;
  const rawExecutable = input.executable?.trim() || '';
  let displayCommand = DEFAULT_PROVIDER_COMMAND[provider];
  if (provider === 'antigravity') {
    // Antigravity always runs as `agy acp` regardless of absolute install path.
    displayCommand = 'agy';
  } else if (rawExecutable) {
    const base = executableBasename(rawExecutable);
    displayCommand = base.replace(/\.exe$/i, '') || DEFAULT_PROVIDER_COMMAND[provider];
  }

  const normalizedCustom = normalizeCustomArgsForProvider(provider, input.custom_args);
  const protocolPrefix = PROVIDER_PROTOCOL_PREFIX[provider];
  const parts: string[] = [displayCommand, ...protocolPrefix, ...normalizedCustom];
  return formatCustomArgs(parts);
}
