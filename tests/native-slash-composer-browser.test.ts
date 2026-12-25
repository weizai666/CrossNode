import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {testBrowser} from './helpers/browser.ts';

test('native slash commands retain complete text and use submission instead of legacy handlers', {timeout:30000},async t=>{
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ChatComposer}from${JSON.stringify(source+'/ui-conversation.tsx')};window.sent=[];window.legacy=[];createRoot(document.getElementById('root')).render(<ChatComposer onSend={async text=>{window.sent.push(text);return true;}} slashCommands={[{name:'plan',description:'Plan',nativeInput:true,preserveArgument:true,run:a=>window.legacy.push(a)},{name:'goal',description:'Goal',nativeInput:a=>!a.trim()||/^(pause|resume|clear|edit)(?:\\s|$)/.test(a.trim()),acceptsArgument:true,requiresArgument:true,run:a=>window.legacy.push(a)}]}/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
 await page.getByRole('textbox',{name:'消息',exact:true}).fill('/pl');await page.getByRole('option').filter({hasText:'plan'}).click();await page.waitForFunction(()=>(window as any).sent.length===1);assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/plan']);await page.evaluate(()=>(window as any).sent=[]);
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 let count=0;for(const text of ['/plan off','/plan Inspect this code','/goal','/goal pause','/goal edit Revised objective']){await input.fill(text);await input.press('Enter');await page.waitForFunction(n=>(window as any).sent.length===n,++count);await input.waitFor();}
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/plan off','/plan Inspect this code','/goal','/goal pause','/goal edit Revised objective']);
 assert.deepEqual(await page.evaluate(()=>(window as any).legacy),[]);
 await input.fill('/goal A new objective');await input.press('Enter');await page.waitForFunction(()=>(window as any).legacy.length===1);assert.deepEqual(await page.evaluate(()=>(window as any).legacy),['A new objective']);assert.deepEqual(errors,[]);
});

test('staged optional-argument slash commands insert a chip before sending and /plan with args sends in one step', {timeout:30000}, async t => {
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ChatComposer}from${JSON.stringify(source+'/ui-conversation.tsx')};window.sent=[];window.planCalls=[];createRoot(document.getElementById('root')).render(<ChatComposer onSend={async text=>{window.sent.push(text);return true;}} slashCommands={[{name:'boost',description:'Boost',argumentHint:'[task]',acceptsArgument:true,stageArgument:true,nativeInput:true,run:()=>true},{name:'plan',description:'Plan',argumentHint:'[optional task]',acceptsArgument:true,run:arg=>{window.planCalls.push(arg);return true;}}]}/>);`},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 // 1) Clicking /boost stages the chip instead of sending bare /boost immediately.
 await input.fill('/bo');
 await page.getByRole('option').filter({hasText:'boost'}).click();
 await page.locator('.chat-slash-chip').waitFor();
 assert.equal(await page.evaluate(()=>(window as any).sent.length),0);
 // Pressing Enter on the staged empty chip sends bare /boost.
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).sent.length===1);
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/boost']);
 // 2) Staging /boost, typing args, then pressing Enter sends `/boost audit`.
 await input.fill('/bo');
 await page.getByRole('option').filter({hasText:'boost'}).click();
 await page.locator('.chat-slash-chip').waitFor();
 await input.fill('audit');
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).sent.length===2);
 assert.deepEqual(await page.evaluate(()=>(window as any).sent),['/boost','/boost audit']);
 // 3) `/plan refactor auth` invokes plan handler with argument and clears composer in one step.
 await input.fill('/plan refactor auth');
 await input.press('Enter');
 await page.waitForFunction(()=>(window as any).planCalls.length===1);
 assert.deepEqual(await page.evaluate(()=>(window as any).planCalls),['refactor auth']);
 assert.equal(await input.inputValue(),'');
 assert.deepEqual(errors,[]);
});

test('typing / at the beginning of non-empty textarea or inline-quote composer opens slash menu and stages command before existing content', {timeout:30000}, async t => {
 const browser=await testBrowser(t);if(!browser)return;
 const source=path.resolve('packages/workbench/src').replaceAll('\\','/');
 const built=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
   import React, { useState } from 'react';
   import { createRoot } from 'react-dom/client';
   import { ChatComposer } from ${JSON.stringify(source+'/ui-conversation.tsx')};
   window.sent = [];
   window.planCalls = [];
   window.newCalls = 0;
   const commands = [
     { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: (arg) => { window.planCalls.push(arg); return true; } },
     { name: 'boost', description: 'Boost', argumentHint: '[task]', acceptsArgument: true, stageArgument: true, nativeInput: true, run: () => true },
     { name: 'new', description: 'New conversation', run: () => { window.newCalls++; return true; } },
   ];
   function App() {
     const [mode, setMode] = useState('plain');
     const [quoteReq, setQuoteReq] = useState(null);
     window.setMode = setMode;
     window.insertQuote = (id, text) => setQuoteReq({ id, capture: { text } });
     return mode === 'plain'
       ? <ChatComposer key="plain" onSend={async text => { window.sent.push(text); return true; }} slashCommands={commands} />
       : <ChatComposer key="rich" inlineQuoteKey="test-slash-rich" quoteInsertRequest={quoteReq} onSend={async text => { window.sent.push(text); return true; }} slashCommands={commands} />;
   }
   createRoot(document.getElementById('root')).render(<App />);
 `},bundle:true,write:false,outdir:'memory',format:'esm',jsx:'automatic',loader:{'.png':'dataurl','.jpg':'dataurl','.webp':'dataurl','.mp4':'dataurl','.woff2':'dataurl','.svg':'dataurl'}});
 const js=built.outputFiles.find(f=>f.path.endsWith('.js'))!.contents;
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:'<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);

 // Part A: Plain textarea with existing CJK text -> move caret to start, type `/`, stage `/plan`, keep text, then send.
 const input=page.getByRole('textbox',{name:'消息',exact:true});
 await input.fill('请帮我详细剖析这部分逻辑');
 await input.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(0, 0); });
 await page.keyboard.type('/');
 const menu = page.locator('.chat-slash-menu');
 await menu.waitFor({ state: 'visible' });
 assert.equal(await menu.getByRole('option', { name: '/plan' }).getAttribute('aria-disabled'), null);
 assert.equal(await menu.getByRole('option', { name: '/new' }).getAttribute('aria-disabled'), 'true');
 await page.keyboard.type('pl');
 await menu.getByRole('option', { name: '/plan' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 // Selecting `/plan` while existing content is present stages the chip instead of immediately sending.
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 0);
 assert.equal(await input.inputValue(), '请帮我详细剖析这部分逻辑');
 // Backspace at start removes the chip while preserving the existing text.
 await page.keyboard.press('Backspace');
 await page.locator('.chat-slash-chip').waitFor({ state: 'detached' });
 assert.equal(await input.inputValue(), '请帮我详细剖析这部分逻辑');
 // Type `/` again at start, press Enter on `/plan` to stage, then press Enter again to execute with full text.
 await page.keyboard.type('/');
 await menu.waitFor({ state: 'visible' });
 await page.keyboard.press('Enter');
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 0);
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).planCalls.length === 1);
 assert.deepEqual(await page.evaluate(() => (window as any).planCalls), ['请帮我详细剖析这部分逻辑']);

 // Part B: Rich InlineQuoteInput with two inline quotes + CJK text (user screenshot scenario).
 await page.evaluate(() => (window as any).setMode('rich'));
 const richInput = page.locator('.chat-input.composer-rich-input');
 await richInput.waitFor({ state: 'visible' });
 await page.evaluate(() => (window as any).insertQuote('q1', '非 self 的内置子 Agent 默认 mcpServers: []'));
 await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
 await page.keyboard.type(' 再详细给我剖析一下这部分内容；');
 await page.keyboard.press('Shift+Enter');
 await page.evaluate(() => (window as any).insertQuote('q2', 'Crossnode 这边的错位在于：即使用户真实项目有 Git'));
 await page.waitForFunction(() => document.querySelectorAll('.composer-quote-inline').length === 2);
 await page.keyboard.type(' 这部分有办法解决么');

 // Return caret to offset 0 (before the first quote) and type `/`
 await richInput.evaluate((root) => {
   const sel = window.getSelection();
   if (!sel) return;
   const range = document.createRange();
   range.setStart(root, 0);
   range.collapse(true);
   sel.removeAllRanges();
   sel.addRange(range);
 });
 await page.keyboard.type('/');
 await menu.waitFor({ state: 'visible' });
 await page.keyboard.type('pl');
 await menu.getByRole('option', { name: '/plan' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 assert.equal(await richInput.locator('.composer-quote-inline').count(), 2);
 assert.equal(await page.evaluate(() => (window as any).planCalls.length), 1);

 // Press Enter to submit `/plan` with both inline quotes + text preserved in Markdown
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).planCalls.length === 2);
 const planArgWithQuotes: string = await page.evaluate(() => (window as any).planCalls[1]);
 assert.match(planArgWithQuotes, /> 非 self 的内置子 Agent 默认 mcpServers: \[\]/);
 assert.match(planArgWithQuotes, /再详细给我剖析一下这部分内容；/);
 assert.match(planArgWithQuotes, /> Crossnode 这边的错位在于：即使用户真实项目有 Git/);
 assert.match(planArgWithQuotes, /这部分有办法解决么/);

 // Part C: Native slash command (`/boost`) prepended before an inline quote separates blockquote cleanly.
 await page.evaluate(() => (window as any).insertQuote('q3', '引用上下文片段'));
 await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
 await page.keyboard.type(' 帮我深入分析');
 await richInput.evaluate((root) => {
   const sel = window.getSelection();
   if (!sel) return;
   const range = document.createRange();
   range.setStart(root, 0);
   range.collapse(true);
   sel.removeAllRanges();
   sel.addRange(range);
 });
 await page.keyboard.type('/bo');
 await menu.getByRole('option', { name: '/boost' }).click();
 await page.locator('.chat-slash-chip').waitFor({ state: 'visible' });
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => (window as any).sent.length === 1);
 const sentBoost: string = await page.evaluate(() => (window as any).sent[0]);
 assert.ok(sentBoost.startsWith('/boost\n\n> 引用上下文片段'));
 assert.match(sentBoost, /帮我深入分析/);
 assert.deepEqual(errors, []);
});

