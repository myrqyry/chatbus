export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_RETRIES = 1;

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string) {
    super(`Request failed with status ${status}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
  }
}

export const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', abort);
    resolve();
  }, ms);
  const abort = () => {
    clearTimeout(timer);
    reject(new DOMException('The operation was aborted.', 'AbortError'));
  };
  if (signal.aborted) {
    abort();
    return;
  }
  signal.addEventListener('abort', abort, { once: true });
});

async function requestWithTimeout<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = DEFAULT_RETRIES,
  transport: typeof fetch = globalThis.fetch,
  consume?: (response: Response, signal: AbortSignal) => Promise<T>,
): Promise<T | Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const callerSignal = options.signal;
    callerSignal?.throwIfAborted();
    const onAbort = () => controller.abort();
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let consuming = false;
    try {
      const response = await transport(url, { ...options, signal: controller.signal });
      if (controller.signal.aborted) {
        void response.body?.cancel().catch(() => {});
        controller.signal.throwIfAborted();
      }
      if (response.ok || response.status < 500 || attempt === retries) {
        if (!consume) return response;
        consuming = true;
        return await consume(response, controller.signal);
      }
      void response.body?.cancel().catch(() => {});
      lastError = new HttpError(response.status, url);
    } catch (error) {
      lastError = error;
      if (
        (consuming && !controller.signal.aborted) ||
        callerSignal?.aborted ||
        (isAbortError(error) && controller.signal.aborted && timeoutMs <= 0)
      ) {
        throw error;
      }
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onAbort);
    }

    if (attempt < retries) {
      const backoff = 100 * (attempt + 1);
      await wait(backoff, callerSignal ?? new AbortController().signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = DEFAULT_RETRIES,
  transport: typeof fetch = globalThis.fetch,
): Promise<Response> {
  return requestWithTimeout<Response>(url, options, timeoutMs, retries, transport);
}

async function consumeJson<T>(response: Response, signal: AbortSignal, url: string): Promise<T> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new HttpError(response.status, url);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SyntaxError('Empty JSON response');
  const decoder = new TextDecoder();
  let text = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as T;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function fetchJson<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = DEFAULT_RETRIES,
  transport: typeof fetch = globalThis.fetch,
): Promise<T> {
  return requestWithTimeout<T>(url, options, timeoutMs, retries, transport,
    (response, signal) => consumeJson<T>(response, signal, url)) as Promise<T>;
}
