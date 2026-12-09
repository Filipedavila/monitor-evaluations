export const QUEUE_NAMES = {
  EVAL_PUBLIC: 'evaluation-queue-public',
  EVAL_PUBLIC_DLQ: 'evaluation-queue-public-dlq',
  EVAL_PRIVATE: 'evaluation-queue-private',
  EVAL_PRIVATE_DLQ: 'evaluation-queue-private-dlq',
  // Global AMS evaluation: the private workflow, in queues of its own
  EVAL_QUARTERLY: 'evaluation-queue-quarterly-ams',
  EVAL_QUARTERLY_DLQ: 'evaluation-queue-quarterly-ams-dlq',
  EVAL_PRIVATE_ROLLBACK: 'evaluation-queue-private-rollback',
  // Reports uploaded from the AccessMonitor extension
  EVAL_UPLOAD: 'evaluation-queue-upload-ams',
  EVAL_UPLOAD_DLQ: 'evaluation-queue-upload-ams-dlq',
};

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential' as const,
    delay: 5000,
  },
  removeOnComplete: true,
  removeOnFail: false,
};
