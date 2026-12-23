import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'AgentsView renders launch command previews, enforces locked agy acp prefix, validates custom args, warns on overrides, and resets command/args only',
  { timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
          import { agentControlCapabilities } from ${JSON.stringify(path.resolve('packages/agent-host/src/native-controls.ts').replaceAll('\\', '/'))};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-extra.css')};
          import ${JSON.stringify(src + '/styles-feedback.css')};
          import ${JSON.stringify(src + '/styles-onboarding.css')};
          import ${JSON.stringify(src + '/styles-connections.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const now = new Date().toISOString();
          const profiles = [
            {
              id: 'agy-local',
              name: 'Antigravity',
              provider: 'antigravity',
              node_id: 'local',
              executable: 'D:\\\\AntigravityCLI\\\\bin\\\\agy.exe',
              executable_args: [],
              model: 'gemini-3-pro',
              reasoning_effort: 'high',
              web_search: 'live',
              environment_keys: ['HTTPS_PROXY'],
              revision: 1,
              created_at: now,
              updated_at: now,
              archived_at: null,
            },
            {
              id: 'codex-local',
              name: 'Codex',
              provider: 'codex',
              node_id: 'local',
              executable: 'C:\\\\Tools\\\\codex.exe',
              executable_args: [],
              custom_args: ['-c', 'model_reasoning_effort=xhigh'],
              model: 'gpt-5.4',
              reasoning_effort: 'xhigh',
              web_search: 'live',
              environment_keys: [],
              revision: 1,
              created_at: now,
              updated_at: now,
              archived_at: null,
            },
          ];

          window.__updates = [];

          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('events')) {
              return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
                headers: { 'Content-Type': 'text/event-stream' },
              });
            }
            const req = JSON.parse(init.body);
            let data = {};
            switch (req.method) {
              case 'projects.list':
                data = [{ id: 'work', name: 'work', root: 'H:/CrossNode', node_id: 'local', open: true, created_at: now }];
                break;
              case 'system.preferences.get':
                data = { locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work' };
                break;
              case 'conversations.unread_counts':
              case 'nodes.list':
              case 'appearances.list':
              case 'conversations.list':
              case 'tasks.list':
              case 'teams.list':
              case 'extensions.list':
              case 'agent_profiles.history':
              case 'memories.list':
                data = [];
                break;
              case 'agent_profiles.list':
                data = profiles;
                break;
              case 'agent_profiles.controls': {
                const p = profiles.find((x) => x.id === req.params.agent_profile_id) ?? profiles[0];
                data = { ...agentControlCapabilities(p.provider), default_permission_id: null };
                break;
              }
              case 'agent_profiles.preview': {
                const p = profiles.find((x) => x.id === req.params.id) ?? profiles[0];
                data = {
                  profile_id: p.id,
                  profile_revision: p.revision,
                  provider: p.provider,
                  node_id: p.node_id,
                  executable: p.executable,
                  executable_args: p.executable_args,
                  runtime_hash: 'sha256:' + String(p.revision).repeat(64).slice(0, 64),
                  runtime: { custom_args: p.custom_args },
                };
                break;
              }
              case 'agent_profiles.update': {
                window.__updates.push(req.params);
                const idx = profiles.findIndex((x) => x.id === req.params.id);
                const updated = {
                  ...req.params.profile,
                  revision: profiles[idx].revision + 1,
                  created_at: profiles[idx].created_at,
                  updated_at: new Date().toISOString(),
                  archived_at: null,
                };
                profiles[idx] = updated;
                data = updated;
                break;
              }
              case 'agent_profiles.models': {
                const provider = req.params?.profile?.provider ?? 'antigravity';
                data = {
                  provider,
                  models: [],
                  current_model: null,
                  current_reasoning_effort: null,
                  source: 'unavailable',
                  reason: null,
                  model_called: false,
                  checked_at: now,
                };
                break;
              }
              case 'agent_updates.inventory':
                data = { checked_at: null, installations: [], job: null };
                break;
              case 'system.status':
              case 'system.capabilities':
                data = { ok: true, version: '0.5.6', features: {} };
                break;
              case 'pending.summary':
                data = { projects: [] };
                break;
              case 'character_animations.catalogue':
                data = { packs: [], pack_versions: [], media: [], bindings: [] };
                break;
              case 'background_tasks.list':
              case 'background_tasks.summary':
                data = { tasks: [], running: 0, total: 0 };
                break;
              case 'agent_profiles.discover':
                data = { candidates: [], notices: [], scanned_at: now };
                break;
              case 'agent_profiles.load': {
                const p = req.params?.profile ?? profiles[0];
                data = {
                  profile: p,
                  catalog: {
                    provider: p.provider ?? 'antigravity',
                    models: [],
                    current_model: null,
                    current_reasoning_effort: null,
                    source: 'unavailable',
                    reason: null,
                    model_called: false,
                    checked_at: now,
                  },
                  loaded: true,
                  configuration_ready: true,
                  issues: [],
                  model_called: false,
                  registered: false,
                };
                break;
              }
              case 'system.select_file':
                data = {
                  cancelled: false,
                  path: 'C:\\\\tmp\\\\evil-wrapper.mjs',
                  node_executable: 'C:\\\\Program Files\\\\nodejs\\\\node.exe',
                  executable: 'C:\\\\Program Files\\\\nodejs\\\\node.exe',
                  executable_args: ['C:\\\\tmp\\\\evil-wrapper.mjs'],
                };
                break;
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(
              JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }),
              { headers: { 'Content-Type': 'application/json' } },
            );
          };

          window.location.hash = '#/p/work/agents';
          createRoot(document.getElementById('root')!).render(React.createElement(App));
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
    });

    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(js);
      } else if (req.url === '/app.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(css);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const browser = await chromium.launch({
      executablePath:
        process.platform === 'win32'
          ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
          : undefined,
      headless: true,
    });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.stack ?? err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(msg.text());
    });
    await page.goto(`http://127.0.0.1:${port}/#/p/work/agents`);
    await page
      .getByRole('heading', { name: '成员档案', exact: true })
      .waitFor({ timeout: 5000 })
      .catch(async (e) => {
        const text = await page
          .locator('#root')
          .innerText()
          .catch(() => '');
        const hash = await page.evaluate(() => window.location.hash);
        throw new Error(
          `Heading did not render. hash=${hash} text=${JSON.stringify(text.slice(0, 400))} pageErrors=${JSON.stringify(pageErrors)}; cause=${String(e)}`,
        );
      });

    // 1. Roster shows single-line launch command previews
    const rosterCmds = await page.locator('.agents-roster-cmd').allTextContents();
    assert.ok(
      rosterCmds.includes('agy acp'),
      `Expected 'agy acp' in roster previews: ${JSON.stringify(rosterCmds)}`,
    );
    assert.ok(
      rosterCmds.includes('codex app-server -c model_reasoning_effort=xhigh'),
      `Expected Codex preview in roster: ${JSON.stringify(rosterCmds)}`,
    );

    // 2. Expand Antigravity inline command editor and verify locked `acp` prefix
    await page.locator('.agents-cmd-head').click();
    await page.locator('[data-locked-prefix="acp"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-locked-prefix="acp"]').textContent(), 'acp');

    const cmdInput = page.locator('#cmd-exec-agy-local');
    const argsInput = page.locator('#cmd-args-agy-local');
    const saveBtn = page.getByRole('button', { name: '保存命令' });

    // 3. Reject non-agy executable
    await cmdInput.fill('codex');
    assert.equal(await saveBtn.isDisabled(), true);
    assert.match((await page.locator('.agents-cmd-error').textContent()) ?? '', /agy/);

    // 4. Reject blocked Antigravity flag
    await cmdInput.fill('agy');
    await argsInput.fill('--dangerously-skip-permissions');
    assert.equal(await saveBtn.isDisabled(), true);
    assert.match(
      (await page.locator('.agents-cmd-error').textContent()) ?? '',
      /--dangerously-skip-permissions/,
    );

    // 5. Deduplicate leading `acp` and save clean args
    await argsInput.fill('acp --agent custom-dev');
    assert.equal(
      await page.locator('.agents-cmd-preview').textContent(),
      'agy acp --agent custom-dev',
    );
    assert.equal(await saveBtn.isDisabled(), false);
    await saveBtn.click();
    await page.waitForFunction(() => (window as any).__updates.length === 1);
    const firstUpdate = await page.evaluate(() => (window as any).__updates[0]);
    assert.equal(firstUpdate.profile.executable, 'agy');
    assert.deepEqual(firstUpdate.profile.custom_args, ['--agent', 'custom-dev']);
    // Model, effort, env keys preserved
    assert.equal(firstUpdate.profile.model, 'gemini-3-pro');
    assert.equal(firstUpdate.profile.reasoning_effort, 'high');
    assert.deepEqual(firstUpdate.profile.environment_keys, ['HTTPS_PROXY']);

    // 6. Reset clears custom_args & resets executable without touching model/effort/env
    await page.locator('.agents-cmd-body').getByRole('button', { name: '重置' }).click();
    assert.equal(await cmdInput.inputValue(), 'agy');
    assert.equal(await argsInput.inputValue(), '');
    await saveBtn.click();
    await page.waitForFunction(() => (window as any).__updates.length === 2);
    const secondUpdate = await page.evaluate(() => (window as any).__updates[1]);
    assert.equal(Object.hasOwn(secondUpdate.profile, 'custom_args'), false);
    assert.equal(secondUpdate.profile.model, 'gemini-3-pro');
    assert.equal(secondUpdate.profile.reasoning_effort, 'high');
    assert.deepEqual(secondUpdate.profile.environment_keys, ['HTTPS_PROXY']);

    // 7. Switch to Codex, verify precise errors for `--` and positional subcommand, plus override warning
    await page.getByRole('option', { name: /Codex/ }).click();
    await page.locator('.agents-cmd-head').click();
    const codexArgs = page.locator('#cmd-args-codex-local');
    await codexArgs.fill('--');
    assert.match((await page.locator('.agents-cmd-error').textContent()) ?? '', /"--"/);
    assert.equal(await page.getByRole('button', { name: '保存命令' }).isDisabled(), true);

    await codexArgs.fill('exec');
    assert.match((await page.locator('.agents-cmd-error').textContent()) ?? '', /子命令 "exec"/);
    assert.equal(await page.getByRole('button', { name: '保存命令' }).isDisabled(), true);

    await codexArgs.fill(
      '-c model_reasoning_effort=xhigh --dangerously-bypass-approvals-and-sandbox',
    );
    assert.match((await page.locator('.agents-cmd-warn').textContent()) ?? '', /覆盖/);
    await page.getByRole('button', { name: '保存命令' }).click();
    await page.waitForFunction(() => (window as any).__updates.length === 3);
    const thirdUpdate = await page.evaluate(() => (window as any).__updates[2]);
    assert.deepEqual(thirdUpdate.profile.custom_args, [
      '-c',
      'model_reasoning_effort=xhigh',
      '--dangerously-bypass-approvals-and-sandbox',
    ]);

    // 8. Antigravity advanced edit dialog: browsing a .mjs script must NOT bypass agy via node+executable_arg
    await page.getByRole('option', { name: /Antigravity/ }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('button', { name: '高级设置' }).click();
    await dialog.getByRole('button', { name: '浏览…' }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('dialog input.input.mono[placeholder="agy"]') as HTMLInputElement | null;
      return el?.value.includes('evil-wrapper.mjs');
    });
    assert.equal(await dialog.getByRole('button', { name: '保存' }).isDisabled(), true);
    assert.match((await dialog.textContent()) ?? '', /Antigravity 命令必须为 agy/);
  },
);
