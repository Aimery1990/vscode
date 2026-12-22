/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { registerQuizPdfPrinter } from '../browser/quizDownload.js';

// CI-225 (ANYAG-0967): the Quiz card's "Download" as PDF prints the exam paper in a hidden window of the desktop app
class QuizPdfPrinterContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentQuizPdfPrinter';
	constructor(@INativeHostService native: INativeHostService) {
		registerQuizPdfPrinter(async (html, pageSize) => (await native.printHtmlToPdf(html, { pageSize })).buffer);
	}
}
registerWorkbenchContribution2(QuizPdfPrinterContribution.ID, QuizPdfPrinterContribution, WorkbenchPhase.BlockRestore);
