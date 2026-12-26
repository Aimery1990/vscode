/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, Dimension, WindowIntervalTimer } from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { formatAiAgentLog } from '../../common/aiAgentOutput.js';
import { IStartNow, startNow } from '../../common/orchestration/jobGraph.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from '../aiAgentLiveRuns.js';
import { readInterruptedRun } from '../aiAgentProgressSaver.js';
import { ThrottledDraw } from '../liveDraw.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketWorkflowRuntimeService } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { JobPanel, shownPathOf } from './jobPanel.js';

/*
 * AI-07: "Open full view": the job of a run of an AI Agent card in a tab of its own. While the run goes on it shows the
 * run, afterwards the log of it, so it is there again after a restart of AnyAgent (as long as the log is there).
 * Also what the view on a card needs from the window: files, tabs (jobWindow).
 */

/** What a tab needs to find its job again. */
export interface IJobTab {
	readonly id: string;
	/** The folder that holds the run logs. */
	readonly folder: URI;
	/** The name of the log without its ending; undefined: nothing was written yet. */
	readonly log?: string;
	/** The card and its ticket. */
	readonly title: string;
	/** The id or the title of the card, when its run can be continued (`folder` is its ticket then): a question can be answered in the tab too. */
	readonly card?: string;
}

const jobEditorIcon = registerIcon('anyagent-job-editor-icon', Codicon.listTree, localize('anyagentJobEditorIcon', "Icon of the tab with the work of an AI Agent run."));

export class JobEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.anyagentJob';

	/** `tab.log` changes when the run goes on in another log (Continue after a long run). */
	constructor(public tab: IJobTab) {
		super();
	}

	override get typeId(): string { return JobEditorInput.ID; }
	override get resource(): URI { return URI.from({ scheme: 'vscode-anyagent-job', path: `/${encodeURIComponent(this.tab.id)}` }); }
	override getName(): string { return this.tab.title; }
	override getIcon(): ThemeIcon { return jobEditorIcon; }

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return other instanceof JobEditorInput ? other.tab.id === this.tab.id : super.matches(other);
	}
}

export class JobEditorInputSerializer implements IEditorSerializer {
	canSerialize(input: EditorInput): boolean {
		return input instanceof JobEditorInput;
	}

	serialize(input: EditorInput): string | undefined {
		return input instanceof JobEditorInput ? JSON.stringify({ ...input.tab, folder: input.tab.folder.toString() }) : undefined;
	}

	deserialize(_instantiationService: IInstantiationService, raw: string): JobEditorInput | undefined {
		try {
			const { id, folder, log, title, card } = JSON.parse(raw) as Partial<Record<keyof IJobTab, unknown>>;
			return typeof id === 'string' && typeof folder === 'string' && typeof title === 'string' ? new JobEditorInput({ id, folder: URI.parse(folder), title, ...(typeof log === 'string' ? { log } : {}), ...(typeof card === 'string' ? { card } : {}) }) : undefined;
		} catch {
			return undefined;
		}
	}
}

/** The run that works on this job now. */
function runOfJob(id: string): IAiAgentLiveRun | undefined {
	return [...aiAgentLiveRuns.running()].map(key => aiAgentLiveRuns.get(key)).find(run => run?.job?.job.id === id);
}

export class JobEditor extends EditorPane {
	static readonly ID = 'workbench.editor.anyagentJob';

	private root!: HTMLElement;
	private content!: HTMLElement;
	private readonly shown = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@IEditorService private readonly editorService: IEditorService
	) {
		super(JobEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('div.job-editor', { tabindex: '-1' }));
		this.content = append(this.root, $('div.job-editor-content'));
	}

	override async setInput(input: JobEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.shown.clear();
		clearNode(this.content);
		/** The newest run of this job in this window. */
		let run: IAiAgentLiveRun | undefined;
		const panel = this.shown.add(new JobPanel({
			place: 'tab', files: this.fileService,
			copy: text => {
				this.clipboardService.writeText(text);
				this.notificationService.status('Copied to clipboard.', { hideAfter: 3000 });
			},
			runText: () => run?.result ? formatAiAgentLog({ ...run.result, trace: [] }) : '',
			read: () => draw(),
			openFile: path => { void this.editorService.openEditor({ resource: URI.file(path), options: { pinned: true } }); },
			shownPath: path => shownPathOf(path, run?.result?.changes ?? run?.changes ?? []),
			reply: () => {
				const { id, folder, card } = input.tab;
				return run && !run.result ? replyTo(run) : card !== undefined && jobWindow ? (question, text) => jobWindow!.goOn({ folder, card, job: id }, question.id, text) : undefined;
			},
			startNow: () => run && !run.result ? startIn(run) : undefined
		}));
		const note = append(this.content, $('div.job-editor-note', { role: 'status' }));
		append(this.content, panel.element);
		const draw = () => {
			run = runOfJob(input.tab.id) ?? run;
			const log = run?.result?.job?.log;
			if (log && log !== input.tab.log) {
				input.tab = { ...input.tab, log };
			}
			const state = panel.draw({ running: !!run && !run.result, store: run?.job, ref: input.tab, folder: input.tab.folder });
			note.textContent = state === 'reading' ? 'Reading the run log...' : state === 'gone' ? 'The run log is not there any more, so the work of this run cannot be shown.' : '';
			panel.element.style.display = state === 'shown' ? '' : 'none';
		};
		draw();
		const live = this.shown.add(new ThrottledDraw(this.root, draw));
		this.shown.add(aiAgentLiveRuns.onDidChange(key => {
			if (key === run?.key || aiAgentLiveRuns.get(key)?.job?.job.id === input.tab.id) {
				live.request();
			}
		}));
		// (what waited while the tab was hidden)
		this.shown.add(new WindowIntervalTimer(this.root)).cancelAndSet(() => live.retry(), 1000);
	}

	override clearInput(): void {
		this.shown.clear();
		clearNode(this.content);
		super.clearInput();
	}

	override focus(): void {
		super.focus();
		this.root.focus();
	}

	override layout(dimension: Dimension): void {
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
	}
}

