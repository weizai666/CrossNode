import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import {
  dshNativeResolutionOptions,
  readDshNativeProfile,
  resolveDshInstallAnchor,
} from '../packages/agent-host/src/dsh-native.ts';
import {
  dshProviderReferenceSchema,
  inspectNativeConfiguration,
  nativeAgentEnvironment,
  parseDshProviderCatalogueData,
  readDshProviderCatalogue,
  readDshProviderReference,
} from '../packages/agent-host/src/native-config.ts';
import { prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { dshModels, readLocalModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { loadLocalAgent } from '../packages/agent-host/src/agent-loader.ts';
import { runtimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { captureDshResumeEvidence } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import { staticConstant } from '../packages/agent-host/src/dsh-static-metadata.ts';

async function fixture(t: any) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-official-discovery-'));
  t.after(async () => {
    assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
    assert.ok(path.basename(home).startsWith('crossnode-official-discovery-'));
    await fs.rm(home, { recursive: true, force: true });
  });
  const profile = path.join(home, 'profiles', 'web');
  const modules = path.join(profile, 'node_modules', '@deepseek-ai');
  const base = path.join(modules, 'dsh-base');
  const protocol = path.join(modules, 'dsh-llm-deepseek');
  const api = path.join(modules, 'dsh-llm-deepseek-api-key');
  for (const dir of [base, protocol, api]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(profile, 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
  );
  await fs.writeFile(path.join(profile, 'cordis.yml'), '[]');
  await fs.writeFile(
    path.join(base, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh-base',
      dsh: { bundle: { patch: ['one.yml', 'two.yml'] } },
    }),
  );
  await fs.writeFile(
    path.join(base, 'one.yml'),
    JSON.stringify([
      {
        insert: [
          { id: 'official', name: '@deepseek-ai/dsh-llm-deepseek-api-key' },
          {
            id: 'default',
            name: '@deepseek-ai/dsh-agent-default-model',
            config: { provider: 'deepseek-official', model: 'installed-a' },
          },
        ],
      },
    ]),
  );
  await fs.writeFile(
    path.join(base, 'two.yml'),
    JSON.stringify([
      {
        insert: [
          {
            id: 'pi',
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: {
                custom: {
                  apiKeyEnv: 'CUSTOM_KEY',
                  baseURL: 'https://fixture.invalid/v1',
                  models: [{ id: 'custom-model' }],
                },
              },
            },
          },
        ],
      },
    ]),
  );
  await fs.writeFile(
    path.join(api, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek-api-key' }),
  );
  await fs.writeFile(
    path.join(protocol, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek', main: 'index.js' }),
  );
  const source = `throw new Error('must not execute');
const SIZE=4096; const DEFAULT_MODELS=[{id:'installed-a',name:'Installed A',contextWindow:SIZE,inputModalities:['text','image'],toolUpdate:'addition-only'},{id:'installed-b'}];
const PUBLIC_BASE_URL='https://api.deepseek.com/anthropic';
const schema={reasoningEffort:z.union(['off','high','max'])};`;
  await fs.writeFile(path.join(protocol, 'index.js'), source);
  return { home, profile, base, protocol, source };
}

test('DSH composes installed bundle models without executing modules or reading imported backups', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.home, 'settings.yaml.imported'), 'not: [valid');
  const before = await fs.readFile(path.join(f.profile, 'cordis.yml'), 'utf8');
  const x = await readDshProviderCatalogue({
    kind: 'dsh',
    home: f.home,
    profile: 'web',
    provider: 'deepseek-official',
  });
  const catalog = dshModels(x);
  assert.deepEqual(
    catalog.models.map((m) => [m.provider, m.id]),
    [
      ['deepseek-official', 'installed-a'],
      ['deepseek-official', 'installed-b'],
      ['custom', 'custom-model'],
    ],
  );
  assert.equal(catalog.current_model, 'installed-a');
  assert.deepEqual(
    catalog.models[0].reasoning_efforts.map((e) => e.id),
    ['off', 'high', 'max'],
  );
  assert.equal(x.providers['deepseek-official'].adapter, 'deepseek-native');
  assert.equal(x.providers['deepseek-official'].baseURL, 'https://api.deepseek.com/anthropic');
  assert.equal(
    x.providers['deepseek-official'].native_options?.models[0].toolUpdate,
    'addition-only',
  );
  assert.equal(await fs.readFile(path.join(f.profile, 'cordis.yml'), 'utf8'), before);
});

test('DSH id-only disable and home overrides follow bundle precedence and replace config', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'official', disabled: true }]),
  );
  let x = await readDshNativeProfile(f.home);
  assert.equal(x.providers['deepseek-official'], undefined);
  await fs.writeFile(
    path.join(f.home, 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'official',
        disabled: false,
        config: { thinking: 'disabled', apiKeyEnv: 'OFFICIAL_KEY' },
      },
      { id: 'default', config: { provider: 'custom', model: 'custom-model' } },
    ]),
  );
  x = await readDshNativeProfile(f.home);
  assert.equal(x.providers['deepseek-official'].apiKeyEnv, 'OFFICIAL_KEY');
  assert.deepEqual(Object.keys(x.providers['deepseek-official'].models[0].reasoningEfforts), [
    'off',
  ]);
  assert.equal(x.defaults.provider, 'custom');
});

