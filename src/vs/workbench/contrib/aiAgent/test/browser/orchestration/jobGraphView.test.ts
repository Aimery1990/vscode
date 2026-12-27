/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobGraphDraw, JobGraphView } from '../../../browser/orchestration/jobGraphView.js';
import { ACTION_VISUALS, CASE_VISUALS, DECISION_PILLS, IJobVisual, jobIcon, PROGRESS_VISUALS, REQUIREMENT_VISUALS, ROLE_VISUALS, STEP_VISUALS, stepVisual, TASK_VISUALS, taskVisual, toneClass, WAITS_FOR_USER } from '../../../browser/orchestration/jobIcons.js';
import { GRAPH_BOX } from '../../../common/orchestration/jobGraphLayout.js';
import { applyJobEvent, DECISIONS, IJob, JOB_ROLES, JobEvent, JobEventInput, NeedKind, NeedState, newJob, stepOf, TASK_STATES, taskOf, TaskState } from '../../../common/orchestration/jobModel.js';

type Need = string | { readonly on: string; readonly kind?: NeedKind; readonly when?: string; readonly state?: NeedState };
interface ITask {
	readonly id: string;
	readonly title?: string;
	readonly needs?: readonly Need[];
	readonly parent?: string;
	readonly join?: string;
	readonly state?: TaskState;
	/** The steps of its plan, and how many of them are accepted. */
	readonly steps?: readonly [count: number, accepted: number];
}

const AT = '2026-12-25T00:00:00.000Z';

function add(job: IJob, ...events: readonly JobEventInput[]): IJob {
	events.forEach(e => applyJobEvent(job, { ...e, at: AT } as JobEvent));
	return job;
}

