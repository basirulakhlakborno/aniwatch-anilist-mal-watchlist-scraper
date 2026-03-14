const MAL_BASE = "https://myanimelist.net";
const ANIWATCH_BASE = "https://aniwatchtv.to";
const ANILIST_GRAPHQL = "https://graphql.anilist.co";

const FALLBACK_STATUSES = [
  { statusId: 1, key: "watching", label: "Currently Watching" },
  { statusId: 2, key: "completed", label: "Completed" },
  { statusId: 3, key: "onhold", label: "On Hold" },
  { statusId: 4, key: "dropped", label: "Dropped" },
  { statusId: 6, key: "plantowatch", label: "Plan to Watch" }
];

// Map MAL statuses to local watchlist `type` used by /ajax/wl-up.
// Local types (from watchlist-state.php):
// 1 Watching, 2 Completed, 3 On Hold, 4 Dropped, 5 Plan to Watch, 6 Rewatching
function toLocalWatchlistType(malStatusId) {
  const map = {
    1: 1,
    2: 2,
    3: 3,
    4: 4,
    6: 5
  };
  return map[malStatusId] ?? null;
}

function anilistStatusToLocalType(status) {
  const map = {
    CURRENT: 1,
    COMPLETED: 2,
    PAUSED: 3,
    DROPPED: 4,
    PLANNING: 5,
    REPEATING: 6
  };
  return map[status] ?? null;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

function textResponse(text, status = 200) {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

function decodeEntities(input) {
  return input
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'");
}

function stripTags(input) {
  return input.replace(/<[^>]+>/g, "").trim();
}

function normalizeLabel(label) {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function parseStatusButtons(html, username) {
  const found = [];
  const seen = new Set();
  const anchorRegex = /<a[^>]*href="([^"]*\/animelist\/[^"?]+\?status=(\d+)[^"]*)"[^>]*class="([^"]*status-button[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorRegex)) {
    const href = decodeEntities(match[1]);
    const statusId = Number(match[2]);
    const className = match[3] || "";
    const label = stripTags(match[4] || "");
    const classToken = className
      .split(/\s+/)
      .find((token) => token && token !== "status-button" && token !== "on") || "";

    const key = classToken ? normalizeLabel(classToken) : normalizeLabel(label || `status_${statusId}`);
    if (!Number.isFinite(statusId) || seen.has(statusId)) {
      continue;
    }

    seen.add(statusId);
    found.push({
      statusId,
      key: key || `status_${statusId}`,
      label: label || `Status ${statusId}`,
      url: href.startsWith("http") ? href : `${MAL_BASE}${href}`
    });
  }

  if (found.length > 0) {
    return found.filter((item) => item.statusId !== 7);
  }

  return FALLBACK_STATUSES.map((status) => ({
    ...status,
    url: `${MAL_BASE}/animelist/${encodeURIComponent(username)}?status=${status.statusId}`
  }));
}

function extractAnimeIds(html) {
  const ids = new Set();
  const animeLinkRegex = /\/anime\/(\d+)(?:[\/?"'\s]|$)/g;

  for (const match of html.matchAll(animeLinkRegex)) {
    ids.add(Number(match[1]));
  }

  // Fallback for pages that embed list payloads in JSON blobs.
  const animeIdJsonRegex = /"anime_id"\s*:\s*(\d+)/g;
  for (const match of html.matchAll(animeIdJsonRegex)) {
    ids.add(Number(match[1]));
  }

  return Array.from(ids);
}

async function fetchIdsFromLoadJson(username, statusId, requestHeaders) {
  const ids = [];
  const seen = new Set();
  const pageSize = 300;

  for (let offset = 0; offset <= 30000; offset += pageSize) {
    const loadUrl = `${MAL_BASE}/animelist/${encodeURIComponent(username)}/load.json?status=${statusId}&offset=${offset}`;
    const response = await fetch(loadUrl, {
      headers: {
        ...requestHeaders,
        Accept: "application/json,text/plain,*/*"
      }
    });

    if (!response.ok) {
      break;
    }

    let chunk;
    try {
      chunk = await response.json();
    } catch {
      break;
    }

    if (!Array.isArray(chunk) || chunk.length === 0) {
      break;
    }

    for (const row of chunk) {
      const animeId = Number(row?.anime_id);
      if (Number.isFinite(animeId) && !seen.has(animeId)) {
        seen.add(animeId);
        ids.push(animeId);
      }
    }

    if (chunk.length < pageSize) {
      break;
    }
  }

  return ids;
}

async function fetchPage(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Fetch failed (${response.status}) for ${url}`);
  }
  return response.text();
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let index = 0;

  async function worker() {
    while (true) {
      const current = index;
      index += 1;

      if (current >= items.length) {
        return;
      }

      results[current] = await mapper(items[current], current);
    }
  }

  const workerCount = Math.min(Math.max(concurrency, 1), items.length || 1);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

function parseAniwatchTabs(html, userId) {
  const found = [];
  const seen = new Set();
  const anchorRegex = /<a[^>]*href="([^"]*\/community\/user\/[0-9]+\/watch-list[^\"]*)"[^>]*class="([^"]*nav-link[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorRegex)) {
    const href = decodeEntities(match[1]);
    const label = stripTags(match[3] || "");

    const fullUrl = href.startsWith("http") ? href : `${ANIWATCH_BASE}${href}`;
    const parsed = new URL(fullUrl);
    const typeRaw = (parsed.searchParams.get("type") || "").trim();

    // Skip the "All" tab.
    if (typeRaw === "") {
      continue;
    }

    const type = Number(typeRaw);
    if (!Number.isFinite(type) || seen.has(type)) {
      continue;
    }

    seen.add(type);
    found.push({
      type,
      key: normalizeLabel(label || `type_${type}`),
      label: label || `Type ${type}`,
      url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=${type}&sort=`
    });
  }

  if (found.length > 0) {
    return found;
  }

  return [
    { type: 1, key: "watching", label: "Watching", url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=1&sort=` },
    { type: 2, key: "on_hold", label: "On-Hold", url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=2&sort=` },
    { type: 3, key: "plan_to_watch", label: "Plan to watch", url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=3&sort=` },
    { type: 4, key: "dropped", label: "Dropped", url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=4&sort=` },
    { type: 5, key: "completed", label: "Completed", url: `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list?type=5&sort=` }
  ];
}

function extractAniwatchIds(html) {
  const fullIds = new Set();
  const numericIds = new Set();

  // Preferred source from item qtip anchor.
  const dataIdRegex = /class="[^"]*item-qtip[^"]*"[^>]*data-id="(\d+)"/gi;
  for (const match of html.matchAll(dataIdRegex)) {
    numericIds.add(match[1]);
  }

  // Extract only valid anime slugs like "title-name-17312".
  // This intentionally excludes paths containing "/" such as "az-list/0-9".
  const hrefFullRegex = /href="\/([a-zA-Z0-9-]+-(\d+))"/gi;
  for (const match of html.matchAll(hrefFullRegex)) {
    fullIds.add(match[1]);
    numericIds.add(match[2]);
  }

  // Prefer full AniWatch ids (slug-number). Fallback to numeric ids if needed.
  const ids = fullIds.size > 0 ? Array.from(fullIds) : Array.from(numericIds);
  return ids;
}

function extractMaxPage(html) {
  let maxPage = 1;
  const pageRegex = /[?&]page=(\d+)/gi;

  for (const match of html.matchAll(pageRegex)) {
    const page = Number(match[1]);
    if (Number.isFinite(page) && page > maxPage) {
      maxPage = page;
    }
  }

  return maxPage;
}

async function collectAniwatchTypeIds(baseUrl, requestHeaders) {
  const firstHtml = await fetchPage(baseUrl, { headers: requestHeaders });
  const ids = new Set(extractAniwatchIds(firstHtml));
  const maxPage = extractMaxPage(firstHtml);

  if (maxPage > 1) {
    const pageNumbers = Array.from({ length: maxPage - 1 }, (_, i) => i + 2);
    const pageIds = await mapWithConcurrency(pageNumbers, 4, async (page) => {
      const pageUrl = `${baseUrl}&page=${page}`;
      const html = await fetchPage(pageUrl, { headers: requestHeaders });
      return extractAniwatchIds(html);
    });

    for (const group of pageIds) {
      for (const id of group) {
        ids.add(id);
      }
    }
  }

  return Array.from(ids);
}

async function collectStatusIds(username) {
  const requestHeaders = {
    "User-Agent": "Mozilla/5.0 (compatible; MALStatusWorker/1.0; +https://workers.dev)",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache"
  };

  const allUrl = `${MAL_BASE}/animelist/${encodeURIComponent(username)}?status=7`;
  const allHtml = await fetchPage(allUrl, { headers: requestHeaders });

  const statuses = parseStatusButtons(allHtml, username);
  const statusResults = await mapWithConcurrency(statuses, 4, async (status) => {
    const pageHtml = await fetchPage(status.url, { headers: requestHeaders });
    let ids = extractAnimeIds(pageHtml);

    // If HTML parsing misses IDs, fallback to MAL JSON list endpoint.
    if (ids.length === 0) {
      ids = await fetchIdsFromLoadJson(username, status.statusId, requestHeaders);
    }

    return {
      type: toLocalWatchlistType(status.statusId),
      statusId: status.statusId,
      key: status.key,
      label: status.label,
      count: ids.length,
      ids,
      mal_ids: ids
    };
  });

  const idsByStatus = {};
  const idsByType = {};
  const malIdsByStatus = {};
  for (const item of statusResults) {
    idsByStatus[item.key] = item.ids;
    malIdsByStatus[item.key] = item.ids;
    if (item.type !== null) {
      idsByType[String(item.type)] = item.ids;
    }
  }

  return {
    username,
    source: "myanimelist",
    statusCount: statusResults.length,
    statuses: statusResults,
    idsByStatus,
    malIdsByStatus,
    idsByType,
    generatedAt: new Date().toISOString()
  };
}

async function collectAniwatchIds(userId) {
  const requestHeaders = {
    "User-Agent": "Mozilla/5.0 (compatible; AniWatchStatusWorker/1.0; +https://workers.dev)",
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache"
  };

  const allUrl = `${ANIWATCH_BASE}/community/user/${encodeURIComponent(userId)}/watch-list`;
  const allHtml = await fetchPage(allUrl, { headers: requestHeaders });
  const types = parseAniwatchTabs(allHtml, userId);

  const typeResults = await mapWithConcurrency(types, 4, async (typeInfo) => {
    const ids = await collectAniwatchTypeIds(typeInfo.url, requestHeaders);
    return {
      type: typeInfo.type,
      key: typeInfo.key,
      label: typeInfo.label,
      count: ids.length,
      ids
    };
  });

  const idsByType = {};
  for (const item of typeResults) {
    idsByType[String(item.type)] = item.ids;
  }

  return {
    id: Number(userId),
    userId,
    source: "aniwatchtv",
    typeCount: typeResults.length,
    types: typeResults,
    idsByType,
    generatedAt: new Date().toISOString()
  };
}

async function collectAniListIds(username) {
  const query = `
    query ($userName: String) {
      MediaListCollection(userName: $userName, type: ANIME) {
        lists {
          name
          status
          entries {
            mediaId
            media {
              idMal
            }
          }
        }
      }
    }
  `;

  const response = await fetch(ANILIST_GRAPHQL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      query,
      variables: { userName: username }
    })
  });

  if (!response.ok) {
    throw new Error(`AniList request failed (${response.status})`);
  }

  const payload = await response.json();
  if (payload?.errors?.length) {
    throw new Error(payload.errors[0]?.message || "AniList GraphQL error");
  }

  const lists = payload?.data?.MediaListCollection?.lists;
  if (!Array.isArray(lists)) {
    throw new Error("AniList list collection not found");
  }

  const allowedStatuses = ["CURRENT", "COMPLETED", "PAUSED", "DROPPED", "PLANNING"];
  const labelByStatus = {
    CURRENT: "Watching",
    COMPLETED: "Completed",
    PAUSED: "On Hold",
    DROPPED: "Dropped",
    PLANNING: "Plan to Watch"
  };
  const keyByStatus = {
    CURRENT: "watching",
    COMPLETED: "completed",
    PAUSED: "onhold",
    DROPPED: "dropped",
    PLANNING: "plantowatch"
  };

  // Keep only statuses that map to local watchlist types and merge duplicate status buckets.
  const grouped = new Map();
  for (const list of lists) {
    const status = String(list?.status || "").toUpperCase();
    if (!allowedStatuses.includes(status)) {
      continue;
    }

    if (!grouped.has(status)) {
      grouped.set(status, {
        type: anilistStatusToLocalType(status),
        status,
        key: keyByStatus[status],
        label: labelByStatus[status],
        mediaIds: new Set(),
        malIds: new Set()
      });
    }

    const bucket = grouped.get(status);
    const entries = Array.isArray(list?.entries) ? list.entries : [];
    for (const entry of entries) {
      const mediaId = Number(entry?.mediaId);
      if (Number.isFinite(mediaId)) {
        bucket.mediaIds.add(mediaId);
      }

      const idMal = Number(entry?.media?.idMal);
      if (Number.isFinite(idMal)) {
        bucket.malIds.add(idMal);
      }
    }
  }

  const statusOrder = ["CURRENT", "COMPLETED", "PAUSED", "DROPPED", "PLANNING"];
  const statuses = statusOrder
    .filter((status) => grouped.has(status))
    .map((status) => {
      const bucket = grouped.get(status);
      const ids = Array.from(bucket.mediaIds);
      const malIds = Array.from(bucket.malIds);
      return {
        type: bucket.type,
        status: bucket.status,
        key: bucket.key,
        label: bucket.label,
        count: ids.length,
        ids,
        mal_ids: malIds
      };
    });

  const idsByStatus = {};
  const malIdsByStatus = {};
  const idsByType = {};

  for (const item of statuses) {
    idsByStatus[item.key] = item.ids;
    malIdsByStatus[item.key] = item.mal_ids;
    if (item.type !== null) {
      idsByType[String(item.type)] = item.ids;
    }
  }

  return {
    username,
    source: "anilist",
    statusCount: statuses.length,
    statuses,
    idsByStatus,
    malIdsByStatus,
    idsByType,
    generatedAt: new Date().toISOString()
  };
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);

    if (url.pathname === "/") {
      const username = (url.searchParams.get("username") || "").trim();
      if (!username) {
        return textResponse(
          "Usage:\n/mal/<username>\n/aniwatch/<userId>\n/anilist/<username>\nLegacy: /?username=<username>",
          200
        );
      }

      if (!/^[a-zA-Z0-9_-]{1,50}$/.test(username)) {
        return jsonResponse({ error: "Invalid username format" }, 400);
      }

      try {
        const data = await collectStatusIds(username);
        return jsonResponse(data, 200);
      } catch (error) {
        return jsonResponse(
          {
            error: "Failed to fetch MAL list",
            details: error instanceof Error ? error.message : String(error)
          },
          502
        );
      }
    }

    if (url.pathname.startsWith("/mal/")) {
      const username = decodeURIComponent(url.pathname.slice(5)).trim();
      if (!username || !/^[a-zA-Z0-9_-]{1,50}$/.test(username)) {
        return jsonResponse({ error: "Invalid username format" }, 400);
      }

      try {
        const data = await collectStatusIds(username);
        return jsonResponse(data, 200);
      } catch (error) {
        return jsonResponse(
          {
            error: "Failed to fetch MAL list",
            details: error instanceof Error ? error.message : String(error)
          },
          502
        );
      }
    }

    if (url.pathname.startsWith("/aniwatch/")) {
      const userId = decodeURIComponent(url.pathname.slice(10)).trim();
      if (!/^[0-9]+$/.test(userId)) {
        return jsonResponse({ error: "Invalid AniWatch userId format" }, 400);
      }

      try {
        const data = await collectAniwatchIds(userId);
        return jsonResponse(data, 200);
      } catch (error) {
        return jsonResponse(
          {
            error: "Failed to fetch AniWatch list",
            details: error instanceof Error ? error.message : String(error)
          },
          502
        );
      }
    }

    if (url.pathname.startsWith("/anilist/")) {
      const username = decodeURIComponent(url.pathname.slice(9)).trim();
      if (!username || !/^[a-zA-Z0-9_-]{1,50}$/.test(username)) {
        return jsonResponse({ error: "Invalid AniList username format" }, 400);
      }

      try {
        const data = await collectAniListIds(username);
        return jsonResponse(data, 200);
      } catch (error) {
        return jsonResponse(
          {
            error: "Failed to fetch AniList list",
            details: error instanceof Error ? error.message : String(error)
          },
          502
        );
      }
    }

    return jsonResponse({ error: "Not found" }, 404);
  }
};
