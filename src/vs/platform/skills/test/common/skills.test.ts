/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isSafeSkillPath, isSkillScript, newSkillId, parseSkillAddress, skillFolderName, SkillSource } from '../../common/skills.js';

suite('CI-210 addresses and names of skills', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const gh = (more: object = {}) => ({ kind: 'github', owner: 'abc', repo: 'skills', ...more });

	test('what a user types or pastes', () => {
		const typed = ['abc/skills', 'https://github.com/abc/skills', 'github.com/abc/skills.git', 'https://github.com/abc/skills/tree/main/pdf?x=1#top', 'https://github.com/abc/skills/blob/main/pdf/SKILL.md', 'abc/skills/pdf',
			'npx skills add abc/skills', 'npx -y skills@latest add https://github.com/abc/skills --skill pdf -a claude-code -y', 'abc/skills@pdf', 'git@github.com:abc/skills.git', 'https://skills.sh/abc/skills/pdf', '~/my skills/', '/tmp/s'];
		assert.deepStrictEqual(typed.map(t => parseSkillAddress(t, '/Users/me')), [
			gh(), gh(), gh(), gh({ tree: 'main/pdf' }), gh({ tree: 'main/pdf' }), gh({ folder: 'pdf' }),
			gh(), gh({ skill: 'pdf' }), gh({ skill: 'pdf' }), gh(), gh({ skill: 'pdf' }), { kind: 'folder', path: '/Users/me/my skills' }, { kind: 'folder', path: '/tmp/s' }]);
	});

	test('anything else is a sentence, and a pasted command is never more than its address', () => {
		for (const wrong of ['', 'skills', 'https://gitlab.com/abc/skills', 'ssh://x/y', 'abc/..', 'npx skills add', 'a b/c d', '-x/y', 'npx skills add ; rm -rf ~']) {
			assert.strictEqual(typeof parseSkillAddress(wrong), 'string', wrong);
		}
		assert.deepStrictEqual(parseSkillAddress('npx skills add abc/skills && rm -rf x'), gh());
	});

	test('folder names: safe ones, and another author gets their own', () => {
		const source: SkillSource = { kind: 'github', owner: 'Abc', repo: 'skills', commit: 'c', path: 'pdf' };
		const taken = (...ids: string[]) => (id: string) => ids.includes(id);
		assert.deepStrictEqual([skillFolderName('../../My PDF!'), skillFolderName('...'), newSkillId('PDF', source, taken()), newSkillId('PDF', source, taken('pdf')), newSkillId('PDF', source, taken('pdf', 'pdf-abc')), newSkillId('PDF', source, taken('pdf', 'pdf-abc', 'pdf-abc-skills')), newSkillId('PDF', { kind: 'folder', path: '/x' }, taken('pdf'))],
			['my-pdf', 'skill', 'pdf', 'pdf-abc', 'pdf-abc-skills', 'pdf-abc-skills-2', 'pdf-local']);
	});

	test('paths that leave the folder; scripts', () => {
		assert.deepStrictEqual(['a/b.md', '../a', 'a/../b', '/a', 'a//b', 'C:/a', 'a\\b', '', 'a/.', 'a\0b'].filter(isSafeSkillPath), ['a/b.md']);
		assert.deepStrictEqual([isSkillScript('a/run.py', false), isSkillScript('run', true), isSkillScript('run', false), isSkillScript('a.md', true)], [true, true, false, false]);
	});
});