function addTasks(job: IJob, ...tasks: readonly ITask[]): IJob {
	for (const t of tasks) {
		add(job, { e: 'task', id: t.id, parent: t.parent, title: t.title ?? `Task ${t.id}`, serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' });
	}
	for (const t of tasks) {
		if (t.join !== undefined) {
			add(job, { e: 'split', task: t.id, join: t.join });
		}
		for (const n of t.needs ?? []) {
			const need = typeof n === 'string' ? { on: n } : n;
			add(job, { e: 'need', task: t.id, on: need.on, kind: need.kind ?? 'data', when: need.when, state: need.state ?? 'open' });
		}
		if (t.steps) {
			add(job, { e: 'plan', task: t.id, v: 1, by: 'planner' });
			for (let i = 1; i <= t.steps[0]; i++) {
				add(job, { e: 'step', id: `${t.id}/S${i}`, title: `Step ${i}`, expected: [] }, { e: 'step_state', id: `${t.id}/S${i}`, state: i <= t.steps[1] ? 'accepted' : 'waiting' });
			}
		}
		if (t.state) {
			add(job, { e: 'task_state', task: t.id, state: t.state });
		}
	}
	return job;
}

const jobOf = (...tasks: readonly ITask[]) => addTasks(newJob('J1', AT, 'request'), ...tasks);

/** T1 is done; T2 runs; T3 waits for T2; T4 is done only if the user wants it. */
const small = () => jobOf(
	{ id: 'T1', title: 'Table of the users', state: 'completed' },
	{ id: 'T2', title: 'Login page', needs: [{ on: 'T1', state: 'met' }], state: 'running', steps: [4, 1] },
	{ id: 'T3', title: 'Reset e-mail', needs: [{ on: 'T2', kind: 'logical' }, { on: 'T1', state: 'met' }], state: 'blocked' },
	{ id: 'T4', title: 'Remove the old page', needs: [{ on: 'T1', kind: 'condition', when: 'nothing uses it', state: 'not_met' }], state: 'cancelled' }
);

/** `running`: the number of the task that runs. */
const chain = (count: number, running = 0) => jobOf(...Array.from({ length: count }, (_, i): ITask => ({ id: `T${i + 1}`, needs: i ? [`T${i}`] : [], state: i + 1 === running ? 'running' : 'blocked' })));

suite('AI-07 JobGraphView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let host: HTMLElement;
	let picked: (string | undefined)[];

	async function until(what: () => boolean, message?: string): Promise<void> {
		for (let i = 0; i < 300 && !what(); i++) {
			await timeout(10);
		}
		assert.ok(what(), message);
	}

	/** (the shared colours are defined on the workbench; a border whose colour is not defined is none) */
	function newHost(width: number): HTMLElement {
		const el = mainWindow.document.createElement('div');
		el.className = 'monaco-workbench';
		el.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: auto; overflow: visible;`;
		mainWindow.document.body.append(el);
		return el;
	}

	/** (2px of the width are the border) */
	function show(job: IJob, width = 1102, o: IJobGraphDraw = {}, compact = true): JobGraphView {
		host.style.width = `${width}px`;
		const view = store.add(new JobGraphView(host, { compact, onSelect: id => picked.push(id) }));
		view.draw(job, o);
		return view;
	}

	const all = <T extends Element = HTMLElement>(selector: string, at = host) => [...at.querySelectorAll<T>(selector)];
	/** The tasks; what stands at the end has a test of their own (finalCheck242.test.ts). */
	const boxes = () => all('.job-node[data-task]');
	const box = (id: string) => boxes().find(b => b.dataset.task === id)!;
	const lines = () => all<SVGElement>('.job-edge').filter(l => !/^(Run tests again|Final check)/.test(l.dataset.to!));
	const line = (name: string) => lines().find(l => `${l.dataset.from}>${l.dataset.to}` === name)!;
	const scroll = () => all('.job-graph-scroll')[0];
	const press = (title: string) => all(`[title="${title}"]`)[0].click();
	const zoom = () => boxes()[0].getBoundingClientRect().width / GRAPH_BOX.width;
	const near = (a: number, b: number, message?: string) => assert.ok(Math.abs(a - b) < 1.5, `${message ?? ''}: ${a}, expected ${b}`);
	/** Inside what is seen of the graph. */
	const seen = (id: string) => {
		const a = box(id).getBoundingClientRect(), b = scroll().getBoundingClientRect();
		return a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom;
	};
	const key = (k: string, more: KeyboardEventInit = {}) => {
		const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more });
		(host.contains(mainWindow.document.activeElement) ? mainWindow.document.activeElement! : boxes()[0]).dispatchEvent(e);
		return e;
	};
	const focused = () => ((d: DOMStringMap) => d.task ?? d.check)((mainWindow.document.activeElement as HTMLElement).dataset);

	suiteSetup(async () => {
		// (the test page loads the styles by itself, a moment later)
		const probe = newHost(100);
		probe.classList.add('job-graph');
		try {
			await until(() => mainWindow.getComputedStyle(probe).display === 'flex' && !!mainWindow.getComputedStyle(probe).getPropertyValue('--acc-border'), 'the styles are not loaded');
		} finally {
			probe.remove();
		}
	});
	setup(() => {
		picked = [];
		host = newHost(1102);
	});
	teardown(() => host.remove());

	suite('what is drawn', () => {
		test('a box is a button with icon, id, title and state', () => {
			show(small());
			assert.deepStrictEqual(boxes().map(b => [b.tagName, b.dataset.task, b.dataset.state, b.children[0].textContent, b.children[1].textContent]), [
				['BUTTON', 'T1', 'completed', 'T1 Table of the users', 'Done'],
				['BUTTON', 'T2', 'running', 'T2 Login page', 'Running, step 2 of 4'],
				['BUTTON', 'T3', 'blocked', 'T3 Reset e-mail', 'Waiting for T2'],
				['BUTTON', 'T4', 'cancelled', 'T4 Remove the old page', 'Cancelled']
			]);
			assert.deepStrictEqual(boxes().map(b => all('.job-icon', b).map(i => i.className)), [
				['job-icon job-tone-ok codicon codicon-pass-filled'], ['job-icon job-tone-run codicon codicon-loading codicon-modifier-spin'],
				['job-icon job-tone-muted codicon codicon-clock'], ['job-icon job-tone-muted codicon codicon-circle-slash']
			]);
		});

		test('for a screen reader, and as a tooltip: the whole text, why it is so, what it needs and who needs it', () => {
			const job = small();
			add(job, { e: 'task_state', task: 'T3', state: 'blocked', why: 'Waits for T2' });
			show(job);
			assert.strictEqual(box('T3').getAttribute('aria-label'), 'T3 Reset e-mail. Waiting for T2. Needs T2, T1. Needed by Run tests again');
			assert.strictEqual(box('T3').title, 'T3 Reset e-mail\nWaiting for T2');
			assert.strictEqual(box('T1').getAttribute('aria-label'), 'T1 Table of the users. Done. Needed by T2, T3, T4');
			assert.ok(all('.job-icon').every(i => i.getAttribute('aria-hidden') === 'true'));
			assert.strictEqual(all('svg')[0].getAttribute('aria-hidden'), 'true');
		});

		test('a line knows its tasks, its kind and its state; the slowest chain is thick', () => {
			show(small());
			const said = Object.fromEntries(lines().map(l => [`${l.dataset.from}>${l.dataset.to}`, `${l.dataset.kind} ${l.dataset.state}${l.classList.contains('job-edge-slow') ? ' slow' : ''}`]));
			assert.deepStrictEqual(said, { 'T1>T2': 'data met', 'T2>T3': 'logical open slow', 'T1>T3': 'data met', 'T1>T4': 'condition not_met' });
			const look = (name: string) => mainWindow.getComputedStyle(line(name));
			assert.deepStrictEqual([look('T2>T3').strokeDasharray, look('T1>T3').strokeDasharray], ['5px, 4px', 'none']);
			assert.ok(parseFloat(look('T2>T3').strokeWidth) > parseFloat(look('T1>T3').strokeWidth));
			// what is still open lies above what is there
			assert.strictEqual(lines().at(-1), line('T2>T3'));
		});

		test('a condition stands in front of its box', () => {
			show(small());
			const c = all('.job-condition-text');
			assert.deepStrictEqual(c.map(e => [e.textContent, e.title]), [['if nothing uses it', 'if nothing uses it']]);
			const a = c[0].getBoundingClientRect(), b = box('T4').getBoundingClientRect();
			assert.ok(a.right < b.left && a.top >= b.top && a.bottom <= b.bottom, JSON.stringify([a, b]));
		});

		test('a split task that is put together at the end: how many of its parts are done, then its own steps', () => {
			const job = jobOf({ id: 'T1', join: 'all', state: 'running' }, { id: 'T1.1', parent: 'T1', state: 'completed' }, { id: 'T1.2', parent: 'T1', state: 'running' });
			const view = show(job);
			assert.strictEqual(box('T1').children[1].textContent, 'Running, 1 of 2 parts done');
			add(job, { e: 'task_state', task: 'T1.2', state: 'completed' });
			view.draw(job);
			assert.strictEqual(box('T1').children[1].textContent, 'Running');
		});

		test('words of a model are text, never HTML', () => {
			show(jobOf({ id: 'T1', title: '<b id="x">bold</b>' }, { id: 'T2', title: '&amp;', needs: [{ on: 'T1', kind: 'condition', when: '<i>x</i>' }] }));
			assert.deepStrictEqual([box('T1').children[0].textContent, box('T2').children[0].textContent, all('.job-condition')[0].textContent, all('b, i').length], ['T1 <b id="x">bold</b>', 'T2 &amp;', 'if <i>x</i>', 0]);
		});

		test('a job that does not run has no spinner', () => {
			const job = small();
			const view = show(job, 1102, { running: false });
			assert.deepStrictEqual([all('.codicon-modifier-spin').length, box('T2').children[1].textContent], [0, 'Interrupted, step 2 of 4']);
			view.draw(job, { running: true });
			assert.strictEqual(all('.codicon-modifier-spin').length, 1);
			add(job, { e: 'end', state: 'stopped' });
			view.draw(job);
			assert.strictEqual(all('.codicon-modifier-spin').length, 0);
		});

		test('what the lines mean stands behind the info icon', () => {
			show(small());
			press('How to read this graph');
			const popup = mainWindow.document.querySelector('.acc-info-popup');
			const text = popup?.textContent ?? '';
			press('How to read this graph');
			for (const word of ['Solid', 'Dashed', 'if ...', 'Green', 'Grey', 'Red', 'slowest chain', 'below each other']) {
				assert.ok(text.includes(word), `${word}: ${text}`);
			}
			assert.strictEqual(popup?.isConnected, false);
		});

		test('two graphs in one page have arrows of their own', () => {
			show(small());
			show(small());
			const ids = all('marker').map(m => m.id);
			assert.ok(ids.length === 2 && ids[0] !== ids[1] && ids.every(id => /^job-arrow-\d+$/.test(id)), ids.join());
			assert.deepStrictEqual(all('.job-graph').map(g => [...new Set(all('.job-edge', g).map(l => l.getAttribute('marker-end')))]), ids.map(id => [`url(#${id})`]));
		});
	});

	suite('drawn again', () => {
		test('nothing new: nothing in the page is made or moved', () => {
			const job = small();
			const view = show(job, 1102, { selected: 'T2' });
			const watch = new MutationObserver(() => { });
			watch.observe(host, { childList: true, characterData: true, subtree: true });
			view.draw(job, { selected: 'T2' });
			const records = watch.takeRecords();
			watch.disconnect();
			assert.strictEqual(records.length, 0);
		});

		test('another state: the same boxes at the same places, and the focus stays', () => {
			const job = small();
			const view = show(job);
			const before = boxes().map(b => [b, b.style.cssText]);
			const paths = lines().map(l => l.getAttribute('d')).sort();
			box('T3').focus();
			add(job, { e: 'task_state', task: 'T2', state: 'completed' }, { e: 'need', task: 'T3', on: 'T2', kind: 'logical', state: 'met' }, { e: 'task_state', task: 'T3', state: 'running' });
			view.draw(job);
			assert.deepStrictEqual(boxes().map(b => [b, b.style.cssText]), before);
			assert.deepStrictEqual(lines().map(l => l.getAttribute('d')).sort(), paths);
			assert.deepStrictEqual([box('T3').children[1].textContent, line('T2>T3').dataset.state, line('T2>T3').classList.contains('job-edge-slow'), focused()], ['Running', 'met', false, 'T3']);
		});

		test('a task is split: its box makes room for its parts, the others stay the same elements', () => {
			const job = small();
			const view = show(job);
			const kept = ['T1', 'T3', 'T4'].map(box);
			const gone = box('T2');
			gone.focus();
			addTasks(job, { id: 'T2', title: 'Login page', join: '' }, { id: 'T2.1', parent: 'T2' }, { id: 'T2.2', parent: 'T2', needs: ['T2.1'] });
			view.draw(job);
			assert.deepStrictEqual([gone.isConnected, box('T2'), ['T1', 'T3', 'T4'].map(box)], [false, undefined, kept]);
			assert.deepStrictEqual(lines().map(l => `${l.dataset.from}>${l.dataset.to}`).sort(), ['T1>T2.1', 'T1>T3', 'T1>T4', 'T2.1>T2.2', 'T2.2>T3']);
			// (the Tab key goes to exactly one box, also when the one it went to is gone)
			assert.deepStrictEqual(boxes().filter(b => b.tabIndex === 0).map(b => b.dataset.task), ['T1']);
		});

		test('60 tasks: drawing them again is cheap', () => {
			const job = jobOf(...Array.from({ length: 60 }, (_, i): ITask => ({ id: `T${i + 1}`, needs: i > 5 ? [`T${i - 5}`, `T${i - 3}`] : [], state: i < 20 ? 'completed' : 'blocked' })));
			const view = show(job);
			const times = Array.from({ length: 12 }, (_, i) => {
				add(job, { e: 'task_state', task: `T${21 + i}`, state: 'running' });
				const at = performance.now();
				view.draw(job);
				return performance.now() - at;
			});
			assert.ok(Math.min(...times) < 10, times.map(t => t.toFixed(1)).join(' '));
		});

		test('it goes with everything when it is disposed', () => {
			const view = show(small());
			view.dispose();
			assert.strictEqual(host.childElementCount, 0);
		});
	});

	suite('picking and filtering', () => {
		test('a click picks a task, one more click lets it go', () => {
			const job = small();
			const view = show(job);
			box('T2').click();
			view.draw(job, { selected: 'T2' });
			assert.deepStrictEqual(boxes().map(b => b.getAttribute('aria-pressed')), ['false', 'true', 'false', 'false']);
			box('T2').click();
			box('T1').click();
			assert.deepStrictEqual(picked, ['T2', undefined, 'T1']);
		});

		test('only the lines of the picked task stay strong, and they lie above the others', () => {
			const job = small();
			const view = show(job, 1102, { selected: 'T3' });
			const back = () => lines().filter(l => l.classList.contains('job-dim')).map(l => l.dataset.to).sort();
			assert.deepStrictEqual([back(), lines().slice(-2).map(l => l.dataset.to), boxes().some(b => b.classList.contains('job-dim'))], [['T2', 'T4'], ['T3', 'T3'], false]);
			view.draw(job, { selected: 'gone' });
			assert.deepStrictEqual(back(), []);
		});

		test('a filter: the tasks in other states step back, with the lines between them and their conditions', () => {
			show(small(), 1102, { filter: 'running' });
			const back = (selector: string) => all(selector).filter(e => e.classList.contains('job-dim')).length;
			assert.deepStrictEqual([boxes().filter(b => b.classList.contains('job-dim')).map(b => b.dataset.task), back('.job-edge'), back('.job-condition')], [['T1', 'T3', 'T4'], 5, 1]);
		});

		test('a task that is picked somewhere else is brought into sight, one that is seen already moves nothing', () => {
			const job = chain(30, 1);
			const view = show(job);
			assert.ok(!seen('T20'));
			view.draw(job, { selected: 'T20' });
			assert.ok(seen('T20'));
			const at = scroll().scrollLeft;
			view.draw(job, { selected: 'T19' });
			assert.deepStrictEqual([seen('T19'), scroll().scrollLeft], [true, at]);
		});
	});

	suite('room, zoom and place', () => {
		const direction = () => host.querySelector<HTMLElement>('.job-graph')!.dataset.direction;

		test('narrow: from top to bottom, wide: from left to right; it turns when the room changes', async () => {
			show(small(), 402);
			assert.deepStrictEqual([direction(), box('T1').getBoundingClientRect().bottom < box('T2').getBoundingClientRect().top], ['down', true]);
			host.style.width = '900px';
			await until(() => direction() === 'right');
			assert.ok(box('T1').getBoundingClientRect().right < box('T2').getBoundingClientRect().left);
			host.style.width = '402px';
			await until(() => direction() === 'down');
		});

		test('the details of a picked task take room beside it: it does not turn, and the task stays in sight', async () => {
			const job = chain(6, 1);
			const view = show(job, 1762);
			assert.ok(seen('T6'));
			box('T6').click();
			host.style.width = '520px';
			view.draw(job, { selected: 'T6' });
			await until(() => scroll().clientWidth < 520 && seen('T6'));
			assert.deepStrictEqual([direction(), zoom()], ['right', 1]);
			// a graph that begins in that room goes from top to bottom
			host.replaceChildren();
			show(job, 520);
			assert.strictEqual(direction(), 'down');
		});

		test('it begins with all of it in the middle, never larger than 100%', () => {
			show(small());
			near(zoom(), 1);
			assert.ok(['T1', 'T2', 'T3', 'T4'].every(seen));
			const s = scroll().getBoundingClientRect();
			const left = Math.min(...all('.job-node').map(b => b.getBoundingClientRect().left)), right = Math.max(...all('.job-node').map(b => b.getBoundingClientRect().right));
			near(left - s.left, s.right - right, 'as much room left as right');
		});

		test('it gets smaller when that shows all of it and can still be read', () => {
			show(jobOf({ id: 'T1' }, { id: 'T2' }, { id: 'T3', needs: ['T1'] }, { id: 'T4', needs: ['T1', 'T2'] }), 380);
			assert.ok(zoom() < 1 && zoom() >= 0.8, String(zoom()));
			assert.ok(['T1', 'T2', 'T3', 'T4'].every(seen));
		});

		test('a large one begins readable, at the task that runs; the button shows all of it, and the frame stays as high as it was', () => {
			show(chain(40, 21));
			near(zoom(), 1);
			assert.ok(seen('T21') && !seen('T1') && !seen('T40'));
			const height = scroll().offsetHeight;
			press('Show the whole graph');
			assert.ok(seen('T1') && seen('T40') && zoom() < 0.8);
			assert.strictEqual(scroll().offsetHeight, height);
		});

		test('a card is at most 420px high, a tab has more room', () => {
			const job = jobOf(...Array.from({ length: 40 }, (_, i): ITask => ({ id: `T${i + 1}`, needs: i > 1 ? [`T${i - 1}`] : [] })));
			show(job, 402);
			assert.strictEqual(scroll().clientHeight, 420);
			host.replaceChildren();
			show(job, 402, {}, false);
			assert.strictEqual(scroll().clientHeight, Math.round(Math.max(420, mainWindow.innerHeight * 0.7)));
		});

		test('the buttons zoom in steps, between 10% and 200%; the frame does not get lower', () => {
			show(small(), 1322);
			const height = scroll().offsetHeight;
			press('Zoom in');
			near(zoom() * 100, 120);
			for (let i = 0; i < 20; i++) {
				press('Zoom in');
			}
			near(zoom() * 100, 200);
			for (let i = 0; i < 40; i++) {
				press('Zoom out');
			}
			near(zoom() * 100, 10);
			assert.strictEqual(scroll().offsetHeight, height);
			press('Show the whole graph');
			near(zoom() * 100, 100);
		});

		test('Ctrl or Cmd with the wheel zooms at the pointer; the wheel alone does not', () => {
			show(chain(30, 15));
			const wheel = (over: WheelEventInit) => {
				const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...over });
				scroll().dispatchEvent(e);
				return e.defaultPrevented;
			};
			const before = box('T15').getBoundingClientRect();
			const at = { clientX: before.left + 30, clientY: before.top + 20 };
			assert.deepStrictEqual([wheel({ deltaY: -50, ...at }), zoom()], [false, 1]);
			assert.strictEqual(wheel({ deltaY: -50, ctrlKey: true, ...at }), true);
			const factor = zoom();
			assert.ok(factor > 1.2 && factor < 1.4, String(factor));
			near(box('T15').getBoundingClientRect().left, at.clientX - 30 * factor);
			assert.strictEqual(wheel({ deltaY: 5000, metaKey: true, ...at }), true);
			near(zoom(), 1);
			near(box('T15').getBoundingClientRect().left, before.left);
		});

		test('the background can be dragged, a box cannot', () => {
			show(chain(30, 15));
			const from = scroll().scrollLeft;
			const pointer = (type: string, target: EventTarget, x: number, buttons = 1) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons, clientX: x, clientY: 10 }));
			pointer('pointerdown', all('.job-graph-sizer')[0], 500);
			pointer('pointermove', scroll(), 420);
			assert.strictEqual(scroll().scrollLeft, from + 80);
			pointer('pointerup', scroll(), 420, 0);
			pointer('pointermove', scroll(), 300);
			assert.strictEqual(scroll().scrollLeft, from + 80);
			pointer('pointerdown', box('T15'), 500);
			pointer('pointermove', scroll(), 420);
			assert.deepStrictEqual([scroll().scrollLeft, scroll().classList.contains('job-graph-moving')], [from + 80, false]);
		});

		test('a new task: the graph goes to the running task, unless the user chose the zoom or the place', () => {
			const job = chain(30, 15);
			const view = show(job);
			const another = (id: string) => {
				addTasks(job, { id, needs: ['T30'] });
				view.draw(job);
			};
			scroll().scrollLeft = 0;
			another('T31');
			assert.ok(seen('T15'));
			// (as a wheel of the mouse does it)
			scroll().dispatchEvent(new WheelEvent('wheel', { deltaX: -50, bubbles: true, cancelable: true }));
			scroll().scrollLeft = 0;
			another('T32');
			assert.deepStrictEqual([seen('T1'), seen('T15'), zoom()], [true, false, 1]);
			press('Zoom in');
			another('T33');
			near(zoom() * 100, 120);
			press('Show the whole graph');
			another('T34');
			assert.ok(seen('T1') && seen('T34'), 'who wanted to see all of it still sees all of it');
		});

		test('hidden at first: it is drawn right as soon as it is seen', async () => {
			host.style.display = 'none';
			show(chain(12, 9), 1102);
			host.style.display = '';
			await until(() => direction() === 'right' && seen('T9'));
			near(zoom(), 1);
		});

		test('a scroll bar of the page that comes and goes does not change its height, real room does', async () => {
			show(jobOf({ id: 'T1' }, { id: 'T2' }), 382);
			const height = scroll().offsetHeight, before = zoom();
			host.style.width = '367px';
			await until(() => zoom() < before - 0.02);
			assert.strictEqual(scroll().offsetHeight, height);
			host.style.width = '320px';
			await until(() => scroll().offsetHeight < height);
		});
	});

	suite('keys', () => {
		test('one box is reached with Tab; the arrows go to the next box, Home and End to the first and the last one', () => {
			show(small());
			assert.deepStrictEqual(boxes().map(b => b.tabIndex), [0, -1, -1, -1]);
			box('T1').focus();
			const way = ['ArrowRight', 'ArrowDown', 'ArrowUp', 'End', 'Home', 'ArrowLeft'].map(k => {
				assert.strictEqual(key(k).defaultPrevented, true);
				return focused();
			});
			assert.deepStrictEqual(way, ['T2', 'T4', 'T2', 'Final check', 'T1', 'T1']);
			assert.deepStrictEqual(boxes().map(b => b.tabIndex), [0, -1, -1, -1]);
		});

		test('+, - and 0 zoom; keys with Ctrl, Cmd or Alt and all others belong to the page', () => {
			show(small(), 1322);
			key('+');
			key('=');
			near(zoom() * 100, 144);
			key('-');
			near(zoom() * 100, 120);
			key('0');
			near(zoom() * 100, 100);
			assert.deepStrictEqual([key('+', { metaKey: true }), key('0', { ctrlKey: true }), key('ArrowDown', { altKey: true }), key('a'), key('Enter')].map(e => e.defaultPrevented), [false, false, false, false, false]);
			near(zoom() * 100, 100);
		});
	});

	suite('icons and colours of the states', () => {
		const names = (visuals: Readonly<Record<string, IJobVisual>>) => Object.fromEntries(Object.entries(visuals).map(([k, v]) => [k, `${v.icon.id} ${v.tone}${v.spin ? ' spins' : ''}`]));

		test('one for every state, as the specification has it', () => {
			assert.deepStrictEqual(names(TASK_VISUALS), {
				draft: 'circle-large-outline muted', analyzing: 'loading run spins', blocked: 'clock muted', ready: 'play-circle accent', queued: 'list-ordered muted',
				running: 'loading run spins', completed: 'pass-filled ok', failed: 'error bad', cancelled: 'circle-slash muted'
			});
			assert.deepStrictEqual(Object.keys(TASK_VISUALS).sort(), [...TASK_STATES].sort());
			assert.deepStrictEqual(names(CASE_VISUALS), { pass: 'check ok', fail: 'close bad', unclear: 'question warn', not_run: 'circle-slash muted' });
			assert.deepStrictEqual(names(PROGRESS_VISUALS), { progress: 'arrow-up ok', partial: 'arrow-up warn', none: 'dash muted', stagnation: 'sync warn', regression: 'arrow-down bad', blocked: 'clock warn' });
			assert.deepStrictEqual(DECISION_PILLS, { continue: 'success', retry: 'accent', revise: 'accent', replan: 'accent', block: 'warning', abort: 'error' });
			assert.deepStrictEqual([Object.keys(DECISION_PILLS).sort(), Object.keys(ROLE_VISUALS).sort()], [[...DECISIONS].sort(), [...JOB_ROLES].sort()]);
			assert.strictEqual(new Set(['executor', 'verifier', 'judge'].map(r => names(ROLE_VISUALS)[r].split(' ')[1])).size, 3);
		});

		test('every tone has a colour', () => {
			const tones = new Set([TASK_VISUALS, STEP_VISUALS, REQUIREMENT_VISUALS, CASE_VISUALS, ACTION_VISUALS, PROGRESS_VISUALS, ROLE_VISUALS].flatMap(t => Object.values(t)).map(v => v.tone)).add(WAITS_FOR_USER.tone);
			for (const name of ['charts-red', 'charts-yellow', 'descriptionForeground', 'progressBar-background', 'textLink-foreground', 'charts-green', 'editorWarning-foreground', 'errorForeground', 'charts-blue', 'charts-purple', 'symbolIcon-classForeground']) {
				host.style.setProperty(`--vscode-${name}`, name);
			}
			const colours = [...tones].map(tone => {
				host.className = toneClass(tone);
				return mainWindow.getComputedStyle(host).getPropertyValue('--job-tone').trim();
			});
			assert.deepStrictEqual([colours.length, new Set(colours).size, colours.includes('')], [10, 10, false]);
		});

		test('waiting for the user, and done with something unchecked, look different', () => {
			const job = jobOf({ id: 'T1', state: 'blocked' }, { id: 'T2', state: 'completed', steps: [2, 2] });
			const icons = () => job.tasks.map(t => names({ x: taskVisual(job, t, true) }).x);
			assert.deepStrictEqual(icons(), ['clock muted', 'pass-filled ok']);
			add(job, { e: 'blocker', task: 'T1', kind: 'user', what: 'Which one?' }, { e: 'step_state', id: 'T2/S1', state: 'unproven' });
			assert.deepStrictEqual(icons(), ['comment-discussion user', 'pass ok']);
			add(job, { e: 'blocker', task: 'T1', kind: 'environment', what: 'No network' });
			assert.strictEqual(icons()[0], 'debug-restart warn', 'UI-226: set aside, tried again later');
		});

		test('nothing spins when the job does not go on', () => {
			const job = jobOf({ id: 'T1', state: 'running', steps: [2, 1] });
			add(job, { e: 'step_state', id: 'T1/S2', state: 'checking' });
			const t = taskOf(job, 'T1')!, s = stepOf(job, 'T1/S2')!;
			assert.deepStrictEqual([taskVisual(job, t, true), stepVisual(s, true), taskVisual(job, t, false), stepVisual(s, false)].map(v => jobIcon(v).className), [
				'job-icon job-tone-run codicon codicon-loading codicon-modifier-spin', 'job-icon job-tone-run codicon codicon-loading codicon-modifier-spin',
				'job-icon job-tone-muted codicon codicon-circle-large-outline', 'job-icon job-tone-muted codicon codicon-circle-large-outline'
			]);
		});
	});
});
