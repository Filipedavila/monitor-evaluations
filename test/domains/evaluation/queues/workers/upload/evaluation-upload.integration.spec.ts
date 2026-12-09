import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';
import { DataSource } from 'typeorm';
import { EvaluationParserService } from '@evaluation/application/evaluation-parser.service';
import { createUploadProcessor } from '@evaluation/queues/workers/upload/evaluation-upload.worker';
import { reportHash } from '@evaluation/queues/workers/upload/report-validation';

/** Real BullMQ and the real statements on the server's tables; storage and metrics mocked. */
describe('evaluation upload worker', () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let dataSource: DataSource;
  let queue: Queue;
  let events: QueueEvents;
  let worker: Worker;
  let connection: { host: string; port: number };

  const UPLOAD = '00000000-0000-0000-0000-000000000001';
  const MESSAGE = '00000000-0000-0000-0000-000000000002';
  const URL_OF_PAGE = 'https://www.a.pt';
  const report = (score = '7.5') => {
    const content = {
      metadata: { title: 't', url: URL_OF_PAGE, evaluatedAt: new Date().toISOString() },
      snapshot: { html: '<html></html>', sizeInBytes: 13, hash: 'x' },
      telemetry: { totalHtmlTags: 2 },
      scoring: { conform: '1@2@3', score, rulesOccurrences: {}, assertionEvidence: {} },
    };
    return JSON.stringify({ hash: reportHash(content), ...content });
  };

  const deps = {
    uploadedReports: { read: jest.fn(), delete: jest.fn().mockResolvedValue(undefined) },
    evaluationRepository: {
      upsertEvaluation: jest.fn(),
      completeEvaluation: jest.fn(),
      delete: jest.fn(),
    },
    evaluationStore: { save: jest.fn(), delete: jest.fn() },
    evaluationPersister: { publishMetrics: jest.fn() },
    evaluationParser: new EvaluationParserService({ error: jest.fn() } as never),
    metricsRollbackQueue: { add: jest.fn().mockResolvedValue({}) },
    dlqQueue: { add: jest.fn() },
  };

  beforeAll(async () => {
    [postgres, redis] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').start(),
      new GenericContainer('redis:7-alpine')
        .withExposedPorts(6379)
        .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
        .start(),
    ]);
    dataSource = await new DataSource({
      type: 'postgres',
      url: postgres.getConnectionUri(),
    }).initialize();
    await dataSource.query(`
      CREATE TABLE evaluation_uploads (
        id uuid PRIMARY KEY, status varchar NOT NULL, evaluation_id int,
        error_message varchar(255), updated_at timestamptz
      );
      CREATE TABLE outbox (id uuid PRIMARY KEY, status varchar NOT NULL, error_reason varchar);
    `);
    connection = { host: redis.getHost(), port: redis.getMappedPort(6379) };
    queue = new Queue('upload-test', { connection });
    events = new QueueEvents('upload-test', { connection });
    await events.waitUntilReady();
    const processor = createUploadProcessor({ ...deps, dataSource } as never);
    worker = new Worker('upload-test', processor, { connection });
  }, 180_000);

  afterAll(async () => {
    await worker?.close();
    await events?.close();
    await queue?.close();
    await dataSource?.destroy();
    await Promise.all([postgres?.stop(), redis?.stop()]);
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE evaluation_uploads, outbox');
    await dataSource.query(`INSERT INTO evaluation_uploads VALUES ($1, 'PENDING')`, [UPLOAD]);
    await dataSource.query(`INSERT INTO outbox VALUES ($1, 'processing')`, [MESSAGE]);
    jest.clearAllMocks();
    deps.uploadedReports.read.mockResolvedValue(report());
    deps.evaluationRepository.upsertEvaluation.mockResolvedValue({ id: 42 });
    deps.evaluationStore.save.mockResolvedValue(undefined);
  });

  /** Runs one job, added as the server's outbox adds it. */
  async function run() {
    const job = await queue.add(
      'evaluation-upload',
      {
        outboxId: MESSAGE,
        payload: {
          uploadId: UPLOAD,
          s3Path: 'evaluations_upload/7/x.json',
          websiteId: 3,
          pageId: 7,
          url: URL_OF_PAGE,
          userId: 5,
          institutionId: 2,
          directoryIds: [1],
        },
      },
      { attempts: 3, backoff: { type: 'fixed', delay: 50 }, removeOnFail: true },
    );
    await job.waitUntilFinished(events, 30_000).catch(() => undefined);
  }
  const upload = async () => (await dataSource.query('SELECT * FROM evaluation_uploads'))[0];
  const message = async () => (await dataSource.query('SELECT * FROM outbox'))[0];

  it('stores the evaluation, closes the upload and removes the file', async () => {
    await run();

    expect(await upload()).toMatchObject({ status: 'COMPLETED', evaluation_id: 42 });
    expect(await message()).toMatchObject({ status: 'completed' });
    expect(deps.evaluationRepository.upsertEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: 7, createdById: 5 }),
      1,
    );
    expect(deps.evaluationStore.save).toHaveBeenCalledWith(
      expect.objectContaining({
        evalIdentifier: expect.objectContaining({ evaluationId: 42, websiteId: 3, pageId: 7 }),
      }),
    );
    expect(deps.evaluationPersister.publishMetrics).toHaveBeenCalled();
    expect(deps.uploadedReports.delete).toHaveBeenCalledWith('evaluations_upload/7/x.json');
  });

  it('refuses a wrong report at once, with the reason, without touching evaluations', async () => {
    deps.uploadedReports.read.mockResolvedValue('{}');

    await run();

    expect(await upload()).toMatchObject({
      status: 'FAILED',
      error_message: expect.stringContaining('incomplete'),
    });
    expect(await message()).toMatchObject({ status: 'failed' });
    expect(deps.uploadedReports.read).toHaveBeenCalledTimes(1);
    expect(deps.evaluationRepository.upsertEvaluation).not.toHaveBeenCalled();
    expect(deps.dlqQueue.add).not.toHaveBeenCalled();
  });

  it('retries a passing fault, keeping the same evaluation', async () => {
    deps.evaluationStore.save.mockRejectedValueOnce(new Error('S3 down'));

    await run();

    expect(await upload()).toMatchObject({ status: 'COMPLETED', evaluation_id: 42 });
    const [, [secondAttempt]] = deps.evaluationRepository.upsertEvaluation.mock.calls;
    expect(secondAttempt.id).toBe(42);
  });

  it('after the last attempt, undoes what it did and keeps the job in the DLQ', async () => {
    deps.evaluationStore.save.mockRejectedValue(new Error('S3 down'));

    await run();

    expect(await upload()).toMatchObject({ status: 'FAILED', evaluation_id: null });
    expect(await message()).toMatchObject({ status: 'failed', error_reason: 'S3 down' });
    expect(deps.evaluationRepository.delete).toHaveBeenCalledWith(42);
    expect(deps.dlqQueue.add).toHaveBeenCalledTimes(1);
  });
});