test('DSH installed metadata edits invalidate the fingerprint and do not use a fixed model list', async (t) => {
  const f = await fixture(t);
  const first = await readDshNativeProfile(f.home);
  await fs.writeFile(
    path.join(f.protocol, 'index.js'),
    f.source.replace('installed-b', 'future-model'),
  );
  const second = await readDshNativeProfile(f.home);
  assert.notEqual(first.source_hash, second.source_hash);
  assert.equal(second.providers['deepseek-official'].models[1].id, 'future-model');
});

test('DSH refuses executable catalog expressions and unsupported renamed patches', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'official', name: 'unexpected-plugin', disabled: true }]),
  );
  assert.ok((await readDshNativeProfile(f.home)).providers['deepseek-official']);
  await fs.writeFile(
    path.join(f.protocol, 'index.js'),
    f.source.replace("[{id:'installed-a'", "[process.exit(),{id:'installed-a'"),
  );
  await assert.rejects(readDshNativeProfile(f.home), { code: 'NATIVE_CONFIG_UNSUPPORTED' });
  assert.throws(() =>
    staticConstant('const DEFAULT_MODELS = ([]).map(()=>process.exit());', 'DEFAULT_MODELS'),
  );
  assert.throws(() =>
    staticConstant(
      'const DEFAULT_MODELS = ' + '['.repeat(30) + '0' + ']'.repeat(30) + ';',
      'DEFAULT_MODELS',
    ),
  );
});

async function globalNpmFixture(t: any, profileName = 'web') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-global-npm-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-dsh-global-npm-'));
    await fs.rm(root, { recursive: true, force: true });
  });

  // Simulate `npm install -g @deepseek-ai/dsh`: bundles live under the global package,
  // while the native profile has no node_modules at all.
  const npmPrefix = path.join(root, 'npm');
  const dshPkg = path.join(npmPrefix, 'node_modules', '@deepseek-ai', 'dsh');
  const dshBin = path.join(dshPkg, 'lib', 'bin.js');
  const dshModules = path.join(dshPkg, 'node_modules', '@deepseek-ai');
  const base = path.join(dshModules, 'dsh-base');
  const webApp = path.join(dshModules, 'dsh-web-app');
  const api = path.join(dshModules, 'dsh-llm-deepseek-api-key');
  const protocol = path.join(dshModules, 'dsh-llm-deepseek');
  const home = path.join(root, 'dsh-home');
  const profile = path.join(home, 'profiles', profileName);

  for (const dir of [path.dirname(dshBin), base, webApp, api, protocol, profile]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await fs.writeFile(
    path.join(dshPkg, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh',
      version: '0.2.2-rc.5',
      bin: { dsh: 'lib/bin.js' },
    }),
  );
  await fs.writeFile(dshBin, 'throw new Error("must not execute");\n');
  await fs.writeFile(
    path.join(npmPrefix, 'dsh.cmd'),
    '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*\r\n',
  );

  await fs.writeFile(
    path.join(base, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh-base',
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
  );
  await fs.writeFile(
    path.join(base, 'cordis.patch.yml'),
    JSON.stringify([
      {
        insert: [
          { id: 'official', name: '@deepseek-ai/dsh-llm-deepseek-api-key' },
          {
            id: 'default',
            name: '@deepseek-ai/dsh-agent-default-model',
            config: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' },
          },
        ],
      },
    ]),
  );

  await fs.writeFile(
    path.join(webApp, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh-web-app',
      dsh: { bundle: { patch: ['./cordis.patch.yml'] } },
    }),
  );
  await fs.writeFile(path.join(webApp, 'cordis.patch.yml'), '[]\n');

  await fs.writeFile(
    path.join(api, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek-api-key' }),
  );
  await fs.writeFile(
    path.join(protocol, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek', main: 'index.js' }),
  );
  await fs.writeFile(
    path.join(protocol, 'index.js'),
    `throw new Error('must not execute');
const DEFAULT_MODELS=[{id:'deepseek-chat',name:'DeepSeek Chat',contextWindow:128000},{id:'deepseek-reasoner',name:'DeepSeek Reasoner'}];
const PUBLIC_BASE_URL='https://api.deepseek.com/anthropic';
const schema={reasoningEffort:z.union(['off','high'])};`,
  );

  const bundles = ['@deepseek-ai/dsh-base'];
  if (profileName === 'web') bundles.push('@deepseek-ai/dsh-web-app');
  await fs.writeFile(
    path.join(profile, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-' + profileName,
      private: true,
      dsh: { profile: { bundles } },
    }),
  );
  await fs.writeFile(path.join(profile, 'cordis.patch.yml'), '[]\n');
  await fs.writeFile(
    path.join(home, '.credentials.yaml'),
    'version: 1\nrefs:\n  DEEPSEEK_API_KEY: synthetic-global-npm-key\n',
  );

  return { root, npmPrefix, dshPkg, dshBin, home, profile };
}

