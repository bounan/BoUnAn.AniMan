import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../config/config', () => ({
  initConfig: vi.fn(),
  config: { value: { database: { tableName: 'videos', animeKeyIndexName: 'by-anime' } } },
}));
vi.mock('../../shared/repository', () => ({
  docClient: { send },
  getAnimeKey: (id: number, dub: string) => `${id}#${dub}`,
  getVideoKey: (key: { myAnimeListId: number; dub: string; episode: number }) =>
    `${key.myAnimeListId}#${key.dub}#${key.episode}`,
}));

import { handler } from './handler';

const key = { myAnimeListId: 12, dub: 'Dub' };
const published = { episode: 2, status: 3, publishingDetails: { threadId: 10, messageId: 20 } };

describe('player read API', () => {
  beforeEach(() => send.mockReset());

  it('rejects invalid input without reading the database', async () => {
    await expect(handler({ ...key, myAnimeListId: 0 })).rejects.toThrow('Invalid');
    await expect(handler({ ...key, episode: 1, after: 2 })).rejects.toThrow('Invalid');
    expect(send).not.toHaveBeenCalled();
  });

  it('returns only published IDs, not source message IDs', async () => {
    send.mockResolvedValue({ Item: { ...published, messageId: 99 } });
    expect(await handler({ ...key, episode: 2 })).toEqual({
      episodes: [{ episode: 2, threadId: 10, messageId: 20 }],
    });
    expect(send.mock.calls[0][0].input.ConsistentRead).toBe(true);
  });

  it('returns no result for missing or unpublished episodes', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: { ...published, status: 1 } });
    expect(await handler({ ...key, episode: 1 })).toEqual({ episodes: [] });
    expect(await handler({ ...key, episode: 2 })).toEqual({ episodes: [] });
  });

  it('filters a paginated index query by current publication state', async () => {
    send
      .mockResolvedValueOnce({
        Items: [{ primaryKey: '12#Dub#1', episode: 1 }, { primaryKey: '12#Dub#2', episode: 2 }],
        LastEvaluatedKey: { primaryKey: '12#Dub#2' },
      })
      .mockResolvedValueOnce({ Responses: { videos: [{ episode: 1, status: 1 }, published] } });
    expect(await handler(key)).toEqual({ episodes: [{ episode: 2, threadId: 10, messageId: 20 }], next: 2 });
    expect(send.mock.calls[0][0].input.IndexName).toBe('by-anime');
  });

  it('does not batch-read an empty page', async () => {
    send.mockResolvedValueOnce({ Items: [] });
    expect(await handler(key)).toEqual({ episodes: [] });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not silently drop throttled keys', async () => {
    send
      .mockResolvedValueOnce({ Items: [{ primaryKey: '12#Dub#2', episode: 2 }] })
      .mockResolvedValueOnce({ UnprocessedKeys: { videos: { Keys: [{ primaryKey: '12#Dub#2' }] } } });
    await expect(handler(key)).rejects.toThrow('throttled');
  });
});
