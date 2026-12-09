import type { EvaluationJobData } from '@evaluation/types';

/** Same shape as in monitor-server, which puts it in the queue through its outbox. */
export interface UploadPayload {
  uploadId: string;
  s3Path: string;
  websiteId: number;
  pageId: number;
  url: string;
  userId: number;
  institutionId: number;
  directoryIds: number[];
}

/**
 * The job arrives with `outboxId` and `payload`. The processor copies the payload to the top,
 * where the journal and the rollback of the private evaluations expect it.
 */
export type UploadJobData = EvaluationJobData & { outboxId: string; payload: UploadPayload };
