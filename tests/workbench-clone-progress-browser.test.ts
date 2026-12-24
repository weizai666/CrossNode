import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('OpenProjectDialog and CloneProjectDialog render clone progress, close guard, tab persistence, and error recovery', { timeout: 45000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { OpenProjectDialog, CloneProjectDialog } from ${JSON.stringify(source + '/ui-project-add.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-extra.css')};
        import ${JSON.stringify(source + '/styles-feedback.css')};
        import ${JSON.stringify(source + '/styles-projects.css')};

        const w = window;
        w.__doneIds = [];
        w.__closed = 0;
        w.__rpcLog = [];

        function Harness() {
          const [scenario, setScenario] = useState('open');
          const [mountKey, setMountKey] = useState(0);
          w.__setScenario = (next) => {
            setScenario(next);
            setMountKey((k) => k + 1);
          };
          return (
            <div key={mountKey}>
              {scenario === 'open' ? (
                <OpenProjectDialog
                  initialMode="browse"
                  onClose={() => { w.__closed += 1; }}
                  onDone={(id) => { w.__doneIds.push(id); }}
                />
              ) : scenario === 'root' ? (
                <CloneProjectDialog
                  project={{ id: 'proj-1', name: 'Demo', root: 'J:\\\\demo', node_id: 'local', open: true }}
                  onClose={() => { w.__closed += 1; }}
                  onDone={(updated) => { w.__doneIds.push(updated.id); }}
                />
              ) : null}
            </div>
          );
        }

        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });

  const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))?.contents ?? '';

  const server = createServer((req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          '<html data-locale="zh-CN" data-theme="dark"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  const page = await browser.newPage({ viewport: { width: 960, height: 820 } });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  let cloneMode:
    | 'progress'
    | 'rejected_parent'
    | 'rejected_internal'
    | 'uncertain_internal'
    | 'old_server_cancel'
    | 'cancel_unknown_cleanup' = 'progress';
  let statusPhase: 'connecting' | 'receiving' | 'publishing' = 'connecting';
  let statusSeq = 1;
  let releaseClone: (() => void) | null = null;
  const triggerRelease = () => {
    const fn = releaseClone;
    releaseClone = null;
    fn?.();
  };
  const statusCalls: string[] = [];
  const cancelCalls: string[] = [];

  await page.route('**/api/v1/rpc', async (route) => {
    const req = route.request().postDataJSON() as {
      request_id: string;
      method: string;
      params: Record<string, unknown>;
    };
    const ok = (data: unknown) =>
      route.fulfill({
        json: { api_version: '1', request_id: req.request_id, ok: true, data },
      });
    const err = (code: string, message: string, outcome: 'rejected' | 'unknown') =>
      route.fulfill({
        json: {
          api_version: '1',
          request_id: req.request_id,
          ok: false,
          error: { code, message, outcome },
        },
      });

    if (req.method === 'system.capabilities') {
      await ok({ features: { local_file_picker: true } });
      return;
    }
    if (req.method === 'system.select_file') {
      await ok({ cancelled: false, path: 'J:\\ai-projects' });
      return;
    }
    if (req.method === 'projects.clone_status') {
      const cloneId = String(req.params.clone_id ?? '');
      statusCalls.push(cloneId);
      if (cloneMode === 'old_server_cancel') {
        await err('INVALID_REQUEST', 'Unknown procedure projects.clone_status', 'rejected');
        return;
      }
      if (statusPhase === 'connecting') {
        await ok({
          clone_id: cloneId,
          active: true,
          phase: 'connecting',
          percent: null,
          indeterminate: true,
          current: null,
          total: null,
          received_bytes: null,
          bytes_per_second: null,
          started_at: '2026-12-24T00:00:00.000Z',
          updated_at: '2026-12-24T00:00:01.000Z',
          seq: statusSeq,
        });
        return;
      }
      if (statusPhase === 'receiving') {
        await ok({
          clone_id: cloneId,
          active: true,
          phase: 'receiving',
          percent: 64,
          indeterminate: false,
          current: 1240,
          total: 3000,
          received_bytes: Math.round(12.4 * 1024 * 1024),
          bytes_per_second: Math.round(3.1 * 1024 * 1024),
          started_at: '2026-12-24T00:00:00.000Z',
          updated_at: '2026-12-24T00:00:05.000Z',
          seq: statusSeq,
        });
        return;
      }
      await ok({
        clone_id: cloneId,
        active: true,
        phase: 'publishing',
        percent: null,
        indeterminate: true,
        current: null,
        total: null,
        received_bytes: null,
        bytes_per_second: null,
        started_at: '2026-12-24T00:00:00.000Z',
        updated_at: '2026-12-24T00:00:08.000Z',
        seq: statusSeq,
      });
      return;
    }
    if (req.method === 'projects.clone_cancel') {
      cancelCalls.push(String(req.params.clone_id ?? ''));
      await ok({ cancelled: true });
      triggerRelease();
      return;
    }
    if (req.method === 'projects.clone') {
      if (cloneMode === 'rejected_parent') {
        await err('CLONE_PARENT_NOT_FOUND', 'Parent folder does not exist.', 'rejected');
        return;
      }
      if (cloneMode === 'rejected_internal') {
        await err(
          'INTERNAL_ERROR',
          'Operation failed. Inspect the local host state; do not blindly retry mutations.',
          'rejected',
        );
        return;
      }
      if (cloneMode === 'uncertain_internal') {
        await err(
          'INTERNAL_ERROR',
          'Operation failed. Inspect the local host state; do not blindly retry mutations.',
          'unknown',
        );
        return;
      }
      await new Promise<void>((resolve) => {
        releaseClone = resolve;
      });
      releaseClone = null;
      if (cloneMode === 'old_server_cancel') {
        await err('CANCELLED', 'Git clone was cancelled.', 'rejected');
        return;
      }
      if (cloneMode === 'cancel_unknown_cleanup') {
        await err(
          'CANCELLED',
          'Git clone was cancelled. [cleanup] Cleanup could not be confirmed. Check the destination before retrying.',
          'unknown',
        );
        return;
      }
      await ok({ id: String(req.params.id ?? 'proj-1'), root: 'J:\\ai-projects\\deepwrite', open: true });
      return;
    }
    throw new Error('Unexpected RPC: ' + req.method);
  });

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. Switch from browse tab to clone tab, use parent picker -> MUST NOT bounce back to browse!
  await page.getByRole('button', { name: '从 URL 克隆' }).click();
  await page.getByRole('button', { name: '选择父文件夹' }).click();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLInputElement>('input[placeholder="D:\\\\Projects"]');
    return input?.value === 'J:\\ai-projects';
  });
  assert.equal(await page.getByRole('heading', { name: '从 URL 克隆' }).isVisible(), true);

  // 2. Fill URL and start clone -> verify indeterminate -> determinate -> close confirm -> publishing -> done.
  await page.locator('input[placeholder="https://github.com/user/repo.git"]').fill('https://github.com/swjybky/deepwrite.git');
  await page.getByRole('button', { name: '克隆', exact: true }).click();

  const card = page.locator('.project-clone-progress');
  await card.waitFor({ state: 'visible' });
  const bar = card.locator('[role="progressbar"]');
  assert.equal(await bar.getAttribute('data-indeterminate'), '1');
  assert.match(await card.innerText(), /正在连接远程仓库…/);
  assert.match(await card.innerText(), /进行中/);
  assert.doesNotMatch(await card.innerText(), /\b0%/);

  // Advance backend status to determinate receiving 64%.
  statusPhase = 'receiving';
  statusSeq = 2;
  await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '64');
  assert.equal(await bar.getAttribute('data-indeterminate'), null);
  const receivingText = await card.innerText();
  assert.match(receivingText, /正在下载对象…/);
  assert.match(receivingText, /64%/);
  assert.match(receivingText, /1,240 \/ 3,000 · 12\.4 MiB · 3\.1 MiB\/s/);
  assert.match(receivingText, /已用时 \d+:\d{2}/);

  // Close guard: clicking top-right close shows inline confirmation instead of immediately aborting.
  await page.getByRole('button', { name: '关闭' }).click();
  await card.locator('.project-clone-progress-confirm').waitFor({ state: 'visible' });
  assert.equal(cancelCalls.length, 0);
  await page.getByRole('button', { name: '继续克隆' }).click();
  assert.equal(await card.locator('.project-clone-progress-confirm').count(), 0);

  // Advance to publishing indeterminate phase.
  statusPhase = 'publishing';
  statusSeq = 3;
  await page.waitForFunction(() => document.querySelector('.project-clone-progress')?.textContent?.includes('正在完成目录写入与项目注册…'));
  assert.equal(await bar.getAttribute('data-indeterminate'), '1');

  // Settle clone RPC -> onDone fires.
  triggerRelease();
  await page.waitForFunction(() => (window as unknown as { __doneIds: string[] }).__doneIds.length === 1);

  // 3. Test rejected CLONE_PARENT_NOT_FOUND + auto-clear on edit + INTERNAL_ERROR rejected vs uncertain.
  await page.evaluate(() => (window as unknown as { __setScenario: (s: string) => void }).__setScenario('open'));
  await page.getByRole('button', { name: '从 URL 克隆' }).click();
  await page.locator('input[placeholder="https://github.com/user/repo.git"]').fill('https://github.com/swjybky/deepwrite.git');
  await page.locator('input[placeholder="D:\\\\Projects"]').fill('J:\\ai-projects');

  cloneMode = 'rejected_parent';
  await page.getByRole('button', { name: '克隆', exact: true }).click();
  await page.locator('.notice[data-tone="bad"]').waitFor({ state: 'visible' });
  assert.match(await page.locator('.notice[data-tone="bad"]').innerText(), /父文件夹不存在/);
  // Stayed on clone tab after failure (regression check for tab bounce-back bug!).
  assert.equal(await page.getByRole('heading', { name: '从 URL 克隆' }).isVisible(), true);
  // Editing URL clears rejected error automatically.
  await page.locator('input[placeholder="https://github.com/user/repo.git"]').fill('https://github.com/swjybky/deepwrite2.git');
  assert.equal(await page.locator('.notice[data-tone="bad"]').count(), 0);

  // Rejected INTERNAL_ERROR: non-redundant, no "不要盲目重试", button still enabled.
  cloneMode = 'rejected_internal';
  await page.getByRole('button', { name: '克隆', exact: true }).click();
  await page.locator('.notice[data-tone="bad"]').waitFor({ state: 'visible' });
  const rejInternalText = await page.locator('.notice[data-tone="bad"]').innerText();
  assert.match(rejInternalText, /操作未完成/);
  assert.match(rejInternalText, /操作未执行/);
  assert.doesNotMatch(rejInternalText, /不要盲目重试/);
  assert.doesNotMatch(rejInternalText, /Operation failed\. Inspect the local host state/);
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), false);

  // Uncertain INTERNAL_ERROR: preserves conservative warning and locks inputs until dismissed.
  cloneMode = 'uncertain_internal';
  await page.getByRole('button', { name: '克隆', exact: true }).click();
  await page.locator('.notice[data-tone="unknown"]').waitFor({ state: 'visible' });
  const uncInternalText = await page.locator('.notice[data-tone="unknown"]').innerText();
  assert.match(uncInternalText, /结果未确认/);
  assert.match(uncInternalText, /后端内部错误。请先检查本机状态，不要盲目重试。/);
  assert.doesNotMatch(uncInternalText, /Operation failed\. Inspect the local host state/);
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '忽略' }).click();
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), false);

  // 4. CloneProjectDialog with old backend (INVALID_REQUEST on clone_status) gracefully degrades & supports Cancel.
  cloneMode = 'old_server_cancel';
  await page.evaluate(() => (window as unknown as { __setScenario: (s: string) => void }).__setScenario('root'));
  await page.locator('input[placeholder="https://github.com/user/repo.git"]').fill('https://github.com/swjybky/deepwrite.git');
  await page.locator('input[placeholder="D:\\\\Projects"]').fill('J:\\ai-projects');
  await page.getByRole('button', { name: '克隆', exact: true }).click();
  await page.locator('.project-clone-progress').waitFor({ state: 'visible' });
  await page.waitForTimeout(350);
  // No error banner shown due to unsupported clone_status; indeterminate bar stays active.
  assert.equal(await page.locator('.notice[data-tone="bad"]').count(), 0);
  assert.equal(await page.locator('[role="progressbar"]').getAttribute('data-indeterminate'), '1');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.project-clone-progress'));
  assert.equal(cancelCalls.length, 1);
  // CANCELLED + outcome='rejected': no ErrorNote shown and form is unlocked immediately.
  assert.equal(await page.locator('.notice[data-tone="bad"]').count(), 0);
  assert.equal(await page.locator('.notice[data-tone="unknown"]').count(), 0);
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), false);

  // 5. CANCELLED + outcome='unknown' (cleanup unconfirmed): MUST NOT swallow error or close dialog;
  //    renders ErrorNote with 结果未确认 + [cleanup] hint and keeps form locked until dismissed.
  cloneMode = 'cancel_unknown_cleanup';
  statusPhase = 'connecting';
  statusSeq = 1;
  await page.getByRole('button', { name: '克隆', exact: true }).click();
  await page.locator('.project-clone-progress').waitFor({ state: 'visible' });
  // Trigger cancel via close-confirm ("中止并关闭") to also verify dialog stays open when outcome='unknown'!
  await page.getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '中止并关闭' }).click();
  await page.locator('.notice[data-tone="unknown"]').waitFor({ state: 'visible' });
  const cancelUnknownText = await page.locator('.notice[data-tone="unknown"]').innerText();
  assert.match(cancelUnknownText, /结果未确认/);
  assert.match(cancelUnknownText, /\[cleanup\]/);
  assert.match(cancelUnknownText, /清理未确认/);
  assert.equal(await page.evaluate(() => (window as unknown as { __closed: number }).__closed), 0);
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '忽略' }).click();
  assert.equal(await page.getByRole('button', { name: '克隆', exact: true }).isDisabled(), false);

  assert.deepEqual(pageErrors, []);
});
