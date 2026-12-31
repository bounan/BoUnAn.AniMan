import { BatchGetCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

import { config, initConfig } from '../../config/config';
import type { VideoEntity } from '../../models/video-entity';
import { VideoStatusNum } from '../../models/video-status-num';
import { docClient, getAnimeKey, getVideoKey } from '../../shared/repository';

type Request = { myAnimeListId: number; dub: string; episode?: number; after?: number };
type PublishedEpisode = { episode: number; threadId: number; messageId: number };
const projection = 'episode, #status, publishingDetails';
const names = { '#status': 'status' };

const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const toPublished = (item: Partial<VideoEntity> | undefined): PublishedEpisode | undefined => {
  const details = item?.publishingDetails;
  if (
    item?.status !== VideoStatusNum.Downloaded ||
    !isPositiveInt(item.episode) ||
    !isPositiveInt(details?.threadId) ||
    !isPositiveInt(details?.messageId)
  ) {
    return undefined;
  }
  return { episode: item.episode, threadId: details.threadId, messageId: details.messageId };
};

export const handler = async (request: Request): Promise<{ episodes: PublishedEpisode[]; next?: number }> => {
  if (
    !request ||
    !isPositiveInt(request.myAnimeListId) ||
    typeof request.dub !== 'string' ||
    !request.dub.trim() ||
    request.dub.length > 200 ||
    (request.episode !== undefined && !isPositiveInt(request.episode)) ||
    (request.after !== undefined && !isPositiveInt(request.after)) ||
    (request.episode !== undefined && request.after !== undefined)
  ) {
    throw new Error('Invalid player request');
  }

  await initConfig();
  const { tableName, animeKeyIndexName } = config.value.database;

  if (request.episode !== undefined) {
    const result = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { primaryKey: getVideoKey({ ...request, episode: request.episode }) },
        ProjectionExpression: projection,
        ExpressionAttributeNames: names,
        ConsistentRead: true,
      }),
    );
    const episode = toPublished(result.Item);
    return { episodes: episode ? [episode] : [] };
  }

  const page = await docClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: animeKeyIndexName,
      KeyConditionExpression: 'animeKey = :key AND episode > :after',
      ExpressionAttributeValues: { ':key': getAnimeKey(request.myAnimeListId, request.dub), ':after': request.after ?? 0 },
      ProjectionExpression: 'primaryKey, episode',
      Limit: 25,
      ScanIndexForward: true,
    }),
  );
  const keys = (page.Items ?? []).map((item) => ({ primaryKey: item.primaryKey }));
  if (!keys.length) {
    return { episodes: [] };
  }

  const result = await docClient.send(
    new BatchGetCommand({
      RequestItems: {
        [tableName]: {
          Keys: keys,
          ProjectionExpression: projection,
          ExpressionAttributeNames: names,
          ConsistentRead: true,
        },
      },
    }),
  );
  if (result.UnprocessedKeys?.[tableName]?.Keys?.length) {
    throw new Error('Player lookup throttled; retry the request');
  }

  const episodes = (result.Responses?.[tableName] ?? [])
    .map(toPublished)
    .filter((item): item is PublishedEpisode => item !== undefined)
    .sort((a, b) => a.episode - b.episode);
  return { episodes, next: page.LastEvaluatedKey ? (page.Items?.at(-1)?.episode as number) : undefined };
};