test('staged slash chip indents only the first line while wrapped and multiline text flows full-width beneath it', {timeout:30000}, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        const commands = [
          { name: 'boost', description: 'Boost', argumentHint: '[task]', acceptsArgument: true, stageArgument: true, nativeInput: true, run: () => true },
          { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: () => true },
        ];
        function App() {
          const [mode, setMode] = useState('rich');
          const [quoteReq, setQuoteReq] = useState(null);
          window.setMode = setMode;
          window.insertQuote = (id, text) => setQuoteReq({ id, capture: { text } });
          return (
            <div style={{ width: 640, padding: 20 }}>
              {mode === 'rich'
                ? <ChatComposer key="rich" provider="antigravity" attachmentProjectId="proj-1" inlineQuoteKey="test-slash-layout-rich" quoteInsertRequest={quoteReq} onSend={async () => true} slashCommands={commands} />
                : <ChatComposer key="plain" provider="codex" onSend={async () => true} slashCommands={commands} />}
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find(f => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find(f => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 760, height: 600 } });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1) Rich composer with attachment button: wrapped multiline text starts after /boost on line 1
  //    and wraps back to the normal left edge directly beneath /boost on line 2.
  const richInput = page.locator('.chat-input.composer-rich-input');
  await richInput.click();
  await page.keyboard.type('/boost 现在agy的插话逻辑做的还是不对啊，刚才说了一句插话，半天没有真正发出去，我还是手动暂停后再触发继续才发出去');
  const chip = page.locator('.chat-slash-chip');
  await chip.waitFor({ state: 'visible' });

  const wrappedLayout = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!;
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const chipEl = document.querySelector<HTMLElement>('.chat-slash-chip')!;
    const range = document.createRange();
    range.selectNodeContents(input.firstChild!);
    const lines = Array.from(range.getClientRects()).map(r => ({ x: r.x, y: r.y, right: r.right, bottom: r.bottom }));
    const chipRect = chipEl.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    return {
      rowWidth: rowRect.width,
      inputWidth: inputRect.width,
      chip: { x: chipRect.x, y: chipRect.y, right: chipRect.right, bottom: chipRect.bottom },
      lines,
    };
  });
  assert.ok(Math.abs(wrappedLayout.inputWidth - wrappedLayout.rowWidth) <= 1, 'rich input must keep full row width');
  assert.ok(wrappedLayout.lines.length >= 2, 'text should wrap across at least two lines');
  assert.ok(wrappedLayout.lines[0]!.x >= wrappedLayout.chip.right + 4, 'line 1 must start clear to the right of /boost chip');
  assert.ok(Math.abs(wrappedLayout.lines[1]!.x - wrappedLayout.chip.x) <= 2, 'line 2 must wrap back under the /boost chip left edge');
  assert.ok(wrappedLayout.lines[1]!.y >= wrappedLayout.chip.bottom - 1, 'line 2 must not overlap the /boost chip');

  // 2) Scrolling a long message translates the chip up with line 1 so it never overlaps visible lines.
  await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    el.focus();
    const lines = Array.from({ length: 18 }, (_, i) => `Line ${i + 1}: long scrollable composer content`).join('\n');
    document.execCommand('insertText', false, '\n' + lines);
  });
  const scrollMetrics = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!;
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const chipEl = document.querySelector<HTMLElement>('.chat-slash-chip')!;
    input.scrollTop = 0;
    input.dispatchEvent(new Event('scroll'));
    const beforeTop = chipEl.getBoundingClientRect().top - row.getBoundingClientRect().top;
    input.scrollTop = 64;
    input.dispatchEvent(new Event('scroll'));
    const afterTop = chipEl.getBoundingClientRect().top - row.getBoundingClientRect().top;
    return { scrollTop: input.scrollTop, beforeTop, afterTop };
  });
  assert.ok(scrollMetrics.scrollTop >= 60, 'tall composer content should scroll');
  assert.ok(Math.abs((scrollMetrics.beforeTop - scrollMetrics.afterTop) - scrollMetrics.scrollTop) <= 2, 'slash chip should translate up with scrollTop');

  // Dismissing the chip clears text-indent back to 0px.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    input.scrollTop = 0;
    input.dispatchEvent(new Event('scroll'));
  });
  await page.locator('.chat-slash-chip-dismiss').click();
  await chip.waitFor({ state: 'detached' });
  assert.equal(await richInput.evaluate(el => getComputedStyle(el).textIndent), '0px');

  // 3) Inline quote after staged /plan chip must not inherit text-indent inside the quote preview,
  //    and wrapped text after it must return to the normal left margin.
  await richInput.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.evaluate(() => (window as any).insertQuote('q-layout', '简短引用摘录'));
  await richInput.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
  await page.keyboard.type(' 后面跟着一段需要换行的中文说明，确认第二行会回到最左边而不是被命令芯片整体往右顶。');
  await richInput.evaluate(root => {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStart(root, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.type('/pl');
  await page.locator('.chat-slash-menu [role="option"]', { hasText: '/plan' }).click();
  await chip.waitFor({ state: 'visible' });
  const quoteLayout = await page.evaluate(() => {
    const chipRect = document.querySelector<HTMLElement>('.chat-slash-chip')!.getBoundingClientRect();
    const quoteEl = document.querySelector<HTMLElement>('.composer-quote-inline')!;
    const quoteRect = quoteEl.getBoundingClientRect();
    const previewRect = quoteEl.querySelector<HTMLElement>('.composer-quote-preview')!.getBoundingClientRect();
    const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
    const range = document.createRange();
    range.selectNodeContents(input.lastChild!);
    const textLines = Array.from(range.getClientRects()).map(r => ({ x: r.x, y: r.y }));
    return { chipRect: { x: chipRect.x, right: chipRect.right }, quoteX: quoteRect.x, previewOffset: previewRect.x - quoteRect.x, textLines };
  });
  assert.ok(quoteLayout.quoteX >= quoteLayout.chipRect.right + 4, 'inline quote should start after /plan chip');
  assert.ok(quoteLayout.previewOffset < 30, 'inline quote preview must not inherit slash chip text-indent');
  assert.ok(quoteLayout.textLines.length >= 2, 'text after inline quote should wrap onto line 2');
  assert.ok(Math.abs(quoteLayout.textLines.at(-1)!.x - quoteLayout.chipRect.x) <= 2, 'wrapped line after inline quote must align with normal left edge');

  // 4) Plain textarea mode (without attachment button): textarea keeps full row width and indents only line 1.
  await page.evaluate(() => (window as any).setMode('plain'));
  const textarea = page.locator('textarea.chat-input');
  await textarea.waitFor({ state: 'visible' });
  await textarea.fill('/boost 这是一段纯文本输入框中的多行测试内容，用于验证没有被整体往右顶');
  await chip.waitFor({ state: 'visible' });
  const plainMetrics = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.chat-input-row')!.getBoundingClientRect();
    const ta = document.querySelector<HTMLTextAreaElement>('textarea.chat-input')!;
    const taRect = ta.getBoundingClientRect();
    const chipRect = document.querySelector<HTMLElement>('.chat-slash-chip')!.getBoundingClientRect();
    const style = getComputedStyle(ta);
    return {
      rowWidth: row.width,
      taWidth: taRect.width,
      paddingLeft: parseFloat(style.paddingLeft),
      textIndent: parseFloat(style.textIndent),
      chipWidth: chipRect.width,
    };
  });
  assert.ok(Math.abs(plainMetrics.taWidth - plainMetrics.rowWidth) <= 1, 'textarea must keep full row width');
  assert.equal(plainMetrics.paddingLeft, 14);
  assert.ok(plainMetrics.textIndent >= plainMetrics.chipWidth + 4, 'textarea first line must indent past slash chip');
  assert.deepEqual(errors, []);
});

