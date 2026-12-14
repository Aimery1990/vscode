/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { locateTicketFieldSpans, parseTicketChangeRecords, ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { decodeTicketFieldText, encodeTicketFieldText, parseTicketFieldReference } from '../../common/ticketFieldStore.js';
import { ticketFieldValueForFile } from '../../common/ticketFieldReferences.js';
import { parseTicketMdValues } from '../../common/ticketCustomValues.js';
import { parseTicketMdForTools } from '../../common/ticketMdToolParse.js';
import { readTicketStatus } from '../../common/workspaceLifecycle.js';
import { writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { readTicketFileResolved, resolveTicketFieldValue } from '../../browser/ticketFieldFiles.js';

/*
 * CI-158 (ANYAG-0697): a multi-line Markdown value (`---` rules, `#` headings, tables, code fences, emoji) written as a
 * component value of ticket.md is stored completely in its field file and reads back byte for byte; ticket.md keeps
 * its structure. Before, the writer put the value as raw lines: the value was cut at its first `---` and the rest
 * became `## ...` sections of ticket.md (twice, with a second copy under the template field's id).
 */

/** The ~10k character SRS of the CI-158 report, shaped like the AI Prompt output that broke DEMOW-0025. */
export function nastySrs(sections = 12): string {
	const parts = [
		'# \u{1F4C4} 《My Web Application》需求规格分析文档',
		'',
		'| 文档版本 | V1.0 |',
		'| :--- | :--- |',
		'| 状态 | ✅ 已评审 / \u{1F504} 待确认 |',
		'',
		'---',
	];
	for (let i = 1; i <= sections; i++) {
		parts.push('', `## ${i}. Section ${i} 文档概述`, `Text of section ${i} with **bold** and \`code\`. ${'Lorem ipsum dolor sit amet. '.repeat(20)}`, '',
			'### Table', '| Role | Name |', '| :--- | :--- |', '| PM | |', '',
			'- **Status**: Blocked', '  - **Nested Key**: not a field', '',
			'```ts', 'const x = "---";', '## not a heading in code', '```', '', '---');
	}
	parts.push('', '## \u{1F4DD} 审批与确认', '> \u{1F4CC} **说明**: end of document', '');
	return parts.join('\n');
}

const HEAD = '# T-1\n\n## Overview\n\n- **Workspace ID**: WS-0000\n- **Ticket ID**: WS-0001\n- **Ticket Type**: spec\n\n### Profile Data\n- **Created By**: User\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: .agents/entity_type/spec.yaml\n- **Self Defined Data Value**:\n';
const TAIL = '\n- **Current AI Agent**: None\n- **Status**: In Progress\n- **Priority**: High\n\n### Link\n- **Link To**: None\n- **Linked By**: None\n';

/** A ticket.md as the app's writers build it: each value through {@link ticketFieldValueForFile}. */
function ticketMd(values: Record<string, string>): string {
	return HEAD + Object.entries(values).map(([k, v]) => `  - **${k}**: ${ticketFieldValueForFile('ticket.md', v)}\n`).join('') + TAIL;
}

suite('CI-158 multi-line Markdown component values round trip through ticket.md', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.from({ scheme: Schemas.inMemory, path: '/ws/WS-0001' });
	const agents = URI.joinPath(ticket, '.agents');
	const ticketUri = URI.joinPath(agents, 'ticket.md');

	setup(() => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const raw = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
	const lineOf = (text: string, key: string) => text.split('\n').find(l => l.startsWith(`  - **${key}**:`));
	const refOf = (text: string, key: string) => parseTicketFieldReference(lineOf(text, key)?.slice(`  - **${key}**:`.length));

	/** Writes the values and checks: each multi-line value is in its own field file, byte for byte; ticket.md is intact. */
	async function writeAndCheck(values: Record<string, string>): Promise<string> {
		await writeTicketFile(fileService, ticketUri, ticketMd(values), 'Workflow');
		const stored = await raw(ticketUri);
		for (const [k, v] of Object.entries(values)) {
			if (/[\r\n]/.test(v)) {
				const ref = refOf(stored, k);
				assert.ok(ref, `"${k}" is a reference: ${lineOf(stored, k)}`);
				assert.strictEqual(await raw(URI.joinPath(ticket, ref!.path)), v, `field file of "${k}" equals the value exactly`);
				assert.strictEqual(ref!.chars, v.length);
				assert.strictEqual(await resolveTicketFieldValue(fileService, ticket, lineOf(stored, k)!.slice(`  - **${k}**: `.length)), v);
			}
		}
		// ticket.md structure: only the template's values, no spilled lines, no `@text:` left in the file
		const spans = locateTicketFieldSpans('ticket.md', stored).filter(s => s.id.startsWith('custom:'));
		assert.deepStrictEqual(spans.map(s => s.label).sort(), Object.keys(values).sort());
		assert.ok(!stored.includes('@text:'), 'the exact one line form is never persisted');
		assert.ok(!/^## (?!Overview)/m.test(stored), `no spilled sections: ${stored}`);
		assert.ok(!/^---/m.test(stored), 'no spilled rules');
		assert.strictEqual(readTicketStatus(stored), 'In Progress');
		// readers that need full values (ticket page, ticket data tools / AnyAgent Web) get them exactly
		const exact = await readTicketFileResolved(fileService, ticketUri, { form: 'exact' });
		assert.deepStrictEqual(parseTicketMdValues(exact).custom, values);
		assert.deepStrictEqual(parseTicketMdForTools(exact).selfDefinedData, values);
		// line based readers keep the structure
		const flat = await readTicketFileResolved(fileService, ticketUri);
		assert.strictEqual(readTicketStatus(flat), 'In Progress');
		assert.ok(!/^## (?!Overview)/m.test(flat));
		return stored;
	}

	test('a 10k character SRS (rules, headings, tables, code fence, emoji) plus a second value', async () => {
		const srs = nastySrs();
		assert.ok(srs.length > 9000, `${srs.length}`);
		await writeAndCheck({ 'Spec Type': 'Requirements Analysis', 'Specification Content': srs });
	});

	test('short multi-line values: trailing newline, CRLF, leading spaces, a `- **Key**:` first line, U+2028, a value that looks like the one line form', async () => {
		await writeAndCheck({
			'A': '---\nonly a rule above\n',
			'B': 'line 1\r\nline 2\r\n',
			'C': '   indented\n\tand tab\n\n',
			'D': '- **Status**: Done\n## heading',
			'E': 'page text\nnext',
			'F': `${encodeTicketFieldText('x\ny')}\nsecond line`,
			'G': 'plain one line value',
		});
	});

	test('a one line value that looks like the exact form is kept as that text', async () => {
		const literal = '@text:"hello"';
		await writeAndCheck({ 'Literal': literal });
		assert.strictEqual(decodeTicketFieldText(ticketFieldValueForFile('ticket.md', literal)), literal);
		const exact = await readTicketFileResolved(fileService, ticketUri, { form: 'exact' });
		assert.strictEqual(parseTicketMdValues(exact).custom['Literal'], literal);
	});

	test('writing the exact read back unchanged keeps the field file and records no change; a changed value rewrites it exactly', async () => {
		const srs = nastySrs(4);
		await writeAndCheck({ 'Spec Type': 'Requirements Analysis', 'Specification Content': srs });
		const before = await raw(ticketUri);
		const ref = refOf(before, 'Specification Content')!;
		// the ticket page reads the exact form and writes its values back (no change)
		const exact = await readTicketFileResolved(fileService, ticketUri, { form: 'exact' });
		await writeTicketFile(fileService, ticketUri, exact, 'User');
		assert.strictEqual(await raw(ticketUri), before);
		// an edit of the Markdown value
		const edited = srs.replace('## 2. Section 2', '## 2. Section 2 (edited)\n\n---\n');
		await writeTicketFile(fileService, ticketUri, ticketMd({ 'Spec Type': 'Requirements Analysis', 'Specification Content': edited }), 'User');
		const after = await raw(ticketUri);
		assert.strictEqual(refOf(after, 'Specification Content')!.path, ref.path, 'same field file');
		assert.strictEqual(await raw(URI.joinPath(ticket, ref.path)), edited);
		const logs = await fileService.resolve(URI.joinPath(agents, 'Worklogs'));
		const recs = [];
		for (const c of logs.children || []) {
			recs.push(...parseTicketChangeRecords(await raw(c.resource)));
		}
		assert.ok(recs.some(r => r.field === 'custom:Specification Content'), 'the edit is recorded');
	});

	test('a raw multi-line value written by an old writer is still cut (why writers must use ticketFieldValueForFile)', async () => {
		// documents the root cause: the span of a raw value ends at its first `---`
		const text = HEAD + `  - **Specification Content**: ${nastySrs(1)}\n` + TAIL;
		const span = locateTicketFieldSpans('ticket.md', text).find(s => s.label === 'Specification Content');
		assert.ok(span && !span.value.includes('Section 1'));
	});
});
