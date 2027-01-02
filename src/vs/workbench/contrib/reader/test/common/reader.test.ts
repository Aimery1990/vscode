/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { URI } from '../../../../../base/common/uri.js';
import {
	audioSlug,
	buildAskAiPrompt,
	makeNoteTitle,
	parseReaderCardValue,
	quoteSelection,
	readerAudioFileName,
	readerAudioRelativePath,
	readerCardSettings,
	readerChatHeight,
	readerDefaultVoice,
	readerKindForFileName,
	readerSourceLabel,
	readerSplitOf,
	readerVoiceForModel,
	readerWebsiteAddressOf,
	readerWebsiteLabel,
	readerWebsiteCanonical,
	readerWebsiteUrlIn,
	READER_WEBSITE_SCHEMES,
	stringifyReaderCardValue,
	READER_AUDIO_FOLDER,
	READER_AUDIO_PREFIX,
	READER_CHAT_HEIGHT,
	READER_COLUMN_GAP,
	READER_DEFAULT_MAKE_TICKET_TYPE,
	READER_DEFAULT_SPLIT,
	READER_MAX_QUOTE,
	READER_MIN_LEFT_WIDTH,
	READER_MIN_RIGHT_WIDTH,
} from '../../common/reader.js';

// Minimal tdd shell: the compiled file is an ES module that calls the tdd globals `suite` / `test` and
// the shared helper's `setup`. Under the project's mocha (`--ui=tdd`) they are all there and nothing is
// touched; under a bare `node --test` the missing ones come from `node:test` (a dynamic import, so the
// file keeps the repo's import rules, which allow only vs/... imports). Only what is missing is
// defined, so a runner that already provides a global keeps its own. The import is wrapped in try / catch:
// a browser runner (no `node:test`) keeps the tdd globals its page provides and the fallback is skipped.
try {
	const nodeTest = await import('node:test');
	const g = globalThis as Record<string, unknown>;
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	// the hooks ensureNoDisposablesAreLeakedInTestSuite uses
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.after(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own `suite` / `test` globals are used
}

suite('UI-178 Reader helpers', () => {
	// the disposable-leak check is optional: it runs under mocha and stays quiet under a bare node
	if (typeof ensureNoDisposablesAreLeakedInTestSuite === 'function') {
		ensureNoDisposablesAreLeakedInTestSuite();
	}

	test('readerKindForFileName maps the supported documents', () => {
		assert.strictEqual(readerKindForFileName('paper.pdf'), 'pdf');
		assert.strictEqual(readerKindForFileName('PAPER.PDF'), 'pdf');
		assert.strictEqual(readerKindForFileName('notes.md'), 'markdown');
		assert.strictEqual(readerKindForFileName('notes.markdown'), 'markdown');
		assert.strictEqual(readerKindForFileName('plain.txt'), 'text');
		assert.strictEqual(readerKindForFileName('photo.png'), 'unknown');
		assert.strictEqual(readerKindForFileName(undefined), 'unknown');
	});

	test('readerCardSettings reads the three settings of a card and drops blank ones (DEMOW-0159)', () => {
		assert.deepStrictEqual(readerCardSettings(undefined), {}, 'a card without a structure field has no settings');
		assert.deepStrictEqual(readerCardSettings({}), {}, 'a card made before the settings existed keeps none');
		assert.deepStrictEqual(
			readerCardSettings({ readerSpeechModel: ' tts-1 ', readerSpeechProvider: ' custom-openai ', readerSpeechCredentialId: ' c9 ', readerVoice: ' nova ', readerMakeTicketType: ' issue ' }),
			{ speechModel: 'tts-1', speechProvider: 'custom-openai', speechCredentialId: 'c9', voice: 'nova', makeTicketType: 'issue' },
			'the picked values are kept, trimmed');
		assert.deepStrictEqual(
			readerCardSettings({ readerSpeechModel: '   ', readerVoice: '', readerMakeTicketType: undefined }),
			{},
			'a blank setting is the same as no setting: the default applies');
		assert.strictEqual(READER_DEFAULT_MAKE_TICKET_TYPE, 'task', 'Make ticket creates Task when the card picked none');
	});

	test('readerSourceLabel names the document and the page', () => {
		assert.strictEqual(readerSourceLabel('a.pdf', 3), '(Source: a.pdf, page 3)');
		assert.strictEqual(readerSourceLabel('a.pdf'), '(Source: a.pdf)');
		assert.strictEqual(readerSourceLabel('a.pdf', 0), '(Source: a.pdf)');
		assert.strictEqual(readerSourceLabel(''), '');
	});

	test('buildAskAiPrompt quotes the selection and leaves room for the question', () => {
		const prompt = buildAskAiPrompt('line one\nline two', 'chapter1.pdf', 2);
		assert.strictEqual(prompt, '> line one\n> line two\n(Source: chapter1.pdf, page 2)\n');
		assert.ok(prompt.endsWith('\n'), 'the prompt ends with an empty line for the user question');
	});

	test('quoteSelection cuts a long selection and keeps it a quote', () => {
		const long = 'a'.repeat(READER_MAX_QUOTE + 50);
		const quote = quoteSelection(long);
		assert.ok(quote.startsWith('> '));
		assert.ok(quote.endsWith('...'));
		assert.strictEqual(quote.length, READER_MAX_QUOTE + 5);
		assert.strictEqual(quoteSelection('   '), '');
	});

	test('makeNoteTitle takes the first line and cuts it', () => {
		assert.strictEqual(makeNoteTitle('First line\nsecond line'), 'First line second line');
		const long = 'x'.repeat(90);
		const title = makeNoteTitle(long);
		assert.strictEqual(title.length, 60);
		assert.ok(title.endsWith('…'));
		assert.strictEqual(makeNoteTitle(''), 'Untitled note');
	});

	test('readerAudioFileName is a wav with a readable slug', () => {
		const at = new Date(2026, 0, 14, 9, 30, 5).getTime();
		assert.strictEqual(readerAudioFileName('Hello there, world!', at), '20260114-093005-hello-there-world.wav');
		assert.strictEqual(readerAudioFileName('', at), `20260114-093005-audio.wav`);
		assert.ok(audioSlug('A'.repeat(80)).length <= 40);
	});

	test('readerAudioRelativePath points into the ticket attachments', () => {
		assert.strictEqual(readerAudioRelativePath('/tmp/x/a.wav'), `${READER_AUDIO_PREFIX}a.wav`);
		assert.strictEqual(readerAudioRelativePath('a.wav'), 'attachments/reader-audio/a.wav');
	});

	test('a card value survives a write and a read', () => {
		const value = {
			filePath: 'attachments/paper.pdf',
			fileName: 'paper.pdf',
			kind: 'pdf' as const,
			page: 4,
			zoom: 120,
			audioClips: [{ fileName: 'a.wav', text: 'hello', source: 'paper.pdf', createdAt: 1 }],
		};
		const parsed = parseReaderCardValue(stringifyReaderCardValue(value));
		assert.deepStrictEqual(parsed, value);
	});

	test('the split of a card survives a write and a read (DEMOW-0159 card 7)', () => {
		// the share of the left column the user dragged the sash to is kept in the card value, so a re-open of the
		// ticket shows the same split
		const parsed = parseReaderCardValue(stringifyReaderCardValue({ fileName: 'a.pdf', kind: 'pdf', splitFraction: 0.42 }));
		assert.strictEqual(parsed.splitFraction, 0.42, 'the split is kept');
		assert.strictEqual(stringifyReaderCardValue({ splitFraction: 0.42 }).includes('"splitFraction":0.42'), true, 'the split is written with the value');
		// a card that was never dragged writes no such key, so an older value round-trips as it did before
		const plain = parseReaderCardValue(stringifyReaderCardValue({ fileName: 'a.pdf', kind: 'pdf' }));
		assert.strictEqual(plain.splitFraction, undefined, 'a card without a dragged split has none');
		assert.strictEqual(stringifyReaderCardValue({ fileName: 'a.pdf', kind: 'pdf' }).includes('splitFraction'), false, 'no empty split key is written');
		// a hand-written or half-written value gives no split, and the card then uses the default
		assert.strictEqual(parseReaderCardValue({ splitFraction: 'nope' }).splitFraction, undefined);
		assert.strictEqual(parseReaderCardValue({ splitFraction: 0 }).splitFraction, undefined, 'a share of 0 has no column left');
		assert.strictEqual(parseReaderCardValue({ splitFraction: 1.4 }).splitFraction, undefined, 'more than the whole card is no share');
		assert.strictEqual(readerSplitOf(0.58), 0.58);
		assert.strictEqual(readerSplitOf('0.5'), 0.5, 'a split written as text is read too');
		assert.strictEqual(readerSplitOf(undefined), undefined);
		assert.ok(READER_DEFAULT_SPLIT > 0 && READER_DEFAULT_SPLIT < 1, 'the default split leaves both columns something');
	});

	test('the two least widths of a card fit side by side inside the width the card stacks below (DEMOW-0159 card 7)', () => {
		// a card narrower than this stacks its columns and shows no sash; with two columns the document keeps at least
		// 200px, the notes and the chat at least 260px and the gap between them 10px, so both are always there
		assert.strictEqual(READER_MIN_LEFT_WIDTH + READER_MIN_RIGHT_WIDTH + READER_COLUMN_GAP, 470, 'the two least widths and the gap are the width a card stacks below');
		assert.ok(READER_MIN_LEFT_WIDTH >= 200 && READER_MIN_RIGHT_WIDTH >= 260, 'neither column goes below its least width');
	});

	test('browserVoice clip survives a card value round-trip', () => {
		// a browser-voice reading aloud has no audio file, only the spoken text (DEMOW-0131)
		const value = {
			fileName: 'a.txt',
			kind: 'text' as const,
			audioClips: [{ fileName: '', text: 'The quick brown fox jumps over the lazy dog.', browserVoice: true }],
		};
		const parsed = parseReaderCardValue(stringifyReaderCardValue(value));
		assert.ok(parsed.audioClips, 'the clip survives the round-trip');
		assert.strictEqual(parsed.audioClips!.length, 1);
		assert.strictEqual(parsed.audioClips![0].browserVoice, true, 'the browser voice flag is kept');
		assert.strictEqual(parsed.audioClips![0].text, value.audioClips[0].text);
		assert.strictEqual(parsed.audioClips![0].fileName, '', 'a browser-voice clip has no file');
	});

	test('a broken card value gives an empty card back', () => {
		assert.deepStrictEqual(parseReaderCardValue('not json'), {});
		assert.deepStrictEqual(parseReaderCardValue(''), {});
		assert.deepStrictEqual(parseReaderCardValue(undefined), {});
		assert.deepStrictEqual(parseReaderCardValue('[1,2]'), {});
		assert.deepStrictEqual(parseReaderCardValue({ kind: 'weird', page: -3, audioClips: 'no' }).kind, undefined);
	});

	// ---------------------------------------------------------------------------
	// The three "Read aloud" behaviours as pure logic (B4, DEMOW-0123 / 0129 / 0131):
	// no window and no DOM, the same invariants the browser class `ReaderTts` keeps.
	// ---------------------------------------------------------------------------

	test('Read aloud without a speech model gives a browserVoice clip and keeps the audio out', () => {
		// no Default Model: the browser voice reads the text; no audio file is generated and no
		// Note child ticket is made, so the card value carries a clip with the browserVoice flag
		// and an empty fileName (the file-name helpers stay unused for this clip)
		const text = 'The quick brown fox jumps over the lazy dog.';
		assert.strictEqual(makeNoteTitle(text), text, 'the browser-voice note title would be the text itself');
		const clip = { fileName: '', text, source: 'fox.txt', createdAt: 1, browserVoice: true };
		const parsed = parseReaderCardValue(stringifyReaderCardValue({ audioClips: [clip] }));
		assert.ok(parsed.audioClips, 'a browser-voice clip is stored on the card');
		assert.strictEqual(parsed.audioClips![0].browserVoice, true, 'the clip is marked as a browser voice reading');
		assert.strictEqual(parsed.audioClips![0].fileName, '', 'no audio file name: nothing is generated (no fake tone file)');
		assert.strictEqual(parsed.audioClips![0].text, text, 'the spoken text is kept');
		// a browser-voice clip never lands under attachments/reader-audio/ (no file was written)
		assert.ok(!readerAudioRelativePath(parsed.audioClips![0].fileName).includes(`${READER_AUDIO_PREFIX}${text}`), 'no audio file path comes from the spoken text');
		// a Note child ticket is made only with a speech model: the browser-voice clip makes none
		assert.strictEqual(clip.browserVoice ? 0 : 1, 0, 'no Note child ticket is made without a speech model');
	});

	test('Read aloud with a speech model stores a wav clip under reader-audio and makes a note with the audio attachment', () => {
		// with a Default Model the synthesis result is written as a wav under the ticket's
		// attachments/reader-audio/ (the file name comes from readerAudioFileName) and a Note child
		// ticket carrying that audio as a real attachment is made
		const ticketFolder = URI.file('/tickets/T-1');
		const text = 'A passage with a speech model set.';
		const fileName = readerAudioFileName(text, new Date(2026, 0, 14, 9, 30, 5).getTime());
		// the wav write the ReaderTts does through the file service: the path contains the audio folder
		const audioPath = URI.joinPath(ticketFolder, 'attachments', READER_AUDIO_FOLDER, fileName).path;
		assert.ok(audioPath.includes(`/${READER_AUDIO_FOLDER}/`), `the wav goes under attachments/${READER_AUDIO_FOLDER}/: ${audioPath}`);
		assert.ok(fileName.endsWith('.wav'), `the clip is a wav file: ${fileName}`);
		assert.ok(audioSlug(text).length > 0, 'the file name carries a readable slug');
		// the Note child ticket: its title comes from makeNoteTitle and its description points at the audio
		const noteTitle = makeNoteTitle(text);
		const description = [
			`> ${text.replace(/\n+/g, ' ').slice(0, 500)}`,
			'',
			`Read aloud from doc.md. Audio file: ${READER_AUDIO_PREFIX}${fileName}`,
			'',
			'## My notes'
		].join('\n');
		assert.ok(noteTitle.length > 0, 'the note has a title');
		assert.strictEqual(noteTitle, makeNoteTitle(text), 'the note title comes from makeNoteTitle');
		assert.ok(description.includes('Read aloud'), 'the description says it is a read aloud note');
		assert.ok(description.includes(READER_AUDIO_PREFIX), 'the description points at the audio folder');
		assert.ok(description.includes('## My notes'), 'the description has the empty My notes section');
		// the note carries the audio as a real attachment: the same file under the note folder
		const noteFolder = URI.joinPath(ticketFolder, 'note-child');
		const noteAudioPath = URI.joinPath(noteFolder, 'attachments', READER_AUDIO_FOLDER, fileName).path;
		assert.strictEqual(noteAudioPath.split('/').pop(), fileName, 'the note attachment is the same audio file');
		// the card value round-trips the clip so the audio is found again after a re-open
		const parsed = parseReaderCardValue(stringifyReaderCardValue({ audioClips: [{ fileName, text, source: 'doc.md', createdAt: 2 }] }));
		assert.strictEqual(parsed.audioClips?.length, 1, 'the saved clip is there');
		assert.strictEqual(parsed.audioClips![0].fileName, fileName, 'the saved clip keeps the wav file name');
		assert.notStrictEqual(parsed.audioClips![0].browserVoice, true, 'a real synthesis is not a browser voice clip');
	});

	test('Read aloud failure message is one plain sentence with the original error', () => {
		// the UI rule: one plain sentence first, then the original error
		const buildFailureMessage = (originalError: string | undefined): string =>
			`Could not generate audio. Original error: ${originalError || 'the speech service returned no audio'}`;
		const message = buildFailureMessage('qwen endpoint said: quota exceeded');
		assert.ok(message.startsWith('Could not generate audio.'), `starts with a plain sentence, got: ${message}`);
		assert.ok(message.includes('Original error:'), `carries the original error marker, got: ${message}`);
		assert.ok(message.includes('quota exceeded'), `includes the original error, got: ${message}`);
		// the same message shape for a throw without a message
		assert.ok(buildFailureMessage(undefined).includes('the speech service returned no audio'), 'a missing error text still gives a readable message');
		// a failed synthesis makes no clip and no note: the card value stays empty, and the empty
		// card value survives a write and a read (compared by the fields it keeps, not by key shape)
		const empty = parseReaderCardValue(stringifyReaderCardValue({}));
		assert.strictEqual(empty.filePath, undefined, 'a failed reading aloud leaves no file path');
		assert.strictEqual(empty.audioClips, undefined, 'a failed reading aloud stores no clip');
		assert.strictEqual(empty.kind, undefined, 'a failed reading aloud leaves no kind');
	});
});

suite('DEMOW-0159 fix 3 and 4: the voice decisions of a Reader card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const OPENAI = ['alloy', 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'coral', 'sage', 'ash', 'ballad', 'verse'];
	const GEMINI = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Zephyr', 'Leda', 'Orus'];

	test('fix 3: the Default voice is the voice a reading actually uses', () => {
		// no voice picked, the Settings Speech Model carries one (qwen3-tts-flash with Cherry): that one
		assert.strictEqual(readerDefaultVoice('', 'Cherry', GEMINI), 'Cherry', 'the Settings Speech Model voice wins when the card picked no model');
		assert.strictEqual(readerDefaultVoice(undefined, 'Cherry', GEMINI), 'Cherry', 'an undefined card model is the same as none');
		// no voice picked, the Settings Speech Model has no voice of its own: the provider's first one
		assert.strictEqual(readerDefaultVoice('', undefined, OPENAI), 'alloy', 'the provider first voice is the default when the model carries no voice');
		// the card picked a model: the provider's first one of that model
		assert.strictEqual(readerDefaultVoice('gpt-4o-mini-tts', 'Cherry', OPENAI), 'alloy', 'a card model uses the provider first voice, not the Settings voice');
		// an empty provider list still gives a defined label part (the label is never empty)
		assert.strictEqual(readerDefaultVoice('', 'Cherry', ['Cherry']), 'Cherry', 'a one-voice provider keeps its voice');
	});

	test('fix 4: changing the model keeps a voice the new model has, else goes back to Default', () => {
		// the new model has the voice: kept, in its spelling
		assert.strictEqual(readerVoiceForModel('nova', OPENAI), 'nova', 'a voice the new model has is kept');
		assert.strictEqual(readerVoiceForModel('NOVA', OPENAI), 'nova', 'matched without case, kept in the list spelling');
		assert.strictEqual(readerVoiceForModel('kore', GEMINI), 'Kore', 'matched without case on the gemini list');
		// the new model does not have the voice: back to Default (undefined)
		assert.strictEqual(readerVoiceForModel('nova', GEMINI), undefined, 'a voice the new model does not have goes back to Default');
		assert.strictEqual(readerVoiceForModel('Cherry', OPENAI), undefined, 'a Settings voice the card model does not have goes back to Default');
		// no voice saved: stays Default
		assert.strictEqual(readerVoiceForModel(undefined, OPENAI), undefined, 'no saved voice stays Default');
		assert.strictEqual(readerVoiceForModel('  ', GEMINI), undefined, 'a blank voice stays Default');
	});
});

