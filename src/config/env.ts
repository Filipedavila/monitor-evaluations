import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

loadEnv({ path: `.env.${process.env.NODE_ENV === 'production' ? 'prod' : 'dev'}`, override: true });

const requiredString = z.string().min(1);
const requiredPositiveInt = z.coerce.number().int().positive();

const envSchema = z.object({
  NODE_ENV: requiredString,

  REDIS_HOST: requiredString,
  REDIS_PORT: requiredPositiveInt,
  REDIS_PASSWORD: z.string().optional(),
  REDIS_DB_BULL: z.coerce.number().default(0),
  REDIS_DB_MONITOR: z.coerce.number().default(1),

  DB_HOST: requiredString,
  DB_PORT: requiredPositiveInt,
  DB_USERNAME: requiredString,
  DB_PASSWORD: z.string(),
  DB_DATABASE: requiredString,
  AWS_REGION: z.string(),
  AWS_S3_BUCKET_NAME: z.string(),
  AWS_ACCESS_KEY_ID: z.string(),
  AWS_SECRET_ACCESS_KEY: z.string(),

  MEMORY_HEAP_LIMIT_MB: requiredPositiveInt,
  MEMORY_GUARD_CHECK_INTERVAL_MS: z.coerce.number().default(15000),

  PRIVATE_WORKER_CONCURRENCY: requiredPositiveInt,
  PUBLIC_WORKER_CONCURRENCY: requiredPositiveInt,
  QUARTERLY_WORKER_CONCURRENCY: requiredPositiveInt.default(2),
  UPLOAD_WORKER_CONCURRENCY: requiredPositiveInt.default(2),
});

export type Env = z.infer<typeof envSchema>;

export const env: Env = envSchema.parse(process.env);
