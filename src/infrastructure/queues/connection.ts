import { ConnectionOptions } from 'bullmq';
import { Env } from '@/config/env';
import { BullMQOtel } from 'bullmq-otel';

export function createQueueConnection(env: Env): ConnectionOptions {
  return {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    db: env.REDIS_DB_BULL,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
  };
}

/**
 * An option of a Queue or Worker, next to `connection`: inside it, it is ignored. With
 * it, BullMQ carries the trace of whoever added the job to whoever processes it.
 */
export function createQueueTelemetry(): BullMQOtel {
  const name = process.env.OTEL_SERVICE_NAME || 'monitor-server-worker';
  return new BullMQOtel({ tracerName: name, meterName: name, enableMetrics: true });
}