test('DSH desktop-only official route survives deferred registration and catalog refresh (#19)', async (t) => {
  const f = await globalNpmFixture(t, 'desktop');
  const originalHome = process.env.DSH_HOME;
  process.env.DSH_HOME = f.home;
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = originalHome;
  });
  await fs.writeFile(path.join(f.profile, 'cordis.yml'), '[]\n');
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([
      { id: 'official', config: { models: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] } },
      { id: 'default', config: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } },
    ]),
  );

  // The registration dialog asks for metadata first and reads the models separately.
  const profile = { node_id: 'local', provider: 'dsh' };
  const loaded = await loadLocalAgent({ profile, location: f.dshBin, include_catalog: false });
  assert.equal(loaded.catalog.reason, 'MODEL_CATALOG_DEFERRED');
  const native = loaded.profile.native_config;
  assert.ok(native?.kind === 'dsh');
  assert.equal(native.home, f.home);
  assert.equal(native.profile, 'desktop');
  assert.equal(native.provider, 'deepseek-official');
  assert.match(native.provider_sha256!, /^sha256:[a-f0-9]{64}$/);
  assert.match(native.catalog_sha256!, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(loaded.profile.environment_keys, ['DEEPSEEK_API_KEY']);
  assert.notEqual(loaded.profile.dsh?.home, f.home);
  assert.equal(loaded.profile.dsh?.profile, 'crossnode');
  assert.ok(!JSON.stringify(loaded).includes('synthetic-global-npm-key'));

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const profiles = new AgentProfiles(db);
  const saved = profiles.create({ ...loaded.profile, id: 'desktop-dsh', name: 'DSH' });
  const stored = profiles.get(saved.id);
  assert.deepEqual(stored.native_config, native);
  const catalog = await readLocalModelCatalog(stored);
  assert.equal(catalog.reason, null);
  assert.equal(catalog.source, 'native_configuration');
  assert.equal(catalog.current_model, 'deepseek-v4-pro');
  assert.deepEqual(catalog.models.map((m) => [m.provider, m.id]), [
    ['deepseek-official', 'deepseek-flash'],
    ['deepseek-official', 'deepseek-v4-pro'],
  ]);

  // Re-loading an older connection without a native binding must keep its isolated home.
  const { native_config: _missing, ...legacy } = loaded.profile;
  const reloaded = await loadLocalAgent({ profile: legacy });
  assert.deepEqual(reloaded.profile.native_config, native);
  assert.deepEqual(reloaded.profile.dsh, legacy.dsh);
  assert.deepEqual(reloaded.catalog.models, catalog.models);

  // An explicit web selection is never silently replaced with desktop.
  await assert.rejects(
    loadLocalAgent({
      location: f.dshBin,
      profile: { ...profile, native_config: { ...native, profile: 'web' } },
    }),
    { code: 'NATIVE_CONFIG_UNSUPPORTED' },
  );
  assert.deepEqual(await fs.readdir(path.join(f.home, 'profiles')), ['desktop']);
});

test('DSH global npm installation resolves declared bundles from installation anchor across load, catalog, diagnostics, env and resume', async (t) => {
  const f = await globalNpmFixture(t);

  // Without install options, profile-only resolution still fails cleanly naming the missing bundle.
  await assert.rejects(readDshNativeProfile(f.home, 'web'), (error: any) => {
    assert.equal(error?.code, 'NATIVE_CONFIG_UNAVAILABLE');
    assert.match(String(error?.message), /@deepseek-ai\/dsh-base/);
    return true;
  });

  // Loading from the discovered global npm installation succeeds without profile node_modules.
  const loaded = await loadLocalAgent({
    location: f.dshPkg,
    profile: {
      node_id: 'local',
      provider: 'dsh',
      native_config: { kind: 'dsh', home: f.home, profile: 'web', provider: 'deepseek-official' },
    },
  });
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.configuration_ready, true);
  assert.equal(loaded.catalog.reason, null);
  assert.equal(loaded.catalog.current_model, 'deepseek-chat');
  assert.deepEqual(
    loaded.catalog.models.map((m) => [m.provider, m.id]),
    [
      ['deepseek-official', 'deepseek-chat'],
      ['deepseek-official', 'deepseek-reasoner'],
    ],
  );
  assert.equal(loaded.profile.executable, process.execPath);
  assert.equal(loaded.profile.executable_args[0], f.dshBin);

  const savedProfile = agentProfileSchema.parse({
    ...loaded.profile,
    id: 'global-dsh',
    name: 'Global DSH',
  });
  const dshOptions = dshNativeResolutionOptions(savedProfile);

  // Catalog, native inspection, runtime environment, and resume evidence all succeed.
  const catalog = await readLocalModelCatalog(savedProfile);
  assert.equal(catalog.reason, null);
  assert.equal(catalog.models.length, 2);

  const inspected = await inspectNativeConfiguration(
    'dsh',
    savedProfile.native_config,
    {},
    true,
    dshOptions,
  );
  assert.equal(inspected.status, 'valid');
  assert.equal(inspected.binding_status, 'pinned');
  assert.deepEqual(inspected.environment_keys, ['DEEPSEEK_API_KEY']);

  const env = await nativeAgentEnvironment('dsh', runtimeSettings(savedProfile), {}, dshOptions);
  assert.equal(env.DEEPSEEK_API_KEY, 'synthetic-global-npm-key');

  const evidence = await captureDshResumeEvidence({
    model: 'deepseek-chat',
    runtime: runtimeSettings(savedProfile),
    executable: savedProfile.executable,
    executable_args: savedProfile.executable_args,
  });
  assert.equal(evidence.route, 'deepseek-official');
  assert.equal(evidence.model, 'deepseek-chat');
});

