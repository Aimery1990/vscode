/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { readDocxText, readPdf, textOfContentStream } from '../../common/quizDocuments.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { addQuizMaterialFile, cardMaterial, generateQuizQuestions, inflateRaw, inflateZlib, IQuizEnv, QUIZ_NO_SPEECH_MODEL, regenerateQuizQuestion, scoreOpenAnswerWithAi, splitSections } from '../../browser/quizEngine.js';

const enc = (s: string) => new Uint8Array(Array.from(s, c => c.charCodeAt(0) & 0xff));

async function deflate(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) { out.set(p, o); o += p.length; }
	return out;
}

/** A small two-page PDF: page 1 Flate text + a JPEG image, page 2 plain text. */
async function makePdf(): Promise<Uint8Array> {
	const page1 = await deflate(enc('BT /F1 12 Tf 72 720 Td (Hello page one) Tj 0 -14 Td [(Second) -300 (line)] TJ ET'));
	const page2 = enc('BT (Page two \\(text\\)) Tj ET');
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
	const objs: Uint8Array[] = [
		enc('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
		enc('2 0 obj\n<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>\nendobj\n'),
		enc('3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /XObject << /Im1 7 0 R >> >> >>\nendobj\n'),
		concat([enc(`4 0 obj\n<< /Length ${page1.length} /Filter /FlateDecode >>\nstream\n`), page1, enc('\nendstream\nendobj\n')]),
		enc('5 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>\nendobj\n'),
		concat([enc(`6 0 obj\n<< /Length ${page2.length} >>\nstream\n`), page2, enc('\nendstream\nendobj\n')]),
		concat([enc(`7 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`), jpeg, enc('\nendstream\nendobj\n')])
	];
	return concat([enc('%PDF-1.4\n'), ...objs, enc('trailer\n<< /Root 1 0 R >>\n%%EOF\n')]);
}

/** A .docx-like zip with word/document.xml stored (method 0). */
function makeDocx(xml: string): Uint8Array {
	const name = enc('word/document.xml');
	const data = new TextEncoder().encode(xml);
	const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
	const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
	const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)]);
	const cdOffset = local.length + name.length + data.length;
	const central = new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0)]);
	const cdSize = central.length + name.length;
	const eocd = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1), ...u32(cdSize), ...u32(cdOffset), ...u16(0)]);
	return concat([local, name, data, central, name, eocd]);
}

function fakeEnv(answers: string[], calls: { prompt: string; system?: string }[]): IQuizEnv {
	const credentialService = {
		getDefaultModel: () => ({ providerId: 'fake-provider', modelId: 'fake-model' }),
		executePrompt: async (_model: string, prompt: string, system?: string) => {
			calls.push({ prompt, system });
			const text = answers.shift();
			return text === undefined ? { success: false, error: 'no more answers' } : { success: true, text };
		}
	} as unknown as IAgentCredentialService;
	return { fileService: {} as IFileService, credentialService };
}

