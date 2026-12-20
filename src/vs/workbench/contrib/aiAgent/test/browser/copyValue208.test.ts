/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { TicketCopySourceReader } from '../../../workspacesExplorer/browser/tools/copySourceReader.js';
import { TicketDataEngine } from '../../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { COPY_TOOL_IDS, writesText } from '../../common/agentToolRegistry.js';
import { applyCopyRange, chatMessageText, COPY_GUIDE, CopySource, copyRefsIn, ICopySeenText, isCopyError, parseCopyValue, prepareCopyArgs, replaceRetypedTexts, resolveCopyArgs, withCopyNotes } from '../../common/copyValue.js';
import { parseToolArguments, toolArgsErrorForModel } from '../../common/toolArgs.js';

/*
 * CI-208 (ANYAG-0892): copy and paste for the AI. Every source and part kind, the errors that say what is wrong, the
 * reads with the caller's rules (a refused read stops the call), and the safety net for long retyped texts.
 */
suite('CI-208 copy values', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const DOC = ['# Prompt', '', '## Goal', '', 'Build the Reader card.', 'Step two.', '', '### Details', 'keep this', '', '---', '', '## Rules', '- Only phase 1.', '- End: STOP here.', '', '## Notes', 'x', '## Goal', 'second goal'].join('\n');
	const ok = (r: { text: string } | { error: string }) => { assert.ok(!isCopyError(r), isCopyError(r) ? r.error : ''); return (r as { text: string }).text; };
	const err = (r: object) => { assert.ok(isCopyError(r), 'expected an error'); return (r as { error: string }).error; };

	test('parse: every source, the from_file alias, a path shorthand, and clear mistakes', () => {
		assert.deepStrictEqual(parseCopyValue({ copy: { file: '/p/d.md', from_heading: '## Goal' } }), { source: { kind: 'file', path: '/p/d.md' }, range: { from_heading: '## Goal' } });
		assert.deepStrictEqual(parseCopyValue({ copy: '/p/d.md' }), { source: { kind: 'file', path: '/p/d.md' }, range: {} });
		assert.deepStrictEqual(parseCopyValue({ from_file: '/p/d.md', from_heading: '## Goal', to_heading: '## Rules' }), { source: { kind: 'file', path: '/p/d.md' }, range: { from_heading: '## Goal', to_heading: '## Rules' } });
		assert.deepStrictEqual((parseCopyValue({ copy: { ticket_id: 'X-2', field: 'Description', workspace_id: 'WS' } }) as { source: CopySource }).source, { kind: 'ticket_field', workspace_id: 'WS', ticket_id: 'X-2', field: 'Description' });
		assert.deepStrictEqual((parseCopyValue({ copy: { ticket_id: 'X-2', card: 'Reader', setting: 'goal' } }) as { source: CopySource }).source, { kind: 'card_setting', ticket_id: 'X-2', card: 'Reader', setting: 'goal' });
		assert.deepStrictEqual((parseCopyValue({ copy: { chat_message: 'last_user' } }) as { source: CopySource }).source, { kind: 'chat_message', message: 'last_user' });
		assert.deepStrictEqual((parseCopyValue({ copy: { chat_message: '-1' } }) as { source: CopySource }).source, { kind: 'chat_message', message: -1 });
		assert.deepStrictEqual((parseCopyValue({ copy: { ticket_id: 'X-2', attachment: 'notes.txt' } }) as { source: CopySource }).source, { kind: 'attachment', ticket_id: 'X-2', name: 'notes.txt' });
		assert.deepStrictEqual(parseCopyValue({ copy: { file: '/f', line_start: '2', line_end: 4, start_text: 'a', end_text: 'b', include_end: true, occurrence: 2 } })!, { source: { kind: 'file', path: '/f' }, range: { line_start: 2, line_end: 4, start_text: 'a', end_text: 'b', include_end: true, occurrence: 2 } });
		// not a copy: other objects, a copy key next to others
		assert.strictEqual(parseCopyValue({ copy: { file: '/f' }, other: 1 }), undefined);
		assert.strictEqual(parseCopyValue({ action: 'copy' }), undefined);
		assert.match(err(parseCopyValue({ copy: { file: '/f', from: 'x' } }) as { error: string }), /"from" is not a copy key; a copy takes file, workspace_id/);
		assert.match(err(parseCopyValue({ copy: { ticket_id: 'X-2', card: 'Reader' } }) as { error: string }), /name the setting of the card "Reader"/);
		assert.match(err(parseCopyValue({ copy: { ticket_id: 'X-2' } }) as { error: string }), /say what to copy from ticket X-2/);
		assert.match(err(parseCopyValue({ copy: { line_start: 1 } }) as { error: string }), /a copy needs its source/);
		assert.match(err(parseCopyValue({ copy: { file: '/f', line_start: 0 } }) as { error: string }), /line_start must be a whole number from 1/);
	});

	test('range: whole, headings (to_heading excluded, end of section, closing rule dropped, by title only, occurrence)', () => {
		assert.strictEqual(ok(applyCopyRange(DOC, {})), DOC);
		assert.strictEqual(ok(applyCopyRange(DOC, { from_heading: '## Goal' })), 'Build the Reader card.\nStep two.\n\n### Details\nkeep this');
		assert.strictEqual(ok(applyCopyRange(DOC, { from_heading: 'goal', to_heading: '### Details' })), 'Build the Reader card.\nStep two.');
		assert.strictEqual(ok(applyCopyRange(DOC, { from_heading: '## Goal', occurrence: 2 })), 'second goal');
		assert.strictEqual(ok(applyCopyRange(DOC, { to_heading: '## Goal' })), '# Prompt');
		assert.match(err(applyCopyRange(DOC, { from_heading: '## Plan' }, 'the file "/d.md"')), /the heading "## Plan" is not in the file "\/d\.md"\. Its headings: # Prompt \| ## Goal \| ### Details \| ## Rules \| ## Notes \| ## Goal/);
		assert.match(err(applyCopyRange(DOC, { from_heading: '## Goal', to_heading: '## Plan' })), /the heading "## Plan" is not in the source after "## Goal"\. Its headings:/);
		assert.match(err(applyCopyRange(DOC, { from_heading: '## Rules', occurrence: 2 })), /only 1 time\(s\), not 2/);
	});

	test('range: lines, start / end text (include_end, occurrence), combined; missing markers name near matches and the first lines', () => {
		assert.strictEqual(ok(applyCopyRange(DOC, { line_start: 3, line_end: 6 })), '## Goal\n\nBuild the Reader card.\nStep two.');
		assert.strictEqual(ok(applyCopyRange(DOC, { line_start: 19 })), '## Goal\nsecond goal');
		assert.match(err(applyCopyRange(DOC, { line_start: 99 })), /line_start 99 is past the end: the source has 20 line\(s\)/);
		assert.match(err(applyCopyRange(DOC, { line_start: 5, line_end: 2 })), /line_end 2 is before line_start 5/);
		assert.strictEqual(ok(applyCopyRange(DOC, { start_text: 'Build', end_text: '### Details' })), 'Build the Reader card.\nStep two.\n\n');
		assert.strictEqual(ok(applyCopyRange(DOC, { start_text: '- Only', end_text: 'STOP here.', include_end: true })), '- Only phase 1.\n- End: STOP here.');
		assert.strictEqual(ok(applyCopyRange(DOC, { start_text: '## Goal', occurrence: 2 })), '## Goal\nsecond goal');
		assert.strictEqual(ok(applyCopyRange(DOC, { end_text: '\n## Goal' })), '# Prompt\n');
		// a heading section, then lines of it, then text in that part
		assert.strictEqual(ok(applyCopyRange(DOC, { from_heading: '## Goal', line_start: 2, line_end: 2 })), 'Step two.');
		assert.strictEqual(ok(applyCopyRange(DOC, { from_heading: '## Rules', start_text: 'End', end_text: 'here', include_end: true })), 'End: STOP here');
		const miss = err(applyCopyRange(DOC, { start_text: 'build THE reader' }));
		assert.match(miss, /start_text "build THE reader" is not in the source\. A near match \(other spaces or upper \/ lower case\) is on line 5: "Build the Reader card\."\. It begins with:\n1: # Prompt\n2: \n3: ## Goal/);
		assert.match(err(applyCopyRange(DOC, { start_text: 'Build', end_text: 'nowhere' })), /end_text "nowhere" is not in the source after start_text/);
		assert.match(err(applyCopyRange(DOC, { start_text: '## Rules', occurrence: 3 })), /only 1 time\(s\), not 3/);
	});

	test('chat messages: last user / assistant, numbers from both ends, ids; a missing one lists the messages', () => {
		const msgs = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'second', id: 'm-3' }];
		assert.strictEqual(ok(chatMessageText(msgs, 'last_user')), 'second');
		assert.strictEqual(ok(chatMessageText(msgs, 'user')), 'second');
		assert.strictEqual(ok(chatMessageText(msgs, 'last_assistant')), 'answer');
		assert.strictEqual(ok(chatMessageText(msgs, 1)), 'first');
		assert.strictEqual(ok(chatMessageText(msgs, -2)), 'answer');
		assert.strictEqual(ok(chatMessageText(msgs, 'm-3')), 'second');
		assert.match(err(chatMessageText(msgs, 7)), /this chat has no message 7\. Its messages: 1 \(user\), 2 \(assistant\), 3 \(user\)/);
	});

	test('resolve: every source pasted verbatim (any depth, JSON text values), each source read once; a refused read or a bad part stops the call', async () => {
		const reads: string[] = [];
		const read = async (s: CopySource) => {
			reads.push(JSON.stringify(s));
			switch (s.kind) {
				case 'file': return s.path === '/secret/.env' ? { error: 'Not read: "/secret/.env" looks like a file with secrets' } : s.path.startsWith('/outside') ? { error: 'Not allowed: /outside is not in the folders this AI may use' } : { text: DOC };
				case 'ticket_field': return { text: `field ${s.field} of ${s.ticket_id}` };
				case 'card_setting': return { text: `setting ${s.setting} of ${s.card}` };
				case 'chat_message': return chatMessageText([{ role: 'user', content: 'pasted by the user\nline 2' }], s.message);
				case 'attachment': return { text: `attachment ${s.name}` };
			}
		};
		const args = {
			ticket_id: 'X-1',
			operations: [{ action: 'update', card: 'A', settings: { goal: { copy: { file: '/p/d.md', from_heading: '## Goal' } }, rules: { from_file: '/p/d.md', from_heading: '## Rules' }, max_steps: 5 } }],
			updates: {
				'/Description': { copy: { chat_message: 'last_user' } },
				'/Custom/Notes': { copy: { ticket_id: 'X-2', field: 'Notes' } },
				'/Custom/Goal copy': { copy: { ticket_id: 'X-2', card: 'Reader', setting: 'goal' } },
				'/Custom/Att': { copy: { ticket_id: 'X-2', attachment: 'a.txt' } },
				'/Custom/Agent': JSON.stringify({ agentGoal: { copy: { file: '/p/d.md', line_start: 1, line_end: 1 } } })
			}
		};
		assert.strictEqual(copyRefsIn(args).length, 7);
		const r = await resolveCopyArgs(args, read);
		assert.ok(!isCopyError(r), isCopyError(r) ? r.error : '');
		if (isCopyError(r)) { return; }
		assert.strictEqual(reads.filter(x => x.includes('/p/d.md')).length, 1, 'the file is read once');
		const op = (r.args.operations as { settings: Record<string, unknown> }[])[0].settings;
		assert.strictEqual(op.goal, 'Build the Reader card.\nStep two.\n\n### Details\nkeep this');
		assert.strictEqual(op.rules, '- Only phase 1.\n- End: STOP here.');
		assert.strictEqual(op.max_steps, 5);
		const u = r.args.updates as Record<string, string>;
		assert.strictEqual(u['/Description'], 'pasted by the user\nline 2');
		assert.strictEqual(u['/Custom/Notes'], 'field Notes of X-2');
		assert.strictEqual(u['/Custom/Goal copy'], 'setting goal of Reader');
		assert.strictEqual(u['/Custom/Att'], 'attachment a.txt');
		assert.strictEqual(JSON.parse(u['/Custom/Agent']).agentGoal, '# Prompt');
		assert.deepStrictEqual(r.copied.map(c => c.at), ['operations[0].settings.goal', 'operations[0].settings.rules', 'updates./Description', 'updates./Custom/Notes', 'updates./Custom/Goal copy', 'updates./Custom/Att', 'updates./Custom/Agent.agentGoal']);
		// permissions: the caller's reader refuses; the call is not run and says why
		assert.match(err(await resolveCopyArgs({ content: { copy: { file: '/outside/x.md' } } }, read)), /^Not run: copy from the file "\/outside\/x\.md" \(at content\) could not be read: Not allowed: \/outside is not in the folders this AI may use\. Nothing was changed\.$/);
		assert.match(err(await resolveCopyArgs({ content: { copy: { file: '/secret/.env' } } }, read)), /could not be read: Not read: "\/secret\/\.env" looks like a file with secrets/);
		assert.match(err(await resolveCopyArgs({ body: { copy: { file: '/p/d.md', from_heading: '## Plan' } } }, read)), /^Not run: the copy at body: the heading "## Plan" is not in the file "\/p\/d\.md"\. Its headings:/);
		assert.match(err(await resolveCopyArgs({ body: { copy: { file: '/p/d.md', bogus: 1 } } }, read)), /^Not run: the copy at body: "bogus" is not a copy key/);
		assert.match(err(await resolveCopyArgs({ body: { copy: { chat_message: 9 } } }, read)), /could not be read: this chat has no message 9/);
		// a reader that throws is an error too; no copy: the same object back
		assert.match(err(await resolveCopyArgs({ b: { copy: '/x' } }, async () => { throw new Error('boom'); })), /could not be read: boom/);
		const plain = { a: 'x', b: [1, { c: 2 }] };
		assert.strictEqual((await resolveCopyArgs(plain, read) as { args: unknown }).args, plain);
	});

	test('secret-looking values in a copied text are pasted as ••••, and the model is told', async () => {
		const r = await prepareCopyArgs({ body: { copy: { file: '/p/conf.md' } } }, { read: async () => ({ text: 'use api_key=abcd1234efgh to call' }) });
		assert.ok(!isCopyError(r));
		if (isCopyError(r)) { return; }
		// allow-any-unicode-next-line
		assert.strictEqual(r.args.body, 'use api_key=•••• to call');
		assert.match(r.notes.join(' '), /Secret-looking values .* at body were pasted as/);
	});

	test('safety net: a long text retyped with only white space changed becomes the exact source text; a different one is kept with a note; exact or short texts are left alone', async () => {
		const para = (n: number) => `Paragraph ${n}: the reader card shows a document page by page and keeps the reading position between runs, so the user can continue later.`;
		const source = Array.from({ length: 20 }, (_, i) => para(i)).join('\n\n');
		assert.ok(source.length > 1500);
		const seen: ICopySeenText[] = [{ label: 'the file "/p/doc.md"', text: `# Doc\n\n${source}\n\n## End`, copy: { file: '/p/doc.md' } }];
		// only white space differs (line breaks folded, double spaces)
		const retyped = source.replace(/\n\n/g, '\n').replace(/the user/g, 'the  user').replace(/:/g, ' :');
		const r = replaceRetypedTexts({ ticket_id: 'X-1', updates: { '/Description': retyped, '/Title': 'short' } }, seen);
		assert.strictEqual((r.args.updates as Record<string, string>)['/Description'], source);
		assert.strictEqual((r.args.updates as Record<string, string>)['/Title'], 'short');
		assert.deepStrictEqual(r.replaced.map(x => x.at), ['updates./Description']);
		assert.match(r.notes[0], /^Replaced your retyped text at updates\.\/Description \(\d+ characters\) with an exact copy of the file "\/p\/doc\.md" \(it differed only in spaces \/ line breaks\)\. Next time pass \{"copy":\{"file":"\/p\/doc\.md"\}\}/);
		// inside a JSON text value too
		const j = replaceRetypedTexts({ operations: JSON.stringify([{ settings: { goal: retyped } }]) }, seen);
		assert.strictEqual(JSON.parse(j.args.operations as string)[0].settings.goal, source);
		// changed words: kept as sent, with a note
		const edited = source.replace('Paragraph 3:', 'Section three:').replace('Paragraph 12:', 'Part twelve:');
		const d = replaceRetypedTexts({ content: edited }, seen);
		assert.strictEqual(d.args.content, edited);
		assert.deepStrictEqual(d.replaced, []);
		assert.match(d.notes[0], /^Your text at content \(\d+ characters\) looks retyped from the file "\/p\/doc\.md" but differs from it in places; it was saved as you sent it\. If it should be the same text, pass \{"copy":\{"file":"\/p\/doc\.md"\}\}/);
		// exact already: nothing to do; an unrelated long text: no note
		const same = replaceRetypedTexts({ content: source }, seen);
		assert.deepStrictEqual([same.notes, same.replaced], [[], []]);
		const other = replaceRetypedTexts({ content: 'z'.repeat(2000) }, seen);
		assert.deepStrictEqual(other.notes, []);
		// prepareCopyArgs asks for the seen texts only when there is a long inline text
		let asked = 0;
		await prepareCopyArgs({ a: 'short' }, { read: async () => ({ text: '' }), seen: async () => { asked++; return seen; } });
		assert.strictEqual(asked, 0);
		const p = await prepareCopyArgs({ a: retyped, b: { copy: { file: '/p/doc.md', from_heading: '# Doc', to_heading: '## End' } } }, { read: async () => ({ text: seen[0].text }), seen: async () => { asked++; return seen; } });
		assert.strictEqual(asked, 1);
		assert.ok(!isCopyError(p));
		if (!isCopyError(p)) {
			assert.strictEqual(p.args.a, source);
			assert.strictEqual(p.args.b, source);
			assert.strictEqual(p.replaced.length, 1);
		}
		// the notes reach the model in the tool result
		assert.strictEqual(JSON.parse(withCopyNotes('{"success":true}', ['n1', 'n2'])).copy_note, 'n1 n2');
		assert.strictEqual(withCopyNotes('done', ['n1']), 'done\n\nNote: n1');
		assert.strictEqual(withCopyNotes('done', []), 'done');
	});

	test('the tools that write text take copy (one list for Agent Central and the card); the guide and the cut-off error say copy', () => {
		for (const id of ['anyagent_update_ticket', 'anyagent_create_ticket', 'anyagent_edit_components', 'anyagent_write_file', 'anyagent_edit_file', 'anyagent_memory_write', 'anyagent_save_project_note', 'anyagent_generate_custom_module', 'anyagent_edit_workflow', 'anyagent_operate_ticket_table', 'CREATE_TICKETS']) {
			assert.ok(writesText(id) && COPY_TOOL_IDS.includes(id), id);
		}
		for (const id of ['anyagent_get_ticket_data', 'anyagent_read_file', 'anyagent_delete_ticket', 'anyagent_run_command']) {
			assert.ok(!writesText(id), id);
		}
		assert.match(COPY_GUIDE, /over 1,500 characters .* never retyped/);
		const p = parseToolArguments('{"ticket_id": "X-1", "updates": {"/Description": "very long');
		assert.match(toolArgsErrorForModel('anyagent_update_ticket', p.problem!), /pass a long text with copy instead \(\{"copy": \{"file"/);
	});

	test('ticket sources: a field (standard or card), an AI Agent card\'s goal as its panel shows it, another card\'s setting, a text attachment; secret, binary and missing ones are refused with what exists', async () => {
		const folder = URI.file('/ws/X-2');
		const files = new Map<string, Uint8Array>([
			['/ws/X-2/attachments/notes.txt', VSBuffer.fromString('attached text\nline 2').buffer],
			['/ws/X-2/attachments/pic.png', new Uint8Array([137, 80, 0, 1])],
			['/ws/X-2/attachments/.env', VSBuffer.fromString('A=1').buffer]
		]);
		const engine = {
			getTicketDataForTool: async (_ws: string, ticket: string, path: string) => {
				if (path === '/Description') { return { ticket_id: ticket, value: 'the description' }; }
				if (path === '/Custom/Notes') { return { ticket_id: ticket, value: 'card notes' }; }
				throw new Error(`Field '${path}' does not exist. Readable fields: /Title, /Description, /Custom/Notes`);
			},
			getTicketData: async () => JSON.stringify({ agentInstructions: 'rules from the ticket value' }),
			readTicketCards: async () => ({ ticketId: 'X-2', workspaceId: 'WS', folderUri: folder, fields: [{ id: 'reader', label: 'Reader', type: 'ai_agent', agentGoal: 'the long goal', agentInstructions: 'card rules' }, { id: 'script', label: 'Script', type: 'python', pythonCode: 'print(1)' }] })
		} as unknown as TicketDataEngine;
		const fileService = {
			exists: async (u: URI) => files.has(u.path),
			stat: async (u: URI) => ({ size: files.get(u.path)!.length }),
			readFile: async (u: URI) => ({ value: VSBuffer.wrap(files.get(u.path)!) }),
			resolve: async () => ({ children: [...files.keys()].map(p => ({ name: p.split('/').pop(), isDirectory: false })) })
		} as unknown as IFileService;
		const reader = new TicketCopySourceReader(engine, fileService);
		assert.strictEqual(ok(await reader.read({ kind: 'ticket_field', ticket_id: 'X-2', field: 'Description' })), 'the description');
		assert.strictEqual(ok(await reader.read({ kind: 'ticket_field', ticket_id: 'X-2', field: 'Notes' })), 'card notes');
		assert.match(err(await reader.read({ kind: 'ticket_field', ticket_id: 'X-2', field: 'Nope' })), /Readable fields: \/Title, \/Description, \/Custom\/Notes/);
		assert.strictEqual(ok(await reader.read({ kind: 'card_setting', ticket_id: 'X-2', card: 'reader', setting: 'goal' })), 'the long goal');
		// the ticket value wins over the card, as on the settings panel
		assert.strictEqual(ok(await reader.read({ kind: 'card_setting', ticket_id: 'X-2', card: 'Reader', setting: 'rules' })), 'rules from the ticket value');
		assert.strictEqual(ok(await reader.read({ kind: 'card_setting', ticket_id: 'X-2', card: 'Script', setting: 'pythonCode' })), 'print(1)');
		assert.match(err(await reader.read({ kind: 'card_setting', ticket_id: 'X-2', card: 'Other', setting: 'goal' })), /ticket X-2 has no card "Other"\. Its cards: "Reader" \(reader\), "Script" \(script\)/);
		assert.match(err(await reader.read({ kind: 'card_setting', ticket_id: 'X-2', card: 'Reader', setting: 'plan' })), /the card "Reader" has no setting "plan"\. Its text settings: .*agentGoal/);
		assert.strictEqual(ok(await reader.read({ kind: 'attachment', ticket_id: 'X-2', name: 'notes.txt' })), 'attached text\nline 2');
		assert.match(err(await reader.read({ kind: 'attachment', ticket_id: 'X-2', name: '.env' })), /looks like a file with secrets/);
		assert.match(err(await reader.read({ kind: 'attachment', ticket_id: 'X-2', name: 'pic.png' })), /is not a text file/);
		assert.match(err(await reader.read({ kind: 'attachment', ticket_id: 'X-2', name: 'gone.txt' })), /has no attachment "gone\.txt"\. Its attachments: notes\.txt, pic\.png, \.env/);
		assert.match(err(await reader.read({ kind: 'attachment', ticket_id: 'X-2', name: '../x.txt' })), /not a plain file name/);
	});
});
