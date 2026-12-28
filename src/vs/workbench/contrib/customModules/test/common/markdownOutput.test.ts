/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isMarkdownText, markdownForDisplay, unwrapMarkdownFence } from '../../common/markdownOutput.js';

/* UI-217: when an AI's output counts as Markdown. The web has the same cases (test/markdownOutput217.test.mjs). */

const MARKDOWN: Record<string, string> = {
	heading: '# Report\n\nAll good.',
	'heading, text right under it': '# 报告\n今天的结果很好。',
	'small heading': 'Intro\n## Part one\nText',
	'heading only': '### Done',
	bold: 'The answer is **42**.',
	'bold in Chinese': '这是**重点：**内容',
	'bullet list': 'You need:\n- eggs\n- milk',
	'star list': '* one\n* two',
	'nested list': '- one\n  - two',
	'numbered list': '1. First\n2. Second',
	'numbered list with text between': '1. First\nmore about it\n\n2. Second',
	table: '| Name | Age |\n|---|---:|\n| Ann | 3 |',
	'table without outer bars': 'Name | Age\n--- | ---\nAnn | 3',
	'code block': 'Run this:\n```bash\nnpm test\n```',
	'code block, end missing': 'Run this:\n```python\nprint(1)',
	'text and a JSON block': 'Here it is:\n```json\n{"a": 1}\n```',
	'a JSON block and text': '```json\n{"a": 1}\n```\nHope it helps',
	'two JSON blocks': '```json\n1\n```\n```json\n2\n```',
	'a block of another language': '```js\nlet a;\n```',
	quote: 'He said:\n\n> never again',
	link: 'See [the docs](https://example.com/a_b).',
	'wrapped in a markdown block': '```markdown\nJust text\n```',
	'tasks': '- [x] build\n- [ ] ship',
	'heading and commands': '## Setup\n\nInstall it first.\n\nnpm install\n\nThen open the page and log in with your account.'
};

const PLAIN: Record<string, string> = {
	empty: '',
	sentence: 'Hello from the model.',
	paragraphs: 'One line.\nAnother line.\n\nA third.',
	'a lone dash': '-',
	'a lone star': '*',
	'one dash line': '- maybe later',
	'one numbered line': '1. only this',
	'number sign': '#1 is the winner\n#2 is next',
	'hash tag': '#release today',
	'snake case': 'use my_long_variable_name and __init__ here',
	'stars in maths': '2 * 3 * 4 = 24 and 2 ** 3 ** 2',
	'kwargs': 'call f(*args, **kwargs) or g(**a, **b)',
	glob: 'src/**/test/**/*.ts',
	'SQL comment': '-- the newest rows\nSELECT * FROM t;\n-- done\nSELECT 1;',
	'Python with comments': '# load the data\n\nimport json\nx = json.loads(s)\nprint(x)',
	'shell script': '#!/bin/sh\n# install\n\nnpm install',
	'settings file': '# database\nDB_HOST=localhost\nDB_PORT=5432',
	YAML: 'name: demo\nsteps:\n  - build\n  - test',
	diff: '--- a/x.txt\n+++ b/x.txt\n@@ -1,2 +1,2 @@\n- old one\n- old two\n+ new',
	JSON: '{"text": "**bold** and\\n- a\\n- b"}',
	'only a JSON block': '```json\n{"a": "**b**"}\n```\n',
	'only a JSON block, end missing': '```json\n{"a": "**b**"',
	'JSON list': '[\n  "**a**",\n  "# b"\n]',
	'JSON cut off': '{"text": "**bold**", "more": [1, 2',
	'JSON lines': '{"a": "**x**"}\n{"a": "**y**"}',
	'number list': '[1, 2, 3]',
	HTML: '<!DOCTYPE html>\n<html><body>**x**</body></html>',
	'psql table': ' id | name\n----+------\n  1 | Ann',
	'dashes between lines': 'one\n---\ntwo',
	'pipes': 'a | b | c',
	masked: 'password ****** ok ****',
	'comparison': 'x > 5 and y < 3',
	'array index': 'a[0](1) and b[1](2)',
	'inline code word': 'Use the `name` column.'
};