suite('quizEngine (CI-220)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('PDF: pages in page-tree order, Flate text, TJ spacing, escapes, JPEG images', async () => {
		const pages = await readPdf(await makePdf(), inflateZlib);
		assert.strictEqual(pages.length, 2);
		assert.strictEqual(pages[0].text, 'Hello page one\nSecond line');
		assert.strictEqual(pages[1].text, 'Page two (text)');
		assert.strictEqual(pages[0].images.length, 1);
		assert.deepStrictEqual(Array.from(pages[0].images[0].bytes.slice(0, 2)), [0xff, 0xd8]);
		assert.strictEqual(pages[1].images.length, 0);
		await assert.rejects(readPdf(enc('hello'), inflateZlib), /not a PDF/);
		assert.strictEqual(textOfContentStream('BT (a) Tj T* (b) \' ET'), 'a\nb');
	});

	test('DOCX: paragraphs as lines, entities decoded', async () => {
		const xml = '<w:document><w:body><w:p><w:r><w:t>First &amp; one</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p></w:body></w:document>';
		assert.strictEqual(await readDocxText(makeDocx(xml), inflateRaw), 'First & one\nSecond');
	});

	test('material of other cards and Markdown sections', () => {
		assert.deepStrictEqual(cardMaterial({ label: 'V', type: 'voice_note', value: JSON.stringify({ voiceTranscript: 'I said this' }) }), { text: 'I said this', kind: 'card' });
		assert.deepStrictEqual(cardMaterial({ label: 'P', type: 'media_player', value: JSON.stringify({ mediaFilePath: 'attachments/talk.mp4', mediaKind: 'video' }) }), { file: 'attachments/talk.mp4', kind: 'video' });
		assert.strictEqual(cardMaterial({ label: 'Q', type: 'quiz', value: '{}' }), undefined);
		assert.strictEqual(cardMaterial({ label: 'Short', type: 'text', value: 'hi' }), undefined, 'too short to be material');
		assert.deepStrictEqual(splitSections('# One\nA\n## Two\nB').map(s => s.location), ['section "One"', 'section "Two"']);
	});

	test('AI questions: strict JSON, one retry with the problems, source check, ids and "Generated by AI"', async () => {
		const calls: { prompt: string; system?: string }[] = [];
		const env = fakeEnv([
			'{"questions":[{"type":"single","stem":"Boiling point?","options":["90","100"]}]}',
			'{"questions":[{"type":"single","stem":"Boiling point?","options":[{"id":"a","content":"90"},{"id":"b","content":"100","correct":true}],"source":{"material":"Pasted text","quote":"Water boils at 100 degrees"}},{"type":"fill","stem":"Ice is less ___ than water.","blanks":[{"accepted":["dense"]}],"source":{"material":"Pasted text","quote":"the moon is made of cheese"}}]}'
		], calls);
		const docs = [{ name: 'Pasted text', sections: [{ location: '', text: 'Water boils at 100 degrees. Ice is less dense than water.' }] }];
		const res = await generateQuizQuestions(env, { quizGenerate: { counts: { single: 1, fill: 1 } } }, docs, ['q1']);
		assert.strictEqual(calls.length, 2, 'one retry');
		assert.match(calls[1].prompt, /could not be used/);
		assert.match(calls[1].prompt, /exactly 1 correct/);
		assert.match(calls[0].prompt, /1 x "single", 1 x "fill"/);
		assert.deepStrictEqual(res.questions.map(q => q.id), ['q2', 'q3'], 'ids do not clash with existing ones');
		assert.deepStrictEqual(res.questions.map(q => q.check), ['ok', 'quote-not-found']);
		assert.deepStrictEqual(res.questions[0].generatedBy?.model, 'fake-model');
		assert.strictEqual(res.calls, 2);
	});

	test('AI questions: two invalid answers -> a plain error with the problems; no model -> plain error', async () => {
		const env = fakeEnv(['nonsense', 'still nonsense'], []);
		const docs = [{ name: 'Pasted text', sections: [{ location: '', text: 'Some text here.' }] }];
		await assert.rejects(generateQuizQuestions(env, { quizGenerate: { counts: { single: 1 } } }, docs, []), /no usable questions\. Original problems: .*no JSON/);
		await assert.rejects(generateQuizQuestions({ fileService: {} as IFileService }, { quizGenerate: { counts: { single: 1 } } }, docs, []), /No model to use/);
		await assert.rejects(generateQuizQuestions(env, { quizGenerate: { counts: {} } }, docs, []), /at least one/);
	});

	test('AI score of a written answer (fake model), retried once when unreadable', async () => {
		const calls: { prompt: string; system?: string }[] = [];
		const env = fakeEnv(['I think it is good', '{"score": 3, "feedback": "Name the hydrogen bonds."}'], calls);
		const r = await scoreOpenAnswerWithAi(env, {}, { id: 'q5', type: 'open', stem: [{ type: 'text', text: 'Why does ice float?' }], points: 4, keyPoints: ['less dense'] }, 'It is lighter');
		assert.deepStrictEqual(r, { score: 3, feedback: 'Name the hydrogen bonds.', scoredBy: 'fake-provider / fake-model' });
		assert.match(calls[0].prompt, /Key points:\n1\. less dense/);
	});

	test('CI-229: instructions reach Make questions and Regenerate; the AI note comes back', async () => {
		const calls: { prompt: string; system?: string }[] = [];
		const q = '{"type":"single","stem":"A tenant pays on day 5. What applies?","options":[{"id":"a","content":"Clause 3","correct":true},{"id":"b","content":"Nothing"}],"source":{"material":"Pasted text","quote":"rent on the first day"}}';
		const env = fakeEnv([`{"questions":[${q},${q}],"note":"Made 2 scenario questions as asked."}`, `{"questions":[${q}],"note":"Kept it a scenario question."}`], calls);
		const docs = [{ name: 'Pasted text', sections: [{ location: '', text: 'Clause 3: the tenant pays rent on the first day.' }] }];
		const config = { quizGenerate: { counts: { single: 1 } }, quizInstructions: 'Scenario questions only.' };
		const res = await generateQuizQuestions(env, config, docs, []);
		assert.match(calls[0].prompt, /INSTRUCTIONS FROM THE QUIZ AUTHOR[^\n]*\nScenario questions only\./);
		assert.deepStrictEqual(res.notes, ['Made 2 scenario questions as asked.']);
		assert.strictEqual(res.questions.length, 2, 'the questions the instructions asked for are kept');
		const regen = await regenerateQuizQuestion(env, config, docs, res.questions[0], [res.questions[1]], 'shorter');
		assert.match(calls[1].prompt, /Scenario questions only\./);
		assert.match(calls[1].prompt, /shorter/);
		assert.strictEqual(regen.aiNote, 'Kept it a scenario question.');
	});

	test('CI-298: listening questions use the Speech Model; none set: no request, one message, the questions stay', async () => {
		const q = (n: number) => `{"type":"single","stem":"Question ${n}?","options":[{"id":"a","content":"1","correct":true},{"id":"b","content":"2"}],"source":{"material":"Pasted text","quote":"Water boils"},"tts":"Listen ${n}"}`;
		const docs = [{ name: 'Pasted text', sections: [{ location: '', text: 'Water boils at 100 degrees.' }] }];
		const run = async (speech: object | undefined, reply: object) => {
			const spoken: object[] = [];
			const env = fakeEnv([`{"questions":[${q(1)},${q(2)}]}`], []);
			Object.assign(env.credentialService!, { getSpeechModel: () => speech, synthesizeSpeech: async (o: object) => { spoken.push(o); return reply; } });
			const fileService = { exists: async () => false, createFolder: async () => ({}), writeFile: async (_u: URI, _b: VSBuffer) => ({}) } as unknown as IFileService;
			const res = await generateQuizQuestions({ ...env, fileService, mediaRoot: URI.file('/t') } as IQuizEnv, { quizGenerate: { counts: { single: 2 } } }, docs, []);
			return { spoken, res };
		};
		const none = await run(undefined, {});
		assert.deepStrictEqual([none.spoken.length, none.res.problems, none.res.questions.length], [0, [QUIZ_NO_SPEECH_MODEL], 2]);
		assert.match(QUIZ_NO_SPEECH_MODEL, /Settings > AI LLM Providers > Speech Model/);
		const ok = await run({ providerId: 'aliyun', modelId: 'qwen-s', credentialId: 'cred-s', voice: 'Serena' }, { success: true, audioBuffer: new Uint8Array([1]), format: 'wav' });
		assert.deepStrictEqual(ok.spoken[0], { text: 'Listen 1', providerId: 'aliyun', credentialId: 'cred-s', modelId: 'qwen-s', voice: 'Serena', format: 'wav' });
		assert.deepStrictEqual([ok.spoken.length, ok.res.problems, ok.res.questions[0].stem[0].type], [2, [], 'audio']);
		const wrong = await run({ providerId: 'openai', modelId: 'x' }, { success: false, error: 'no such model' });
		assert.strictEqual(wrong.res.problems.length, 2);
		assert.match(wrong.res.problems[0], /^Question q1: Could not make the audio\. Original error: no such model$/);
	});

	test('CI-317: files that can not be read, and templates, are refused before anything is written', async () => {
		const env = { ...fakeEnv([], []), ticketFolder: URI.file('/ws/T-1') };
		await assert.rejects(addQuizMaterialFile(env, 'tool.zip', new Uint8Array(1)), /"tool\.zip" can not be used as material/);
		await assert.rejects(addQuizMaterialFile({ ...env, ticketFolder: undefined }, 'a.pdf', new Uint8Array(1)), /not in a template/);
	});
});
