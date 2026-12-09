import { DeleteObjectCommand, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { InvalidReportError } from '@evaluation/queues/workers/upload/report-validation';

/** Same limit as monitor-server. */
export const MAX_REPORT_BYTES = 15 * 1024 * 1024;

/** The reports that users sent to S3, waiting to be read. */
export class UploadedReportStorage {
  constructor(
    private readonly client: S3Client = new S3Client({ region: process.env.AWS_REGION }),
    private readonly bucket: string = process.env.AWS_S3_BUCKET_NAME || '',
  ) {}

  async read(path: string): Promise<string> {
    try {
      const { Body, ContentLength } = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: path }),
      );
      if (!Body || (ContentLength ?? 0) > MAX_REPORT_BYTES) {
        throw new InvalidReportError('The file is empty or too large.');
      }
      return await Body.transformToString();
    } catch (error) {
      if ((error as Error).name === 'NoSuchKey') {
        throw new InvalidReportError('The file no longer exists.');
      }
      throw error;
    }
  }

  async delete(path: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: path }));
  }
}
