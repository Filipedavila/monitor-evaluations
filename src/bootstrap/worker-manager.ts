import { Queue, Worker } from 'bullmq';
import { AppContainer } from './container';
import { QUEUE_NAMES } from '@infrastructure/queues/queues.config';
import { createQueueTelemetry } from '@infrastructure/queues/connection';
import {
  createEvaluationPrivateProcessor,
  createEvaluationPrivateRecovery,
  attachEvaluationPrivateWorkerEvents,
} from '@evaluation/queues/workers/private/evaluation-private.worker';
import {
  createEvaluationPublicProcessor,
  createEvaluationPublicRecovery,
  attachEvaluationPublicWorkerEvents,
} from '@evaluation/queues/workers/public/evaluation-public.worker';
import {
  createUploadFailureHandler,
  createUploadProcessor,
} from '@evaluation/queues/workers/upload/evaluation-upload.worker';
import { attachUploadWorkerEvents } from '@evaluation/queues/workers/shared/events/worker-events';
import { env } from '../config/env';

export interface WorkerInfrastructure {
  workers: Worker[];
  queues: Queue[];
}

export function setupWorkers(container: AppContainer): WorkerInfrastructure {
  const { connection, eventBus, ...deps } = container;
  // For the workers, which are all evaluations or uploads, so that the trace follows each job
  const options = { connection, telemetry: createQueueTelemetry() };

  const privateDlqQueue = new Queue(QUEUE_NAMES.EVAL_PRIVATE_DLQ, { connection });
  const publicDlqQueue = new Queue(QUEUE_NAMES.EVAL_PUBLIC_DLQ, { connection });
  const metricsRollbackQueue = new Queue(QUEUE_NAMES.EVAL_PRIVATE_ROLLBACK, { connection });

  const privateProcessor = createEvaluationPrivateProcessor({
    metricsRollbackQueue: metricsRollbackQueue,
    dlqQueue: privateDlqQueue,
    ...deps,
    eventBus,
  });

  // Same processing as the private queue, with its own failures and concurrency, so that
  // the global evaluation does not hold back the evaluations users ask for
  const quarterlyDlqQueue = new Queue(QUEUE_NAMES.EVAL_QUARTERLY_DLQ, { connection });
  const quarterlyProcessor = createEvaluationPrivateProcessor({
    metricsRollbackQueue: metricsRollbackQueue,
    dlqQueue: quarterlyDlqQueue,
    ...deps,
    eventBus,
  });

  const publicProcessor = createEvaluationPublicProcessor({
    dlqQueue: publicDlqQueue,
    ...deps,
    eventBus,
  });

  const privateWorker = new Worker(QUEUE_NAMES.EVAL_PRIVATE, privateProcessor, {
    ...options,
    concurrency: env.PRIVATE_WORKER_CONCURRENCY,
    lockDuration: 180000,
  });
  // Jobs that stall for good never reach the processor: the recovery fails their page
  attachEvaluationPrivateWorkerEvents(
    privateWorker,
    eventBus,
    createEvaluationPrivateRecovery({
      metricsRollbackQueue,
      dlqQueue: privateDlqQueue,
      ...deps,
      eventBus,
    }),
  );

  const quarterlyWorker = new Worker(QUEUE_NAMES.EVAL_QUARTERLY, quarterlyProcessor, {
    ...options,
    concurrency: env.QUARTERLY_WORKER_CONCURRENCY,
    lockDuration: 180000,
  });
  attachEvaluationPrivateWorkerEvents(
    quarterlyWorker,
    eventBus,
    createEvaluationPrivateRecovery({
      metricsRollbackQueue,
      dlqQueue: quarterlyDlqQueue,
      ...deps,
      eventBus,
    }),
  );

  const publicWorker = new Worker(QUEUE_NAMES.EVAL_PUBLIC, publicProcessor, {
    ...options,
    concurrency: env.PUBLIC_WORKER_CONCURRENCY,
    lockDuration: 180000,
  });
  attachEvaluationPublicWorkerEvents(
    publicWorker,
    eventBus,
    createEvaluationPublicRecovery({ dlqQueue: publicDlqQueue, ...deps, eventBus }),
  );

  const uploadDlqQueue = new Queue(QUEUE_NAMES.EVAL_UPLOAD_DLQ, { connection });
  const uploadDeps = {
    metricsRollbackQueue,
    dlqQueue: uploadDlqQueue,
    ...deps,
    eventBus,
  };
  const uploadWorker = new Worker(QUEUE_NAMES.EVAL_UPLOAD, createUploadProcessor(uploadDeps), {
    ...options,
    concurrency: env.UPLOAD_WORKER_CONCURRENCY,
    lockDuration: 180000,
  });
  attachUploadWorkerEvents(uploadWorker, createUploadFailureHandler(uploadDeps));

  return {
    workers: [privateWorker, quarterlyWorker, publicWorker, uploadWorker],
    queues: [
      privateDlqQueue,
      quarterlyDlqQueue,
      publicDlqQueue,
      uploadDlqQueue,
      metricsRollbackQueue,
    ],
  };
}
