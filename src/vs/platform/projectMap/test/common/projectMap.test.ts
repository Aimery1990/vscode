/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isBinaryName, isGeneratedName, isIgnored, parseIgnoreFile } from '../../common/projectIgnore.js';
import { buildOverview, buildProjectIndex, fileLine, findSymbols, IIndexFs, introOf, IProjectIndex, projectCommands, sameFiles, statsOf, subtreeText, summaryMarkdown, symbolsNamed } from '../../common/projectMapIndex.js';
import { blankCommentsAndStrings, countLines, formatOutline, languageOf, outlineOf } from '../../common/projectOutline.js';

/*
 * CI-192: the project map: outlines per language, .gitignore rules, secret and binary files, the build and the
 * incremental build, the overview (budget, the same bytes for the same files), the folder tree and the symbol search.
 */

/** A file system in memory: path -> text (or bytes); a change time per file. */
class MemoryFs implements IIndexFs {
	readonly sep = '/';
	readonly files = new Map<string, { data: Uint8Array; mtime: number }>();
	reads: string[] = [];

	set(path: string, text: string | Uint8Array, mtime = 1000): void {
		this.files.set(path, { data: typeof text === 'string' ? new TextEncoder().encode(text) : text, mtime });
	}

	async readdir(dir: string) {
		const out = new Map<string, 'file' | 'dir'>();
		const prefix = `${dir}/`;
		for (const p of this.files.keys()) {
			if (p.startsWith(prefix)) {
				const rest = p.slice(prefix.length);
				const slash = rest.indexOf('/');
				out.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'dir');
			}
		}
		return [...out.entries()].map(([name, kind]) => ({ name, kind }));
	}

	async stat(path: string) {
		const f = this.files.get(path);
		return f ? { size: f.data.length, mtime: f.mtime } : undefined;
	}

	async read(path: string) {
		this.reads.push(path);
		return this.files.get(path)?.data;
	}
}

const isSecret = (rel: string) => /^(?:\.env(?:\..*)?|.*\.(?:pem|key))$/i.test(rel.slice(rel.lastIndexOf('/') + 1));

function outline(path: string, text: string): string[] {
	return formatOutline(outlineOf(path, text));
}

