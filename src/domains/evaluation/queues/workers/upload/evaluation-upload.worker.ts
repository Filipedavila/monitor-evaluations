import { Job, UnrecoverableError } from 'bullmq';
import { Evaluation } from '@evaluation/domain/entities/evaluation.entity';
import { createEvaluationEntity } from '@evaluation/domain/evaluation-metrics.domain';
import { UploadedReportStorage } from '@evaluation/infrastructure/storage/uploaded-report.storage';
import { createLogger } from '@logger/logger';
import PRIVATE_CONFIG from '../private/evaluation.private.config';
import {
  createRollbackPrivateExecutor,
  EvaluationPrivateWorkerDeps,
} from '../private/rollback-executor.private';
import { RollbackJournal } from '../shared/rollback/rollback-journal';
import { createSharedSteps } from '../shared/shared-steps';
import { InvalidReportError, parseUploadedReport } from './report-validation';
import { createUploadState } from './upload-state';
import { UploadJobData } from './upload.types';

export interface UploadWorkerDeps extends EvaluationPrivateWorkerDeps {
  uploadedReports: UploadedReportStorage;
}

const LOGGER_CONTEXT = 'EvaluationUploadWorker';

/** Last attempt, or a report that will never be accepted. */
export function createUploadFailureHandler(deps: UploadWorkerDeps) {
  const logger = createLogger(LOGGER_CONTEXT);
  const state = createUploadState(deps.dataSource);
  const rollback = createRollbackPrivateExecutor(deps, logger);

  return async function fail(job: Job<UploadJobData>, error: Error): Promise<void> {
    const { outboxId, payload } = job.data;
    const invalid = error instanceof InvalidReportError;

    await rollback(job);
    await state.set(payload.uploadId, 'FAILED', {
      errorMessage: invalid ? error.message : 'The report could not be processed.',
    });
    await state.closeMessage(outboxId, 'failed', error.message);

    // A wrong report is the user's to fix; anything else is ours to look at
    if (!invalid) {
      await deps.dlqQueue.add('failed-job', {
        originalJobId: job.id,
        data: { outboxId, payload },
        error: { message: error.message, stack: error.stack },
        failedAt: new Date().toISOString(),
      });
    }
  };
}

/**
 * Evaluations made by the AccessMonitor extension: the private workflow without the engine.
 * The page is neither claimed nor marked as failed, since it is not being evaluated here.
 */
export function createUploadProcessor(deps: UploadWorkerDeps) {
  const logger = createLogger(LOGGER_CONTEXT);
  const state = createUploadState(deps.dataSource);
  const steps = createSharedSteps(deps, PRIVATE_CONFIG);
  const fail = createUploadFailureHandler(deps);

  return async function process(job: Job<UploadJobData>): Promise<void> {
    const { outboxId, payload } = job.data;
    const { uploadId, s3Path, websiteId, pageId, url, userId, institutionId, directoryIds } =
      payload;

    // Sent again after being handled, or its page was removed meanwhile
    const status = await state.statusOf(uploadId);
    if (!status || status === 'COMPLETED' || status === 'FAILED') {
      await state.closeMessage(outboxId, status === 'FAILED' ? 'failed' : 'completed');
      return;
    }

    try {
      await state.set(uploadId, 'PROCESSING');
      await job.updateData({
        ...job.data,
        websiteId,
        pageId,
        url,
        userId,
        institutionId,
        directoryIds,
      });

      const report = parseUploadedReport(await deps.uploadedReports.read(s3Path), url);
      const evaluationDate = report.metadata.evaluatedAt;
      const journal = new RollbackJournal(job);

      const isNewEvaluation = !job.data.evaluationId;
      const evaluation = new Evaluation();
      evaluation.evaluationDate = new Date(evaluationDate);
      evaluation.pageId = pageId;
      evaluation.createdById = userId;
      if (job.data.evaluationId) evaluation.id = job.data.evaluationId;

      const { id: evaluationId } = await deps.evaluationRepository.upsertEvaluation(
        evaluation,
        PRIVATE_CONFIG.contextId,
      );
      if (isNewEvaluation) await journal.recordCreatedEvaluation(evaluationId);

      const metrics = deps.evaluationParser.parseIngestionMetrics(
        evaluationId,
        directoryIds,
        institutionId,
        websiteId,
        pageId,
        report.scoring.score,
        evaluationDate,
        report.scoring.rulesOccurrences,
      );

      await steps.saveToStorage(job, evaluationId, evaluationDate, report, journal);
      await deps.evaluationRepository.completeEvaluation(
        evaluationId,
        createEvaluationEntity(report),
        PRIVATE_CONFIG.pageTable,
        pageId,
      );

      // Recorded first: a publish that fails may still have reached the stream
      await journal.recordMetricsPublished();
      await deps.evaluationPersister.publishMetrics({ evaluationId, metrics });

      await state.set(uploadId, 'COMPLETED', { evaluationId });
      await state.closeMessage(outboxId, 'completed');
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const invalid = err instanceof InvalidReportError;
      logger.error(`Upload ${uploadId} (page ${pageId}): ${err.message}`, err.stack);

      if (invalid || job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await fail(job, err);

      throw invalid ? new UnrecoverableError(err.message) : err;
    }

    // Already evaluated: a file left behind expires in the bucket
    await deps.uploadedReports.delete(s3Path).catch((error: unknown) => {
      logger.warn(`Could not delete ${s3Path}: ${String(error)}`);
    });
  };
}
