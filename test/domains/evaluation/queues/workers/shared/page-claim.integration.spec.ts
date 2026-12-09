import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import { createPageClaim } from '@domains/evaluation/queues/workers/shared/page-claim';

/** Real Postgres, with only the columns the claim uses. */
describe('page claim', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;
  let claim: ReturnType<typeof createPageClaim>;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    dataSource = await new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
    }).initialize();
    await dataSource.query(`
      CREATE TYPE page_status_enum AS ENUM ('PENDING','QUEUED','RUNNING','EVALUATED','FAILED');
      CREATE TABLE page_contexts_ams (
        page_id int PRIMARY KEY,
        page_status page_status_enum NOT NULL,
        started_at timestamptz
      );
    `);
    claim = createPageClaim(dataSource, 'page_contexts_ams');
  }, 120_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await container?.stop();
  });

  beforeEach(() => dataSource.query('DELETE FROM page_contexts_ams'));

  const page = (status: string, startedMinutesAgo: number | null = null) =>
    dataSource.query(
      `INSERT INTO page_contexts_ams VALUES (1, $1, NOW() - make_interval(mins => $2::int))`,
      [status, startedMinutesAgo],
    );
  const row = async () => (await dataSource.query('SELECT * FROM page_contexts_ams'))[0];

  it.each(['PENDING', 'QUEUED', 'EVALUATED', 'FAILED'])(
    'takes a %s page and records the start',
    async (status) => {
      await page(status, 60);

      await expect(claim(1, false)).resolves.toBe(true);

      const taken = await row();
      expect(taken.page_status).toBe('RUNNING');
      expect(Date.now() - taken.started_at.getTime()).toBeLessThan(60_000);
    },
  );

  it('does not take a page being evaluated', async () => {
    await page('RUNNING', 1);

    await expect(claim(1, false)).resolves.toBe(false);
  });

  it.each([6, null])('takes a stuck page (started %s minutes ago)', async (minutes) => {
    await page('RUNNING', minutes);

    await expect(claim(1, false)).resolves.toBe(true);
  });

  it('lets a job retry its own page', async () => {
    await page('RUNNING', 1);

    await expect(claim(1, true)).resolves.toBe(true);
  });

  it('gives the page to only one of several jobs at once', async () => {
    await page('QUEUED');

    const results = await Promise.all(Array.from({ length: 8 }, () => claim(1, false)));

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('does not hold back a page without a row in the context', async () => {
    await expect(claim(99, false)).resolves.toBe(true);
  });
});