test('DSH resolves installation bundles before stale profile copies, falls back to profile for third-party bundles without ./package.json export, and supports wrapper shims', async (t) => {
  const f = await globalNpmFixture(t);

  // Plant a stale profile-local @deepseek-ai/dsh-base that MUST lose to the installation copy.
  const staleBase = path.join(f.profile, 'node_modules', '@deepseek-ai', 'dsh-base');
  await fs.mkdir(staleBase, { recursive: true });
  await fs.writeFile(
    path.join(staleBase, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-base', dsh: { bundle: { patch: './stale.yml' } } }),
  );
  await fs.writeFile(
    path.join(staleBase, 'stale.yml'),
    JSON.stringify([
      {
        insert: [
          {
            id: 'default',
            name: '@deepseek-ai/dsh-agent-default-model',
            config: { provider: 'stale-route', model: 'stale-model' },
          },
        ],
      },
    ]),
  );

  // Add a third-party profile-local bundle whose exports map omits "./package.json".
  const userPlugin = path.join(f.profile, 'node_modules', 'custom-user-bundle');
  await fs.mkdir(userPlugin, { recursive: true });
  await fs.writeFile(
    path.join(userPlugin, 'package.json'),
    JSON.stringify({
      name: 'custom-user-bundle',
      exports: { '.': './index.js' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }),
  );
  await fs.writeFile(
    path.join(userPlugin, 'cordis.patch.yml'),
    JSON.stringify([
      {
        insert: [
          {
            id: 'pi-user',
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: {
                'user-route': {
                  apiKeyEnv: 'USER_ROUTE_KEY',
                  baseURL: 'https://user.fixture.invalid/v1',
                  models: [{ id: 'user-model' }],
                },
              },
            },
          },
        ],
      },
    ]),
  );

  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'custom-user-bundle'],
        },
      },
    }),
  );

  // Metadata-verified wrapper shims resolve both npm and pnpm global/5 targets,
  // and never guess an unrelated neighboring node_modules/@deepseek-ai/dsh package.
  const shimAnchor = await resolveDshInstallAnchor({ executable: path.join(f.npmPrefix, 'dsh.cmd') });
  assert.equal(shimAnchor, path.join(await fs.realpath(f.dshPkg), 'package.json'));

  const decoyShim = path.join(f.npmPrefix, 'decoy.cmd');
  await fs.writeFile(decoyShim, '@ECHO off\r\necho decoy\r\n');
  assert.equal(await resolveDshInstallAnchor({ executable: decoyShim }), undefined);

  const pnpmRoot = path.join(f.root, 'pnpm-global');
  const pnpmPkg = path.join(pnpmRoot, 'global', '5', 'node_modules', '@deepseek-ai', 'dsh');
  const pnpmBin = path.join(pnpmPkg, 'lib', 'bin.js');
  await fs.mkdir(path.dirname(pnpmBin), { recursive: true });
  await fs.writeFile(
    path.join(pnpmPkg, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }),
  );
  await fs.writeFile(pnpmBin, 'throw new Error("must not execute");\n');
  const pnpmShim = path.join(pnpmRoot, 'dsh.cmd');
  await fs.writeFile(
    pnpmShim,
    '@ECHO off\r\n"%_prog%"  "%dp0%\\global\\5\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*\r\n',
  );
  const pnpmAnchor = await resolveDshInstallAnchor({ executable: pnpmShim });
  assert.equal(pnpmAnchor, path.join(await fs.realpath(pnpmPkg), 'package.json'));

  const pnpmPs1 = path.join(pnpmRoot, 'dsh.ps1');
  await fs.writeFile(
    pnpmPs1,
    `& node (Join-Path $PSScriptRoot 'global/5/node_modules/@deepseek-ai/dsh/lib/bin.js') $args\n`,
  );
  assert.equal(
    await resolveDshInstallAnchor({ executable: pnpmPs1 }),
    path.join(await fs.realpath(pnpmPkg), 'package.json'),
  );

  const composed = await readDshNativeProfile(f.home, 'web', {
    executable: process.execPath,
    executableArgs: [f.dshBin],
  });
  assert.equal(composed.defaults.provider, 'deepseek-official');
  assert.equal(composed.defaults.model, 'deepseek-chat');
  assert.ok(composed.providers['deepseek-official']);
  assert.ok(composed.providers['user-route']);
  assert.equal(composed.providers['user-route'].models[0].id, 'user-model');

  // Direct cordis.patch.yml official adapter (no bundles) still resolves installed DeepSeek metadata.
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', private: true, dsh: { profile: { bundles: [] } } }),
  );
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'official', name: '@deepseek-ai/dsh-llm-deepseek-api-key' }]),
  );
  const patchOnly = await readDshNativeProfile(f.home, 'web', {
    executable: process.execPath,
    executableArgs: [f.dshBin],
  });
  assert.equal(patchOnly.providers['deepseek-official'].baseURL, 'https://api.deepseek.com/anthropic');
  assert.equal(patchOnly.providers['deepseek-official'].models[0].id, 'deepseek-chat');
});