test('non-leading inline / works in both InlineQuoteInput and textarea with chip promotion, caret retention, Escape anchor, paste guard, IME safety, and plain send', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        window.sent = [];
        window.planCalls = [];
        window.swarmCalls = [];
        window.newCalls = 0;
        const inlineMention = {
          candidates: () => [
            { profile: { id: 'p-codex', name: 'Codex', provider: 'codex' }, used: false, reusable: false },
          ],
        };
        const commands = [
          { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: (arg) => { window.planCalls.push(arg); return true; } },
          { name: 'boost', description: 'Boost', argumentHint: '[task]', acceptsArgument: true, stageArgument: true, nativeInput: true, run: () => true },
          { name: 'swarm', description: 'Swarm', argumentHint: '<task>', acceptsArgument: true, requiresArgument: true, inlineMention, run: (arg, _ids, mentions) => { window.swarmCalls.push({ arg, mentions }); return true; } },
          { name: 'new', description: 'New conversation', run: () => { window.newCalls++; return true; } },
        ];
        function App() {
          const [mode, setMode] = useState('rich');
          const [quoteReq, setQuoteReq] = useState(null);
          window.setMode = setMode;
          window.insertQuote = (id, text) => setQuoteReq({ id, capture: { text } });
          return (
            <div style={{ width: 620, margin: '260px auto 24px', padding: 12 }}>
              {mode === 'rich'
                ? <ChatComposer key="rich" provider="antigravity" inlineQuoteKey="test-inline-slash-rich" quoteInsertRequest={quoteReq} inlineMention={inlineMention} onSend={async (text) => { window.sent.push(text); return true; }} slashCommands={commands} />
                : <ChatComposer key="plain" provider="codex" onSend={async (text) => { window.sent.push(text); return true; }} slashCommands={commands} />}
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const context = await browser.newContext({ viewport: { width: 760, height: 640 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const menu = page.locator('.chat-slash-menu');
  const chip = page.locator('.chat-slash-chip');
  const rich = page.locator('.chat-input.composer-rich-input');

  const pasteRich = (text: string) =>
    rich.evaluate((root, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value);
      root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, text);

  // --- PART 1: Rich InlineQuoteInput ---
  // 1a) Direct CJK attachment mid-sentence: `帮我用审查` -> move caret between `用` and `审`, type `/bo`, stage `/boost`, verify caret stays at offset 3!
  await rich.click();
  await page.keyboard.type('帮我用审查');
  await rich.evaluate((root) => {
    const sel = window.getSelection();
    const textNode = root.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  assert.equal(await menu.getByRole('option', { name: '/boost' }).getAttribute('aria-disabled'), null);
  assert.equal(await menu.getByRole('option', { name: '/new' }).getAttribute('aria-disabled'), 'true');
  // Verify menu stays inside viewport and does not overlap composer
  const menuBounds = await menu.boundingBox();
  const composerBounds = await page.locator('.chat-composer').boundingBox();
  assert.ok(menuBounds && composerBounds);
  assert.ok(menuBounds.x >= 0 && menuBounds.y >= 0 && menuBounds.x + menuBounds.width <= 760);
  assert.ok(menuBounds.y + menuBounds.height <= composerBounds.y + 1 || menuBounds.y >= composerBounds.y + composerBounds.height - 1);

  await page.keyboard.type('bo');
  await menu.getByRole('option', { name: '/boost' }).click();
  await chip.waitFor({ state: 'visible' });
  assert.match((await chip.innerText()).trim(), /^\/boost/);
  // Caret must remain between `用` and `审`, so typing `深度` produces `帮我用深度审查`
  await page.keyboard.type('深度');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 1);
  assert.equal(await page.evaluate(() => (window as any).sent[0]), '/boost 帮我用深度审查');

  // 1b) Inline quote + non-leading `/pl` -> keyboard Enter promotes to leading chip, preserves quote & caret at end, next Enter runs `/plan`
  await page.evaluate(() => (window as any).insertQuote('q-inline-1', '非开头引用上下文'));
  await rich.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
  await page.keyboard.type(' 帮我分析 /pl');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await chip.waitFor({ state: 'visible' });
  assert.equal(await rich.locator('.composer-quote-inline').count(), 1);
  assert.equal(await page.evaluate(() => (window as any).planCalls.length), 0);
  await page.keyboard.type('一下');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).planCalls.length === 1);
  assert.equal(await page.evaluate(() => (window as any).planCalls[0]), '> 非开头引用上下文\n\n帮我分析一下');

  // 1c) Non-leading `/` immediately after an inline quote (`[quote]/bo`)
  await page.evaluate(() => (window as any).insertQuote('q-inline-2', '紧贴引用内容'));
  await rich.locator('.composer-quote-inline').first().waitFor({ state: 'visible' });
  await page.keyboard.type('/bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await chip.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 2);
  assert.equal(await page.evaluate(() => (window as any).sent[1]), '/boost\n\n> 紧贴引用内容');

  // 1d) Non-leading `/` after `@Agent` capsule preserves mention when promoted to `/swarm`
  await rich.click();
  await page.keyboard.type('@');
  const mentionMenu = page.locator('.call-mention-menu');
  await mentionMenu.waitFor({ state: 'visible' });
  assert.equal(await menu.count(), 0, 'slash and mention menus must be mutually exclusive');
  await mentionMenu.getByRole('option', { name: /Codex/ }).click();
  await rich.locator('.composer-mention-inline').waitFor({ state: 'visible' });
  await page.keyboard.type('修一下 bug /sw');
  await menu.waitFor({ state: 'visible' });
  assert.equal(await mentionMenu.count(), 0);
  await page.keyboard.press('Enter');
  await chip.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).swarmCalls.length === 1);
  const swarmCall = await page.evaluate(() => (window as any).swarmCalls[0]);
  assert.equal(swarmCall.arg, '@Codex 修一下 bug');
  assert.equal(swarmCall.mentions.length, 1);
  assert.equal(swarmCall.mentions[0].name, 'Codex');

  // 1e) Non-leading zero-match `/etc` auto-hides popup and Enter sends plain text
  await rich.click();
  await page.keyboard.type('查看 /etc');
  assert.equal(await menu.count(), 0, 'non-leading zero-match /etc must stay closed');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 3);
  assert.equal(await page.evaluate(() => (window as any).sent[2]), '查看 /etc');

  // 1f) Escape anchor: dismissing `讨论 /sw` stays closed while typing `arm`, Enter sends plain text without invoking `/swarm`
  await rich.click();
  await page.keyboard.type('讨论 /sw');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type('arm');
  assert.equal(await menu.count(), 0, 'continuing to type on dismissed / token must not reopen popup');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 4);
  assert.equal(await page.evaluate(() => (window as any).sent[3]), '讨论 /swarm');
  assert.equal(await page.evaluate(() => (window as any).swarmCalls.length), 1);

  // 1g) Typing a new `/` after Escape opens menu again
  await rich.click();
  await page.keyboard.type('讨论 /sw');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type(' 再用 /bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');

  // 1h) Paste protection: pasting sentence/URL with `/` does not open menu; manual `/` afterwards opens menu
  await rich.click();
  await pasteRich('请参考 /plan');
  assert.equal(await menu.count(), 0, 'pasting text with inline /plan must not open menu');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 5);
  assert.equal(await page.evaluate(() => (window as any).sent[4]), '请参考 /plan');
  assert.equal(await page.evaluate(() => (window as any).planCalls.length), 1);

  await rich.click();
  await pasteRich('https://example.com/plan');
  assert.equal(await menu.count(), 0);
  await page.keyboard.type(' /bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');

  // 1i) IME composition safety in InlineQuoteInput
  await rich.click();
  await page.keyboard.type('帮我用');
  await rich.dispatchEvent('compositionstart');
  await page.keyboard.insertText('/');
  assert.equal(await menu.count(), 0, 'must not open slash menu while IME is composing');
  await rich.evaluate((root) => {
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '/' }));
  });
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');

  // --- PART 2: Plain <textarea> ---
  await page.evaluate(() => (window as any).setMode('plain'));
  const textarea = page.locator('textarea.chat-input');
  await textarea.waitFor({ state: 'visible' });

  // 2a) Mid-sentence CJK direct attach + caret preservation after staging `/plan`
  await textarea.click();
  await page.keyboard.type('帮我用审查');
  await textarea.evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(3, 3); });
  await page.keyboard.type('/pl');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await chip.waitFor({ state: 'visible' });
  assert.equal(await textarea.inputValue(), '帮我用审查');
  const caretAfterStage = await textarea.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
  assert.deepEqual(caretAfterStage, [3, 3]);
  await page.keyboard.type('代码');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).planCalls.length === 2);
  assert.equal(await page.evaluate(() => (window as any).planCalls[1]), '帮我用代码审查');

  // 2b) End-of-sentence space + `/bo` -> Tab promotes to `/boost` chip, trims redundant space, Enter sends
  await textarea.click();
  await page.keyboard.type('帮我分析 /bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Tab');
  await chip.waitFor({ state: 'visible' });
  assert.equal(await textarea.inputValue(), '帮我分析');
  assert.deepEqual(
    await textarea.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
    [4, 4],
  );
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 6);
  assert.equal(await page.evaluate(() => (window as any).sent[5]), '/boost 帮我分析');

  // 2c) Non-leading zero-match `/etc` auto-hides and sends as plain text
  await textarea.click();
  await page.keyboard.type('查看 /etc');
  assert.equal(await menu.count(), 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 7);
  assert.equal(await page.evaluate(() => (window as any).sent[6]), '查看 /etc');

  // 2d) Escape anchor in textarea: continuing to type stays closed, Enter sends plain text, new `/` re-opens
  await textarea.click();
  await page.keyboard.type('讨论 /sw');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type('arm');
  assert.equal(await menu.count(), 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 8);
  assert.equal(await page.evaluate(() => (window as any).sent[7]), '讨论 /swarm');
  assert.equal(await page.evaluate(() => (window as any).swarmCalls.length), 1);

  await textarea.click();
  await page.keyboard.type('讨论 /sw');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type(' /bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await textarea.fill('');

  // 2e) Paste protection in textarea (synthetic paste + insertFromPaste input event)
  await textarea.click();
  await textarea.evaluate((el: HTMLTextAreaElement) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', '请参考 /plan');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(el, '请参考 /plan');
    el.setSelectionRange(9, 9);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: '请参考 /plan' }));
  });
  assert.equal(await menu.count(), 0, 'pasting into textarea with /plan must not open menu');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 9);
  assert.equal(await page.evaluate(() => (window as any).sent[8]), '请参考 /plan');
  // Typing `/` manually after paste works normally
  await textarea.click();
  await page.keyboard.type('再来 /bo');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await textarea.fill('');

  // 2f) IME composition safety in textarea
  await textarea.click();
  await page.keyboard.type('帮我用');
  await textarea.dispatchEvent('compositionstart');
  await page.keyboard.insertText('/');
  assert.equal(await menu.count(), 0, 'textarea must not open slash menu while IME is composing');
  await textarea.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '/' }));
  });
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');

  assert.equal(await page.evaluate(() => (window as any).newCalls), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('extension skills support fuzzy search, Skill badge, inline insert at any position, and active chip coexistence in rich and plain composers', {timeout:45000}, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        window.sent = [];
        window.planCalls = [];
        window.swarmCalls = [];
        const inlineMention = {
          candidates: () => [
            { profile: { id: 'p-codex', name: 'Codex', provider: 'codex' }, used: false, reusable: false },
          ],
        };
        const commands = [
          { name: 'swarm', description: 'Swarm', argumentHint: '<task>', acceptsArgument: true, requiresArgument: true, inlineMention, run: (arg, _ids, mentions) => { window.swarmCalls.push({ arg, mentions }); return true; } },
          { name: 'plan', description: 'Plan', argumentHint: '[optional task]', acceptsArgument: true, run: (arg) => { window.planCalls.push(arg); return true; } },
          { name: 'new', description: 'New conversation', run: () => true },
          { name: 'affiliate-article-writer', searchTerms: ['affiliate-article-writer'], badge: 'Skill', inlineInsert: true, description: 'Write affiliate articles', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'apifox-cli', searchTerms: ['apifox-cli'], badge: 'Skill', inlineInsert: true, description: 'Apifox CLI helper', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'h3-prompt', searchTerms: ['h3-prompt'], badge: 'Skill', inlineInsert: true, description: 'MiniMax H3 prompt', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'lovebichon-article-writer', searchTerms: ['lovebichon-article-writer'], badge: 'Skill', inlineInsert: true, description: 'Write bichon articles', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'minimax-h3-video-reverse', searchTerms: ['minimax-h3-video-reverse'], badge: 'Skill', inlineInsert: true, description: 'Reverse video to H3 prompt', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'research', searchTerms: ['research'], badge: 'Skill', inlineInsert: true, description: 'Investigate primary sources', argumentHint: '插入 Skill 引用', run: () => true },
          { name: 'wrangler', searchTerms: ['wrangler'], badge: 'Skill', inlineInsert: true, description: 'Cloudflare Wrangler CLI', argumentHint: '插入 Skill 引用', run: () => true },
        ];
        function App() {
          const [mode, setMode] = useState('rich');
          window.setMode = setMode;
          return (
            <div style={{ width: 640, margin: '260px auto 24px', padding: 12 }}>
              {mode === 'rich'
                ? <ChatComposer key="rich" provider="antigravity" inlineQuoteKey="test-ext-skill-rich" inlineMention={inlineMention} onSend={async (text) => { window.sent.push(text); return true; }} slashCommands={commands} />
                : <ChatComposer key="plain" provider="codex" onSend={async (text) => { window.sent.push(text); return true; }} slashCommands={commands} />}
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const context = await browser.newContext({ viewport: { width: 760, height: 640 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const menu = page.locator('.chat-slash-menu');
  const chip = page.locator('.chat-slash-chip');
  const rich = page.locator('.chat-input.composer-rich-input');

  const pasteRich = (text: string) =>
    rich.evaluate((root, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value);
      root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, text);

  // --- PART 1: Rich InlineQuoteInput ---
  // 1a) Fuzzy search (`/writer` & `/h3`) + Skill badge rendering + beginning inline insert & plain Enter send
  await rich.click();
  await page.keyboard.type('/writer');
  await menu.waitFor({ state: 'visible' });
  const writerNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.deepEqual(writerNames, ['/affiliate-article-writer', '/lovebichon-article-writer']);
  const writerBadges = await menu.locator('.chat-slash-badge').allTextContents();
  assert.deepEqual(writerBadges, ['Skill', 'Skill']);
  const menuBox = await menu.boundingBox();
  assert.ok(menuBox && menuBox.width >= 260 && menuBox.width <= 282, `expected wider menu (~280px), got ${menuBox?.width}`);

  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/h3');
  await menu.waitFor({ state: 'visible' });
  assert.deepEqual(await menu.locator('.chat-slash-name').allTextContents(), [
    '/h3-prompt',
    '/minimax-h3-video-reverse',
  ]);

  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('/wr');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await chip.count(), 0, 'inline skill must not promote to a leading chip');
  assert.equal(await page.evaluate(() => (window as any).sent.length), 0, 'selecting skill must not submit immediately');
  await page.keyboard.type('帮我部署');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 1);
  assert.equal(await page.evaluate(() => (window as any).sent[0]), '/wrangler 帮我部署');

  // 1b) Mid-sentence with existing trailing space, direct CJK, and multiple skills in one message
  await rich.click();
  await page.keyboard.type('先用 /res 再用/writer写稿');
  await rich.evaluate((root) => {
    const sel = window.getSelection();
    const node = root.firstChild!;
    const range = document.createRange();
    range.setStart(node, 7); // right after `先用 /res`
    range.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await menu.waitFor({ state: 'visible' });
  await menu.getByRole('option', { name: /\/research/ }).click();
  await menu.waitFor({ state: 'detached' });
  assert.equal(await rich.textContent(), '先用 /research 再用/writer写稿');

  // Move pointer clear of the popup area so stationary mouse hover does not alter default keyboard selection
  await page.mouse.move(10, 10);
  // Now move caret right after `/writer` (offset 22: `先用 /research 再用/writer`) and insert via Tab
  await rich.evaluate((root) => {
    const sel = window.getSelection();
    const node = root.firstChild!;
    const range = document.createRange();
    range.setStart(node, 22);
    range.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await menu.waitFor({ state: 'visible' });
  assert.deepEqual(await menu.locator('.chat-slash-name').allTextContents(), [
    '/affiliate-article-writer',
    '/lovebichon-article-writer',
  ]);
  await page.keyboard.press('Tab');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type('深度');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 2);
  assert.equal(
    await page.evaluate(() => (window as any).sent[1]),
    '先用 /research 再用/affiliate-article-writer 深度写稿',
  );

  // 1c) Inside active `/swarm` chip with `@Codex` mention: `/` shows ONLY extension skills, inline insert keeps chip & mention
  await rich.click();
  await page.keyboard.type('/sw');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await chip.waitFor({ state: 'visible' });
  await page.keyboard.type('@');
  const mentionMenu = page.locator('.call-mention-menu');
  await mentionMenu.waitFor({ state: 'visible' });
  await mentionMenu.getByRole('option', { name: /Codex/ }).click();
  await rich.locator('.composer-mention-inline').waitFor({ state: 'visible' });

  // Paste protection inside active chip
  await pasteRich('参考 /wrangler');
  await page.waitForTimeout(80);
  assert.equal(await menu.count(), 0, 'pasting /wrangler inside active chip must not open menu');

  // Manual `/` inside active chip opens skill-only menu (no /plan, /swarm, /new)
  await page.keyboard.type(' 请用 /');
  await menu.waitFor({ state: 'visible' });
  const chipMenuNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.ok(!chipMenuNames.includes('/swarm') && !chipMenuNames.includes('/plan') && !chipMenuNames.includes('/new'));
  assert.ok(chipMenuNames.includes('/apifox-cli') && chipMenuNames.includes('/wrangler'));

  // Escape anchor inside active chip suppresses reopen for same token, new `/` re-opens
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.keyboard.type('apif');
  assert.equal(await menu.count(), 0);
  await page.keyboard.type(' 再用 /apif');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await chip.count(), 1, '/swarm chip must remain active after inline skill insert');
  assert.equal(await rich.locator('.composer-mention-inline').count(), 1, '@Codex capsule must remain intact');

  // Zero-match inside active chip auto-hides and does not block submitting `/swarm`
  await page.keyboard.type('排查 /etc');
  assert.equal(await menu.count(), 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).swarmCalls.length === 1);
  const swarmCall = await page.evaluate(() => (window as any).swarmCalls[0]);
  assert.equal(swarmCall.arg, '@Codex 参考 /wrangler 请用 /apif 再用 /apifox-cli 排查 /etc');
  assert.equal(swarmCall.mentions.length, 1);
  assert.equal(swarmCall.mentions[0].name, 'Codex');

  // --- PART 2: Plain <textarea> ---
  await page.evaluate(() => (window as any).setMode('plain'));
  const textarea = page.locator('textarea.chat-input');
  await textarea.waitFor({ state: 'visible' });

  // 2a) Beginning inline insert + multiple skills + plain Enter send
  await textarea.click();
  await page.keyboard.type('/wr');
  await menu.waitFor({ state: 'visible' });
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await textarea.inputValue(), '/wrangler ');
  await page.keyboard.type('结合 /h3');
  await menu.waitFor({ state: 'visible' });
  await menu.getByRole('option', { name: /\/minimax-h3-video-reverse/ }).click();
  await menu.waitFor({ state: 'detached' });
  assert.equal(await textarea.inputValue(), '/wrangler 结合 /minimax-h3-video-reverse ');
  await page.keyboard.type('处理视频');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 3);
  assert.equal(
    await page.evaluate(() => (window as any).sent[2]),
    '/wrangler 结合 /minimax-h3-video-reverse 处理视频',
  );

  // 2b) Active `/plan` chip in <textarea> + `/` at start of body -> skill-only menu + Tab inline insert + Enter runs `/plan`
  await textarea.click();
  await page.keyboard.type('/plan ');
  await chip.waitFor({ state: 'visible' });
  await page.keyboard.type('/writer');
  await menu.waitFor({ state: 'visible' });
  assert.deepEqual(await menu.locator('.chat-slash-name').allTextContents(), [
    '/affiliate-article-writer',
    '/lovebichon-article-writer',
  ]);
  await page.keyboard.press('Tab');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await chip.count(), 1);
  assert.equal(await textarea.inputValue(), '/affiliate-article-writer ');
  await page.keyboard.type('生成大纲');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).planCalls.length === 1);
  assert.equal(await page.evaluate(() => (window as any).planCalls[0]), '/affiliate-article-writer 生成大纲');

  assert.deepEqual(errors, []);
  await context.close();
});

