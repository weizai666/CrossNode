import * as fs from 'node:fs';
import path from 'node:path';
import {
  isAntigravityBinaryName,
  isBareCommandName,
  type AgentProviderId,
} from './agent-custom-args.ts';

export type LocalExecutableResolution =
  | { found: true; executable: string; resolvedFromPath: boolean }
  | { found: false; reason: 'EXECUTABLE_NOT_FOUND' | 'ANTIGRAVITY_EXECUTABLE_INVALID' };

function isAbsoluteAnyPlatform(value: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
  }
  return value.startsWith('/');
}

function isRegularExecutableSync(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Synchronously resolve a bare command name (e.g. `agy`, `codex`, `claude`) on
 * the local host's `PATH`. Absolute paths are returned as-is. On Windows, `.exe`
 * is preferred ahead of `.cmd`/`.bat` shims so native binaries such as `agy.exe`
 * are selected directly.
 */
export function resolveLocalExecutablePathSync(
  command: string,
  options: {
    provider?: AgentProviderId;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): LocalExecutableResolution {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const trimmed = command.trim();
  if (!trimmed) return { found: false, reason: 'EXECUTABLE_NOT_FOUND' };

  if (isAbsoluteAnyPlatform(trimmed, platform)) {
    if (options.provider === 'antigravity' && !isAntigravityBinaryName(trimmed)) {
      return { found: false, reason: 'ANTIGRAVITY_EXECUTABLE_INVALID' };
    }
    return { found: true, executable: trimmed, resolvedFromPath: false };
  }

  if (!isBareCommandName(trimmed)) {
    return { found: false, reason: 'EXECUTABLE_NOT_FOUND' };
  }

  if (options.provider === 'antigravity' && !isAntigravityBinaryName(trimmed)) {
    return { found: false, reason: 'ANTIGRAVITY_EXECUTABLE_INVALID' };
  }

  const pathVar = env.PATH ?? env.Path ?? '';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const delimiter = platform === 'win32' ? ';' : ':';
  const dirs = pathVar
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  const hasExt = platform === 'win32' && /\.[A-Za-z0-9]{1,8}$/.test(trimmed);
  let extensions: string[];
  if (platform === 'win32') {
    if (hasExt) {
      extensions = [''];
    } else {
      const rawExts = (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean);
      const preferred = ['.EXE', '.CMD', '.BAT', '.COM'];
      const ordered: string[] = [];
      for (const ext of [...preferred, ...rawExts]) {
        const upper = ext.startsWith('.') ? ext.toUpperCase() : `.${ext.toUpperCase()}`;
        if (!ordered.includes(upper)) ordered.push(upper);
      }
      extensions = ordered;
    }
  } else {
    extensions = [''];
  }

  for (const dir of dirs) {
    if (!isAbsoluteAnyPlatform(dir, platform)) continue;
    for (const ext of extensions) {
      const candidate = pathApi.join(dir, ext ? `${trimmed}${ext.toLowerCase()}` : trimmed);
      const altCandidate =
        platform === 'win32' && ext ? pathApi.join(dir, `${trimmed}${ext}`) : candidate;
      for (const target of candidate === altCandidate ? [candidate] : [candidate, altCandidate]) {
        if (isRegularExecutableSync(target, platform)) {
          if (options.provider === 'antigravity' && !isAntigravityBinaryName(target)) {
            continue;
          }
          return { found: true, executable: target, resolvedFromPath: true };
        }
      }
    }
  }

  return { found: false, reason: 'EXECUTABLE_NOT_FOUND' };
}