test('DSH rejects path-traversal bundle names and bundle patch traversal (including symlinked patch dirs)', async (t) => {
  const f = await globalNpmFixture(t);
  const opts = { executable: process.execPath, executableArgs: [f.dshBin] };
  for (const badName of ['..', '.', '@scope/..']) {
    await fs.writeFile(
      path.join(f.profile, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: [badName] } } }),
    );
    await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
      code: 'NATIVE_CONFIG_UNSUPPORTED',
    });
  }

  // Test lexical relative & absolute bundle patch traversal.
  const outsideDir = path.join(f.root, 'outside');
  await fs.mkdir(outsideDir, { recursive: true });
  const outsidePatch = path.join(outsideDir, 'escape.yml');
  await fs.writeFile(outsidePatch, '[]\n');

  const basePkg = path.join(f.dshPkg, 'node_modules', '@deepseek-ai', 'dsh-base', 'package.json');
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
  );
  for (const badPatch of ['../outside.yml', outsidePatch]) {
    await fs.writeFile(
      basePkg,
      JSON.stringify({ name: '@deepseek-ai/dsh-base', dsh: { bundle: { patch: badPatch } } }),
    );
    await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
      code: 'NATIVE_CONFIG_UNSUPPORTED',
    });
  }

  // Test intermediate-directory symlink/junction escape inside a bundle patch path.
  const linkedDir = path.join(path.dirname(basePkg), 'linked');
  await fs.symlink(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(
    basePkg,
    JSON.stringify({ name: '@deepseek-ai/dsh-base', dsh: { bundle: { patch: './linked/escape.yml' } } }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
    code: 'NATIVE_CONFIG_UNSUPPORTED',
  });
  // Even a nonexistent nested path under a symlinked directory must still be rejected.
  await fs.writeFile(
    basePkg,
    JSON.stringify({ name: '@deepseek-ai/dsh-base', dsh: { bundle: { patch: './linked/missing-sub/escape.yml' } } }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
    code: 'NATIVE_CONFIG_UNSUPPORTED',
  });
});

test('DSH skips missing non-core bundles like DSH 0.3 while keeping core, all-missing and symlink gates strict', async (t) => {
  const f = await globalNpmFixture(t);
  const opts = { executable: process.execPath, executableArgs: [f.dshBin] };
  const profileModules = path.join(f.profile, 'node_modules');
  await fs.mkdir(profileModules, { recursive: true });

  // Dangling directory link (like an uninstalled local plugin) and non-core bundles with
  // omitted or missing patch files must not break a profile whose core bundles load.
  await fs.symlink(
    path.join(f.root, 'nonexistent-plugin-target'),
    path.join(profileModules, 'dangling-link-bundle'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const noPatchDir = path.join(profileModules, 'no-patch-bundle');
  await fs.mkdir(noPatchDir, { recursive: true });
  await fs.writeFile(
    path.join(noPatchDir, 'package.json'),
    JSON.stringify({ name: 'no-patch-bundle', version: '1.0.0' }),
  );
  const missingPatchDir = path.join(profileModules, 'missing-patch-bundle');
  await fs.mkdir(missingPatchDir, { recursive: true });
  await fs.writeFile(
    path.join(missingPatchDir, 'package.json'),
    JSON.stringify({ name: 'missing-patch-bundle', dsh: { bundle: { patch: './absent.yml' } } }),
  );

  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            'missing-community-bundle',
            'dangling-link-bundle',
            'no-patch-bundle',
            'missing-patch-bundle',
          ],
        },
      },
    }),
  );

  const first = await readDshNativeProfile(f.home, 'web', opts);
  const second = await readDshNativeProfile(f.home, 'web', opts);
  assert.equal(first.source_hash, second.source_hash);
  assert.ok(first.providers['deepseek-official']);

  // Installing the previously skipped bundle must invalidate source_hash.
  const installedCommunity = path.join(profileModules, 'missing-community-bundle');
  await fs.mkdir(installedCommunity, { recursive: true });
  await fs.writeFile(
    path.join(installedCommunity, 'package.json'),
    JSON.stringify({ name: 'missing-community-bundle', dsh: { bundle: { patch: './patch.yml' } } }),
  );
  await fs.writeFile(path.join(installedCommunity, 'patch.yml'), '[]\n');
  const afterInstall = await readDshNativeProfile(f.home, 'web', opts);
  assert.notEqual(afterInstall.source_hash, first.source_hash);

  // Core bundle @deepseek-ai/dsh-base missing must STILL fail even when another bundle resolves.
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'missing-community-bundle'] } },
    }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web'), (error: any) => {
    assert.equal(error?.code, 'NATIVE_CONFIG_UNAVAILABLE');
    assert.match(String(error?.message), /@deepseek-ai\/dsh-base/);
    return true;
  });

  // When every declared non-core bundle is unavailable (or its patch is missing), fail cleanly.
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['missing-a', 'missing-b'] } } }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
    code: 'NATIVE_CONFIG_UNAVAILABLE',
    message: 'Declared DSH bundle "missing-a" is unavailable.',
  });
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['missing-patch-bundle'] } } }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
    code: 'NATIVE_CONFIG_UNAVAILABLE',
    message: 'Declared DSH bundle "missing-patch-bundle" is unavailable.',
  });

  // A symlinked package.json inside a non-core bundle must STILL be rejected as invalid.
  const symlinkBundle = path.join(profileModules, 'symlink-manifest-bundle');
  await fs.mkdir(symlinkBundle, { recursive: true });
  const outsideManifest = path.join(f.root, 'outside-manifest.json');
  await fs.writeFile(outsideManifest, JSON.stringify({ name: 'symlink-manifest-bundle' }));
  try {
    await fs.symlink(outsideManifest, path.join(symlinkBundle, 'package.json'));
  } catch (error) {
    // Windows without Developer Mode may disallow file symlinks (EPERM); skip only that assertion there.
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    return;
  }
  await fs.writeFile(
    path.join(f.profile, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'symlink-manifest-bundle'] } },
    }),
  );
  await assert.rejects(readDshNativeProfile(f.home, 'web', opts), {
    code: 'NATIVE_CONFIG_INVALID',
  });
});

