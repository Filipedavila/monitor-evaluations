import { DataSource } from 'typeorm';

export type UploadStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

/** The upload of monitor-server, and the outbox message that brought it. */
export function createUploadState(dataSource: DataSource) {
  return {
    async statusOf(uploadId: string): Promise<UploadStatus | undefined> {
      const [row] = await dataSource.query('SELECT status FROM evaluation_uploads WHERE id = $1', [
        uploadId,
      ]);
      return row?.status;
    },

    async set(
      uploadId: string,
      status: UploadStatus,
      result: { evaluationId?: number; errorMessage?: string } = {},
    ): Promise<void> {
      await dataSource.query(
        `UPDATE evaluation_uploads
         SET status = $2, evaluation_id = $3, error_message = $4, updated_at = NOW()
         WHERE id = $1`,
        [uploadId, status, result.evaluationId ?? null, result.errorMessage?.slice(0, 255) ?? null],
      );
    },

    /** Otherwise the server's relayer takes the message as lost and sends it again. */
    async closeMessage(
      outboxId: string,
      status: 'completed' | 'failed',
      reason: string | null = null,
    ): Promise<void> {
      await dataSource.query('UPDATE outbox SET status = $2, error_reason = $3 WHERE id = $1', [
        outboxId,
        status,
        reason?.slice(0, 255) ?? null,
      ]);
    },
  };
}
