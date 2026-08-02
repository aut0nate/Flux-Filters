import type { MinifluxEntry } from "./miniflux.js";

export type DedupeMatchStage = "url" | "title" | "url-and-title";

export interface DedupeEntrySummary {
  id: number;
  feedId: number;
  feedTitle: string;
  categoryTitle: string;
  title: string;
  url: string;
  publishedAt: string;
  status: MinifluxEntry["status"];
}

export interface DedupeGroup {
  id: string;
  stage: DedupeMatchStage;
  reason: string;
  score: number;
  keeper: DedupeEntrySummary;
  duplicates: DedupeEntrySummary[];
}

export interface DedupePreview {
  generatedAt: string;
  windowDays: number;
  totalUnreadEntries: number;
  totalCheckedEntries: number;
  groups: DedupeGroup[];
  markReadEntryIds: number[];
}

export interface DedupeAuditRun {
  id: string;
  mode: "automatic" | "manual";
  createdAt: string;
  windowDays: number;
  totalUnreadEntries: number;
  totalCheckedEntries: number;
  markedReadCount: number;
  markedReadEntryIds: number[];
  groups: DedupeGroup[];
}

interface DedupeOptions {
  windowDays?: number;
}

const DEFAULT_WINDOW_DAYS = 7;
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "msclkid"
]);
const EXCLUDED_DEDUPE_CATEGORY_TITLES = new Set(["newsletter"]);

export function normaliseEntryUrl(value: string): string {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return "";
  }

  try {
    const url = new URL(trimmedValue);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();

    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith("utm_") || TRACKING_PARAMS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }

    url.searchParams.sort();

    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }

    return url.toString();
  } catch {
    return trimmedValue.toLowerCase().replace(/#.*$/, "").replace(/\/+$/, "");
  }
}

export function normaliseEntryTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, "\"")
    .replace(/\s+/g, " ")
    .replace(/\s+-\s+[^-]{2,40}$/g, "")
    .trim();
}

export function createDedupePreview(
  entries: MinifluxEntry[],
  options: DedupeOptions = {}
): DedupePreview {
  const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS;
  const dedupeEntries = entries.filter(isDedupeEligibleEntry).sort(compareEntriesOldestFirst);
  const unreadEntries = dedupeEntries.filter((entry) => entry.status === "unread");
  const groups = createExactGroups(dedupeEntries);

  const markReadEntryIds = [
    ...new Set(
      groups.flatMap((group) =>
        group.duplicates.filter((entry) => entry.status === "unread").map((entry) => entry.id)
      )
    )
  ];

  return {
    generatedAt: new Date().toISOString(),
    windowDays,
    totalUnreadEntries: unreadEntries.length,
    totalCheckedEntries: dedupeEntries.length,
    groups,
    markReadEntryIds
  };
}

export function isDedupeEligibleEntry(entry: MinifluxEntry): boolean {
  if (entry.status !== "read" && entry.status !== "unread") {
    return false;
  }

  return !isExcludedDedupeCategory(entry.feed?.category?.title);
}

function createExactGroups(entries: MinifluxEntry[]): DedupeGroup[] {
  const parents = new Map(entries.map((entry) => [entry.id, entry.id]));
  const firstByUrl = new Map<string, number>();
  const firstByTitle = new Map<string, number>();

  function find(entryId: number): number {
    const parent = parents.get(entryId) ?? entryId;
    if (parent === entryId) {
      return entryId;
    }
    const root = find(parent);
    parents.set(entryId, root);
    return root;
  }

  function union(leftId: number, rightId: number) {
    const leftRoot = find(leftId);
    const rightRoot = find(rightId);
    if (leftRoot !== rightRoot) {
      parents.set(rightRoot, leftRoot);
    }
  }

  for (const entry of entries) {
    const urlKey = normaliseEntryUrl(entry.url);
    const titleKey = normaliseEntryTitle(entry.title);

    if (urlKey) {
      const existingId = firstByUrl.get(urlKey);
      if (existingId) {
        union(existingId, entry.id);
      } else {
        firstByUrl.set(urlKey, entry.id);
      }
    }

    if (titleKey) {
      const existingId = firstByTitle.get(titleKey);
      if (existingId) {
        union(existingId, entry.id);
      } else {
        firstByTitle.set(titleKey, entry.id);
      }
    }
  }

  const groupsByRoot = new Map<number, MinifluxEntry[]>();
  for (const entry of entries) {
    const root = find(entry.id);
    groupsByRoot.set(root, [...(groupsByRoot.get(root) ?? []), entry]);
  }

  return [...groupsByRoot.values()]
    .filter((groupEntries) => groupEntries.length > 1)
    .map((groupEntries) => {
      const sortedEntries = [...groupEntries].sort(compareEntriesOldestFirst);
      const [keeper, ...duplicates] = sortedEntries;
      const urlCounts = countNormalisedValues(sortedEntries, (entry) => normaliseEntryUrl(entry.url));
      const titleCounts = countNormalisedValues(sortedEntries, (entry) => normaliseEntryTitle(entry.title));
      const hasUrlMatch = [...urlCounts.values()].some((count) => count > 1);
      const hasTitleMatch = [...titleCounts.values()].some((count) => count > 1);
      const stage: DedupeMatchStage = hasUrlMatch && hasTitleMatch
        ? "url-and-title"
        : hasUrlMatch
          ? "url"
          : "title";
      const reason = stage === "url-and-title"
        ? "Same normalised URL or title"
        : stage === "url"
          ? "Same normalised URL"
          : "Same normalised title";
      const key = sortedEntries.map((entry) => entry.id).join("-");

      return {
        id: `${stage}-${hashGroupKey(key)}-${keeper.id}`,
        stage,
        reason,
        score: 1,
        keeper: summariseEntry(keeper),
        duplicates: duplicates.map(summariseEntry)
      };
    })
    .sort((left, right) => Date.parse(right.keeper.publishedAt) - Date.parse(left.keeper.publishedAt));
}

function countNormalisedValues(
  entries: MinifluxEntry[],
  getValue: (entry: MinifluxEntry) => string
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const value = getValue(entry);
    if (value) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

export function summariseEntry(entry: MinifluxEntry): DedupeEntrySummary {
  return {
    id: entry.id,
    feedId: entry.feed_id,
    feedTitle: entry.feed?.title ?? `Feed ${entry.feed_id}`,
    categoryTitle: entry.feed?.category?.title ?? "Uncategorised",
    title: entry.title,
    url: entry.url,
    publishedAt: entry.published_at,
    status: entry.status
  };
}

export function compareEntriesOldestFirst(left: MinifluxEntry, right: MinifluxEntry): number {
  const timeDifference = getEntryTime(left) - getEntryTime(right);

  if (timeDifference !== 0) {
    return timeDifference;
  }

  return left.id - right.id;
}

function getEntryTime(entry: MinifluxEntry): number {
  const timestamp = Date.parse(entry.published_at);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function isExcludedDedupeCategory(value: string | undefined): boolean {
  return EXCLUDED_DEDUPE_CATEGORY_TITLES.has(value?.trim().toLowerCase() ?? "");
}

function hashGroupKey(value: string): string {
  let hash = 0;

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }

  return hash.toString(36);
}
