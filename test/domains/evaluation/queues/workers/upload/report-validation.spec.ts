import {
  parseUploadedReport,
  reportHash,
} from '@evaluation/queues/workers/upload/report-validation';

const NOW = new Date('2026-12-07T12:00:00Z');
const URL_OF_PAGE = 'https://www.a.pt/pagina';

const content = () => ({
  metadata: { title: 't', url: URL_OF_PAGE, evaluatedAt: '2026-11-10T10:00:00.000Z' },
  snapshot: { html: '<html></html>', sizeInBytes: 13, hash: 'x' },
  telemetry: { totalHtmlTags: 2, tagCounter: { b: 1, a: 1 } },
  scoring: {
    conform: '1@2@3',
    score: '7.5',
    rulesOccurrences: { a_01a: 1 },
    assertionEvidence: {},
  },
});
/** As the extension exports it. */
const exported = (report: object) => JSON.stringify({ hash: reportHash(report), ...report });
const parse = (file: string) => parseUploadedReport(file, URL_OF_PAGE, NOW);

describe('uploaded report', () => {
  it('accepts a report as exported, without its hash in the result', () => {
    const report = parse(exported(content()));

    expect(report).toEqual(content());
  });

  it('accepts it whatever the order of the keys', () => {
    const { metadata, ...rest } = content();
    const file = JSON.stringify({ hash: reportHash(content()), ...rest, metadata });

    expect(() => parse(file)).not.toThrow();
  });

  it.each([
    ['not JSON', 'abc', 'not valid JSON'],
    ['incomplete', exported({ metadata: content().metadata }), 'incomplete or wrong in: snapshot'],
    [
      'with an impossible score',
      exported({ ...content(), scoring: { ...content().scoring, score: '11' } }),
      'scoring.score',
    ],
    ['changed after export', exported(content()).replace('7.5', '9.9'), 'changed after'],
    [
      'of another URL',
      exported({ ...content(), metadata: { ...content().metadata, url: 'https://b.pt' } }),
      'another URL',
    ],
    [
      'of the previous quarter',
      exported({
        ...content(),
        metadata: { ...content().metadata, evaluatedAt: '2026-09-30T10:00:00Z' },
      }),
      'current quarter',
    ],
  ])('refuses a file %s', (_name, file, message) => {
    expect(() => parse(file)).toThrow(message);
  });
});