test('ConversationControls loads enabled extension skills via extensions.preview, deduplicates, allows active-turn insertion, and degrades silently on RPC failure', {timeout:35000}, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { ConversationControls } from ${JSON.stringify(source + '/ui-session-controls.tsx')};
        import { bumpProjectSignal } from ${JSON.stringify(source + '/lib-store.ts')};
        import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        window.sent = [];
        window.bumpProject = (projectId) => bumpProjectSignal(projectId, 'turn.updated');
        window.setLocale = setLocale;
        function App() {
          const [projectId, setProjectId] = useState('proj-ext-ok');
          const [disabledExtensionIds, setDisabledExtensionIds] = useState([]);
          window.setProjectId = setProjectId;
          window.setDisabledExtensionIds = setDisabledExtensionIds;
          const chat = {
            id: 'conv-fixed',
            project_id: projectId,
            revision: 1,
            status: 'active',
            agent_profile_id: 'profile-agy',
            agent_profile: { id: 'profile-agy', name: 'Antigravity', provider: 'antigravity' },
            runtime_options: {},
            settings: { work_mode: 'default', disabled_extension_ids: disabledExtensionIds },
          };
          const nativeCapabilities = {
            provider: 'antigravity',
            functions: {
              goal: { supported: false },
              plan: { supported: true, implementation: 'native' },
              compact: { supported: false },
            },
            slash_commands: [
              { name: 'grill-me', description: 'Native grill-me workflow', accepts_argument: true },
            ],
          };
          return (
            <div style={{ width: 640, margin: '260px auto 24px', padding: 12 }}>
              <ConversationControls
                key="controls:conv-fixed"
                conversation={chat}
                nativeCapabilities={nativeCapabilities}
                active={true}
                blocked={false}
                onChanged={() => {}}
                onAccepted={() => {}}
                onContext={() => {}}
                onNewConversation={() => true}
              >
                {({ slashCommands }) => (
                  <ChatComposer
                    provider="antigravity"
                    active={true}
                    allowWhileActive={true}
                    onSend={async (text) => { window.sent.push(text); return true; }}
                    slashCommands={slashCommands}
                  />
                )}
              </ConversationControls>
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
  const rpcMethods: string[] = [];
  const previewRequests: Array<{ project_id: string; disabled_extension_ids?: string[] }> = [];
  const heldPreview: { release: (() => void) | null } = { release: null };
  const server = createServer(async (req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    if (req.url === '/api/v1/rpc') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      rpcMethods.push(request.method);
      if (request.method === 'system.capabilities') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: { features: { conversation_plan_mode: true } } }));
        return;
      }
      if (request.method === 'extensions.preview') {
        previewRequests.push(request.params);
        if (request.params.project_id === 'proj-ext-fail') {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: false, error: { code: 'INTERNAL', message: 'Simulated preview error' } }));
          return;
        }
        const disabledSet = new Set<string>(request.params.disabled_extension_ids ?? []);
        if (disabledSet.has('wrangler')) {
          await new Promise<void>((resolve) => { heldPreview.release = resolve; });
        }
        const allRecords = [
          { definition: { id: 'grill-me', kind: 'skill', enabled: true, metadata: { name: 'grill-me', description: 'Duplicate native command', version: '1.0.0' } } },
          { definition: { id: 'disabled-skill', kind: 'skill', enabled: false, metadata: { name: 'disabled-skill', description: 'Disabled', version: '1.0.0' } } },
          { definition: { id: 'mcp-server', kind: 'mcp', enabled: true, name: 'mcp-server' } },
          { definition: { id: 'apifox-success-case-builder', kind: 'skill', enabled: true, metadata: { name: 'apifox-success-case-builder', description: 'Case builder 1', version: '1.0.0' } } },
          { definition: { id: 'apifox-success-case-builder-2', kind: 'skill', enabled: true, metadata: { name: 'apifox-success-case-builder', description: 'Case builder 2', version: '1.1.0' } } },
          { definition: { id: 'affiliate-article-writer', kind: 'skill', enabled: true, metadata: { name: 'affiliate-article-writer', description: 'Write affiliate articles', version: '1.0.0' } } },
          { definition: { id: 'wrangler', kind: 'skill', enabled: true, metadata: { name: 'wrangler', description: 'Deploy Workers', version: '1.0.0' } } },
        ].filter((entry) => !disabledSet.has(entry.definition.id));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          api_version: '1',
          request_id: request.request_id,
          ok: true,
          data: {
            snapshot: {
              extensions: allRecords,
            },
            preview_extensions: [],
            blocking_issues: [],
          },
        }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: null }));
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 760, height: 640 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const textarea = page.locator('textarea.chat-input');
  const menu = page.locator('.chat-slash-menu');
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  await menu.locator('.chat-slash-name', { hasText: '/wrangler' }).waitFor({ state: 'visible' });

  const allNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.equal(allNames.filter((n) => n === '/grill-me').length, 1, 'duplicate /grill-me skill must be skipped');
  assert.ok(!allNames.includes('/disabled-skill'), 'disabled skill must be excluded');
  assert.ok(!allNames.includes('/mcp-server'), 'MCP extension must not appear in slash menu');
  assert.ok(allNames.includes('/apifox-success-case-builder'));
  assert.ok(allNames.includes('/apifox-success-case-builder-2'));
  assert.ok(allNames.includes('/affiliate-article-writer'));

  // During active turn with allowWhileActive, native /grill-me is disabled but extension skill /wrangler stays enabled!
  assert.equal(await menu.getByRole('option', { name: '/grill-me' }).getAttribute('aria-disabled'), 'true');
  assert.equal(await menu.getByRole('option', { name: /\/wrangler/ }).getAttribute('aria-disabled'), null);

  // High-frequency project SSE ticks (e.g. turn.updated) must NOT bust the 30s preview cache
  const previewCountAfterLoad = previewRequests.length;
  await page.evaluate(() => {
    (window as any).bumpProject('proj-ext-ok');
    (window as any).bumpProject('proj-ext-ok');
    (window as any).bumpProject('proj-ext-ok');
  });
  await page.waitForTimeout(100);
  assert.equal(previewRequests.length, previewCountAfterLoad, 'bumpProjectSignal must not refetch fresh extensions.preview');

  // Switching locale updates the memoized skill tooltip hint dynamically
  await menu.getByRole('option', { name: /\/wrangler/ }).hover();
  assert.equal(await page.locator('.chat-slash-tooltip-hint').textContent(), '插入 Skill 引用');
  await page.evaluate(() => (window as any).setLocale('en'));
  await page.waitForFunction(
    () => document.querySelector('.chat-slash-tooltip-hint')?.textContent === 'Insert skill reference',
  );
  await page.evaluate(() => (window as any).setLocale('zh-CN'));

  // Fuzzy query `/writer` and insert inline while active turn is running
  await page.keyboard.type('writer');
  assert.deepEqual(await menu.locator('.chat-slash-name').allTextContents(), ['/affiliate-article-writer']);
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await textarea.inputValue(), '/affiliate-article-writer ');
  await page.keyboard.type('补充一段');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => (window as any).sent.length === 1);
  assert.equal(await page.evaluate(() => (window as any).sent[0]), '/affiliate-article-writer 补充一段');

  // In-place key change (same ConversationControls instance, uncached key) immediately clears stale skills before response resolves
  await page.evaluate(() => (window as any).setDisabledExtensionIds(['wrangler']));
  await page.waitForTimeout(60);
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  const inFlightNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.ok(!inFlightNames.includes('/wrangler'), 'stale skills from previous key must clear immediately on uncached key switch');
  assert.ok(!inFlightNames.includes('/affiliate-article-writer'), 'stale skills must not bleed while new key is loading');
  assert.ok(heldPreview.release, 'expected held extensions.preview request for updated disabled_extension_ids');
  heldPreview.release();
  await menu.locator('.chat-slash-name', { hasText: '/affiliate-article-writer' }).waitFor({ state: 'visible' });
  const updatedNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.ok(!updatedNames.includes('/wrangler'), 'disabled wrangler must remain absent after refresh');
  await page.keyboard.press('Escape');
  await textarea.fill('');

  // In-place switch (same instance, no remount) to a project whose extensions.preview fails with 500 -> clears stale skills and degrades silently
  await page.evaluate(() => {
    (window as any).setDisabledExtensionIds([]);
    (window as any).setProjectId('proj-ext-fail');
  });
  await page.waitForTimeout(150);
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  const fallbackNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.ok(fallbackNames.includes('/new'));
  assert.ok(!fallbackNames.includes('/wrangler'));
  assert.ok(!fallbackNames.includes('/affiliate-article-writer'));
  assert.equal(await page.locator('.notice, .error-note').count(), 0, 'RPC failure must degrade silently');
  assert.ok(rpcMethods.includes('extensions.preview'));
  assert.deepEqual(errors, []);
});