test('DSH unpinned load falls back from deepseek-account to validated routes, preserves pi-ai data fields, skips non-HTTPS siblings, and keeps redlines strict', async (t) => {
  const f = await globalNpmFixture(t);
  const originalHome = process.env.DSH_HOME;
  process.env.DSH_HOME = f.home;
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = originalHome;
  });

  const compatConfig = {
    supportsDeveloperRole: true,
    thinkingFormat: 'qwen' as const,
    chatTemplateKwargs: {
      enable_thinking: { $var: 'thinking.enabled' as const, omitWhenOff: true },
    },
  };
  const baseProviders: Record<string, any> = {
    // Intentionally listed first to prove fallback skips non-HTTPS siblings and picks custom-a.
    'lan-unsecured': {
      apiKeyEnv: 'LAN_UNSECURED_KEY',
      api: 'openai-completions',
      baseURL: 'http://192.168.10.20:8000/v1',
      models: [{ id: 'lan-model' }],
    },
    'custom-a': {
      apiKeyEnv: 'CUSTOM_A_KEY',
      api: 'openai-completions',
      baseURL: 'https://custom-a.fixture.invalid/v1',
      displayName: 'Custom A',
      reasoning: 'high',
      compat: compatConfig,
      models: [
        {
          id: 'custom-a-model',
          name: 'Custom A Model',
          compat: { supportsStore: false },
          reasoningEfforts: { low: 'low', high: 'high' },
        },
      ],
    },
    'custom-b': {
      apiKeyEnv: 'CUSTOM_B_KEY',
      api: 'openai-responses',
      baseURL: 'https://custom-b.fixture.invalid/v1',
      cacheRetention: 'long',
      retryPolicy: { mode: 'normal', maxRetries: 3 },
      models: [{ id: 'custom-b-model' }],
    },
  };

  const writeProfilePatch = async (providers: Record<string, any>, extra: any[] = []) => {
    await fs.writeFile(
      path.join(f.profile, 'cordis.patch.yml'),
      JSON.stringify([
        ...extra,
        { id: 'default', config: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' } },
        {
          insert: [
            {
              id: 'pi-routes',
              name: '@deepseek-ai/dsh-llm-pi-ai',
              config: { providers },
            },
          ],
        },
      ]),
    );
  };

  await writeProfilePatch(baseProviders);
  await fs.writeFile(
    path.join(f.home, '.credentials.yaml'),
    'version: 1\nrefs:\n  CUSTOM_A_KEY: synthetic-custom-a-key\n  DEEPSEEK_API_KEY: synthetic-global-npm-key\n',
  );

  // 1. Unpinned load succeeds by falling back from deepseek-account to custom-a (skipping lan-unsecured).
  const loaded = await loadLocalAgent({
    location: f.dshPkg,
    profile: { node_id: 'local', provider: 'dsh' },
  });
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.configuration_ready, true);
  assert.equal(loaded.profile.native_config?.kind, 'dsh');
  if (loaded.profile.native_config?.kind !== 'dsh') throw new Error();
  assert.equal(loaded.profile.native_config.profile, 'web');
  assert.equal(loaded.profile.native_config.provider, 'custom-a');
  assert.equal(loaded.profile.dsh?.provider, 'custom-a');
  assert.deepEqual(
    loaded.profile.environment_keys,
    ['CUSTOM_A_KEY', 'DEEPSEEK_API_KEY', 'CUSTOM_B_KEY'],
  );
  assert.equal(loaded.catalog.current_model, null);
  assert.equal(loaded.catalog.current_model_provider, null);
  assert.equal(loaded.catalog.current_reasoning_effort, null);
  assert.deepEqual(
    [...new Set(loaded.catalog.models.map((m) => m.provider))],
    ['deepseek-official', 'custom-a', 'custom-b'],
  );
  assert.ok(loaded.catalog.models.every((m) => m.is_default === false));

  const savedProfile = agentProfileSchema.parse({
    ...loaded.profile,
    id: 'account-fallback-dsh',
    name: 'DSH Fallback',
  });
  const dshOptions = dshNativeResolutionOptions(savedProfile);

  // Catalog, diagnostics, env isolation, controlled profile generation, and resume evidence all agree.
  const catalog = await readLocalModelCatalog(savedProfile);
  assert.equal(catalog.reason, null);
  assert.equal(catalog.current_model, null);
  assert.equal(catalog.current_model_provider, null);
  assert.deepEqual(
    [...new Set(catalog.models.map((m) => m.provider))],
    ['deepseek-official', 'custom-a', 'custom-b'],
  );

  const inspected = await inspectNativeConfiguration(
    'dsh',
    savedProfile.native_config,
    {},
    true,
    dshOptions,
  );
  assert.equal(inspected.status, 'valid');
  assert.equal(inspected.binding_status, 'pinned');
  assert.deepEqual(inspected.environment_keys, ['CUSTOM_A_KEY']);

  const env = await nativeAgentEnvironment('dsh', runtimeSettings(savedProfile), {}, dshOptions);
  assert.equal(env.CUSTOM_A_KEY, 'synthetic-custom-a-key');
  assert.equal(env.DEEPSEEK_API_KEY, undefined);

  const evidence = await captureDshResumeEvidence({
    model: 'custom-a-model',
    runtime: runtimeSettings(savedProfile),
    executable: savedProfile.executable,
    executable_args: savedProfile.executable_args,
  });
  assert.equal(evidence.route, 'custom-a');
  assert.equal(evidence.model, 'custom-a-model');

  // Verify prepareDshProfile forwards validated pure-data reasoning & compat fields intact.
  const mcpConfig = path.join(f.root, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(f.root, 'bridge.json') },
        },
      },
    }),
  );
  const prepared = await prepareDshProfile({
    dsh: { ...savedProfile.dsh!, home: path.join(f.root, 'controlled-compat') },
    cwd: f.root,
    mcpConfig,
    executable: savedProfile.executable,
    executableArgs: savedProfile.executable_args,
    nativeConfig: savedProfile.native_config,
  });
  try {
    const patchText = await fs.readFile(
      path.join(prepared.home, 'profiles', prepared.profile, 'cordis.patch.yml'),
      'utf8',
    );
    const patchRows = JSON.parse(patchText)[0].insert;
    const piRow = patchRows.find((row: any) => row.id === 'llm-selected-provider');
    assert.equal(piRow.config.providers['custom-a'].reasoning, 'high');
    assert.deepEqual(piRow.config.providers['custom-a'].compat, compatConfig);
    assert.deepEqual(piRow.config.providers['custom-a'].models[0].compat, { supportsStore: false });
  } finally {
    await prepared.release();
  }

  // 2. Fixing the skipped sibling to a valid HTTPS endpoint must trigger NATIVE_CONFIG_CHANGED.
  await writeProfilePatch({
    ...baseProviders,
    'lan-unsecured': { ...baseProviders['lan-unsecured'], baseURL: 'https://lan.fixture.invalid/v1' },
  });
  await assert.rejects(
    readDshProviderReference(loaded.profile.native_config, true, dshOptions),
    { code: 'NATIVE_CONFIG_CHANGED' },
  );
  await writeProfilePatch(baseProviders);

  // 3. Explicit selection of unsupported routes must STILL fail NATIVE_CONFIG_UNSUPPORTED.
  for (const forbidden of ['deepseek-account', 'lan-unsecured']) {
    await assert.rejects(
      loadLocalAgent({
        location: f.dshPkg,
        profile: {
          node_id: 'local',
          provider: 'dsh',
          native_config: { kind: 'dsh', home: f.home, profile: 'web', provider: forbidden },
        },
      }),
      { code: 'NATIVE_CONFIG_UNSUPPORTED' },
    );
  }

  // 4. Security redlines on any sibling route (including nested unknown keys, invalid shapes,
  // and prototype-pollution keys) must STILL fail the whole profile.
  for (const redline of [
    { apiKey: 'inline-secret' },
    { headers: { Authorization: 'Bearer inline-secret' } },
    { plugin: 'file:///unsafe.mjs' },
    { apiKeyEnv: 'NODE_OPTIONS' },
    { baseURL: 'https://user:pass@fixture.invalid/v1' },
    { baseURL: 'https://fixture.invalid/v1?token=secret' },
    { compat: { unknownFlag: true } },
    { compat: { chatTemplateKwargs: { constructor: 'bad' } } },
    { compat: { chatTemplateArgs: { prototype: 'bad' } } },
    { retryPolicy: { mode: 'normal', apiKey: 'inline-secret' } },
    { thinkingBudgets: { secret: 123 } },
    { displayName: { apiKey: 'secret' } },
    { models: [{ id: 'm1', reasoningEfforts: { evil: { token: 'sk-1' } } }] },
    { models: [{ id: 'm1', reasoningEfforts: { constructor: 'bad' } }] },
    { modelOverrides: { m1: { apiKey: 'inline-secret' } } },
    { modelOverrides: { constructor: { name: 'bad' } } },
  ]) {
    await writeProfilePatch({
      ...baseProviders,
      'bad-sibling': {
        apiKeyEnv: 'BAD_KEY',
        api: 'openai-completions',
        baseURL: 'https://bad.fixture.invalid/v1',
        models: [{ id: 'bad-model' }],
        ...redline,
      },
    });
    await assert.rejects(
      loadLocalAgent({ location: f.dshPkg, profile: { node_id: 'local', provider: 'dsh' } }),
      { code: 'NATIVE_CONFIG_UNSUPPORTED' },
    );
  }

  // Own __proto__ keys (from JSON.parse or YAML) must be rejected by both direct schema
  // validation and sibling filtering (never silently stripped by z.record).
  const validRoute = baseProviders['custom-a'];
  for (const badRecord of [
    JSON.parse('{"__proto__":"bad"}'),
    { constructor: 'bad' },
    { prototype: 'bad' },
  ]) {
    assert.equal(
      dshProviderReferenceSchema.safeParse({
        providers: {
          'custom-a': { ...validRoute, compat: { chatTemplateKwargs: badRecord } },
        },
      }).success,
      false,
    );
    assert.equal(
      dshProviderReferenceSchema.safeParse({
        providers: {
          'custom-a': { ...validRoute, compat: { chatTemplateArgs: badRecord } },
        },
      }).success,
      false,
    );
    assert.equal(
      dshProviderReferenceSchema.safeParse({
        providers: {
          'custom-a': {
            ...validRoute,
            models: [{ id: 'm1', reasoningEfforts: badRecord }],
          },
        },
      }).success,
      false,
    );
    assert.throws(
      () =>
        parseDshProviderCatalogueData({
          providers: {
            'custom-a': validRoute,
            'bad-sibling': {
              ...baseProviders['lan-unsecured'],
              compat: { chatTemplateKwargs: badRecord },
            },
          },
          defaults: {},
          source_hash: '0'.repeat(64),
        }),
      { code: 'NATIVE_CONFIG_UNSUPPORTED' },
    );
  }
  assert.throws(
    () =>
      parseDshProviderCatalogueData({
        providers: {
          'custom-a': validRoute,
          'bad-override': {
            ...baseProviders['lan-unsecured'],
            modelOverrides: JSON.parse('{"__proto__":{"name":"bad"}}'),
          },
        },
        defaults: {},
        source_hash: '0'.repeat(64),
      }),
    { code: 'NATIVE_CONFIG_UNSUPPORTED' },
  );
  // Also verify YAML __proto__ in cordis.patch.yml is rejected end-to-end.
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    [
      '- id: default',
      '  config:',
      '    provider: deepseek-account',
      '    model: deepseek-flash',
      '- insert:',
      '    - id: pi-proto',
      '      name: "@deepseek-ai/dsh-llm-pi-ai"',
      '      config:',
      '        providers:',
      '          custom-a:',
      '            apiKeyEnv: CUSTOM_A_KEY',
      '            api: openai-completions',
      '            baseURL: https://custom-a.fixture.invalid/v1',
      '            compat:',
      '              chatTemplateKwargs:',
      '                __proto__: bad',
      '            models:',
      '              - id: custom-a-model',
    ].join('\n'),
  );
  await assert.rejects(
    loadLocalAgent({ location: f.dshPkg, profile: { node_id: 'local', provider: 'dsh' } }),
    { code: 'NATIVE_CONFIG_UNSUPPORTED' },
  );

  // Clean non-HTTPS/protocol/modelOverrides sibling routes remain skippable without breaking valid routes.
  const catalogWithCleanSiblings = parseDshProviderCatalogueData({
    providers: {
      'custom-a': validRoute,
      'google-sibling': {
        apiKeyEnv: 'GOOGLE_KEY',
        api: 'google-generative-ai',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta',
        modelOverrides: { 'gemini-2.5-pro': { contextWindow: 1000000 } },
      },
      'lan-sibling': baseProviders['lan-unsecured'],
    },
    defaults: {},
    source_hash: '0'.repeat(64),
  });
  assert.deepEqual(Object.keys(catalogWithCleanSiblings.providers), ['custom-a']);

  // 5. Only deepseek-official available with deepseek-account default: falls back to deepseek-official
  // without leaking deepseek-flash, and still requires DEEPSEEK_API_KEY at runtime.
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([
      { id: 'default', config: { provider: 'deepseek-account', model: 'deepseek-flash' } },
    ]),
  );
  const officialOnly = await loadLocalAgent({
    location: f.dshPkg,
    profile: { node_id: 'local', provider: 'dsh' },
  });
  assert.equal(officialOnly.profile.native_config?.kind, 'dsh');
  if (officialOnly.profile.native_config?.kind !== 'dsh') throw new Error();
  assert.equal(officialOnly.profile.native_config.provider, 'deepseek-official');
  assert.equal(officialOnly.catalog.current_model, null);
  assert.equal(officialOnly.catalog.current_model_provider, null);
  await fs.writeFile(path.join(f.home, '.credentials.yaml'), 'version: 1\nrefs: {}\n');
  const officialProfile = agentProfileSchema.parse({
    ...officialOnly.profile,
    id: 'official-only-dsh',
    name: 'DSH Official',
  });
  await assert.rejects(
    nativeAgentEnvironment('dsh', runtimeSettings(officialProfile), {}, dshNativeResolutionOptions(officialProfile)),
    { code: 'ENVIRONMENT_UNAVAILABLE' },
  );

  // 6. Zero supported routes with deepseek-account default must STILL fail NATIVE_CONFIG_UNSUPPORTED.
  await writeProfilePatch(
    { 'lan-unsecured': baseProviders['lan-unsecured'] },
    [{ id: 'official', disabled: true }],
  );
  await assert.rejects(
    loadLocalAgent({ location: f.dshPkg, profile: { node_id: 'local', provider: 'dsh' } }),
    { code: 'NATIVE_CONFIG_UNSUPPORTED' },
  );
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([
      { id: 'official', disabled: true },
      { id: 'default', config: { provider: 'deepseek-account', model: 'deepseek-flash' } },
    ]),
  );
  await assert.rejects(
    loadLocalAgent({ location: f.dshPkg, profile: { node_id: 'local', provider: 'dsh' } }),
    { code: 'NATIVE_CONFIG_UNSUPPORTED' },
  );
});
