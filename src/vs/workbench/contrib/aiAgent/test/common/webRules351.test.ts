/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { openPagesLine } from '../../common/webPages.js';
import { IWebElementFacts, webRiskOf } from '../../common/webRisk.js';
import { IWebRule, isOnRuleSite, readRuleSite, readWebRules, rulesFor, savedNameOf, WEB_RULES_AGREEMENT_VERSION, webRuleLine } from '../../common/webRules.js';

suite('CI-351 rules for web pages', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the site as the user writes it', () => {
		const site = (t: string) => { const r = readRuleSite(t); return 'site' in r ? r.site : undefined; };
		assert.deepStrictEqual(['shop.com', ' https://WWW.Shop.com/ ', 'shop.com/orders/', 'http://old.shop.com', 'localhost:3000', 'http://localhost:3000/a', '192.168.1.5', 'https://shop.com:8443/x?y=1'].map(site),
			['shop.com', 'www.shop.com', 'shop.com/orders', 'http://old.shop.com', 'localhost:3000', 'localhost:3000/a', '192.168.1.5', 'shop.com:8443/x']);
		assert.deepStrictEqual(['', 'com', 'co.uk', 'com.cn', '*.shop.com', 'my shop', 'file:///etc', 'https://me:pw@shop.com'].map(site), Array(8).fill(undefined));
	});

	test('which pages a rule is for', () => {
		const table: [string, string, boolean][] = [
			['shop.com', 'https://shop.com/', true], ['shop.com', 'https://www.shop.com/a?b', true], ['shop.com', 'https://badshop.com/', false], ['shop.com', 'https://shop.com.evil.test/', false], ['shop.com', 'https://evil.test/shop.com', false], ['shop.com', 'https://shop.com@evil.test/', false],
			['www.shop.com', 'https://shop.com/', false], ['shop.com', 'http://shop.com/', false], ['http://shop.com', 'http://shop.com/', true], ['http://shop.com', 'https://shop.com/', true],
			['shop.com/orders', 'https://shop.com/orders', true], ['shop.com/orders', 'https://shop.com/orders/7', true], ['shop.com/orders', 'https://shop.com/orders-all', false], ['shop.com/orders', 'https://shop.com/orders/../pay', false],
			['localhost:3000', 'http://localhost:3000/x', true], ['localhost:3000', 'http://localhost:3001/x', false], ['localhost', 'http://localhost:3001/x', true], ['10.0.0.5', 'http://110.0.0.5/', false], ['shop.com', 'about:blank', false], ['shop.com', '', false]
		];
		for (const [site, page, is] of table) {
			assert.strictEqual(isOnRuleSite(site, page), is, `${site} ${page}`);
		}
	});

	const rule: IWebRule = { id: '1', site: 'shop.com', on: true, may: ['pay_or_order', 'send'], secrets: true, values: [{ name: 'Password', value: 'hunter-2-secret' }] };

	test('no rule counts without the agreement, switched off, or with an older agreement', () => {
		const at = (o: object) => rulesFor({ rules: [rule], uses: [], ...o }, 'https://shop.com/').length, agreed = { version: WEB_RULES_AGREEMENT_VERSION, at: 1 };
		assert.deepStrictEqual([at({}), at({ agreed }), at({ agreed: { version: WEB_RULES_AGREEMENT_VERSION - 1, at: 1 } }), at({ agreed, rules: [{ ...rule, on: false }] })], [0, 1, 0, 0]);
	});

	test('what is stored comes back; broken data gives no rule', () => {
		const state = { agreed: { version: 1, at: 5 }, rules: [rule], uses: [{ at: 1, site: 'shop.com', what: 'Click "Pay now"' }] };
		assert.deepStrictEqual(readWebRules(JSON.stringify(state)), state);
		assert.deepStrictEqual([undefined, '', '{', 'null', '{"rules":[{"id":"1","site":"com","on":true},{"site":"shop.com"},null]}'].map(t => readWebRules(t).rules.length), [0, 0, 0, 0, 0]);
	});

	test('the AI gets the names of saved values, never the values', () => {
		const line = webRuleLine([rule]);
		assert.ok(/pay and place orders; send messages/.test(line) && /"Password"/.test(line) && /\{\{Password\}\}/.test(line) && !/hunter/.test(line) && !/delete/.test(line), line);
		assert.deepStrictEqual(['{{Password}}', ' {{ Card number }} ', 'Password', 'a {{Password}}', '{{}}'].map(savedNameOf), ['Password', 'Card number', undefined, undefined, undefined]);
	});

	test('CI-354: signing in does not ask, whatever the AI says it does; an account, a card and a message still do', () => {
		const at = (names: string[], o: Partial<IWebElementFacts> = {}, does = 'nothing_special') => webRiskOf({ isField: false, names, submits: true, isButton: true, heading: 'Your orders | Shop\nYour account', url: 'https://shop.test/account', ...o }, { does });
		// allow-any-unicode-next-line
		for (const n of ['Sign in', 'Log in', 'Login', 'Sign in with a code', 'Verify code', 'Submit verification code', 'Continue with Google', 'Sign out', '登录', '立即登录', '登 录']) {
			assert.strictEqual(at([n]), undefined, n);
			assert.strictEqual(at([n], {}, 'change_account'), undefined, n);
		}
		assert.deepStrictEqual(['Continue', 'Submit code'].map(n => at([n], { heading: 'Sign in to Shop' })), [undefined, undefined]);
		// allow-any-unicode-next-line
		for (const [n, o, risk] of [['Create an account', {}, 'change_account'], ['Change password', {}, 'change_account'], ['Save', {}, 'change_account'], ['Continue', {}, 'change_account'], ['确认', {}, 'change_account'], ['Sign in and pay', {}, 'pay_or_order'], ['Sign in', { form: { card: true, message: false, search: false } }, 'pay_or_order'], ['Log out everywhere', {}, 'change_account']] as const) {
			assert.strictEqual(at([n], o), risk, n);
		}
	});

	test('CI-352: the AI hears which page plays, and nothing when only its own quiet page is open', () => {
		const here = { n: 1, name: 'Cameras, shop.test', isHere: true }, video = { n: 2, name: 'New phone, video.test', isHere: false, plays: 'loud' as const };
		assert.strictEqual(openPagesLine([here]), '');
		assert.match(openPagesLine([here, video]), /1 = Cameras, shop\.test \(you work here\); 2 = New phone, video\.test \(PLAYS WITH SOUND\)/);
	});
});
