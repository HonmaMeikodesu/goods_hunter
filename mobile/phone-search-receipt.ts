import type { Site } from './api';

export type PhoneSearchReceipt = {
  site: Site;
  extracted: number;
  skipped?: number;
  found: number | null;
  receivedAt: string;
  requestId?: string;
};

function requestID(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : undefined;
}

export function phoneSearchReceipt(
  site: Site,
  extracted: number,
  reply: { data?: unknown; requestId?: unknown },
  headers?: Pick<Headers, 'get'>,
  receivedAt = new Date(),
): PhoneSearchReceipt {
  const data = reply.data;
  const found = data && typeof data === 'object' && 'found' in data ? data.found : null;
  const skipped = data && typeof data === 'object' && 'skipped' in data ? data.skipped : null;
  const id = requestID(data && typeof data === 'object' && 'requestId' in data ? data.requestId : undefined)
    ?? requestID(reply.requestId) ?? requestID(headers?.get('x-request-id'));
  return {
    site, extracted,
    ...(typeof skipped === 'number' && Number.isSafeInteger(skipped) && skipped > 0 ? { skipped } : {}),
    found: typeof found === 'number' && Number.isSafeInteger(found) && found >= 0 ? found : null,
    receivedAt: receivedAt.toISOString(),
    ...(id === undefined ? {} : { requestId: id }),
  };
}
