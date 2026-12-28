/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isThatPicture, mostPictures, openedOnScreen, openShowsTheUser, pathOfPicture, pictureArea, picturesNamedIn, pictureTypeOf } from '../../common/pictures.js';

suite('AI-35 pictures for the model', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the kind of a picture comes from its bytes, not from its name', () => {
		const bytes = (...parts: (string | number)[]) => new Uint8Array(parts.flatMap(p => typeof p === 'number' ? [p] : [...p].map(c => c.charCodeAt(0))));
		assert.deepStrictEqual([
			bytes(0x89, 'PNG\r\n', 0x1A, '\n'), bytes(0xFF, 0xD8, 0xFF, 0xE0), bytes('GIF89a'), bytes('RIFF', 0, 0, 0, 0, 'WEBP'),
			bytes('RIFF', 0, 0, 0, 0, 'WAVE'), bytes('<svg>'), bytes('PNG'), bytes()
		].map(pictureTypeOf), ['image/png', 'image/jpeg', 'image/gif', 'image/webp', undefined, undefined, undefined, undefined]);
	});

	test('the pictures a text names', () => {
		const cases: [string, string[]][] = [
			['Open out/shots/dark.png and light.PNG: the button is grey.', ['out/shots/dark.png', 'light.PNG']],
			['"My shots/a b.jpg" shows the page', ['My shots/a b.jpg']],
			['`C:\\work\\a.webp`, ~/x/y.gif, ~/x/y.gif', ['C:\\work\\a.webp', '~/x/y.gif']],
			['see https://a.org/logo.png or the .png files, a pngs.txt', []],
			// allow-any-unicode-next-line
			['截图 shot-1.png 里按钮是红色', ['shot-1.png']]
		];
		assert.deepStrictEqual(cases.map(([text]) => picturesNamedIn(text)), cases.map(([, names]) => names));
	});

	test('which picture a name means: the end of the path, whole folder names', () => {
		const is = (path: string, ...named: string[]) => named.map(n => isThatPicture(path, n));
		assert.deepStrictEqual(is('/private/p/out/dark/x.png', 'dark/x.png', 'x.png', './out/dark/X.png', '/p/out/dark/x.png', 'out\\dark\\x.png', '{theme}/x.png', '../out/${mode}/x.png'), [true, true, true, true, true, true, true]);
		assert.deepStrictEqual(is('/private/p/out/dark/x.png', 'light/x.png', 'ark/x.png', 'ax.png', 'x-png', 'out/x.png', '/other/dark/x.png'), [false, false, false, false, false, false]);
		assert.deepStrictEqual(['a (1).png', 'out/a.png (the part 100 x 50 at 200,100)'].map(pathOfPicture), ['a (1).png', 'out/a.png']);
	});

	test('a part of a picture lies inside of it', () => {
		const size = { width: 100, height: 50 };
		assert.deepStrictEqual([undefined, null, '', { x: 10, y: 10, width: 20, height: 20 }, { x: '90', y: -5, width: 50, height: 500 }].map(a => pictureArea(a, size)), [
			undefined, undefined, undefined, { x: 10, y: 10, width: 20, height: 20 }, { x: 90, y: 0, width: 10, height: 50 }
		]);
		assert.deepStrictEqual([{ x: 200, y: 0, width: 5, height: 5 }, { x: 1 }, 'top'].map(a => typeof pictureArea(a, size)), ['string', 'string', 'string']);
	});

	test('how many pictures a model takes', () => {
		assert.deepStrictEqual(['At most 1 image(s) may be provided in one prompt.', 'at most 16 images', 'image input is not supported'].map(mostPictures), [1, 16, undefined]);
	});

	test('a command that only shows a file on the screen', () => {
		const files = (command: string, windows = false) => openedOnScreen(command, windows);
		assert.deepStrictEqual([
			files('open out/a.png'), files('cd out && open -a Preview "a b.png" b.jpg'), files('/usr/bin/open report.pdf'), files('xdg-open page.html'), files('qlmanage -p a.png'),
			files('node shot.mjs && open a.png'), files('start a.png', true), files('start "" "C:\\x\\a.png"', true)
		], [
			{ files: ['out/a.png'], alone: true }, { files: ['a b.png', 'b.jpg'], alone: true }, { files: ['report.pdf'], alone: true }, { files: ['page.html'], alone: true }, { files: ['a.png'], alone: true },
			{ files: ['a.png'], alone: false }, { files: ['a.png'], alone: true }, { files: ['C:\\x\\a.png'], alone: true }
		]);
		// a program, a folder, a page of the network, a picture made of a file: nothing the AI would want to see this way
		for (const command of ['open -a Safari', 'open .', 'open https://a.org/x.png', 'qlmanage -t a.png', 'cat a.png', 'echo open a.png', 'start a.png']) {
			assert.deepStrictEqual(files(command).files, [], command);
		}
		assert.match(openShowsTheUser(files('open a.png')), /^Not run: this shows a\.png on the user's screen, not to you\. .*call anyagent_look_at_image with its full path\. Only when the user asked/);
		assert.match(openShowsTheUser(files('node x.js; open page.html')), /^Not run: a part of it shows page\.html .*make a picture of it.*Run the rest without that part\./);
	});
});
