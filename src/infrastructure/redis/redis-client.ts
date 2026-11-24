import Redis from 'ioredis';
import { Env } from '@/config/env';

export function createRedisClient(env: Env): Redis {
  return new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {}),
    db: 1,
  });
}
