import { describe, expect, it, vi } from 'vitest';
import { PacedGroqFetch } from './paced-groq-fetch.js';

describe('evaluation pacing', () => {
  it('does not count an entire planned wait or send a request after abort', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    try {
      const paced = new PacedGroqFetch();
      const endpoint = 'https://example.invalid';
      await paced.fetch(endpoint);

      const controller = new AbortController();
      const aborted = paced.fetch(endpoint, { signal: controller.signal });
      const rejection = expect(aborted).rejects.toMatchObject({
        name: 'AbortError',
      });
      controller.abort();
      await rejection;

      expect(paced.waitedMs).toBeLessThan(2_100);
      expect(paced.requests).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });
});
