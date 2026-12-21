/**
 * @gatimitra/redis — single import surface for the rest of the monorepo.
 *
 *   import { getRedis, withLock, getOrLoad, publish } from "@gatimitra/redis";
 *
 * Sub-paths are also available for tree-shaking-friendly imports:
 *
 *   import { withLock } from "@gatimitra/redis/lock";
 */
export { redisTlsOptions, parsePemCertificates, RedisTlsConfigError, type RedisTlsSettings } from "./tls.js";
export {
  getRedis,
  getRedisSubscriber,
  getQueueRedis,
  closeRedis,
  isRedisConfigured,
  isRedisOptional,
  ensureRedisConnected,
  runCommand,
  redisHealth,
  pingRedis,
  type RedisClient,
  type RedisHealth,
} from "./client.js";
export { RedisUnavailableError, breakerState } from "./breaker.js";
export {
  withLock,
  withLockOutcome,
  tryAcquireLock,
  acquireLock,
  type LockHandle,
  type LockOptions,
  type LockAttempt,
  type LockRun,
} from "./lock.js";
export {
  cacheGet,
  cacheSet,
  cacheSetStrict,
  cacheDel,
  cacheGetOrSet,
  getOrLoad,
  flushCacheWrites,
  type GetOrLoadOptions,
} from "./cache.js";
export { invalidateCached, invalidateL1Prefix, startInvalidationListener, stopInvalidationListener, invalidationChannel } from "./invalidate.js";
export { publish, publishInternal, subscribe, subscribeDurable, type Unsubscribe } from "./pubsub.js";
export { checkAndRecordLimits, type LimitCheck, type LimitResult, type LimitWindow } from "./ratelimit.js";
export { fullKey, joinKey, hashIdentifier, identifiersAreHashed } from "./keys.js";
export {
  isRedisCacheEnabled,
  isRedisRealtimeEnabled,
  lockFallbackMode,
  commandTimeoutMs,
  type LockFallbackMode,
} from "./config.js";
export {
  setRedisObserver,
  getRedisStats,
  type RedisObserver,
  type RedisCommandOutcome,
  type RedisCacheResult,
  type RedisLockOutcome,
  type RedisBreakerState,
} from "./metrics.js";
