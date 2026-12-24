/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';
import { accShortenedHint } from '../../browser/componentCardStyles.js';
import { renderComponentOutputView } from '../../browser/componentOutputView.js';
import { IOutputFormatHost, markdownElement, OutputFormatView, plainOutput } from '../../browser/outputFormatView.js';
import { createPromptChatElements, promptRoundPlace, renderPromptChat } from '../../browser/promptChatView.js';
import { buildComponentOutputModel } from '../../common/componentOutputModel.js';

/* UI-217: an AI's output as formatted Markdown: what is drawn, that nothing in it runs, the button of each answer, live text. */

const all = (el: Element): Element[] => Array.from(el.children).flatMap(c => [c, ...all(c)]);
const tags = (el: Element, tag: string) => all(el).filter(e => e.tagName === tag.toUpperCase());

suite('UI-217 formatted output', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	class Host implements IOutputFormatHost {
		readonly formatted = new Set<string>();
		readonly opened: string[] = [];
		isFormatted(answer: string) { return this.formatted.has(answer); }
		setFormatted(answer: string, formatted: boolean) { if (formatted) { this.formatted.add(answer); } else { this.formatted.delete(answer); } }
		openLink(url: string) { this.opened.push(url); }
	}
	let mounted: HTMLElement[] = [];
	const mount = () => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		mounted.push(el);
		return el;
	};
	teardown(() => {
		mounted.forEach(el => el.remove());
		mounted = [];
	});
	const hidden = (view: OutputFormatView) => view.button.classList.contains('acc-hidden');
	const label = (view: OutputFormatView) => view.button.textContent;

	test('every Markdown part is drawn; single line breaks stay', () => {
		const el = markdownElement('# H\n\nline one\nline **two**\n\n- a\n- b\n\n3. c\n4. d\n\n| x | y |\n|---|--:|\n| 1<br>2 | 3 |\n\n```js\nlet a = "<b>";\n```\n\n> q\n\n[site](https://example.com/a?b=1&c=2)');
		assert.deepStrictEqual(['h1', 'strong', 'ul', 'ol', 'table', 'pre', 'blockquote', 'a'].filter(t => tags(el, t).length !== 1), []);
		assert.strictEqual(tags(el, 'br').length, 2);
		assert.strictEqual(tags(el, 'ol')[0].getAttribute('start'), '3');
		assert.strictEqual(tags(el, 'td')[1].getAttribute('align'), 'right');
		assert.strictEqual(tags(el, 'pre')[0].textContent?.trim(), 'let a = "<b>";');
		assert.strictEqual((tags(el, 'a')[0] as HTMLElement).dataset.href, 'https://example.com/a?b=1&c=2');
		assert.ok(el.classList.contains('rendered-markdown'));
	});

	test('bold next to Chinese text', () => {
		const strong = (md: string) => tags(markdownElement(md), 'strong').map(e => e.textContent);
		assert.deepStrictEqual(strong('这是**重点：**内容'), ['重点：']);
		assert.deepStrictEqual(strong('他说**“你好”**然后走了，**再见**。'), ['“你好”', '再见']);
		assert.deepStrictEqual(strong('**a** and **b**'), ['a', 'b']);
		assert.deepStrictEqual(strong('`**重点：**内容`'), []);
	});

	test('nothing in the text runs or loads', () => {
		const evil = [
			'<script>window.x217 = 1</script>', '<img src="https://example.com/a.png" onerror="window.x217 = 1">', 'a <img src=x onerror=alert(1)> b',
			'<kbd><img src="https://example.com/b.png" title=">"', '<pre>&lt;x <img\nsrc=https://example.com/c.png onerror=alert(1)>', '<iframe src="https://example.com"></iframe>', '<a href="command:x">x</a>',
			'[run](command:workbench.action.quit)', '[js](javascript:alert(1))', '[js](JaVaScRiPt:alert(1))', '[file](file:///etc/passwd)', '[data](data:text/html,x)',
			'![pic](https://example.com/d.png)', '![pic](x.png)', '[![badge](https://example.com/e.png)](https://example.com)', '![x](data:image/png;base64,AAAA)',
			'<svg onload=alert(1)></svg>', '<style>*{display:none}</style>', '<video src="https://example.com/v.mp4" autoplay></video>', '<input type="text" value="x"> <button>b</button>', '$(sync~spin)'
		];
		for (const md of [...evil, evil.join('\n\n')]) {
			const el = markdownElement(md);
			const bad = all(el).filter(e => /^(script|img|iframe|svg|style|video|audio|source|button|object|embed|form|link)$/i.test(e.tagName) || Array.from(e.attributes).some(a => /^on|^src|^style$/i.test(a.name)));
			assert.deepStrictEqual(bad.map(e => e.outerHTML), [], md);
			assert.deepStrictEqual(tags(el, 'a').map(a => (a as HTMLElement).dataset.href ?? '').filter(href => !/^(https?:|mailto:)/.test(href)), [], md);
			assert.strictEqual(tags(el, 'input').filter(i => i.getAttribute('type') !== 'checkbox').length, 0, md);
		}
		// what was written is still readable
		assert.ok(markdownElement('<script>a()</script>').textContent?.includes('<script>a()</script>'));
		assert.ok(markdownElement('use <div> here').textContent?.includes('use <div> here'));
		assert.strictEqual(tags(markdownElement('![my pic](https://example.com/d.png)'), 'a')[0].textContent, 'Image: my pic');
		assert.strictEqual(tags(markdownElement('[run](command:x)'), 'a').length, 0);
		assert.strictEqual(Reflect.get(mainWindow, 'x217'), undefined);
	});

	test('the button: only with Markdown, plain text first; the choice is kept per answer; the original text stays', () => {
		const host = new Host();
		const view = new OutputFormatView(host, 'card-1#0');
		const box = mount();
		assert.strictEqual(hidden(view), true);
		view.show(box, plainOutput('just text'));
		assert.strictEqual(hidden(view), true);
		assert.strictEqual(box.innerHTML, 'just text');
		view.show(box, plainOutput('{"a": "**b**"}'));
		assert.strictEqual(hidden(view), true);
		view.show(box, plainOutput('**b**\nnext'));
		assert.strictEqual(hidden(view), false);
		assert.strictEqual(label(view), 'Formatted');
		assert.strictEqual(box.innerHTML, '**b**\nnext');
		view.button.click();
		assert.strictEqual(label(view), 'Plain text');
		assert.strictEqual(tags(box, 'strong').length, 1);
		assert.ok(box.classList.contains('acc-output-formatted'));
		// drawn anew (the saved value is trimmed), and another round with the same text
		const again = new OutputFormatView(host, 'card-1#0');
		const box2 = mount();
		again.show(box2, plainOutput('**b**\nnext\n'));
		assert.strictEqual(tags(box2, 'strong').length, 1);
		const other = new OutputFormatView(host, 'card-1#1');
		const box3 = mount();
		other.show(box3, plainOutput('**b**\nnext'));
		assert.strictEqual(box3.innerHTML, '**b**\nnext');
		again.button.click();
		assert.strictEqual(box2.innerHTML, '**b**\nnext\n');
		assert.strictEqual(host.formatted.size, 0);
		// a new answer starts as plain text
		again.button.click();
		again.show(box2, plainOutput('**new**'));
		assert.strictEqual(box2.innerHTML, '**new**');
		assert.strictEqual(label(again), 'Formatted');
		// a progress text takes the box over
		again.release(box2);
		assert.strictEqual(hidden(again), true);
	});

	test('links open through the page, only by a click', () => {
		const host = new Host();
		const view = new OutputFormatView(host, 'c');
		const box = mount();
		view.show(box, plainOutput('[a](https://example.com/x) ![p](https://example.com/p.png) **b**'));
		view.show(box, plainOutput('[a](https://example.com/x) ![p](https://example.com/p.png) **c**'));
		view.button.click();
		assert.deepStrictEqual(host.opened, []);
		(tags(box, 'a')[0] as HTMLElement).click();
		(tags(box, 'a')[1] as HTMLElement).click();
		(tags(box, 'strong')[0] as HTMLElement).click();
		assert.deepStrictEqual(host.opened, ['https://example.com/x', 'https://example.com/p.png']);
	});

	test('a long text: shortened with the hint in both views', () => {
		const view = new OutputFormatView(undefined, 'c');
		const box = mount();
		const hint = accShortenedHint();
		const text = `# A\n\n${'| a | b |\n|---|---|\n'}${'| one | two |\n'.repeat(3000)}\nEND`;
		view.show(box, plainOutput(text, hint));
		view.button.click();
		assert.ok(!hint.classList.contains('acc-hidden'));
		assert.ok(tags(box, 'tr').length > 1000 && tags(box, 'tr').every(tr => tr.children.length === 2));
		assert.ok(box.textContent?.trim().endsWith('…') && !box.textContent.includes('END'));
		view.button.click();
		assert.ok(!hint.classList.contains('acc-hidden') && !box.textContent?.includes('END'));
		view.show(box, plainOutput('**short**', hint));
		assert.ok(hint.classList.contains('acc-hidden'));
	});

	test('text being written: plain, no button; the text that is there stays (selection)', () => {
		const view = new OutputFormatView(new Host(), 'c');
		const box = mount();
		view.show(box, { text: '# Title\n\nFirst', live: true });
		const node = box.firstChild!;
		mainWindow.getSelection()?.selectAllChildren(box);
		view.show(box, { text: '# Title\n\nFirst **part**\n\n- one\n- two', live: true });
		assert.strictEqual(box.firstChild, node);
		assert.strictEqual(box.innerHTML, '# Title\n\nFirst **part**\n\n- one\n- two');
		assert.ok(mainWindow.getSelection()?.toString().startsWith('# Title'));
		assert.strictEqual(hidden(view), true);
		view.show(box, { text: '# Title\n\nFirst **part**\n\n- one\n- two' });
		assert.strictEqual(hidden(view), false);
	});

	test('the conversation: every answer with Markdown has its own button; a new round keeps the choices; copies exact', () => {
		const host = new Host();
		const els = createPromptChatElements();
		const copied: string[] = [];
		const actions = { send() { }, startOver() { }, fix() { }, copy: (t: string) => { copied.push(t); } };
		const turns = [{ user: 'Give **me** a list', answer: '- a\n- b' }, { user: 'Bold', answer: '**c**  \n' }, { user: 'Plain', answer: 'no marks' }, { user: 'Again', answer: '- a\n- b' }];
		const draw = (n: number, pending?: string) => renderPromptChat(els, { turns: turns.slice(0, n), hasAnswer: true, pending }, actions, { host, card: 'c' });
		const answers = () => Array.from(els.list.children).filter(e => e.classList.contains('prompt-chat-msg-ai') && !e.classList.contains('prompt-chat-msg-waiting'));
		const btn = (i: number) => all(answers()[i]).find(e => e.classList.contains('acc-output-format')) as HTMLElement;
		const state = () => answers().map(e => all(e).some(x => x.classList.contains('acc-output-formatted')));
		draw(3);
		assert.deepStrictEqual(state(), [false, false, false]);
		assert.deepStrictEqual([0, 1, 2].map(i => btn(i).classList.contains('acc-hidden')), [false, false, true]);
		btn(0).click();
		assert.deepStrictEqual(state(), [true, false, false]);
		assert.strictEqual(tags(els.list, 'li').length, 2);
		draw(3, 'next');
		draw(4);
		assert.deepStrictEqual(state(), [true, false, false, false]);
		btn(3).click();
		btn(0).click();
		assert.deepStrictEqual(state(), [false, false, false, true]);
		assert.ok(all(answers()[0]).some(e => e.innerHTML === '- a\n- b'));
		tags(els.list, 'button').filter(b => b.classList.contains('prompt-chat-copy-btn')).forEach(b => (b as HTMLElement).click());
		assert.deepStrictEqual(copied, turns.flatMap(t => [t.user, t.answer]));
		// the output box of a card with one answer is round 0
		btn(0).click();
		const box = mount();
		new OutputFormatView(host, promptRoundPlace('c', 0)).show(box, plainOutput('- a\n- b'));
		assert.strictEqual(tags(box, 'li').length, 2);
	});

	test('the shared Output area: only where the page asks for it', () => {
		const el = mount();
		const model = buildComponentOutputModel({ ticketValue: '# A\n\n- b\n- c' }, 'ticket');
		renderComponentOutputView(el, model, { onCopy() { } });
		assert.strictEqual(tags(el, 'li').length, 0);
		const copied: string[] = [];
		renderComponentOutputView(el, model, { onCopy: t => { copied.push(t); }, format: { host: new Host(), card: 'c' } });
		assert.strictEqual(tags(el, 'li').length, 0);
		(all(el).find(e => e.classList.contains('acc-output-format')) as HTMLElement).click();
		assert.strictEqual(tags(el, 'li').length, 2);
		(all(el).find(e => e.classList.contains('component-output-copy')) as HTMLElement).click();
		assert.deepStrictEqual(copied, ['# A\n\n- b\n- c']);
	});

	test('the AI Agent answer: formatted, links to steps work in both views, Copy exact', () => {
		const el = mount();
		const host = new Host();
		const output = '## Result\n\n**Done**: two things\nNot fixed: step 2 failed\n\nStep 1 of my text';
		const record = {
			stopReason: 'done', output, steps: 2, toolCalls: 2, durationMs: 1000, usage: { input: 1, output: 1, total: 2 }, trace: [], notices: [], model: 'm',
			intent: { items: [{ id: 'i1', text: 'Fix it', state: 'met' }], steps: [{ no: 1, item: 'i1', tool: 'a', at: 1 }, { no: 2, item: 'i1', tool: 'b', at: 2 }], ended: true }
		} as unknown as IAiAgentRunRecord;
		const copied: string[] = [];
		renderAiAgentRunView(el, { running: false, maxSteps: 0, trace: [], notices: [], record, format: { host, card: 'c' } }, t => { copied.push(t); });
		const box = () => all(el).find(e => e.classList.contains('ai-agent-answer')) as HTMLElement;
		const toggle = () => (all(el).find(e => e.classList.contains('acc-output-format')) as HTMLElement).click();
		const linked = () => all(box()).filter(e => e.classList.contains('intent-step-link')).map(e => e.textContent);
		assert.strictEqual(box().textContent, output);
		const plainLinks = linked();
		toggle();
		assert.strictEqual(tags(box(), 'h2').length, 1);
		assert.strictEqual(tags(box(), 'strong').length, 1);
		(all(el).find(e => e.classList.contains('ai-agent-copy-answer')) as HTMLElement).click();
		assert.deepStrictEqual(copied, [output]);
		assert.deepStrictEqual(linked(), plainLinks);
		toggle();
		assert.strictEqual(box().textContent, output);
		// JSON answers as before
		const json = mount();
		renderAiAgentRunView(json, { running: false, maxSteps: 0, trace: [], notices: [], record: { ...record, output: { a: '**b**' } } as unknown as IAiAgentRunRecord }, () => { });
		assert.strictEqual(tags(json, 'strong').length, 0);
		assert.ok(all(json).some(e => e.classList.contains('acc-output-format') && e.classList.contains('acc-hidden')));
	});
});