suite('CI-192 project map', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('outline: TypeScript classes, methods, functions, exported constants, types', () => {
		const text = [
			'import { x } from \'./x\';',
			'// class Fake {',
			'const hidden = 1;',
			'export const LIMIT = 5;',
			'export const add = (a: number, b: number) => {',
			'	return a + b; // }',
			'};',
			'export interface IShape {',
			'	area(): number;',
			'	name: string;',
			'}',
			'export type Id = string | number;',
			'export enum Color { Red, Green }',
			'export abstract class Base<T> implements IShape {',
			'	private readonly items: T[] = [];',
			'	constructor(private readonly name: string) { }',
			'	@memoize',
			'	get size(): number { return this.items.length; }',
			'	async load(url: string, opts: { cache?: boolean } = {}): Promise<void> {',
			'		if (url) {',
			'			const text = `a ${url} } {`;',
			'			const re = /[{}]/g;',
			'			this.log(text, re);',
			'		}',
			'	}',
			'	private handle = (e: Event) => {',
			'		this.log(e);',
			'	};',
			'	abstract area(): number;',
			'}',
			'export async function main(args: string[]): Promise<number> {',
			'	return args.length;',
			'}',
			'function helper({ a, b }: { a: number; b: number }) {',
			'	return a + b;',
			'}',
			'export namespace Util {',
			'	export function twice(n: number) { return n * 2; }',
			'}'
		].join('\n');
		assert.deepStrictEqual(outline('a.ts', text), [
			'const LIMIT  4',
			'function add  5-7',
			'interface IShape  8-11',
			'  method area  9',
			'type Id  12',
			'enum Color  13',
			'class Base  14-30',
			'  method constructor  16',
			'  method size  18',
			'  method load  19-25',
			'  method handle  26-28',
			'  method area  29',
			'function main  31-33',
			'function helper  34-36',
			'namespace Util  37-39',
			'  function twice  38'
		]);
		assert.deepStrictEqual(outlineOf('a.ts', text).find(s => s[0] === 'load'), ['load', 'method', 19, 25, 1, 'Base']);
	});

	test('outline: Python, Go, Java, Rust, C, C++, C#, Markdown', () => {
		assert.deepStrictEqual(outline('m.py', [
			'"""Module doc',
			'def not_a_function(): pass',
			'"""',
			'MAX_ITEMS = 10',
			'',
			'@decorator',
			'def top(a,',
			'        b):',
			'    def inner():',
			'        return 1',
			'    return inner()',
			'',
			'class Shop(Base):',
			'    rate = 2',
			'',
			'    def __init__(self):',
			'        self.x = 1',
			'',
			'    async def load(self):',
			'        return self.x',
			'',
			'def last():',
			'    return 0',
			''
		].join('\n')), ['const MAX_ITEMS  4', 'function top  7-11', 'class Shop  13-20', '  method __init__  16-17', '  method load  19-20', 'function last  22-23']);

		assert.deepStrictEqual(outline('s.go', [
			'package shop',
			'',
			'const Version = "1"',
			'',
			'type Order struct {',
			'	ID int',
			'}',
			'',
			'type Store interface {',
			'	Get(id int) Order',
			'}',
			'',
			'func (o *Order) Total(rate float64) float64 {',
			'	return rate',
			'}',
			'',
			'func NewOrder(id int) *Order {',
			'	return &Order{ID: id}',
			'}'
		].join('\n')), ['const Version  3', 'struct Order  5-7', 'interface Store  9-11', 'method Total  13-15', 'function NewOrder  17-19']);
		assert.deepStrictEqual(outlineOf('s.go', 'func (o *Order) Total() int {\n\treturn 1\n}\n')[0], ['Total', 'method', 1, 3, 0, 'Order']);

		assert.deepStrictEqual(outline('Shop.java', [
			'package a.b;',
			'public class Shop extends Base {',
			'	private final Map<String, List<Integer>> items = new HashMap<>();',
			'	public Shop(String name) {',
			'		super(name);',
			'	}',
			'	@Override',
			'	public static <T> List<T> load(String url) throws IOException {',
			'		return foo(url);',
			'	}',
			'	enum Kind { A(1), B(2); Kind(int n) { } }',
			'	interface Listener {',
			'		void onChange(int value);',
			'	}',
			'}'
		].join('\n')), ['class Shop  2-15', '  method Shop  4-6', '  method load  8-10', '  enum Kind  11', '  interface Listener  12-14', '    method onChange  13']);

		assert.deepStrictEqual(outline('lib.rs', [
			'pub const MAX: usize = 4;',
			'pub struct Point { x: i32 }',
			'pub trait Shape {',
			'    fn area(&self) -> f64;',
			'}',
			'impl<\'a> Shape for Point {',
			'    fn area(&self) -> f64 { let c = \'{\'; 0.0 }',
			'}',
			'pub(crate) async fn run<\'a>(p: &\'a Point) -> i32 {',
			'    p.x',
			'}',
			'mod inner {',
			'    pub fn deep() {}',
			'}'
		].join('\n')), ['const MAX  1', 'struct Point  2', 'trait Shape  3-5', '  method area  4', 'impl Shape for Point  6-8', '  method area  7', 'function run  9-11', 'namespace inner  12-14', '  function deep  13']);

		assert.deepStrictEqual(outline('a.c', [
			'#include <stdio.h>',
			'#define MAX_LEN 10',
			'#define GUARD_H',
			'struct point {',
			'	int x;',
			'};',
			'static int add(int a, int b);',
			'static int add(int a, int b)',
			'{',
			'	if (a) { return a + b; }',
			'	return b;',
			'}',
			'int main(int argc, char **argv) {',
			'	return add(1, 2);',
			'}'
		].join('\n')), ['macro MAX_LEN  2', 'struct point  4-6', 'function add  8-12', 'function main  13-15']);

		assert.deepStrictEqual(outline('w.cpp', [
			'namespace shop {',
			'class Widget : public Base {',
			'public:',
			'	Widget(int size);',
			'	~Widget();',
			'	int size() const { return size_; }',
			'private:',
			'	int size_;',
			'};',
			'Widget::Widget(int size) : size_(size) {',
			'}',
			'int Widget::grow(int by) {',
			'	return size_ += by;',
			'}',
			'}'
		].join('\n')), ['namespace shop  1-15', '  class Widget  2-9', '    method Widget  4', '    method ~Widget  5', '    method size  6', '  method Widget  10-11', '  method grow  12-14']);

		assert.deepStrictEqual(outline('S.cs', [
			'namespace App.Shop',
			'{',
			'    public sealed class Cart : ICart',
			'    {',
			'        public int Count { get; set; }',
			'        public async Task<int> AddAsync(Item item)',
			'        {',
			'            return 1;',
			'        }',
			'    }',
			'}'
		].join('\n')), ['namespace App.Shop  1-11', '  class Cart  3-10', '    method AddAsync  6-9']);

		assert.deepStrictEqual(outline('README.md', '# Title\n\ntext\n\n## Install\n\n```sh\n# not a heading\n```\n\n### Details\n\n## Use\nend\n'), ['heading Title  1-14', '  heading Install  5-12', '    heading Details  11-12', '  heading Use  13-14']);
	});

	test('outline: unknown languages get none; languages are named by extension', () => {
		assert.deepStrictEqual(outlineOf('a.rb', 'class A\n  def b\n  end\nend\n'), []);
		assert.deepStrictEqual(outlineOf('data.json', '{"a": 1}'), []);
		assert.deepStrictEqual(outline('t.ts', 'const RATES: Record<string, number> = {\n\ta: 1\n};\nconst hidden = 2;\n'), ['const RATES  1-3'], 'a table in CAPITALS is listed, a plain local constant is not');
		assert.strictEqual(languageOf('src/a.tsx'), 'TypeScript');
		assert.strictEqual(languageOf('a.rb'), 'Ruby');
		assert.strictEqual(languageOf('Makefile'), 'Makefile');
		assert.strictEqual(languageOf('a.unknownext'), undefined);
		assert.strictEqual(countLines('a\nb\n'), 2);
		assert.strictEqual(countLines('a\nb'), 2);
		assert.strictEqual(countLines(''), 0);
		const masked = blankCommentsAndStrings('a = "x{y"; // } c\nb = 1; /* { */', { backtick: false, regex: false, lifetimes: false });
		assert.strictEqual(masked, 'a = "   ";       \nb = 1;        ');
	});

	test('.gitignore rules: any depth, anchored, folders only, negation, nested files', () => {
		const root = { base: '', rules: parseIgnoreFile('# comment\n*.log\n/build\ntmp/\n!keep.log\ndocs/**/*.pdf\n') };
		const sub = { base: 'pkg', rules: parseIgnoreFile('generated\n!important.log\n') };
		assert.ok(isIgnored([root], 'a.log', false));
		assert.ok(isIgnored([root], 'x/y/a.log', false));
		assert.ok(!isIgnored([root], 'x/keep.log', false), 'negated');
		assert.ok(isIgnored([root], 'build', true));
		assert.ok(!isIgnored([root], 'src/build', true), 'anchored to the folder of the file');
		assert.ok(isIgnored([root], 'a/tmp', true));
		assert.ok(!isIgnored([root], 'a/tmp', false), 'a rule ending in / is for folders');
		assert.ok(isIgnored([root], 'docs/a/b/c.pdf', false));
		assert.ok(isIgnored([root, sub], 'pkg/generated', true));
		assert.ok(!isIgnored([root, sub], 'other/generated', true), 'rules of pkg/.gitignore are for pkg only');
		assert.ok(!isIgnored([root, sub], 'pkg/important.log', false), 'a deeper file wins');
		assert.ok(isBinaryName('a.PNG') && isBinaryName('x.woff2') && !isBinaryName('a.ts'));
		assert.ok(isGeneratedName('package-lock.json') && isGeneratedName('app.min.js') && !isGeneratedName('app.js'));
	});

	function project(): MemoryFs {
		const fs = new MemoryFs();
		fs.set('/p/README.md', '# Shop\n\n[![badge](x)](y)\n\nA small web shop with a cart and orders.\n\n## Install\n\nnpm install\n');
		fs.set('/p/CLAUDE.md', '# Rules\n\nUse tabs. Run npm test before you finish.\n');
		fs.set('/p/package.json', JSON.stringify({ name: 'shop', scripts: { zeta: 'echo z', test: 'mocha', build: 'tsc -p .', lint: 'eslint .' } }));
		fs.set('/p/.gitignore', 'coverage/\n*.tmp\n');
		fs.set('/p/.env', 'API_KEY=supersecretvalue123\n');
		fs.set('/p/logo.png', new Uint8Array([137, 80, 78, 71]));
		fs.set('/p/blob.dat2', new Uint8Array([1, 0, 2, 0]));
		fs.set('/p/src/cart.ts', 'export class Cart {\n\tadd(item: string): void {\n\t}\n}\nexport function total(c: Cart): number {\n\treturn 0;\n}\n');
		fs.set('/p/src/orders/order.ts', 'export interface Order {\n\tid: number;\n}\nexport function parseOrder(text: string): Order {\n\treturn JSON.parse(text);\n}\n');
		fs.set('/p/src/orders/order.test.ts', 'export function parseOrder() { }\n');
		fs.set('/p/tools/gen.py', 'def generate():\n    return 1\n');
		fs.set('/p/docs/guide.md', '# Guide\n');
		fs.set('/p/node_modules/x/index.js', 'function hidden() {}\n');
		fs.set('/p/coverage/lcov.info', 'x');
		fs.set('/p/scratch.tmp', 'x');
		fs.set('/p/dist/app.js', 'function built() {}\n');
		return fs;
	}

	async function build(fs: MemoryFs, previous?: IProjectIndex) {
		return buildProjectIndex(fs, '/p', { previous, isSecret, now: 5000 });
	}

	test('build: ignores, secrets by name only, binaries, guides, commands; a second build reads only what changed', async () => {
		const fs = project();
		const first = await build(fs);
		const index = first.index;
		// CI-234: protected files are not in the map at all
		assert.deepStrictEqual(index.files.map(f => f.p), ['.gitignore', 'CLAUDE.md', 'README.md', 'blob.dat2', 'docs/guide.md', 'logo.png', 'package.json', 'src/cart.ts', 'src/orders/order.test.ts', 'src/orders/order.ts', 'tools/gen.py']);
		assert.deepStrictEqual(index.skipped, ['coverage/', 'dist/', 'node_modules/']);
		assert.strictEqual(index.files.find(f => f.p === '.env'), undefined);
		assert.ok(!fs.reads.includes('/p/.env'), 'a likely-secret file is never read');
		assert.ok(!JSON.stringify(index).includes('supersecretvalue123'));
		assert.strictEqual(index.files.find(f => f.p === 'logo.png')?.f, 'b');
		assert.strictEqual(index.files.find(f => f.p === 'blob.dat2')?.f, 'b', 'a NUL byte makes it binary');
		assert.deepStrictEqual(index.files.find(f => f.p === 'src/cart.ts')?.y, [['Cart', 'class', 1, 4, 0], ['add', 'method', 2, 3, 1, 'Cart'], ['total', 'function', 5, 7, 0]]);
		assert.deepStrictEqual(index.guides.map(g => g.path), ['CLAUDE.md', 'README.md']);
		assert.strictEqual(index.intro, 'Shop A small web shop with a cart and orders.');
		assert.deepStrictEqual(index.commands.map(c => c.run), ['npm run build', 'npm run test', 'npm run lint', 'npm run zeta']);
		assert.deepStrictEqual({ files: statsOf(index).files, outlined: statsOf(index).outlined }, { files: 11, outlined: 7 });
		assert.strictEqual(first.reused, 0);

		// nothing changed: no source file is read again
		fs.reads = [];
		const second = await build(fs, JSON.parse(JSON.stringify(index)));
		assert.strictEqual(second.reused, 10);
		assert.deepStrictEqual(fs.reads.filter(p => p.includes('/src/')), []);
		assert.ok(sameFiles(index, second.index));
		assert.strictEqual(buildOverview(second.index, 6000), buildOverview(index, 6000), 'the same files give the same bytes');

		// one file changed, one added, one removed
		fs.set('/p/src/cart.ts', 'export class Basket {\n}\n', 2000);
		fs.set('/p/src/new.ts', 'export function fresh() { }\n');
		fs.files.delete('/p/tools/gen.py');
		fs.reads = [];
		const third = await build(fs, second.index);
		assert.deepStrictEqual(fs.reads.filter(p => p.includes('/src/')).sort(), ['/p/src/cart.ts', '/p/src/new.ts']);
		assert.deepStrictEqual(third.index.files.find(f => f.p === 'src/cart.ts')?.y, [['Basket', 'class', 1, 2, 0]]);
		assert.ok(!third.index.files.some(f => f.p === 'tools/gen.py'));
		assert.ok(!sameFiles(second.index, third.index));
	});

	test('overview: what the project is, guides with text, commands, folders; within the budget; stable', async () => {
		const { index } = await build(project());
		const text = buildOverview(index, 6000);
		assert.match(text, /^PROJECT OVERVIEW: \/p\nSize: 11 files, /);
		assert.match(text, /About: Shop A small web shop/);
		assert.match(text, /Guide files \(read the ones your task touches\): CLAUDE\.md \(3 lines\); README\.md \(9 lines\); docs\/ \(1 file: guide\.md\)/);
		assert.match(text, /- npm run build {2}\(tsc -p \.\)/);
		assert.match(text, /- src\/: 3 files \(TypeScript\)/);
		assert.match(text, /Not in the map \(ignored, dependencies or build output\): coverage\/, dist\/, node_modules\//);
		assert.match(text, /--- CLAUDE\.md ---\n# Rules\n\nUse tabs\. Run npm test before you finish\./);
		assert.ok(!/\d{4}-\d{2}-\d{2}|ms\b/.test(text), 'no times in the overview');
		assert.strictEqual(buildOverview(index, 6000), text);
		for (const budget of [600, 1200, 3000]) {
			assert.ok(buildOverview(index, budget).length <= budget, `fits ${budget}`);
		}
		const md = summaryMarkdown(index, statsOf(index, 0, 9));
		assert.match(md, /^# Project map: \/p\n/);
		assert.match(md, /src\/cart\.ts \(TypeScript, 7 lines\)\n {2}class Cart {2}1-4\n {4}method add {2}2-3/);
		assert.ok(!md.includes('supersecretvalue123'));
	});

	test('overview: a large project stays within the budget and lists its biggest folders', async () => {
		const fs = new MemoryFs();
		for (let d = 0; d < 30; d++) {
			for (let s = 0; s < 6; s++) {
				for (let f = 0; f < 8; f++) {
					fs.set(`/p/pkg${d}/part${s}/file${f}.ts`, `export function f${d}_${s}_${f}() { }\n`);
				}
			}
		}
		fs.set('/p/AGENTS.md', `# Agents\n${'Follow the rules of this project carefully.\n'.repeat(900)}`);
		const { index } = await build(fs);
		const text = buildOverview(index, 6000);
		assert.ok(text.length <= 6000, String(text.length));
		assert.match(text, /Size: 1,441 files/);
		assert.match(text, /- pkg0\/: 48 files \(TypeScript\)/);
		assert.match(text, /\(cut here: read AGENTS\.md for the rest\)/);
	});

	test('CI-234: the protected locations the user added and secret folders are left out of the map (the index names nothing protected)', async () => {
		const fs = project();
		fs.set('/p/Vault/plan.ts', 'export const MARK_PRIV_234 = 1;\n');
		fs.set('/p/.ssh/id_x', 'k\n');
		fs.set('/p/src/.npmrc', '//registry/:_authToken=abc\n');
		const { index } = await buildProjectIndex(fs, '/p', { isSecret: rel => isSecret(rel) || /(^|\/)\.ssh(\/|$)/.test(rel) || /(^|\/)\.npmrc$/.test(rel), isLeftOut: rel => rel === 'Vault' || rel.startsWith('Vault/'), now: 5000 });
		const text = JSON.stringify(index);
		assert.ok(!/Vault|MARK_PRIV_234|\.ssh|\.npmrc|\.env/.test(text), text.slice(0, 400));
		assert.ok(!fs.reads.some(r => r.includes('Vault') || r.includes('.npmrc')), 'never read');
		assert.ok(index.files.some(f => f.p === 'src/cart.ts'));
	});

	test('the folder tree of the map tool: depth, outlines, pages, a file, a path that is not there', async () => {
		const { index } = await build(project());
		const all = subtreeText(index, { path: '', depth: 2, page: 1 });
		assert.ok(all.found && all.withSymbols && all.pages === 1);
		assert.deepStrictEqual(all.text.split('\n').slice(0, 9), [
			'docs/ (1 file: Markdown)',
			'  docs/guide.md (Markdown, 1 lines)',
			'    heading Guide  1',
			'src/ (3 files: TypeScript)',
			'  src/orders/ (2 files: TypeScript)',
			'  src/cart.ts (TypeScript, 7 lines)',
			'    class Cart  1-4',
			'      method add  2-3',
			'    function total  5-7'
		]);
		assert.doesNotMatch(all.text, /\.env/, 'CI-234: a protected file is not in the map');
		assert.match(all.text, /logo\.png \(binary, 4 bytes\)/);
		const noSymbols = subtreeText(index, { path: 'src', depth: 3, withSymbols: false, page: 1 });
		assert.deepStrictEqual(noSymbols.text.split('\n'), ['src/orders/ (2 files: TypeScript)', '  src/orders/order.test.ts (TypeScript, 1 lines)', '  src/orders/order.ts (TypeScript, 6 lines)', 'src/cart.ts (TypeScript, 7 lines)']);
		assert.deepStrictEqual(subtreeText(index, { path: 'src/cart.ts', depth: 1, page: 1 }).text.split('\n')[0], 'src/cart.ts (TypeScript, 7 lines)');
		const missing = subtreeText(index, { path: 'source/order', depth: 1, page: 1 });
		assert.ok(!missing.found);
		assert.deepStrictEqual(missing.suggestions, ['src/orders/', 'src/orders/order.test.ts', 'src/orders/order.ts']);
		assert.strictEqual(fileLine({ p: 'big.sql', s: 5 * 1024 * 1024, m: 1, g: 'SQL', f: 'L' }), 'big.sql (SQL, 5.0 MB: too large for the map)');
		// pages
		const fs = new MemoryFs();
		for (let f = 0; f < 900; f++) {
			fs.set(`/p/src/file${f}.ts`, 'export const A = 1;\n');
		}
		const big = (await build(fs)).index;
		const p1 = subtreeText(big, { path: 'src', depth: 1, page: 1 });
		assert.ok(!p1.withSymbols && p1.pages === 3 && p1.text.split('\n').length === 350);
		assert.strictEqual(subtreeText(big, { path: 'src', depth: 1, page: 3 }).text.split('\n').length, 200);
	});

	test('symbol search: exact first, code before tests, Class.method, kinds', async () => {
		const { index } = await build(project());
		const r = findSymbols(index, 'parseOrder');
		assert.deepStrictEqual(r.hits.map(h => `${h.path}:${h.line}-${h.end} ${h.kind}`), ['src/orders/order.ts:4-6 function', 'src/orders/order.test.ts:1-1 function']);
		assert.deepStrictEqual(findSymbols(index, 'cart').hits.map(h => `${h.name} ${h.match}`), ['Cart 1']);
		assert.deepStrictEqual(findSymbols(index, 'Cart.add').hits.map(h => `${h.path} ${h.parent}.${h.name}`), ['src/cart.ts Cart.add']);
		assert.deepStrictEqual(findSymbols(index, 'Order.add').hits, []);
		assert.deepStrictEqual(findSymbols(index, 'order', 'interface').hits.map(h => h.name), ['Order']);
		assert.deepStrictEqual(findSymbols(index, 'gen').hits.map(h => h.name), ['generate']);
		assert.deepStrictEqual(findSymbols(index, 'nothingLikeThis').total, 0);
		const o = index.files.find(f => f.p === 'src/cart.ts')!.y!;
		assert.deepStrictEqual(symbolsNamed(o, 'Cart.add'), [['add', 'method', 2, 3, 1, 'Cart']]);
		assert.deepStrictEqual(symbolsNamed(o, 'TOTAL'), [['total', 'function', 5, 7, 0]]);
		assert.deepStrictEqual(symbolsNamed(o, 'missing'), []);
	});

	test('commands and what the project is, for other project kinds', () => {
		assert.deepStrictEqual(projectCommands(new Map([['Makefile', '.PHONY: all\nall: build\nbuild:\n\tcc x.c\ntest: build\n\t./t\nVAR := 1\n']]), ['Makefile']).map(c => c.run), ['make all', 'make build', 'make test']);
		assert.deepStrictEqual(projectCommands(new Map([['pyproject.toml', '[project]\ndescription = "A tool"\n[tool.pytest.ini_options]\n[tool.ruff]\n']]), ['pyproject.toml']).map(c => c.run), ['python -m pytest', 'ruff check .']);
		assert.deepStrictEqual(projectCommands(new Map([['Cargo.toml', ''], ['go.mod', '']]), ['Cargo.toml', 'go.mod', 'pom.xml', 'App.sln']).map(c => c.run), ['cargo build', 'cargo test', 'go build ./...', 'go test ./...', 'mvn package', 'mvn test', 'dotnet build', 'dotnet test']);
		assert.strictEqual(introOf(undefined, new Map([['pyproject.toml', '[project]\ndescription = "A tool"\n']])), 'A tool');
		assert.strictEqual(introOf(undefined, new Map()), '');
	});
});
