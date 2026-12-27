import type { RequestHandler } from 'express';

export interface EndpointMetricSummary {
  routeGroup: string;
  requestCount: number;
  errorCount: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

export interface RequestLogItem {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  routeGroup: string;
  status: number;
  latencyMs: number;
  level: 'INFO' | 'WARN' | 'ERROR';
}

interface InternalMetricBucket {
  requestCount: number;
  errorCount: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

const MAX_RECENT_LOGS = 150;
const routeBuckets = new Map<string, InternalMetricBucket>();
const recentRequestLogs: RequestLogItem[] = [];
const processStartedAt = Date.now();
let reqSeq = 0;

function normalizeRouteGroup(path: string): string {
  const clean = path.split('?')[0] ?? '/';
  if (clean === '/health') return '/health';
  const segments = clean.split('/').filter(Boolean);
  if (segments.length >= 2 && segments[0] === 'api') {
    return `/api/${segments[1]}`;
  }
  return clean || '/';
}

export const requestMetricsMiddleware: RequestHandler = (req, res, next) => {
  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const roundedMs = Math.max(1, Math.round(elapsedMs * 10) / 10);
    const fullPath = req.originalUrl || req.path;
    const group = normalizeRouteGroup(fullPath);

    const existing = routeBuckets.get(group) ?? {
      requestCount: 0,
      errorCount: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
      lastStatus: 200,
    };

    existing.requestCount += 1;
    if (res.statusCode >= 400) {
      existing.errorCount += 1;
    }
    existing.totalLatencyMs += roundedMs;
    existing.maxLatencyMs = Math.max(existing.maxLatencyMs, roundedMs);
    existing.lastStatus = res.statusCode;

    routeBuckets.set(group, existing);

    reqSeq += 1;
    const level: RequestLogItem['level'] =
      res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARN' : 'INFO';
    recentRequestLogs.push({
      id: `req-${reqSeq}-${Date.now()}`,
      timestamp: new Date().toISOString(),
      method: req.method,
      path: fullPath,
      routeGroup: group,
      status: res.statusCode,
      latencyMs: roundedMs,
      level,
    });
    if (recentRequestLogs.length > MAX_RECENT_LOGS) {
      recentRequestLogs.splice(0, recentRequestLogs.length - MAX_RECENT_LOGS);
    }
  });

  next();
};

export function getRecentRequestLogs(limit = 100): RequestLogItem[] {
  const take = Math.max(1, Math.min(MAX_RECENT_LOGS, limit));
  return recentRequestLogs.slice(-take);
}

export function getApiLatencyMetrics(): {
  uptimeSeconds: number;
  totalRequests: number;
  totalErrors: number;
  endpoints: EndpointMetricSummary[];
} {
  let totalRequests = 0;
  let totalErrors = 0;
  const endpoints: EndpointMetricSummary[] = [];

  for (const [routeGroup, b] of routeBuckets.entries()) {
    totalRequests += b.requestCount;
    totalErrors += b.errorCount;
    endpoints.push({
      routeGroup,
      requestCount: b.requestCount,
      errorCount: b.errorCount,
      avgLatencyMs: Math.round((b.totalLatencyMs / b.requestCount) * 10) / 10,
      maxLatencyMs: b.maxLatencyMs,
      lastStatus: b.lastStatus,
    });
  }

  endpoints.sort((a, b) => b.requestCount - a.requestCount);

  return {
    uptimeSeconds: Math.round((Date.now() - processStartedAt) / 1000),
    totalRequests,
    totalErrors,
    endpoints,
  };
}