suite('UI-217 Markdown in an output', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Markdown is found', () => {
		assert.deepStrictEqual(Object.entries(MARKDOWN).filter(([, t]) => !isMarkdownText(t)).map(([n]) => n), []);
	});

	test('ordinary text, code and JSON are not Markdown', () => {
		assert.deepStrictEqual(Object.entries(PLAIN).filter(([, t]) => isMarkdownText(t)).map(([n]) => n), []);
		assert.strictEqual(isMarkdownText(undefined), false);
	});

	test('Windows line ends', () => {
		assert.ok(isMarkdownText('| a | b |\r\n|---|---|\r\n| 1 | 2 |'));
		assert.strictEqual(unwrapMarkdownFence('```markdown\r\n# A\r\n```\r\n'), '# A');
	});

	test('a text wrapped in one markdown block: its inside', () => {
		assert.strictEqual(unwrapMarkdownFence('```markdown\n# A\n\ntext\n```'), '# A\n\ntext');
		assert.strictEqual(unwrapMarkdownFence('\n```md\n# A\n```js\nlet a;\n```\nend\n```\n'), '# A\n```js\nlet a;\n```\nend');
		assert.strictEqual(unwrapMarkdownFence('````markdown\n```\ncode\n```\n````'), '```\ncode\n```');
		// being written: the end is missing
		assert.strictEqual(unwrapMarkdownFence('```markdown\n# A\n- b'), '# A\n- b');
		assert.strictEqual(unwrapMarkdownFence('```markdown\n# A\n```js\nlet a;'), '# A\n```js\nlet a;');
		// text after the block, another language, no wrapper
		assert.strictEqual(unwrapMarkdownFence('```markdown\n# A\n```\nHope it helps'), undefined);
		assert.strictEqual(unwrapMarkdownFence('```js\nlet a;\n```'), undefined);
		assert.strictEqual(unwrapMarkdownFence('# A'), undefined);
	});

	test('a long text is cut between lines; a cut code block is closed, a table keeps whole rows', () => {
		assert.deepStrictEqual(markdownForDisplay('# A', 100), { markdown: '# A', shortened: false });
		const code = markdownForDisplay(`# A\n\n\`\`\`js\n${'let a = 1;\n'.repeat(50)}\`\`\`\nend`, 200);
		assert.ok(code.shortened);
		assert.ok(code.markdown.endsWith('let a = 1;\n```\n\n…'), code.markdown.slice(-40));
		const table = markdownForDisplay(`| a | b |\n|---|---|\n${'| one | two |\n'.repeat(50)}`, 200);
		assert.ok(table.markdown.endsWith('| one | two |\n\n…'), table.markdown.slice(-40));
		// never a table's head without the line under it
		const head = `${'word '.repeat(20)}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n${'x'.repeat(200)}`;
		const cut = markdownForDisplay(head, head.indexOf('|---') + 3);
		assert.ok(!cut.markdown.includes('| a | b |'), cut.markdown);
		// one very long line
		const line = markdownForDisplay(`**a** ${'word '.repeat(100)}`, 200);
		assert.ok(line.markdown.endsWith('word\n\n…') && line.markdown.length <= 210, line.markdown.slice(-30));
		assert.strictEqual(markdownForDisplay(`\`\`\`markdown\n# A\n\n${'text\n'.repeat(100)}\`\`\``, 100).markdown.startsWith('# A'), true);
	});

	test('a very long text is looked at quickly', () => {
		const texts = ['a '.repeat(600_000), '*'.repeat(300_000), '[a]('.repeat(100_000), '```x`\n'.repeat(5000), '| '.repeat(100_000), 'import '.repeat(50_000), '- a\n'.repeat(100_000)];
		const start = Date.now();
		texts.forEach(t => isMarkdownText(t));
		assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
	});
});
