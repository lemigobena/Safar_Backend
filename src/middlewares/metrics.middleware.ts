import type { RequestHandler } from 'express';

export interface EndpointMetricSummary {
  routeGroup: string;
  requestCount: number;
  errorCount: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

interface InternalMetricBucket {
  requestCount: number;
  errorCount: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

const routeBuckets = new Map<string, InternalMetricBucket>();
const processStartedAt = Date.now();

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
    const group = normalizeRouteGroup(req.originalUrl || req.path);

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
  });

  next();
};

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