/** The user's answer to a question of a run that goes on: the task that waits for it goes on by itself. */
export function replyTo(run: IAiAgentLiveRun): (question: { readonly id: string }, text: string) => Promise<void> {
	return async (question, text) => {
		if (!run.job || run.job.job.end || run.result) {
			throw new Error('The run has ended meanwhile.');
		}
		run.job.add({ e: 'reply', id: question.id, reply: text });
		aiAgentLiveRuns.changed(run.key);
	};
}

/** The user has a task of a run that goes on begin now; the answer says why when it cannot. */
export function startIn(run: IAiAgentLiveRun): (task: string) => IStartNow {
	return task => {
		if (!run.job || run.result) {
			return { why: 'The run has ended.' };
		}
		const started = startNow(run.job, task);
		aiAgentLiveRuns.changed(run.key);
		return started;
	};
}

// ----- the window -----

/** A card on a ticket whose run is over and can be continued. */
export interface IEndedCard {
	/** The folder of the ticket. */
	readonly folder: URI;
	/** The id or the title of the card. */
	readonly card: string;
	/** The id of its job. */
	readonly job: string;
}

/** What the view of a job on a card needs from the window (undefined: no window, a test). */
export let jobWindow: JobWindow | undefined;

export class JobWindow extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentJobWindow';

	constructor(
		@IFileService public readonly files: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super();
		jobWindow = this;
	}

	override dispose(): void {
		if (jobWindow === this) {
			jobWindow = undefined;
		}
		super.dispose();
	}

	openFile(path: string): void {
		void this.editorService.openEditor({ resource: URI.file(path), options: { pinned: true } });
	}

	openTab(tab: IJobTab): void {
		void this.editorService.openEditor(new JobEditorInput(tab), { pinned: true });
	}

	/** The user's answer to a question of a job that has ended: the card's Continue, and the answer is there before its tasks are taken up again. */
	async goOn(card: IEndedCard, question: string, text: string): Promise<void> {
		const { folder } = card;
		const key = aiAgentLiveRuns.cardKey(folder.fsPath, card.card);
		if (!aiAgentLiveRuns.beginStart(key)) {
			throw new Error('The card is running already.');
		}
		const given = new DeferredPromise<void>();
		const listener = aiAgentLiveRuns.onDidChange(changed => {
			// (until it starts, the run before it is still there)
			const live = changed === key && !given.isSettled ? aiAgentLiveRuns.get(key) : undefined;
			const job = live?.result ? undefined : live?.job;
			if (!job) {
				return;
			}
			if (job.job.id === card.job) {
				given.complete();
				job.add({ e: 'reply', id: question, reply: text });
			} else {
				given.error(new Error('The goal of the card was changed after the question was asked, so the work begins anew and does not know the question.'));
			}
		});
		const run = async () => {
			const { runtime, workspaces } = this.instantiationService.invokeFunction(accessor => ({ runtime: accessor.get(ITicketWorkflowRuntimeService), workspaces: accessor.get(IWorkspacesExplorerService) }));
			const root = await workspaces.findWorkspaceRootUri(folder) ?? folder;
			// (a tab can be older than the last run of its card)
			const [ticket, cutOff] = await Promise.all([runtime.getTicket(root, folder.toString()), readInterruptedRun(this.files, key, folder, card.card, undefined)]);
			const saved = [cutOff?.progress, ...Object.values(ticket.customMetadata).map(value => pickAiAgentRunRecord(value)?.progress)];
			if (!saved.some(progress => progress?.job?.id === card.job)) {
				return 'The card has no saved progress of this work any more: it was run anew, or its result was removed.';
			}
			const result = await runtime.runTicket({ workspaceUri: root, ticketIdOrPath: folder.toString(), onlyFieldId: card.card, runBy: 'User', aiAgentContinue: true });
			return result.success ? undefined : result.stepResults.find(r => r.fieldType === 'ai_agent')?.error || result.error || 'unknown error';
		};
		run().catch(err => err instanceof Error ? err.message : String(err)).then(failure => {
			listener.dispose();
			aiAgentLiveRuns.endStart(key, failure);
			if (!given.isSettled) {
				given.error(new Error(failure ?? 'The run ended before it had read the answer.'));
			}
		});
		return given.p;
	}
}

registerWorkbenchContribution2(JobWindow.ID, JobWindow, WorkbenchPhase.BlockRestore);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(JobEditor, JobEditor.ID, localize('anyagentJobEditor', "AI Agent Work")),
	[new SyncDescriptor(JobEditorInput)]
);
Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(JobEditorInput.ID, JobEditorInputSerializer);