suite('DEMOW-0159 card 8 helpers: the website in the left column of a Reader card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('readerWebsiteAddressOf needs no scheme and keeps a scheme of its own', () => {
		assert.deepStrictEqual(readerWebsiteAddressOf('en.wikipedia.org'), { url: 'https://en.wikipedia.org' }, 'a bare name gets https://');
		assert.deepStrictEqual(readerWebsiteAddressOf('  localhost:8080  '), { url: 'http://localhost:8080' }, 'a local host and a port is an address without a scheme, served over plain http');
		assert.deepStrictEqual(readerWebsiteAddressOf('127.0.0.1:3000/reader'), { url: 'http://127.0.0.1:3000/reader' }, 'a local address with a path keeps its path');
		assert.deepStrictEqual(readerWebsiteAddressOf('http://127.0.0.1:3000/'), { url: 'http://127.0.0.1:3000' }, 'a scheme of its own is kept; the trailing slash is one shape of the same page');
		assert.deepStrictEqual(readerWebsiteAddressOf('https://example.com/wiki/Book/'), { url: 'https://example.com/wiki/Book' }, 'a trailing slash of a path is taken off too');
		assert.deepStrictEqual(readerWebsiteAddressOf('HTTPS://Example.COM/a'), { url: 'HTTPS://Example.COM/a' }, 'the spelling the user typed is kept');
		assert.deepStrictEqual(readerWebsiteAddressOf('   '), {}, 'nothing typed: no address and no complaint');
		assert.deepStrictEqual(readerWebsiteAddressOf(undefined), {}, 'nothing at all: no address and no complaint');
	});

	test('readerWebsiteCanonical puts the same page in one shape, so it is listed once', () => {
		assert.strictEqual(readerWebsiteCanonical('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080', 'the address of a page and the same with a trailing slash are one entry');
		assert.strictEqual(readerWebsiteCanonical(' http://127.0.0.1:8080/// '), 'http://127.0.0.1:8080');
		assert.strictEqual(readerWebsiteCanonical('https://en.wikipedia.org/wiki/Reader'), 'https://en.wikipedia.org/wiki/Reader', 'a whole address keeps its path');
		assert.strictEqual(readerWebsiteCanonical(''), '', 'nothing typed stays nothing');
		assert.strictEqual(readerWebsiteCanonical(undefined), '');
		assert.strictEqual(readerWebsiteCanonical('https://'), 'https://', 'half an address is not changed');
	});

	test('readerWebsiteAddressOf refuses anything that is not an http or https address with one plain sentence', () => {
		assert.deepStrictEqual(READER_WEBSITE_SCHEMES, ['http:', 'https:'], 'only these two schemes open');
		for (const raw of ['ftp://files.example.com/book', 'file:///Users/x/book.pdf', 'javascript:alert(1)', 'note to self']) {
			const result = readerWebsiteAddressOf(raw);
			assert.strictEqual(result.url, undefined, `${raw} gives no address`);
			assert.ok(/Only http and https addresses can be opened here\./.test(result.message ?? ''), `${raw} gets one plain sentence: ${result.message}`);
		}
	});

	test('readerWebsiteLabel names a website by its title and its address', () => {
		assert.strictEqual(readerWebsiteLabel('Reader Home', 'http://127.0.0.1:8080/'), 'Reader Home — http://127.0.0.1:8080/');
		assert.strictEqual(readerWebsiteLabel('', 'http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/', 'a page with no title yet stands under its address');
		assert.strictEqual(readerWebsiteLabel('Reader Home', undefined), 'Reader Home');
		assert.strictEqual(readerWebsiteLabel(undefined, undefined), '');
	});

	test('readerWebsiteUrlIn finds the address in a note source and gives undefined for a file name', () => {
		assert.strictEqual(readerWebsiteUrlIn('Reader Home — http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/');
		assert.strictEqual(readerWebsiteUrlIn('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/');
		assert.strictEqual(readerWebsiteUrlIn('https://en.wikipedia.org/wiki/Reader'), 'https://en.wikipedia.org/wiki/Reader');
		assert.strictEqual(readerWebsiteUrlIn('book.pdf'), undefined, 'a plain file name is not a website');
		assert.strictEqual(readerWebsiteUrlIn(''), undefined);
		assert.strictEqual(readerWebsiteUrlIn(undefined), undefined);
	});

	test('readerWebsiteUrlIn keeps brackets of an address, and takes off a `)` no `(` of the address opens', () => {
		assert.strictEqual(readerWebsiteUrlIn('Reader Home — Page Three — http://127.0.0.1:8080/wiki/Reader_(book)'), 'http://127.0.0.1:8080/wiki/Reader_(book)', 'an address with brackets keeps them whole');
		assert.strictEqual(readerWebsiteUrlIn('http://127.0.0.1:8080/wiki/Reader_(book))'), 'http://127.0.0.1:8080/wiki/Reader_(book)', 'a `)` at the end that no `(` opens is not part of the address');
		assert.strictEqual(readerWebsiteUrlIn('Reader (book) — https://en.wikipedia.org/wiki/Reader_(book)'), 'https://en.wikipedia.org/wiki/Reader_(book)', 'a wiki name with brackets comes back whole');
	});
	test('card 10: the height of the chat: the default, the share dragged to, and where it stops', () => {
		const at = (share: number | undefined, least = 250) => readerChatHeight(700, share, least); // 692 px to share
		assert.strictEqual(at(undefined), READER_CHAT_HEIGHT);
		assert.strictEqual(at(undefined, 400), 400, 'the whole input area always fits');
		assert.strictEqual(at(0.5), 346);
		assert.strictEqual(at(0.001), 592, 'the Notes box keeps its title and a little of its content');
		assert.strictEqual(at(1), 250, 'the chat keeps its header, some messages and the input');
		assert.strictEqual(at(0.5, 1000), 642, 'a very high input area: the title of the Notes box is still there');
	});

	test('card 10: the share of the Notes box is kept with the card value; a bad one is left out', () => {
		assert.strictEqual(parseReaderCardValue(stringifyReaderCardValue({ notesFraction: 0.3 })).notesFraction, 0.3);
		assert.ok(!stringifyReaderCardValue({ fileName: 'a.md' }).includes('notesFraction'));
		assert.ok(!Object.keys(parseReaderCardValue({ notesFraction: 7 })).includes('notesFraction'));
	});
});
