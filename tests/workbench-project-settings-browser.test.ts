import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test(
  'ProjectSettingsDialog supports unrestricted mode, dynamic hints, .env checkbox preservation, contrast, and responsive layout',
  { timeout: 45000 },
  async (t) => {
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
          import { ProjectSettingsDialog } from ${JSON.stringify(source + '/ui-project-actions.tsx')};
          import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-extra.css')};
          import ${JSON.stringify(source + '/styles-feedback.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import ${JSON.stringify(source + '/styles-projects.css')};

          const w = window;
          w.__setLocale = setLocale;
          w.__saved = [];
          w.__closed = 0;

          function Harness() {
            const [open, setOpen] = useState(true);
            const [project, setProject] = useState({
              id: 'proj-crossnode',
              name: 'CrossNode',
              root: 'H:\\\\CrossNode',
              node_id: 'local',
              open: true,
              sandbox_mode: null,
              allow_project_env_files: false,
            });
            w.__reopen = (nextProject) => {
              if (nextProject) setProject(nextProject);
              setOpen(true);
            };
            return open ? (
              <ProjectSettingsDialog
                key={project.id + ':' + String(project.sandbox_mode) + ':' + String(project.allow_project_env_files)}
                project={project}
                onClose={() => {
                  w.__closed += 1;
                  setOpen(false);
                }}
                onSaved={(saved) => {
                  w.__saved.push(saved);
                  setProject(saved);
                }}
              />
            ) : (
              <div id="closed-marker">closed</div>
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
            '<!doctype html><html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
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
    page.setDefaultTimeout(5000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    await page.route('**/api/v1/rpc', async (route) => {
      const req = route.request().postDataJSON() as {
        request_id: string;
        method: string;
        params: Record<string, unknown>;
      };
      rpcCalls.push({ method: req.method, params: req.params });
      if (req.method === 'projects.update_settings') {
        await route.fulfill({
          json: {
            api_version: '1',
            request_id: req.request_id,
            ok: true,
            data: {
              id: req.params.project_id,
              name: 'CrossNode',
              root: 'H:\\CrossNode',
              node_id: 'local',
              open: true,
              sandbox_mode: req.params.sandbox_mode ?? null,
              allow_project_env_files: Boolean(req.params.allow_project_env_files),
            },
          },
        });
        return;
      }
      await route.fulfill({
        json: { api_version: '1', request_id: req.request_id, ok: true, data: {} },
      });
    });

    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    const dialog = page.locator('dialog[open]');
    await dialog.waitFor();

    // 1. Verify exact dropdown options and ordering: Auto -> unrestricted -> host_contained -> workspace_sandbox -> strict_offline
    const optionSnapshot = await dialog.locator('select.cselect-native option').evaluateAll((els) =>
      els.map((el) => ({
        value: (el as HTMLOptionElement).value,
        label: el.textContent?.trim() ?? '',
      })),
    );
    assert.deepEqual(
      optionSnapshot.map((o) => o.value),
      ['', 'unrestricted', 'host_contained', 'workspace_sandbox', 'strict_offline'],
    );
    assert.equal(optionSnapshot[1]?.label, '完全访问 (unrestricted)');
    assert.equal(optionSnapshot[2]?.label, '宿主隔离 (host_contained)');

    const select = dialog.locator('select.cselect-native');
    const envCheckbox = dialog.locator('input[type="checkbox"]');
    const envLabel = dialog.locator('.project-settings-check');
    const envSection = dialog.locator('.project-settings-env');

    // Initial state: Auto selected, risk notice absent, .env checkbox enabled and unchecked.
    assert.equal(await dialog.locator('.project-settings-risk').count(), 0);
    assert.equal(await envCheckbox.isDisabled(), false);
    assert.equal(await envCheckbox.isChecked(), false);
    // UI-4: only one checkbox (.env), no extra confirmation checkbox.
    assert.equal(await dialog.locator('input[type="checkbox"]').count(), 1);

    // 2. Check .env checkbox, then switch to unrestricted via custom Select popover.
    await envCheckbox.check();
    assert.equal(await envCheckbox.isChecked(), true);

    await select.click();
    const listbox = dialog.getByRole('listbox');
    await listbox.waitFor({ state: 'visible' });
    await listbox.getByRole('option', { name: '完全访问 (unrestricted)', exact: true }).click();

    // Risk notice appears with required factual scope & retained protections.
    const riskBox = dialog.locator('.project-settings-risk');
    await riskBox.waitFor({ state: 'visible' });
    const riskText = await riskBox.innerText();
    assert.match(riskText, /允许访问与执行宿主机任意位置文件/);
    assert.match(riskText, /解除命令沙箱、环境变量裁剪与敏感路径限制/);
    assert.match(riskText, /非只读会话与 Swarm Worker 免审批直通/);
    assert.match(riskText, /本地原生 Agent 同步无沙箱运行/);
    assert.match(riskText, /read_only \/ plan/);
    assert.match(riskText, /state_dir/);
    // Still no extra confirmation checkbox (UI-4).
    assert.equal(await dialog.locator('input[type="checkbox"]').count(), 1);

    // aria-describedby links select to risk notice and checkbox to override hint.
    const ariaLinkage = await dialog.evaluate(() => {
      const sel = document.querySelector('dialog select.cselect-native');
      const chk = document.querySelector('dialog input[type="checkbox"]');
      const selDescId = sel?.getAttribute('aria-describedby') ?? '';
      const chkDescId = chk?.getAttribute('aria-describedby') ?? '';
      return {
        selectDescText: selDescId ? document.getElementById(selDescId)?.textContent?.trim() ?? '' : '',
        checkboxDescText: chkDescId ? document.getElementById(chkDescId)?.textContent?.trim() ?? '' : '',
      };
    });
    assert.match(ariaLinkage.selectDescText, /完全访问生效范围与风险/);
    assert.equal(
      ariaLinkage.checkboxDescText,
      '已由「完全访问」覆盖，可直接访问宿主机任意 .env 及敏感文件。',
    );

    // .env checkbox is disabled, visually marked, and preserves checked=true.
    assert.equal(await envCheckbox.isDisabled(), true);
    assert.equal(await envCheckbox.isChecked(), true);
    assert.equal(await envLabel.getAttribute('data-disabled'), '1');
    assert.equal(await envSection.getAttribute('data-overridden'), '1');
    assert.match(
      await envSection.innerText(),
      /已由「完全访问」覆盖，可直接访问宿主机任意 \.env 及敏感文件。/,
    );

    // 3. Audit layout & WCAG AA contrast (>= 4.5:1) across light (ivory), light (classic), and dark themes
    // at desktop (1440x900) and narrow mobile (380x800) viewports.
    const auditRendering = async (
      theme: 'light' | 'dark',
      lightPalette: 'ivory' | 'classic',
      viewport: { width: number; height: number },
    ) => {
      await page.setViewportSize(viewport);
      await page.evaluate(
        ({ nextTheme, nextPalette }) => {
          document.documentElement.dataset.theme = nextTheme;
          document.documentElement.dataset.lightPalette = nextPalette;
        },
        { nextTheme: theme, nextPalette: lightPalette },
      );

      const report = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d')!;
        const parseRgba = (cssColor: string): [number, number, number, number] => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = '#000000';
          ctx.fillStyle = cssColor;
          ctx.fillRect(0, 0, 1, 1);
          const data = ctx.getImageData(0, 0, 1, 1).data;
          return [data[0]!, data[1]!, data[2]!, data[3]! / 255];
        };
        const composite = (
          fg: [number, number, number, number],
          bg: [number, number, number, number],
        ): [number, number, number, number] => {
          const a = fg[3] + bg[3] * (1 - fg[3]);
          if (a === 0) return [0, 0, 0, 0];
          return [
            (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
            (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
            (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
            a,
          ];
        };
        const effectiveBackground = (el: Element): [number, number, number, number] => {
          const chain: Element[] = [];
          for (let cur: Element | null = el; cur; cur = cur.parentElement) chain.push(cur);
          chain.reverse();
          let acc: [number, number, number, number] = [255, 255, 255, 1];
          for (const node of chain) {
            const bg = getComputedStyle(node).backgroundColor;
            if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') continue;
            const parsed = parseRgba(bg);
            if (parsed[3] > 0) acc = composite(parsed, acc);
          }
          return acc;
        };
        const luminance = ([r, g, b]: [number, number, number, number]) => {
          const toLin = (c: number) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
        };
        const contrastOf = (selector: string) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const style = getComputedStyle(el);
          const bg = effectiveBackground(el);
          const fg = composite(parseRgba(style.color), bg);
          const l1 = luminance(fg);
          const l2 = luminance(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const dlg = document.querySelector('dialog[open]') as HTMLElement | null;
        const body = dlg?.querySelector('.dlg-body') as HTMLElement | null;
        const risk = dlg?.querySelector('.project-settings-risk') as HTMLElement | null;
        const env = dlg?.querySelector('.project-settings-env') as HTMLElement | null;
        return {
          docOverflow: document.documentElement.scrollWidth > window.innerWidth,
          dlgOverflow: !!dlg && dlg.scrollWidth > dlg.clientWidth + 1,
          bodyOverflow: !!body && body.scrollWidth > body.clientWidth + 1,
          riskOverflow: !!risk && risk.scrollWidth > risk.clientWidth + 1,
          envOverflow: !!env && env.scrollWidth > env.clientWidth + 1,
          contrasts: {
            riskTitle: contrastOf('.project-settings-risk .notice b'),
            riskText: contrastOf('.project-settings-risk-text'),
            riskNote: contrastOf('.project-settings-risk-note'),
            disabledCheckboxLabel: contrastOf('.project-settings-check.is-disabled span'),
            overriddenEnvHint: contrastOf('.project-settings-env .field .hint'),
          },
        };
      });

      assert.equal(report.docOverflow, false, `doc overflow in ${theme}/${lightPalette} ${viewport.width}px`);
      assert.equal(report.dlgOverflow, false, `dialog overflow in ${theme}/${lightPalette} ${viewport.width}px`);
      assert.equal(report.bodyOverflow, false, `body overflow in ${theme}/${lightPalette} ${viewport.width}px`);
      assert.equal(report.riskOverflow, false, `risk overflow in ${theme}/${lightPalette} ${viewport.width}px`);
      assert.equal(report.envOverflow, false, `env overflow in ${theme}/${lightPalette} ${viewport.width}px`);

      for (const [name, ratio] of Object.entries(report.contrasts)) {
        assert.ok(
          typeof ratio === 'number' && ratio >= 4.5,
          `expected ${name} contrast >= 4.5 in ${theme}/${lightPalette}, got ${String(ratio)}`,
        );
      }
    };

    await auditRendering('light', 'ivory', { width: 1440, height: 900 });
    await auditRendering('light', 'classic', { width: 1440, height: 900 });
    await auditRendering('dark', 'ivory', { width: 1440, height: 900 });
    await auditRendering('light', 'ivory', { width: 380, height: 800 });
    await auditRendering('dark', 'ivory', { width: 380, height: 800 });

    // Restore desktop viewport for keyboard focus & submission assertions.
    await page.setViewportSize({ width: 1440, height: 900 });

    // 4. Keyboard focus order skips disabled checkbox while unrestricted, and lands on Cancel button.
    await select.focus();
    await page.keyboard.press('Tab');
    const focusedWhileUnrestricted = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }));
    assert.equal(focusedWhileUnrestricted.tag, 'BUTTON');
    assert.equal(focusedWhileUnrestricted.text, '取消');

    // 5. Switch back to host_contained: risk notice hides, .env checkbox re-enables with checked=true preserved,
    // and Tab from Select lands directly on the .env checkbox.
    await select.selectOption('host_contained');
    assert.equal(await dialog.locator('.project-settings-risk').count(), 0);
    assert.equal(await envCheckbox.isDisabled(), false);
    assert.equal(await envCheckbox.isChecked(), true);
    assert.equal(await envLabel.getAttribute('data-disabled'), null);
    assert.match(await dialog.locator('.project-settings-sandbox .hint').innerText(), /工作区外写保护与敏感路径限制保留/);

    await select.focus();
    await page.keyboard.press('Tab');
    const focusedWhileHostContained = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      type: (document.activeElement as HTMLInputElement | null)?.type,
    }));
    assert.equal(focusedWhileHostContained.tag, 'INPUT');
    assert.equal(focusedWhileHostContained.type, 'checkbox');

    // Also verify workspace_sandbox and strict_offline dynamic hints.
    await select.selectOption('workspace_sandbox');
    assert.match(await dialog.locator('.project-settings-sandbox .hint').innerText(), /工作区受限令牌\/沙箱/);
    await select.selectOption('strict_offline');
    assert.match(await dialog.locator('.project-settings-sandbox .hint').innerText(), /严格离线沙箱/);

    // 6. Switch back to unrestricted and submit: RPC receives sandbox_mode='unrestricted' AND preserved allow_project_env_files=true.
    await select.selectOption('unrestricted');
    assert.equal(await envCheckbox.isDisabled(), true);
    assert.equal(await envCheckbox.isChecked(), true);

    await dialog.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.locator('#closed-marker').waitFor();

    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0]?.method, 'projects.update_settings');
    assert.deepEqual(rpcCalls[0]?.params, {
      project_id: 'proj-crossnode',
      sandbox_mode: 'unrestricted',
      allow_project_env_files: true,
    });
    const savedRecords = await page.evaluate(() => (window as any).__saved);
    assert.equal(savedRecords.length, 1);
    assert.equal(savedRecords[0].sandbox_mode, 'unrestricted');
    assert.equal(savedRecords[0].allow_project_env_files, true);

    // 7. Re-open with initial sandbox_mode='unrestricted' and allow_project_env_files=false, verify initial state & English locale.
    await page.evaluate(() => {
      (window as any).__reopen({
        id: 'proj-crossnode',
        name: 'CrossNode',
        root: 'H:\\CrossNode',
        node_id: 'local',
        open: true,
        sandbox_mode: 'unrestricted',
        allow_project_env_files: false,
      });
    });
    await dialog.waitFor();
    assert.equal(await select.inputValue(), 'unrestricted');
    assert.equal(await envCheckbox.isDisabled(), true);
    assert.equal(await envCheckbox.isChecked(), false);
    assert.equal(await dialog.locator('.project-settings-risk').count(), 1);

    await page.evaluate(() => (window as any).__setLocale('en'));
    assert.equal(
      await dialog.locator('select.cselect-native option[value="unrestricted"]').textContent(),
      'Full access (unrestricted)',
    );
    assert.match(await dialog.locator('.project-settings-risk').innerText(), /Full access scope and risk/);
    assert.match(await dialog.locator('.project-settings-risk').innerText(), /state_dir/);
    assert.match(await dialog.locator('.project-settings-env').innerText(), /Covered by Full access/);

    await dialog.getByRole('button', { name: 'Save settings', exact: true }).click();
    await page.locator('#closed-marker').waitFor();
    assert.equal(rpcCalls.length, 2);
    assert.deepEqual(rpcCalls[1]?.params, {
      project_id: 'proj-crossnode',
      sandbox_mode: 'unrestricted',
      allow_project_env_files: false,
    });

    assert.deepEqual(pageErrors, []);
  },
);
