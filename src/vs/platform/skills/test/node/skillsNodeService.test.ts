/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { ZipFile } from 'yazl';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { IRequestContext, IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { NullLogService } from '../../../log/common/log.js';
import { IRequestService } from '../../../request/common/request.js';
import { ISkillPick, ISkillsFound, SKILL_LIMITS } from '../../common/skills.js';
import { SkillsNodeService } from '../../node/skillsNodeService.js';

type Files = Record<string, string | Buffer | { readonly text: string; readonly mode: number }>;

function zipOf(files: Files): Promise<Buffer> {
	const zip = new ZipFile();
	for (const [name, f] of Object.entries(files)) {
		const plain = typeof f === 'string' || Buffer.isBuffer(f);
		zip.addBuffer(Buffer.from(plain ? f : f.text), `repo-abc/${name}`, plain ? undefined : { mode: f.mode });
	}
	zip.end();
	return new Promise((done, failed) => {
		const chunks: Buffer[] = [];
		zip.outputStream.on('data', c => chunks.push(Buffer.from(c))).on('end', () => done(Buffer.concat(chunks))).on('error', failed);
	});
}

const skill = (name: string, body = 'Do it.') => `---\nname: ${name}\ndescription: About ${name}\n---\n${body}\n`;

suite('CI-210 downloading and storing skills', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string;
	let asked: string[];
	const commits = new Map<string, Buffer>();
	let refs: Record<string, string>;
	const c1 = '1'.repeat(40);
	const c2 = '2'.repeat(40);

	const service = () => disposables.add(new SkillsNodeService({}, new class extends mock<IRequestService>() {
		override async request(options: IRequestOptions): Promise<IRequestContext> {
			asked.push(options.url!);
			const answer = (statusCode: number, body: Buffer | string = '') => ({ res: { headers: {}, statusCode }, stream: bufferToStream(VSBuffer.wrap(Buffer.from(body))) });
			if (options.url!.includes('/private.git/')) {
				return answer(401);
			}
			if (options.url!.includes('/info/refs')) {
				return answer(200, `001e# service=git-upload-pack\n0000${Object.entries(refs).map(([name, commit], i) => `003f${commit} ${name}${i ? '' : '\0multi_ack symref=HEAD:refs/heads/main agent=git'}\n`).join('')}0000`);
			}
			const zip = commits.get(options.url!.split('/').pop()!);
			return zip ? answer(200, zip) : answer(404);
		}
	}, new NullLogService()));

	const repo = { kind: 'github', owner: 'abc', repo: 'repo' } as const;
	const pick = (found: ISkillsFound, ...paths: string[]): ISkillPick[] => found.skills.filter(s => !paths.length || paths.includes(s.path)).map(s => ({ path: s.path, record: { name: /name: (.+)/.exec(s.text)?.[1] ?? 'none', description: '' } }));
	const stages = () => fs.readdir(join(root, '.downloads')).catch(() => []);

	setup(async () => {
		root = getRandomTestPath(tmpdir(), 'ci210', 'skills');
		await fs.mkdir(root, { recursive: true });
		asked = [];
		commits.clear();
		refs = { HEAD: c1, 'refs/heads/main': c1, 'refs/heads/feature/x': c2, 'refs/tags/v1': '3'.repeat(40), 'refs/tags/v1^{}': c2 };
	});
	teardown(() => fs.rm(root, { recursive: true, force: true }));

	test('found, installed with its files unchanged, listed, removed', async () => {
		commits.set(c1, await zipOf({
			'LICENSE': 'MIT License\n', 'README.md': 'x', 'skills/pdf/SKILL.md': skill('pdf'), 'skills/pdf/scripts/run': { text: '#!/bin/sh\necho hi', mode: 0o100755 }, 'skills/pdf/agents/openai.yaml': 'interface:\n  display_name: PDF',
			'skills/pdf/examples/inner/SKILL.md': skill('inner'), 'skills/docx/skill.md': skill('docx')
		}));
		const s = service();
		const found = await s.look(root, repo);
		assert.deepStrictEqual(asked, ['https://github.com/abc/repo.git/info/refs?service=git-upload-pack', `https://codeload.github.com/abc/repo/zip/${c1}`]);
		assert.deepStrictEqual(found.skills.map(k => [k.path, k.files.map(f => `${f.path}${f.script ? '*' : ''}`), k.source, !!k.openai]), [
			['skills/docx', ['SKILL.md'], { ...repo, ref: 'main', commit: c1, path: 'skills/docx' }, false],
			['skills/pdf', ['SKILL.md', 'agents/openai.yaml', 'examples/inner/SKILL.md', 'scripts/run*'], { ...repo, ref: 'main', commit: c1, path: 'skills/pdf' }, true]]);
		assert.strictEqual(found.license, 'MIT License\n');
		assert.deepStrictEqual(await s.list(root), []);

		await s.install(root, found.stage, pick(found, 'skills/pdf'));
		await s.drop(root, found.stage);
		assert.deepStrictEqual((await s.list(root)).map(r => [r.id, r.files, r.scripts]), [['pdf', 4, 1]]);
		assert.strictEqual(await fs.readFile(join(root, 'pdf/SKILL.md'), 'utf8'), skill('pdf'));
		assert.strictEqual((await fs.stat(join(root, 'pdf/scripts/run'))).mode & 0o111, 0o111);
		assert.deepStrictEqual(await stages(), []);

		await s.remove(root, 'pdf');
		assert.deepStrictEqual([await s.list(root), await fs.readdir(root)], [[], ['.downloads', 'skills.json']]);
		await assert.rejects(s.remove(root, '../x'), /not installed/);
	});

	test('branches with a slash, tags of their own, a fixed commit, a folder', async () => {
		commits.set(c2, await zipOf({ 'a/SKILL.md': skill('a'), 'b/SKILL.md': skill('b') }));
		const s = service();
		const at = async (tree: string) => (await s.look(root, { ...repo, tree })).skills.map(k => k.source);
		assert.deepStrictEqual([await at('feature/x/a'), await at('v1/b'), await at(`${c2}/a`)], [
			[{ ...repo, ref: 'feature/x', commit: c2, path: 'a' }], [{ ...repo, ref: 'v1', commit: c2, path: 'b' }], [{ ...repo, commit: c2, path: 'a' }]]);
		await assert.rejects(s.look(root, { ...repo, tree: 'nope' }), /no branch or tag nope/);
		await assert.rejects(s.look(root, { ...repo, repo: 'private' }), /no public repository/);
	});

	test('a path that leads out of the folder: nothing is written', async () => {
		for (const evil of ['../../evil.txt', '/etc/evil.txt.', 'x/../../evil.tx', 'a\\..\\..\\ev.txt']) {
			const good = 'a/' + 'z'.repeat(evil.length - 2);
			const zip = (await zipOf({ 'a/SKILL.md': skill('a'), [good]: 'x' })).toString('latin1').replaceAll(good, evil);
			commits.set(c1, Buffer.from(zip, 'latin1'));
			await assert.rejects(service().look(root, repo), /Nothing was added/, evil);
			assert.deepStrictEqual(await stages(), []);
		}
		assert.deepStrictEqual((await fs.readdir(join(root, '..'))).filter(n => n.includes('ev')), []);
	});

	test('links, git data and hooks stay out', async () => {
		commits.set(c1, await zipOf({ 'a/SKILL.md': skill('a'), 'a/secrets': { text: '/etc/passwd', mode: 0o120777 }, 'a/.git/hooks/post-checkout': { text: '#!/bin/sh', mode: 0o100755 }, 'a/.GIT/config': 'x' }));
		const found = await service().look(root, repo);
		assert.deepStrictEqual([found.skills[0].files.map(f => f.path), found.leftOut], [['SKILL.md'], ['a: 1 link to another place was left out.']]);
	});

	test('too large, a SKILL.md that is huge, two files with one name: left out with a reason, the others stay', async () => {
		commits.set(c1, await zipOf({
			'big/SKILL.md': skill('big'), 'big/data.bin': Buffer.alloc(SKILL_LIMITS.skillBytes), 'good/SKILL.md': skill('good'),
			'text/SKILL.md': skill('text', 'x'.repeat(SKILL_LIMITS.skillText)), 'twice/SKILL.md': skill('twice'), 'twice/Run.py': '1', 'twice/run.PY': '2'
		}));
		const found = await service().look(root, repo);
		assert.deepStrictEqual(found.skills.map(k => k.path), ['good']);
		assert.deepStrictEqual(found.leftOut.map(l => l.split(':')[0]), ['big was left out', 'text was left out', 'twice was left out']);
	});

	test('a zip that says a smaller size than it has, a damaged one, one without skills', async () => {
		const zip = await zipOf({ 'a/SKILL.md': skill('a'), 'a/bomb': Buffer.alloc(100_000) });
		const size = Buffer.alloc(4);
		size.writeUInt32LE(100_000);
		const lie = Buffer.from([10, 0, 0, 0]);
		commits.set(c1, Buffer.from(zip.toString('latin1').replaceAll(size.toString('latin1'), lie.toString('latin1')), 'latin1'));
		await assert.rejects(service().look(root, repo));
		commits.set(c1, Buffer.from('no zip at all'));
		await assert.rejects(service().look(root, repo), /damaged/);
		commits.set(c1, await zipOf({ 'README.md': 'x' }));
		await assert.rejects(service().look(root, repo), /There is no skill here/);
		assert.deepStrictEqual(await stages(), []);
	});

	test('two authors with one name; a folder put there by hand is not touched; the same skill again replaces itself', async () => {
		commits.set(c1, await zipOf({ 'a/SKILL.md': skill('pdf') }));
		await fs.mkdir(join(root, 'mine'));
		await fs.writeFile(join(root, 'mine/note'), 'x');
		const s = service();
		const add = async (owner: string) => { const f = await s.look(root, { ...repo, owner }); return (await s.install(root, f.stage, pick(f))).map(r => r.id); };
		assert.deepStrictEqual([await add('abc'), await add('def'), await add('abc')], [['pdf'], ['pdf-def'], ['pdf']]);
		commits.set(c1, await zipOf({ 'a/SKILL.md': skill('mine') }));
		assert.deepStrictEqual(await add('ghi'), ['mine-ghi']);
		assert.strictEqual(await fs.readFile(join(root, 'mine/note'), 'utf8'), 'x');
		assert.strictEqual((await s.list(root)).length, 3);
	});

	test('an update: what changed is known before, and nothing is replaced until it is installed', async () => {
		commits.set(c1, await zipOf({ 'a/SKILL.md': skill('a'), 'a/old.md': '1', 'a/same.md': '1' }));
		const s = service();
		const first = await s.look(root, repo);
		await s.install(root, first.stage, pick(first));
		refs['refs/heads/main'] = refs.HEAD = c2;
		commits.set(c2, await zipOf({ 'a/SKILL.md': skill('a', 'Other.'), 'a/new.py': '1', 'a/same.md': '1' }));
		assert.strictEqual(await s.commitOf('abc', 'repo', 'main'), c2);
		const next = await s.look(root, { ...repo, tree: 'main/a' });
		assert.deepStrictEqual(await s.changes(root, 'a', next.skills[0].folder), [{ path: 'SKILL.md', change: 'changed' }, { path: 'new.py', change: 'added' }, { path: 'old.md', change: 'removed' }]);
		assert.strictEqual(await fs.readFile(join(root, 'a/SKILL.md'), 'utf8'), skill('a'));
		await s.install(root, next.stage, [{ ...pick(next)[0], replaces: 'a' }]);
		assert.deepStrictEqual([await fs.readFile(join(root, 'a/SKILL.md'), 'utf8'), (await s.files(root, 'a')).map(f => f.path), (await s.list(root)).map(r => r.source)], [skill('a', 'Other.'), ['SKILL.md', 'new.py', 'same.md'], [next.skills[0].source]]);
		await assert.rejects(s.changes(root, 'a', '/etc'), /no longer there/);
	});

	test('what the user allowed: stays with an update, ends with the skill', async () => {
		commits.set(c1, await zipOf({ 'a/SKILL.md': skill('a'), 'b/SKILL.md': skill('b') }));
		const s = service();
		const add = async (more = {}) => { const f = await s.look(root, repo); await s.install(root, f.stage, pick(f).map(p => ({ ...p, ...more }))); };
		const allowed = async () => Object.fromEntries((await s.list(root)).map(r => [r.id, r.allowed]));
		await add();
		await s.allow(root, [{ id: 'a', place: 'chat:1', allow: true }, { id: 'a', place: 'chat:1', allow: true }, { id: 'a', allow: true }, { id: 'b', place: 'card:x', allow: true }, { id: 'none', allow: true }]);
		assert.deepStrictEqual(await allowed(), { a: { places: ['chat:1'], always: true }, b: { places: ['card:x'] } });
		await add();
		await s.allow(root, [{ id: 'b', place: 'card:x', allow: false }]);
		assert.deepStrictEqual(await allowed(), { a: { places: ['chat:1'], always: true }, b: { places: [] } });
		await s.allow(root, [{ id: 'a', allow: false }]);
		assert.strictEqual((await allowed()).a, undefined);
		await s.allow(root, [{ id: 'a', allow: true }]);
		await s.remove(root, 'a');
		await add();
		assert.strictEqual((await allowed()).a, undefined);
	});

	test('a folder of this computer: copied, links not followed; a damaged list is an error and is kept', async () => {
		const from = join(root, 'from');
		await fs.mkdir(join(from, 'one'), { recursive: true });
		await fs.writeFile(join(from, 'one/SKILL.md'), 'no header at all');
		await fs.symlink('/etc/hosts', join(from, 'one/hosts'));
		const s = service();
		const found = await s.look(root, { kind: 'folder', path: from });
		assert.deepStrictEqual(found.skills.map(k => [k.path, k.files.map(f => f.path), k.source, k.text]), [['one', ['SKILL.md'], { kind: 'folder', path: join(from, 'one') }, 'no header at all']]);
		await fs.writeFile(join(root, 'skills.json'), '[{');
		await assert.rejects(s.list(root));
		await assert.rejects(s.install(root, found.stage, pick(found)));
		assert.strictEqual(await fs.readFile(join(root, 'skills.json'), 'utf8'), '[{');
		await assert.rejects(s.look(root, { kind: 'folder', path: join(root, 'none') }), /There is no folder/);
	});
});
