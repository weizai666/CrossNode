import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  preferDshDesktopProfile,
  selectDshDefaultProvider,
} from '../packages/agent-host/src/agent-loader.ts';

const official = { 'deepseek-official': {} };

test('unpinned DSH profiles import Desktop when web is absent or Desktop picks a custom route', () => {
  // Desktop-only install: profiles/web is missing and reads as empty, so Desktop's official
  // default (and its model catalogue) must be imported instead of being dropped.
  assert.equal(
    preferDshDesktopProfile(
      { providers: {}, defaults: {} },
      { providers: official, defaults: { provider: 'deepseek-official' } },
    ),
    true,
  );
  // web already carries the official route: keep it unless Desktop selects a custom one.
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: { provider: 'deepseek-official' } },
      { providers: official, defaults: { provider: 'deepseek-official' } },
    ),
    false,
  );
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: {} },
      { providers: { ...official, relay: {} }, defaults: { provider: 'relay' } },
    ),
    true,
  );
  // Missing or unusable Desktop profile never wins.
  assert.equal(preferDshDesktopProfile({ providers: {}, defaults: {} }, undefined), false);
  assert.equal(
    preferDshDesktopProfile({ providers: {}, defaults: {} }, { providers: {}, defaults: { provider: 'relay' } }),
    false,
  );
  assert.equal(
    preferDshDesktopProfile({ providers: {}, defaults: {} }, { providers: official, defaults: {} }),
    false,
  );
});

test('DSH profile preference and fallback selection handle unsupported deepseek-account defaults deterministically', () => {
  const accountDefault = { provider: 'deepseek-account' };
  // Desktop with custom routes wins over web with only deepseek-official even when both default to deepseek-account.
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: accountDefault },
      { providers: { ...official, strata: {} }, defaults: accountDefault },
    ),
    true,
  );
  // Web keeps priority once web itself configures custom routes.
  assert.equal(
    preferDshDesktopProfile(
      { providers: { ...official, qwen38: {} }, defaults: accountDefault },
      { providers: { ...official, strata: {} }, defaults: accountDefault },
    ),
    false,
  );
  // Desktop-only install with deepseek-account default still imports Desktop's supported official route.
  assert.equal(
    preferDshDesktopProfile(
      { providers: {}, defaults: {} },
      { providers: official, defaults: accountDefault },
    ),
    true,
  );
  // When both profiles only have official + deepseek-account default, stay on web.
  assert.equal(
    preferDshDesktopProfile(
      { providers: official, defaults: accountDefault },
      { providers: official, defaults: accountDefault },
    ),
    false,
  );

  // selectDshDefaultProvider precedence: supported native default -> first custom route -> deepseek-official -> undefined.
  assert.equal(
    selectDshDefaultProvider({
      providers: { ...official, qwen38: {}, basalt: {} },
      defaults: { provider: 'basalt' },
    }),
    'basalt',
  );
  assert.equal(
    selectDshDefaultProvider({
      providers: { ...official, qwen38: {}, basalt: {} },
      defaults: accountDefault,
    }),
    'qwen38',
  );
  assert.equal(
    selectDshDefaultProvider({ providers: official, defaults: accountDefault }),
    'deepseek-official',
  );
  assert.equal(
    selectDshDefaultProvider({ providers: {}, defaults: accountDefault }),
    undefined,
  );
});
