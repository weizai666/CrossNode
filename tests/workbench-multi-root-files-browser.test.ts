import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Multi-root Files switcher/browser, absolute & bare file chips, distinct tabs, and root-grouped conversation changes',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { TaskBrowserWorkspace, TaskBrowserHeaderTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
          import { ConversationChangesCard } from ${JSON.stringify(src + '/ui-changes-card.tsx')};
          import { Markdown } from ${JSON.stringify(src + '/ui-markdown.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const roots = [
            { path: 'H:/Ledger', primary: true, git: null },
            { path: 'H:/minimind', primary: false, git: null },
            { path: 'H:/gone-repo', primary: false, git: null, missing: true },
          ];

          createRoot(document.getElementById('root')!).render(
            <div style={{ height: '100dvh', padding: 12 }}>
              <TaskBrowserWorkspace
                projectId="proj-multi"
                target={{ kind: 'conversation', id: 'conv-multi' }}
                projectRoots={roots}
              >
                <div className="chat-pane" style={{ padding: 16 }}>
                  <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
                    <strong>Multi-root Chat</strong>
                    <TaskBrowserHeaderTools />
                  </header>
                  <div id="reply-md">
                    <Markdown text={${JSON.stringify('Check `H:\\minimind\\docs\\guide.md:7`, primary [测试 报告_1.pptx](file:///H:/Ledger/demo/%E6%B5%8B%E8%AF%95%20%E6%8A%A5%E5%91%8A_1.pptx), web `H:\\minimind\\demo\\preview.html`, and bare `train.py`.')}} />
                  </div>
                  <div id="changes-card-host">
                    <ConversationChangesCard
                      conversationId="conv-multi"
                      projectId="proj-multi"
                      primaryRoot="H:/Ledger"
                    />
                  </div>
                </div>
              </TaskBrowserWorkspace>
            </div>
          );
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
    const now = new Date().toISOString();

    const listRequests: Array<{ path: string; root?: string; hasRootProp: boolean }> = [];
    const previewRequests: Array<{ path: string; root?: string; hasRootProp: boolean }> = [];
    const locateBatchRequests: Array<{ names: string[]; root?: string; hasRootProp: boolean }> = [];
    const openFileRequests: Array<{ path: string; root?: string; hasRootProp: boolean }> = [];
    const browserOpenRequests: Array<{ url?: string }> = [];

    const convFiles = [
      { id: 'f-extra-1', path: 'scripts/train.py', root: 'H:/minimind', node_id: 'local', additions: 14, deletions: 2, restored: false },
      { id: 'f-primary-1', path: 'src/index.ts', root: null, node_id: 'local', additions: 5, deletions: 1, restored: false },
      { id: 'f-extra-2', path: 'docs/guide.md', root: 'H:/minimind', node_id: 'local', additions: 8, deletions: 0, restored: false },
    ];

    const server = createServer(async (req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      if (req.url === '/api/v1/rpc') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const rpc = JSON.parse(body || '{}');
        let data: unknown = {};
        if (rpc.method === 'task_browsers.list') {
          data = {
            enabled: true,
            web_enabled: false,
            auto_open: false,
            service_ids: [],
            tabs: [],
            services: [],
            capabilities: { open_file: true },
          };
        } else if (rpc.method === 'task_browsers.open_file') {
          const hasRootProp = Object.prototype.hasOwnProperty.call(rpc.params, 'root');
          openFileRequests.push({ path: rpc.params.path, root: rpc.params.root, hasRootProp });
          data = {
            status: 'opened',
            tab: {
              browser_id: rpc.params.id || 'tb-extra-html',
              project_id: 'proj-multi',
              target: { kind: 'conversation', id: 'conv-multi' },
              source: 'local',
              active: true,
              title: 'preview.html',
              url: 'http://127.0.0.1:43210/demo/preview.html',
              service_id: '',
              local_preview: {
                authorization: 'project_file',
                file_url: 'file:///H:/minimind/demo/preview.html',
                relative_path: 'demo/preview.html',
              },
              state: { url: 'http://127.0.0.1:43210/demo/preview.html', title: 'preview.html', loading: false },
            },
            preview: {
              kind: 'web',
              path: rpc.params.path,
              root: rpc.params.root || 'H:/Ledger',
              file_url: 'file:///H:/minimind/demo/preview.html',
              bytes: 128,
              external: false,
            },
          };
        } else if (rpc.method === 'task_browsers.open') {
          browserOpenRequests.push({ url: rpc.params.url });
          data = {};
        } else if (rpc.method === 'files.external_capabilities') {
          data = { available: false, editor: null, default_app: false, reveal: false };
        } else if (rpc.method === 'files.list') {
          const hasRootProp = Object.prototype.hasOwnProperty.call(rpc.params, 'root');
          listRequests.push({ path: rpc.params.path, root: rpc.params.root, hasRootProp });
          const dir = String(rpc.params.path || '');
          if (rpc.params.root === 'H:/minimind') {
            const entries = dir === ''
              ? [
                  { name: 'src', path: 'src', kind: 'directory' },
                  { name: 'scripts', path: 'scripts', kind: 'directory' },
                ]
              : dir === 'src'
                ? [{ name: 'index.ts', path: 'src/index.ts', kind: 'file' }]
                : [];
            data = { path: dir, root: 'H:/minimind', entries, truncated: false };
          } else {
            const entries = dir === ''
              ? [
                  { name: 'src', path: 'src', kind: 'directory' },
                  { name: 'README.md', path: 'README.md', kind: 'file' },
                ]
              : dir === 'src'
                ? [{ name: 'index.ts', path: 'src/index.ts', kind: 'file' }]
                : [];
            data = { path: dir, root: 'H:/Ledger', entries, truncated: false };
          }
        } else if (rpc.method === 'files.preview') {
          const hasRootProp = Object.prototype.hasOwnProperty.call(rpc.params, 'root');
          previewRequests.push({ path: rpc.params.path, root: rpc.params.root, hasRootProp });
          const root = rpc.params.root || 'H:/Ledger';
          const content =
            rpc.params.root === 'H:/minimind'
              ? `// minimind file: ${rpc.params.path}\nexport const fromMinimind = true;\n`
              : `// primary ledger file: ${rpc.params.path}\nexport const fromLedger = true;\n`;
          data = {
            kind: 'text',
            path: rpc.params.path,
            root,
            bytes: content.length,
            content,
            truncated: false,
            external: false,
          };
        } else if (rpc.method === 'files.locate_batch') {
          const hasRootProp = Object.prototype.hasOwnProperty.call(rpc.params, 'root');
          locateBatchRequests.push({ names: rpc.params.names, root: rpc.params.root, hasRootProp });
          const names: string[] = rpc.params.names ?? [];
          if (rpc.params.root === 'H:/minimind') {
            data = {
              root: 'H:/minimind',
              items: names.map((name) => ({
                name,
                matches: name === 'train.py' ? ['scripts/train.py'] : [],
              })),
            };
          } else {
            data = {
              root: 'H:/Ledger',
              items: names.map((name) => ({ name, matches: [] })),
            };
          }
        } else if (rpc.method === 'conversations.changes_summary') {
          data = {
            files: convFiles,
            additions: convFiles.reduce((s, f) => s + f.additions, 0),
            deletions: convFiles.reduce((s, f) => s + f.deletions, 0),
          };
        } else if (rpc.method === 'conversations.changes_detail') {
          const file = convFiles.find((f) => f.id === rpc.params.file_id) ?? convFiles[0];
          data = {
            file,
            changes: [
              {
                id: 'chg-' + file.id,
                source: 'codex',
                diff_scope: 'unified',
                restored: false,
                restorable: false,
                created_at: now,
                diff: `@@ -1,1 +1,2 @@\n line1\n+added in ${file.path}\n`,
              },
            ],
          };
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', ok: true, request_id: rpc.request_id, data }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await page.goto(baseUrl);

    // 1. BareFileChip (`train.py`) locates across primary -> extra root (`H:/minimind`) and becomes clickable.
    const bareChip = page.locator('#reply-md button.md-file', { hasText: 'train.py' });
    await bareChip.waitFor();
    assert.equal(await bareChip.getAttribute('data-file-root'), 'H:/minimind');
    assert.ok(
      locateBatchRequests.some((r) => !r.hasRootProp && r.names.includes('train.py')),
      'must query primary locate_batch without root param first',
    );
    assert.ok(
      locateBatchRequests.some((r) => r.hasRootProp && r.root === 'H:/minimind' && r.names.includes('train.py')),
      'must query extra root locate_batch with exact root path',
    );

    // 2. Absolute-path FileChip inside extra root (`H:\minimind\docs\guide.md:7`) resolves to relative path + extra root.
    const absChip = page.locator('#reply-md button.md-file', { hasText: 'guide.md:7' });
    await absChip.waitFor();
    assert.equal(await absChip.getAttribute('data-file-root'), 'H:/minimind');
    await absChip.click();

    const panel = page.locator('.task-browser-panel');
    await panel.waitFor();
    await panel.locator('.file-pane').waitFor();
    await page.waitForFunction(() => document.querySelector('.file-pane')?.textContent?.includes('fromMinimind'));
    assert.ok(
      previewRequests.some((r) => r.path === 'docs/guide.md' && r.root === 'H:/minimind'),
      'clicking extra-root absolute FileChip must call files.preview with relative path + exact extra root',
    );
    assert.equal(
      await panel.locator('.file-pane-root-crumb').innerText(),
      'minimind',
      'breadcrumb must show the extra root badge',
    );

    // 2b. Primary-root absolute FileChip (`H:/Ledger/demo/测试 报告_1.pptx`) preserves its original path in tooltip & files.preview.
    const primaryAbsPath = 'H:/Ledger/demo/测试 报告_1.pptx';
    const primaryDeliverableChip = page.locator('#reply-md button.md-file', { hasText: '测试 报告_1.pptx' });
    await primaryDeliverableChip.waitFor();
    assert.equal(await primaryDeliverableChip.getAttribute('data-file-root'), null);
    assert.equal((await primaryDeliverableChip.getAttribute('title'))?.split('\n')[0], primaryAbsPath);
    await primaryDeliverableChip.click();
    await page.waitForFunction(() => document.querySelector('.file-pane')?.textContent?.includes('primary ledger file: H:/Ledger/demo/测试 报告_1.pptx'));
    assert.ok(
      previewRequests.some((r) => r.path === primaryAbsPath && !r.hasRootProp),
      'clicking primary absolute FileChip must preserve original path and omit root',
    );

    // 2c. Extra-root webKinds file (`H:\minimind\demo\preview.html`) opens via task_browsers.open_file({ ..., root }),
    //     NOT via files.preview + task_browsers.open(file_url).
    const previewCountBeforeWeb = previewRequests.length;
    const extraWebChip = page.locator('#reply-md button.md-file', { hasText: 'preview.html' });
    await extraWebChip.waitFor();
    assert.equal(await extraWebChip.getAttribute('data-file-root'), 'H:/minimind');
    await extraWebChip.click();
    await page.waitForFunction(() => document.querySelector('.task-browser-panel')?.getAttribute('data-active-tool') === 'browser');
    await page.waitForTimeout(150);
    assert.ok(
      openFileRequests.some((r) => r.path === 'demo/preview.html' && r.hasRootProp && r.root === 'H:/minimind'),
      'extra-root webKinds file must call task_browsers.open_file with relative path and exact root',
    );
    assert.equal(
      previewRequests.length,
      previewCountBeforeWeb,
      'extra-root webKinds open must not fall back to files.preview',
    );
    assert.equal(browserOpenRequests.length, 0, 'extra-root webKinds open must not call task_browsers.open with file_url');

    // Switch back to Files tool to exercise root switcher and directory browser.
    await page.locator('button.chat-header-tool[data-tool="files"]').click();
    await panel.locator('.file-pane').waitFor();

    // 3. Root switcher shows Primary (Ledger), Extra (minimind), and disabled Missing (gone-repo).
    const switcher = panel.locator('[data-root-switcher="true"]');
    await switcher.waitFor();
    const missingBtn = switcher.locator('button[data-root-key="H:/gone-repo"]');
    assert.equal(await missingBtn.isDisabled(), true, 'missing root must be disabled');
    assert.equal(await missingBtn.getAttribute('data-missing'), 'true');
    assert.match((await missingBtn.getAttribute('title')) ?? '', /仓库与文件夹/);

    // 4. Switch to extra root browser, expand src/, open src/index.ts.
    await switcher.locator('button[data-root-key="H:/minimind"]').click();
    await panel.locator('[data-file-browser-root="H:/minimind"]').waitFor();
    await panel.locator('.file-browser-tree [data-entry-path="src"]').click();
    await panel.locator('.file-browser-tree [data-entry-path="src/index.ts"]').click();
    await page.waitForFunction(() => document.querySelector('.file-pane')?.textContent?.includes('minimind file: src/index.ts'));
    assert.ok(
      listRequests.some((r) => r.path === '' && r.root === 'H:/minimind'),
      'switching to extra root calls files.list with exact root',
    );
    assert.ok(
      listRequests.some((r) => r.path === 'src' && r.root === 'H:/minimind'),
      'expanding subdirectory in extra root forwards exact root',
    );

    // 5. Switch to primary root browser, expand src/, open primary src/index.ts -> TWO distinct tabs stay open!
    await switcher.locator('button[data-root-key="primary"]').click();
    await panel.locator('[data-file-browser-root="primary"]').waitFor();
    assert.ok(
      listRequests.some((r) => r.path === '' && !r.hasRootProp),
      'switching to primary root calls files.list WITHOUT root param',
    );
    await panel.locator('.file-browser-tree [data-entry-path="src"]').click();
    await panel.locator('.file-browser-tree [data-entry-path="src/index.ts"]').click();
    await page.waitForFunction(() => document.querySelector('.file-pane')?.textContent?.includes('primary ledger file: src/index.ts'));
    assert.ok(
      previewRequests.some((r) => r.path === 'src/index.ts' && !r.hasRootProp),
      'opening primary file calls files.preview WITHOUT root param',
    );
    const openTabs = panel.locator('.task-browser-pills [role="tab"]');
    assert.equal(await openTabs.count(), 4, 'guide.md + primary deliverable + minimind src/index.ts + primary src/index.ts must coexist as 4 distinct tabs');
    assert.equal(
      await panel.locator('.task-browser-pill[data-file-root="H:/minimind"] .file-tab-root').count(),
      2,
      'extra-root tabs display their folder badge',
    );

    // 6. ConversationChangesCard groups files by root (primary Ledger first, minimind second).
    const cardGroups = page.locator('#changes-card-host .conversation-changes-group');
    await cardGroups.first().waitFor();
    assert.equal(await cardGroups.count(), 2);
    assert.equal(await cardGroups.nth(0).getAttribute('data-change-root'), 'primary');
    assert.match(await cardGroups.nth(0).locator('.conversation-changes-group-head').innerText(), /Ledger/);
    assert.equal(await cardGroups.nth(1).getAttribute('data-change-root'), 'H:/minimind');
    assert.match(await cardGroups.nth(1).locator('.conversation-changes-group-head').innerText(), /minimind/);

    // 7. Clicking an extra-root row in ConversationChangesCard opens grouped ConversationChangesPane,
    //    and clicking "Open in Files" opens scripts/train.py with root: "H:/minimind".
    await cardGroups.nth(1).locator('.conversation-change-row').first().click();
    const paneGroups = panel.locator('.changes-pane-group');
    await paneGroups.first().waitFor();
    assert.equal(await paneGroups.count(), 2);
    assert.equal(await paneGroups.nth(0).getAttribute('data-change-root'), 'primary');
    assert.equal(await paneGroups.nth(1).getAttribute('data-change-root'), 'H:/minimind');

    await paneGroups
      .nth(1)
      .locator('.changes-pane-item[data-change-file-id="f-extra-1"] .changes-pane-open-file')
      .click();
    await page.waitForFunction(() => document.querySelector('.file-pane')?.textContent?.includes('minimind file: scripts/train.py'));
    assert.ok(
      previewRequests.some((r) => r.path === 'scripts/train.py' && r.root === 'H:/minimind'),
      'Open in Files from grouped Changes pane must pass exact extra root',
    );

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  },
);
