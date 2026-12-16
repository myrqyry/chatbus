/** Shared defensive guards for untrusted provider payloads. */

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

export const asRecordOrEmpty = (value: unknown): Record<string, unknown> =>
  asRecord(value) ?? {};

export const recordString = (record: Record<string, unknown> | null, key: string): string | undefined =>
  typeof record?.[key] === 'string' ? record[key] as string : undefined;
