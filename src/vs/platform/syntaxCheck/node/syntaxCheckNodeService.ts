/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { Worker } from 'worker_threads';
import { Disposable } from '../../../base/common/lifecycle.js';
import { FileAccess, nodeModulesAsarPath, nodeModulesAsarUnpackedPath, nodeModulesPath } from '../../../base/common/network.js';
import { join } from '../../../base/common/path.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { ISyntaxCheckRequest, ISyntaxCheckResult, ISyntaxCheckService, ISyntaxError, newSyntaxErrors, SYNTAX_CHECK_MAX_CHARS, SyntaxLanguage, syntaxLanguageOf } from '../common/syntaxCheck.js';
import type { ISyntaxWorkerData, ISyntaxWorkerReply, ISyntaxWorkerRequest } from './syntaxCheckWorkerMain.js';

/** A text the worker does not answer in this time: the worker is ended (the window waits much shorter). */
const WORKER_ANSWER_MS = 10_000;
/** The worker (and the memory of its parsers) goes when nothing was checked for this long. */
const WORKER_IDLE_MS = 5 * 60_000;
const MAX_WORKER_FAILURES = 3;
/** Texts whose errors are remembered: the text after one change is the text before the next one. */
const REMEMBERED_TEXTS = 40;

const GRAMMARS: Partial<Record<SyntaxLanguage, string>> = { python: 'tree-sitter-python.wasm', go: 'tree-sitter-go.wasm', java: 'tree-sitter-java.wasm' };

/** CI-258: the syntax check in the shared process (see common/syntaxCheck.ts). */
export class SyntaxCheckNodeService extends Disposable implements ISyntaxCheckService {
	declare readonly _serviceBrand: undefined;

	private worker: Worker | undefined;
	private failures = 0;
	private nextId = 1;
	private readonly pending = new Map<number, (errors: ISyntaxError[] | undefined) => void>();
	private readonly remembered = new Map<string, ISyntaxError[]>();
	/** Grammars the worker has. */
	private readonly loaded = new Set<SyntaxLanguage>();
	private idle: ReturnType<typeof setTimeout> | undefined;

	constructor(
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@ILogService private readonly logService: ILogService
	) {
		super();
	}

	async check(request: ISyntaxCheckRequest): Promise<ISyntaxCheckResult | undefined> {
		const language = syntaxLanguageOf(request.path);
		if (!language || request.after.length > SYNTAX_CHECK_MAX_CHARS || (request.before?.length ?? 0) > SYNTAX_CHECK_MAX_CHARS) {
			return undefined;
		}
		const started = Date.now();
		try {
			const after = await this.errorsOf(language, request.path, request.after);
			if (!after) {
				return undefined;
			}
			// (without an error now, the older text does not matter)
			const before = after.length && request.before !== undefined ? await this.errorsOf(language, request.path, request.before) : [];
			if (!before) {
				return undefined;
			}
			const errors = newSyntaxErrors(request.path, request.before === undefined ? undefined : { text: request.before, errors: before }, { text: request.after, errors: after });
			return { errors, older: after.length - errors.length, ms: Date.now() - started };
		} catch (err) {
			this.logService.warn('[SyntaxCheck] Not checked:', err instanceof Error ? err.message : String(err));
			return undefined;
		}
	}

	private async errorsOf(language: SyntaxLanguage, path: string, text: string): Promise<ISyntaxError[] | undefined> {
		const key = `${/\.\w+$/.exec(path)?.[0] ?? ''}|${createHash('sha1').update(text).digest('base64')}`;
		const had = this.remembered.get(key);
		if (had) {
			this.remembered.delete(key);
			this.remembered.set(key, had);
			return had;
		}
		if (this.failures >= MAX_WORKER_FAILURES) {
			return undefined;
		}
		const treeSitter = GRAMMARS[language] && !this.loaded.has(language) ? await this.readGrammar(GRAMMARS[language]) : undefined;
		const errors = await this.ask({ id: this.nextId++, language, path, text, ...(treeSitter ? { treeSitter } : {}) });
		if (errors) {
			this.remembered.set(key, errors);
			if (this.remembered.size > REMEMBERED_TEXTS) {
				this.remembered.delete(this.remembered.keys().next().value!);
			}
		}
		return errors;
	}

	private async readGrammar(file: string): Promise<ISyntaxWorkerRequest['treeSitter']> {
		const folder = (base: typeof nodeModulesPath | typeof nodeModulesAsarPath | typeof nodeModulesAsarUnpackedPath) => FileAccess.asFileUri(`${base}/@vscode/tree-sitter-wasm/wasm`).fsPath;
		const built = this.environmentService.isBuilt;
		const wasm = folder(built ? nodeModulesAsarUnpackedPath : nodeModulesPath);
		const [library, runtime, grammar] = await Promise.all([
			fs.readFile(join(folder(built ? nodeModulesAsarPath : nodeModulesPath), 'tree-sitter.js'), 'utf8'), fs.readFile(join(wasm, 'tree-sitter.wasm')), fs.readFile(join(wasm, file))
		]);
		return { library, runtime, grammar };
	}

	private ask(request: ISyntaxWorkerRequest): Promise<ISyntaxError[] | undefined> {
		const worker = this.worker ??= this.startWorker();
		return new Promise(resolve => {
			const timer = setTimeout(() => this.stopWorker(worker, `no answer for a ${request.language} file of ${request.text.length} characters`), WORKER_ANSWER_MS);
			this.pending.set(request.id, errors => {
				clearTimeout(timer);
				resolve(errors);
			});
			if (request.treeSitter) {
				this.loaded.add(request.language);
			}
			clearTimeout(this.idle);
			this.idle = setTimeout(() => this.stopWorker(this.worker), WORKER_IDLE_MS);
			worker.postMessage(request);
		});
	}

	private startWorker(): Worker {
		const workerData: ISyntaxWorkerData = { typescript: join(this.environmentService.builtinExtensionsPath, 'node_modules', 'typescript', 'lib', 'typescript.js') };
		const worker = new Worker(FileAccess.asFileUri('vs/platform/syntaxCheck/node/syntaxCheckWorkerMain.js').fsPath, { name: 'Syntax check worker', workerData });
		worker.unref();
		worker.on('message', (reply: ISyntaxWorkerReply) => {
			if (reply.failed) {
				this.logService.warn('[SyntaxCheck] Not checked:', reply.failed);
			}
			const done = this.pending.get(reply.id);
			this.pending.delete(reply.id);
			done?.(reply.errors);
		});
		worker.on('error', err => this.stopWorker(worker, err instanceof Error ? err.message : String(err)));
		return worker;
	}

	private stopWorker(worker: Worker | undefined, failure?: string): void {
		if (!worker || worker !== this.worker) {
			return;
		}
		if (failure) {
			this.failures++;
			this.logService.warn(`[SyntaxCheck] The worker was ended: ${failure}`);
		}
		this.worker = undefined;
		this.loaded.clear();
		clearTimeout(this.idle);
		worker.terminate();
		const waiting = [...this.pending.values()];
		this.pending.clear();
		waiting.forEach(done => done(undefined));
	}

	override dispose(): void {
		this.stopWorker(this.worker);
		super.dispose();
	}
}