test('ConversationControls displays multi-source local + imported skill badges and supports inline & settings scope exclusion (e.g. excluding .codex)', { timeout: 35000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-settings.css')};
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { ConversationControls } from ${JSON.stringify(source + '/ui-session-controls.tsx')};
        import { SlashSkillScopeSettings } from ${JSON.stringify(source + '/ui-slash-skill-scope.tsx')};
        import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        window.sent = [];
        window.setLocale = setLocale;
        function App() {
          const chat = {
            id: 'conv-scope',
            project_id: 'proj-scope',
            revision: 1,
            status: 'idle',
            agent_profile_id: 'profile-agy',
            agent_profile: { id: 'profile-agy', name: 'Antigravity', provider: 'antigravity' },
            runtime_options: {},
            settings: { work_mode: 'default', disabled_extension_ids: [] },
          };
          const nativeCapabilities = {
            provider: 'antigravity',
            functions: {
              goal: { supported: false },
              plan: { supported: true, implementation: 'native' },
              compact: { supported: false },
            },
            slash_commands: [],
          };
          return (
            <div style={{ width: 680, margin: '280px auto 24px', padding: 12 }}>
              <ConversationControls
                key="controls:conv-scope"
                conversation={chat}
                nativeCapabilities={nativeCapabilities}
                active={false}
                blocked={false}
                onChanged={() => {}}
                onAccepted={() => {}}
                onContext={() => {}}
                onNewConversation={() => true}
              >
                {({ slashCommands, slashMenuHeader }) => (
                  <ChatComposer
                    provider="antigravity"
                    active={false}
                    onSend={async (text) => { window.sent.push(text); return true; }}
                    slashCommands={slashCommands}
                    slashMenuHeader={slashMenuHeader}
                  />
                )}
              </ConversationControls>
              <div style={{ marginTop: 24 }}>
                <SlashSkillScopeSettings />
              </div>
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;

  const allLocalFixtures = [
    {
      id: 'agents-helper',
      name: 'agents-helper',
      description: 'From agents dir',
      source: 'agents',
      source_label: '.agents',
      sources: ['agents'],
      source_labels: ['.agents'],
      source_paths: ['C:\\Users\\demo\\.agents\\skills\\agents-helper'],
      project_scoped: false,
    },
    {
      id: 'codex-only-skill',
      name: 'codex-only-skill',
      description: 'Only in codex',
      source: 'codex',
      source_label: '.codex',
      sources: ['codex'],
      source_labels: ['.codex'],
      source_paths: ['C:\\Users\\demo\\.codex\\skills\\codex-only-skill'],
      project_scoped: false,
    },
    {
      id: 'claude-review',
      name: 'claude-review',
      description: 'From claude dir',
      source: 'claude',
      source_label: '.claude',
      sources: ['claude'],
      source_labels: ['.claude'],
      source_paths: ['C:\\Users\\demo\\.claude\\skills\\claude-review'],
      project_scoped: false,
    },
    {
      id: 'dsh-pipeline',
      name: 'dsh-pipeline',
      description: 'From project dsh dir',
      source: 'dsh',
      source_label: '.dsh',
      sources: ['dsh'],
      source_labels: ['.dsh'],
      source_paths: ['H:\\CrossNode\\.dsh\\skills\\dsh-pipeline'],
      project_scoped: true,
    },
    {
      id: 'gemini-docs',
      name: 'gemini-docs',
      description: 'From gemini plugin dir',
      source: 'gemini',
      source_label: '.gemini',
      sources: ['gemini'],
      source_labels: ['.gemini'],
      source_paths: ['C:\\Users\\demo\\.gemini\\config\\plugins\\gemini-api\\skills\\gemini-docs'],
      project_scoped: false,
    },
    {
      id: 'shared-skill',
      name: 'shared-skill',
      description: 'Shared across agents and codex',
      source: 'agents',
      source_label: '.agents',
      sources: ['agents', 'codex'],
      source_labels: ['.agents', '.codex'],
      source_paths: [
        'C:\\Users\\demo\\.agents\\skills\\shared-skill',
        'C:\\Users\\demo\\.codex\\skills\\shared-skill',
      ],
      project_scoped: false,
    },
  ];

  const slashSkillRequests: Array<{ project_id?: string; sources?: string[] }> = [];
  const preferenceSetPayloads: Array<Record<string, unknown>> = [];

  const server = createServer(async (req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    if (req.url === '/api/v1/rpc') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      if (request.method === 'system.capabilities') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: { features: { conversation_plan_mode: true } } }));
        return;
      }
      if (request.method === 'extensions.slash_skills') {
        slashSkillRequests.push(request.params);
        const requested = new Set<string>(request.params.sources ?? ['agents', 'codex', 'claude', 'dsh', 'gemini']);
        const filtered = allLocalFixtures
          .map((item) => {
            const pairs = item.sources
              .map((src, idx) => ({ src, label: item.source_labels[idx]! }))
              .filter((p) => requested.has(p.src));
            if (!pairs.length) return null;
            return {
              ...item,
              source: pairs[0]!.src,
              source_label: pairs[0]!.label,
              sources: pairs.map((p) => p.src),
              source_labels: pairs.map((p) => p.label),
            };
          })
          .filter(Boolean);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          api_version: '1',
          request_id: request.request_id,
          ok: true,
          data: { skills: filtered, scanned_sources: [...requested] },
        }));
        return;
      }
      if (request.method === 'extensions.preview') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          api_version: '1',
          request_id: request.request_id,
          ok: true,
          data: {
            snapshot: {
              extensions: [
                { definition: { id: 'agents-helper', kind: 'skill', enabled: true, metadata: { name: 'agents-helper', description: 'Imported copy', version: '1.0.0' } } },
                { definition: { id: 'imported-only-skill', kind: 'skill', enabled: true, metadata: { name: 'imported-only-skill', description: 'Crossnode only skill', version: '1.0.0' } } },
              ],
            },
            preview_extensions: [],
            blocking_issues: [],
          },
        }));
        return;
      }
      if (request.method === 'system.preferences.set') {
        preferenceSetPayloads.push(request.params);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: { locale: 'zh-CN', ...request.params } }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: null }));
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 820, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const textarea = page.locator('textarea.chat-input');
  const menu = page.locator('.chat-slash-menu');
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  await menu.locator('.chat-slash-name', { hasText: '/codex-only-skill' }).waitFor({ state: 'visible' });

  const initialNames = await menu.locator('.chat-slash-name').allTextContents();
  assert.ok(initialNames.includes('/agents-helper'));
  assert.equal(initialNames.filter((n: string) => n === '/agents-helper').length, 1, 'local + imported overlap must deduplicate');
  assert.ok(initialNames.includes('/codex-only-skill'));
  assert.ok(initialNames.includes('/claude-review'));
  assert.ok(initialNames.includes('/dsh-pipeline'));
  assert.ok(initialNames.includes('/gemini-docs'));
  assert.ok(initialNames.includes('/shared-skill'));
  assert.ok(initialNames.includes('/imported-only-skill'));

  // Verify source badges on rows
  const codexRow = menu.locator('.chat-slash-option', { hasText: '/codex-only-skill' });
  assert.deepEqual(await codexRow.locator('.chat-slash-source-badge').allTextContents(), ['.codex']);

  const sharedRow = menu.locator('.chat-slash-option', { hasText: '/shared-skill' });
  assert.deepEqual(await sharedRow.locator('.chat-slash-source-badge').allTextContents(), ['.agents', '.codex']);

  const importedRow = menu.locator('.chat-slash-option', { hasText: '/imported-only-skill' });
  assert.deepEqual(await importedRow.locator('.chat-slash-source-badge').allTextContents(), ['已导入']);

  // Hovering an overlapping local + imported skill shows source summary in tooltip
  await menu.locator('.chat-slash-option', { hasText: '/agents-helper' }).hover();
  const sourceTip = await page.locator('.chat-slash-tooltip-source').textContent();
  assert.ok(sourceTip?.includes('.agents') && sourceTip?.includes('已导入'), `expected combined source tooltip, got: ${sourceTip}`);

  // Expand inline scope drawer inside slash menu without stealing focus or closing menu
  await menu.locator('.chat-slash-scope-toggle').click();
  await menu.locator('.chat-slash-scope-drawer').waitFor({ state: 'visible' });
  assert.equal(await menu.isVisible(), true);
  assert.equal(await textarea.evaluate((el: Element) => document.activeElement === el), true, 'composer must stay focused');

  // Exclude .codex -> .codex-only skill disappears immediately, shared-skill drops .codex badge, settings switch syncs
  await menu.locator('.chat-slash-scope-chip[data-source="codex"]').click();
  await page.waitForFunction(() => {
    const names = Array.from(document.querySelectorAll('.chat-slash-menu .chat-slash-name')).map((el) => el.textContent);
    return !names.includes('/codex-only-skill');
  });
  assert.deepEqual(await sharedRow.locator('.chat-slash-source-badge').allTextContents(), ['.agents']);
  assert.match((await menu.locator('.chat-slash-scope-summary').textContent()) ?? '', /已排除 \.codex/);
  assert.equal(
    await page.locator('.settings-skill-scope-row[data-source="codex"] [role="switch"]').getAttribute('aria-checked'),
    'false',
  );
  await page.waitForFunction(() => true);
  assert.ok(
    preferenceSetPayloads.some((p) => (p.slash_skill_sources as Record<string, boolean> | undefined)?.codex === false),
    'excluding .codex must persist via system.preferences.set',
  );
  assert.ok(
    slashSkillRequests.some((r) => Array.isArray(r.sources) && !r.sources.includes('codex')),
    'extensions.slash_skills must be re-queried without codex',
  );

  // Exclude imported as well -> imported-only-skill disappears
  await menu.locator('.chat-slash-scope-chip[data-source="imported"]').click();
  await page.waitForFunction(() => {
    const names = Array.from(document.querySelectorAll('.chat-slash-menu .chat-slash-name')).map((el) => el.textContent);
    return !names.includes('/imported-only-skill');
  });

  // Reset restores both .codex and imported skills
  await menu.locator('.chat-slash-scope-reset').click();
  await menu.locator('.chat-slash-name', { hasText: '/codex-only-skill' }).waitFor({ state: 'visible' });
  await menu.locator('.chat-slash-name', { hasText: '/imported-only-skill' }).waitFor({ state: 'visible' });
  assert.deepEqual(await sharedRow.locator('.chat-slash-source-badge').allTextContents(), ['.agents', '.codex']);

  // Toggling .gemini off from the Settings card syncs back to the slash menu
  await page.locator('.settings-skill-scope-row[data-source="gemini"] [role="switch"]').click();
  await textarea.fill('');
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const names = Array.from(document.querySelectorAll('.chat-slash-menu .chat-slash-name')).map((el) => el.textContent);
    return !names.includes('/gemini-docs');
  });
  assert.deepEqual(errors, []);
});

