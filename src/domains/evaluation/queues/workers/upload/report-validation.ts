import { z } from 'zod';
import { computeHash } from '@common/utils/crypto';
import type { AuditReport } from '@evaluation/types';

/** The report is wrong: trying again would give the same answer. The message is for the user. */
export class InvalidReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidReportError';
  }
}

const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const count = z.number().int().nonnegative();

/** What is read from the report. Other keys are kept: the hash covers them. */
const reportSchema = z.looseObject({
  hash: z.string(),
  metadata: z.looseObject({ title: z.string(), url: z.string(), evaluatedAt: z.string() }),
  snapshot: z.looseObject({ html: z.string().min(1) }),
  telemetry: z.looseObject({ totalHtmlTags: count }),
  scoring: z.looseObject({
    conform: z.string().regex(/^\d+@\d+@\d+$/),
    score: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .refine((score) => Number(score) <= 10),
    rulesOccurrences: z.record(z.string(), count),
    assertionEvidence: z.record(z.string(), z.array(z.unknown())),
  }),
});

/** As the extension signs it: keys sorted at every level (accessmonitor-ce, integrity.ts). */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== 'object') return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
  }
  return sorted;
}

export const reportHash = (content: unknown) => computeHash(JSON.stringify(canonicalize(content)));

const quarterOf = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return `${part('year')}-Q${Math.ceil(part('month') / 3)}`;
};

/** Ignores the fragment, the final slash and, for a page stored without one, the protocol. */
function sameUrl(reportUrl: string, pageUrl: string): boolean {
  const hasProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(pageUrl);
  const normalise = (url: string) => {
    const parsed = new URL(url);
    const rest = parsed.host + parsed.pathname.replace(/\/+$/, '') + parsed.search;
    return hasProtocol ? `${parsed.protocol}//${rest}` : rest;
  };
  try {
    return normalise(reportUrl) === normalise(hasProtocol ? pageUrl : `https://${pageUrl}`);
  } catch {
    return false;
  }
}

/**
 * The whole file, checked again: the server only read its start, and the file may have been
 * replaced while the upload URL was valid.
 */
export function parseUploadedReport(
  content: string,
  pageUrl: string,
  now = new Date(),
): AuditReport {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new InvalidReportError('The file is not valid JSON.');
  }

  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0].path.join('.') || 'file';
    throw new InvalidReportError(`The report is incomplete or wrong in: ${field.slice(0, 100)}.`);
  }

  const { hash, ...report } = raw as { hash: string } & AuditReport;
  if (reportHash(report) !== hash) {
    throw new InvalidReportError('The report was changed after being exported.');
  }

  const { url, evaluatedAt } = report.metadata;
  if (!sameUrl(url, pageUrl)) throw new InvalidReportError('The report is of another URL.');

  const date = new Date(evaluatedAt);
  if (Number.isNaN(date.getTime())) {
    throw new InvalidReportError('The report has no valid evaluation date.');
  }
  if (date.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) {
    throw new InvalidReportError('The evaluation date is in the future.');
  }
  if (quarterOf(date) !== quarterOf(now)) {
    throw new InvalidReportError('The evaluation is not of the current quarter.');
  }
  return report;
}
