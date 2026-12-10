import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchJson, fetchWithTimeout, HttpError } from '../src/network/fetch';

describe('fetchWithTimeout', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.useRealTimers());

  it('passes a composed abort signal and parses JSON', async () => {
    const fetchMock = vi.fn(async (_url: string, options?: RequestInit) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchJson<{ ok: boolean }>('https://example.com/data')).resolves.toEqual({ ok: true });
  });

  it('does not retry caller cancellation', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, options?: RequestInit) => {
      controller.abort();
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithTimeout('https://example.com/data', { signal: controller.signal }, 100, 3))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry an immediate zero-timeout abort', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true },
      );
    }));
    vi.stubGlobal('fetch', fetchMock);

    const settled = fetchWithTimeout('https://example.com/immediate', {}, 0, 3).then(
      () => ({ ok: true as const, error: undefined }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await vi.advanceTimersByTimeAsync(0);

    const result = await settled;
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects when the request exceeds its timeout', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = options?.signal;
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);

    const settled = fetchWithTimeout('https://example.com/slow', {}, 50, 0).then(
      () => ({ ok: true as const, error: undefined }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await vi.advanceTimersByTimeAsync(50);

    const result = await settled;
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a server failure once', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithTimeout('https://example.com/data', {}, 1000, 1)).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('preserves HTTP status for JSON request failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })));

    const error = await fetchJson('https://example.com/missing').catch((caught) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 404, url: 'https://example.com/missing' });
  });
});

describe('transport isolation', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('uses the caller transport without changing global fetch', async () => {
    const globalFetch = vi.fn().mockRejectedValue(new Error('unexpected global fetch'));
    vi.stubGlobal('fetch', globalFetch);
    const transport = vi.fn().mockResolvedValue(new Response('{"ok":true}'));
    await expect(fetchJson('https://example.com/data', {}, 1000, 0, transport)).resolves.toEqual({ ok: true });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();
  });
  it('does not dispatch a request if already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', transport);
    await expect(fetchWithTimeout('https://example.com/data', { signal: controller.signal }, 1000, 0)).rejects.toMatchObject({name: 'AbortError'});
    expect(transport).not.toHaveBeenCalled();
  });
  it('releases discarded server-error bodies before retrying', async () => {
    const cancel = vi.fn();
    const transport = vi.fn().mockResolvedValueOnce(new Response(new ReadableStream({cancel}), {status: 503}))
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', transport);
    await fetchWithTimeout('https://example.com/data', {}, 1000, 1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('JSON response lifetime',()=>{
 afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
 it('cancels terminal HTTP error bodies',async()=>{
  const cancel=vi.fn(),transport=vi.fn(async()=>new Response(new ReadableStream({cancel}),{status:404}));
  await expect(fetchJson('https://example.test/data',{},100,0,transport)).rejects.toMatchObject({status:404});
  expect(cancel).toHaveBeenCalledOnce();
 });
 it('bounds body reads using the same request deadline',async()=>{
  vi.useFakeTimers();
  const cancel=vi.fn(),transport=vi.fn(async()=>new Response(new ReadableStream({cancel})));
  const settled=vi.fn();
  const result=fetchJson('https://example.test/data',{},50,0,transport).then(settled,settled);
  await vi.advanceTimersByTimeAsync(50);
  expect(settled).toHaveBeenCalledWith(expect.objectContaining({name:'AbortError'}));
  await result;
  expect(cancel).toHaveBeenCalledOnce();
 });
 it('honors cancellation while consuming the response',async()=>{
  const cancel=vi.fn(),controller=new AbortController(),settled=vi.fn();
  const transport=vi.fn(async()=>new Response(new ReadableStream({cancel})));
  const result=fetchJson('https://example.test/data',{signal:controller.signal},1000,0,transport).then(settled,settled);
  await Promise.resolve();await Promise.resolve();
  controller.abort();
  await vi.waitFor(()=>expect(settled).toHaveBeenCalledWith(expect.objectContaining({name:'AbortError'})));
  await result;
  expect(cancel).toHaveBeenCalledOnce();
 });
});
