# Anime List IDs Worker

Cloudflare Worker with route-based endpoints for MAL and AniWatch list extraction.

## Endpoints

- `GET /mal/<MAL_USERNAME>`
- `GET /aniwatch/<ANIWATCH_USER_ID>`
- Legacy fallback: `GET /?username=<MAL_USERNAME>`

## Examples

- `https://<your-worker>.workers.dev/mal/Th3B0sTLP`
- `https://<your-worker>.workers.dev/aniwatch/4438296`

## MAL response shape

```json
{
  "username": "Th3B0sTLP",
  "source": "myanimelist",
  "statusCount": 5,
  "statuses": [
    {
      "type": 1,
      "statusId": 1,
      "key": "watching",
      "label": "Currently Watching",
      "count": 12,
      "ids": [60071]
    }
  ],
  "idsByStatus": {
    "watching": [60071]
  },
  "idsByType": {
    "1": [60071]
  },
  "generatedAt": "2026-03-15T00:00:00.000Z"
}
```

## AniWatch response shape

```json
{
  "userId": "4438296",
  "source": "aniwatchtv",
  "typeCount": 5,
  "types": [
    {
      "type": 1,
      "key": "watching",
      "label": "Watching",
      "count": 10,
      "ids": [17312]
    }
  ],
  "idsByType": {
    "1": [17312]
  },
  "generatedAt": "2026-03-15T00:00:00.000Z"
}
```

## Local dev

1. `cd worker-cf`
2. `npm install`
3. `npm run dev`

## Deploy

1. `cd worker-cf`
2. `npm install`
3. `npm run deploy`
