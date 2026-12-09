import { DataSource } from 'typeorm';
import { PageStatus } from '@evaluation/domain/evaluation.constants';
import { PageTable } from './worker.types';

/** An evaluation takes seconds: after this, a RUNNING page is stuck. Same as the server. */
const STUCK_AFTER_MINUTES = 5;

/**
 * Takes the page for one evaluation: RUNNING and started_at in a single statement, during
 * which Postgres locks the row. Another job that arrives meanwhile does not get it.
 */
export function createPageClaim(dataSource: DataSource, table: PageTable) {
  return async function claimPage(pageId: number, alreadyOurs: boolean): Promise<boolean> {
    const [result] = await dataSource.query(
      `
      WITH claimed AS (
        UPDATE ${table}
        SET page_status = $1, started_at = NOW()
        WHERE page_id = $2
          AND (
            $3::boolean
            OR page_status <> $1
            OR started_at IS NULL
            OR started_at < NOW() - make_interval(mins => $4::int)
          )
        RETURNING 1
      )
      SELECT EXISTS (SELECT 1 FROM claimed) AS claimed,
             EXISTS (SELECT 1 FROM ${table} WHERE page_id = $2) AS known
      `,
      [PageStatus.RUNNING, pageId, alreadyOurs, STUCK_AFTER_MINUTES],
    );
    // A page without a row in this context has nothing to lock
    return !result || result.claimed || !result.known;
  };
}
