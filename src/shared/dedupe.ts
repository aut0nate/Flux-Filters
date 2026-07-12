import type { MinifluxEntry } from "./miniflux.js";

export type DedupeMatchStage = "url" | "title";

export interface DedupeEntrySummary {
  id: number;
  feedId: number;
  feedTitle: string;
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
  const consumedEntryIds = new Set<number>();
  const groups: DedupeGroup[] = [];

  groups.push(
    ...createExactGroups(
      dedupeEntries,
      "url",
      (entry) => normaliseEntryUrl(entry.url),
      "Same normalised URL",
      consumedEntryIds
    )
  );
  groups.push(
    ...createExactGroups(
      dedupeEntries,
      "title",
      (entry) => normaliseEntryTitle(entry.title),
      "Same normalised title",
      consumedEntryIds
    )
  );

  const markReadEntryIds = [...new Set(groups.flatMap((group) => group.duplicates.map((entry) => entry.id)))];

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

function createExactGroups(
  entries: MinifluxEntry[],
  stage: Extract<DedupeMatchStage, "url" | "title">,
  getKey: (entry: MinifluxEntry) => string,
  reason: string,
  consumedEntryIds: Set<number>
): DedupeGroup[] {
  const groupedEntries = new Map<string, MinifluxEntry[]>();

  for (const entry of entries) {
    if (consumedEntryIds.has(entry.id)) {
      continue;
    }

    const key = getKey(entry);
    if (!key) {
      continue;
    }

    groupedEntries.set(key, [...(groupedEntries.get(key) ?? []), entry]);
  }

  return [...groupedEntries.entries()]
    .filter(([, groupEntries]) => groupEntries.length > 1)
    .flatMap(([key, groupEntries]) => {
      const group = createGroup(stage, reason, key, 1, groupEntries);

      if (!hasUnreadDuplicates(group)) {
        return [];
      }

      consumeGroupDuplicates(groupEntries, consumedEntryIds);
      return [group];
    });
}

function createGroup(
  stage: DedupeMatchStage,
  reason: string,
  key: string,
  score: number,
  entries: MinifluxEntry[]
): DedupeGroup {
  const sortedEntries = [...entries].sort(compareEntriesOldestFirst);
  const [keeper, ...duplicates] = sortedEntries;
  const unreadDuplicates = duplicates.filter((entry) => entry.status === "unread");

  return {
    id: `${stage}-${hashGroupKey(key)}-${keeper.id}`,
    stage,
    reason,
    score,
    keeper: summariseEntry(keeper),
    duplicates: unreadDuplicates.map(summariseEntry)
  };
}

function hasUnreadDuplicates(group: DedupeGroup): boolean {
  return group.duplicates.length > 0;
}

function consumeGroupDuplicates(entries: MinifluxEntry[], consumedEntryIds: Set<number>): void {
  const [, ...duplicates] = [...entries].sort(compareEntriesOldestFirst);

  for (const entry of duplicates) {
    consumedEntryIds.add(entry.id);
  }
}

export function summariseEntry(entry: MinifluxEntry): DedupeEntrySummary {
  return {
    id: entry.id,
    feedId: entry.feed_id,
    feedTitle: entry.feed?.title ?? `Feed ${entry.feed_id}`,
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
