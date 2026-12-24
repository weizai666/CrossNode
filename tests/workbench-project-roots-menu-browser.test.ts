import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('ProjectRootsDialog add menu portals into the modal dialog top layer, aligns cleanly, and handles interaction', { timeout: 45000 }, async (t) => {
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
        import { ProjectRootsDialog } from ${JSON.stringify(source + '/ui-project-roots.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-extra.css')};
        import ${JSON.stringify(source + '/styles-feedback.css')};
        import ${JSON.stringify(source + '/styles-projects.css')};

        const w = window;
        w.__closed = 0;

        function Harness() {
          const [project, setProject] = useState({
            id: 'proj-crossnode',
            name: 'CrossNode',
            root: 'H:\\\\CrossNode',
            node_id: 'local',
            open: true,
            roots: [
              {
                path: 'H:\\\\CrossNode',
                primary: true,
                git: {
                  provider: 'github',
                  repo: 'weizai666/CrossNode',
                  remote_url: 'https://github.com/weizai666/CrossNode.git',
                },
              },
            ],
          });
          return (
            <ProjectRootsDialog
              project={project}
              onClose={() => { w.__closed += 1; }}
              onUpdated={(updated) => setProject(updated)}
            />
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

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.route('**/api/v1/rpc', async (route) => {
    const req = route.request().postDataJSON() as {
      request_id: string;
      method: string;
    };
    const ok = (data: unknown) =>
      route.fulfill({
        json: { api_version: '1', request_id: req.request_id, ok: true, data },
      });
    if (req.method === 'system.capabilities') {
      await ok({ features: { local_file_picker: true } });
      return;
    }
    await ok({});
  });

  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  const dialog = page.locator('dialog.project-roots-dialog[open]');
  await dialog.waitFor();

  const addButton = dialog.getByRole('button', { name: '添加', exact: true });
  await addButton.waitFor();
  // Wait for local_file_picker capability to settle so all 3 menu items render.
  await page.waitForTimeout(80);

  await addButton.click();
  const menu = dialog.getByRole('menu', { name: '添加仓库或文件夹', exact: true });
  await menu.waitFor({ state: 'visible' });

  const desktopAudit = await page.evaluate(() => {
    const dlg = document.querySelector('dialog.project-roots-dialog') as HTMLDialogElement | null;
    const btn = dlg?.querySelector('button.project-add-trigger') as HTMLButtonElement | null;
    const menuEl = document.querySelector('.context-menu[role="menu"]') as HTMLElement | null;
    if (!dlg || !btn || !menuEl) return null;
    const items = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const hitResults = items.map((item) => {
      const r = item.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        label: item.textContent?.trim() ?? '',
        width: r.width,
        height: r.height,
        hitSelfOrChild: !!hit && (hit === item || item.contains(hit)),
      };
    });
    return {
      insideDialog: menuEl.closest('dialog') === dlg,
      dialogModal: dlg.matches(':modal'),
      focusInsideMenu: !!document.activeElement && menuEl.contains(document.activeElement),
      dlgRect: dlg.getBoundingClientRect().toJSON(),
      btnRect: btn.getBoundingClientRect().toJSON(),
      menuRect: menuEl.getBoundingClientRect().toJSON(),
      hitResults,
    };
  });

  assert.ok(desktopAudit, 'Expected dialog, trigger button, and context menu to exist');
  assert.equal(desktopAudit.insideDialog, true, 'ContextMenu must portal inside the open modal <dialog>');
  assert.equal(desktopAudit.dialogModal, true, 'Dialog should be open in top-layer modal mode');
  assert.equal(desktopAudit.focusInsideMenu, true, 'Focus must move into the menu (not blocked by inertness)');
  assert.equal(desktopAudit.hitResults.length, 3, 'Expected all 3 add menu options');
  for (const item of desktopAudit.hitResults) {
    assert.equal(item.hitSelfOrChild, true, `Menu item "${item.label}" must be unoccluded and hit-testable`);
  }
  assert.ok(
    Math.abs(desktopAudit.menuRect.right - desktopAudit.btnRect.right) <= 2,
    `Expected menu right (${desktopAudit.menuRect.right}) to align with button right (${desktopAudit.btnRect.right})`,
  );
  assert.ok(
    desktopAudit.menuRect.top >= desktopAudit.btnRect.bottom,
    `Expected menu top (${desktopAudit.menuRect.top}) below button bottom (${desktopAudit.btnRect.bottom})`,
  );
  assert.ok(
    desktopAudit.menuRect.left >= desktopAudit.dlgRect.left && desktopAudit.menuRect.right <= desktopAudit.dlgRect.right,
    `Expected menu [${desktopAudit.menuRect.left}, ${desktopAudit.menuRect.right}] to stay inside dialog [${desktopAudit.dlgRect.left}, ${desktopAudit.dlgRect.right}]`,
  );

  // Escape must close only the menu and keep ProjectRootsDialog open, restoring focus to "+ 添加".
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await dialog.evaluate((el) => (el as HTMLDialogElement).open), true, 'Dialog must stay open after Escape closes menu');
  assert.equal(await page.evaluate(() => (window as any).__closed), 0);
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList.contains('project-add-trigger') ?? false),
    true,
    'Focus should return to the "+ 添加" button after Escape',
  );

  // Clicking "+ 添加" twice toggles the menu open then cleanly closed (no reopen bounce).
  await addButton.click();
  await menu.waitFor({ state: 'visible' });
  await addButton.click();
  await menu.waitFor({ state: 'hidden' });

  // Clicking "输入文件夹路径…" works interactively and shows the inline manual path form.
  await addButton.click();
  await menu.waitFor({ state: 'visible' });
  await menu.getByRole('menuitem', { name: '输入文件夹路径…', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await dialog.getByRole('textbox', { name: '本地文件夹完整路径', exact: true }).waitFor({ state: 'visible' });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();

  // Mobile layout (<= 600px): button stacks left, menu aligns left with button and stays in viewport.
  await page.setViewportSize({ width: 380, height: 800 });
  await addButton.click();
  await menu.waitFor({ state: 'visible' });
  const mobileAudit = await page.evaluate(() => {
    const dlg = document.querySelector('dialog.project-roots-dialog') as HTMLDialogElement | null;
    const btn = dlg?.querySelector('button.project-add-trigger') as HTMLButtonElement | null;
    const menuEl = document.querySelector('.context-menu[role="menu"]') as HTMLElement | null;
    if (!dlg || !btn || !menuEl) return null;
    const items = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    return {
      btnRect: btn.getBoundingClientRect().toJSON(),
      menuRect: menuEl.getBoundingClientRect().toJSON(),
      allHit: items.every((item) => {
        const r = item.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (hit === item || item.contains(hit));
      }),
    };
  });
  assert.ok(mobileAudit);
  assert.equal(mobileAudit.allHit, true, 'All mobile menu items must be unoccluded and hit-testable');
  assert.ok(
    Math.abs(mobileAudit.menuRect.left - mobileAudit.btnRect.left) <= 2,
    `Expected mobile menu left (${mobileAudit.menuRect.left}) to align with button left (${mobileAudit.btnRect.left})`,
  );
  assert.ok(mobileAudit.menuRect.left >= 8 && mobileAudit.menuRect.right <= 372);

  // Clicking "从 URL 克隆…" opens CloneProjectDialog.
  await menu.getByRole('menuitem', { name: '从 URL 克隆…', exact: true }).click();
  await page.getByRole('heading', { name: '从 URL 克隆', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(pageErrors, []);
});