test('long scrollable slash menu keeps ArrowUp selected row below scope header and realigns tooltip when scope drawer expands', { timeout: 35000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const built = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { ConversationControls } from ${JSON.stringify(source + '/ui-session-controls.tsx')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        function App() {
          const chat = {
            id: 'conv-long',
            project_id: 'proj-long',
            revision: 1,
            status: 'idle',
            agent_profile_id: 'profile-agy',
            agent_profile: { id: 'profile-agy', name: 'Antigravity', provider: 'antigravity' },
            runtime_options: {},
            settings: { work_mode: 'default', disabled_extension_ids: [] },
          };
          const nativeCapabilities = {
            provider: 'antigravity',
            functions: {
              goal: { supported: false },
              plan: { supported: false },
              compact: { supported: false },
            },
            slash_commands: [],
          };
          return (
            <div style={{ width: 680, margin: '440px auto 24px', padding: 12 }}>
              <ConversationControls
                key="controls:conv-long"
                conversation={chat}
                nativeCapabilities={nativeCapabilities}
                active={false}
                blocked={false}
                onChanged={() => {}}
                onAccepted={() => {}}
                onContext={() => {}}
              >
                {({ slashCommands, slashMenuHeader }) => (
                  <ChatComposer
                    provider="antigravity"
                    active={false}
                    onSend={async () => true}
                    slashCommands={slashCommands}
                    slashMenuHeader={slashMenuHeader}
                  />
                )}
              </ConversationControls>
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' },
  });
  const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;

  const manySkills = Array.from({ length: 30 }, (_, i) => {
    const idx = String(i).padStart(2, '0');
    return {
      id: `skill-${idx}`,
      name: `skill-${idx}`,
      description: `Long list skill ${idx}`,
      source: 'agents',
      source_label: '.agents',
      sources: ['agents'],
      source_labels: ['.agents'],
      source_paths: [`C:\\Users\\demo\\.agents\\skills\\skill-${idx}`],
      project_scoped: false,
    };
  });

  const server = createServer(async (req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
    if (req.url === '/api/v1/rpc') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      if (request.method === 'extensions.slash_skills') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          api_version: '1',
          request_id: request.request_id,
          ok: true,
          data: { skills: manySkills, scanned_sources: ['agents', 'codex', 'claude', 'dsh', 'gemini'] },
        }));
        return;
      }
      if (request.method === 'extensions.preview') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          api_version: '1',
          request_id: request.request_id,
          ok: true,
          data: { snapshot: { extensions: [] }, preview_extensions: [], blocking_issues: [] },
        }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: null }));
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 920, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const textarea = page.locator('textarea.chat-input');
  const menu = page.locator('.chat-slash-menu');
  const tooltip = page.locator('.chat-slash-tooltip');
  await textarea.click();
  await page.keyboard.type('/');
  await menu.waitFor({ state: 'visible' });
  await menu.locator('.chat-slash-name', { hasText: '/skill-00' }).waitFor({ state: 'visible' });
  await tooltip.waitFor({ state: 'visible' });

  // Regression check 1 (Defect 2): Expanding scope drawer while menu is at max-height realigns tooltip to shifted selected row
  await menu.locator('.chat-slash-scope-toggle').click();
  await menu.locator('.chat-slash-scope-drawer').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const sel = document.querySelector('.chat-slash-option[aria-selected="true"]');
    const tip = document.querySelector('.chat-slash-tooltip') as HTMLElement | null;
    if (!sel || !tip || tip.style.visibility !== 'visible') return false;
    const selRect = sel.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const selMid = selRect.top + selRect.height / 2;
    const tipMid = tipRect.top + tipRect.height / 2;
    return Math.abs(selMid - tipMid) <= 6;
  });

  // Regression check 2 (Defect 1): ArrowDown past fold then ArrowUp keeps selected row strictly below scope header and tooltip visible
  for (let i = 0; i < 18; i++) {
    await page.keyboard.press('ArrowDown');
  }
  for (let i = 0; i < 13; i++) {
    await page.keyboard.press('ArrowUp');
  }
  const geometry = await page.evaluate(() => {
    const scope = document.querySelector('.chat-slash-scope')!;
    const options = document.querySelector('.chat-slash-options')!;
    const sel = document.querySelector('.chat-slash-option[aria-selected="true"]')!;
    const tip = document.querySelector('.chat-slash-tooltip') as HTMLElement | null;
    const scopeRect = scope.getBoundingClientRect();
    const optionsRect = options.getBoundingClientRect();
    const selRect = sel.getBoundingClientRect();
    const tipRect = tip?.getBoundingClientRect() ?? null;
    return {
      selectedText: sel.querySelector('.chat-slash-name')?.textContent,
      scopeBottom: scopeRect.bottom,
      optionsTop: optionsRect.top,
      optionsBottom: optionsRect.bottom,
      selTop: selRect.top,
      selBottom: selRect.bottom,
      tipVisible: tip ? tip.style.visibility === 'visible' : false,
      tipMidDelta: tipRect ? Math.abs((selRect.top + selRect.height / 2) - (tipRect.top + tipRect.height / 2)) : 999,
    };
  });
  assert.equal(geometry.selectedText, '/skill-05');
  assert.ok(
    geometry.selTop >= geometry.scopeBottom - 1 && geometry.selTop >= geometry.optionsTop - 1,
    `selected row must stay below scope header: ${JSON.stringify(geometry)}`,
  );
  assert.ok(
    geometry.selBottom <= geometry.optionsBottom + 1,
    `selected row must stay within visible options viewport: ${JSON.stringify(geometry)}`,
  );
  assert.equal(geometry.tipVisible, true, `tooltip must stay visible after ArrowUp: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.tipMidDelta <= 6, `tooltip must stay aligned with selected row: ${JSON.stringify(geometry)}`);
  assert.deepEqual(errors, []);
});
