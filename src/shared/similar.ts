import type { MinifluxEntry } from "./miniflux.js";
import {
  compareEntriesOldestFirst,
  isDedupeEligibleEntry,
  normaliseEntryTitle,
  normaliseEntryUrl,
  summariseEntry,
  type DedupeEntrySummary
} from "./dedupe.js";

export interface SimilarCandidate {
  entry: DedupeEntrySummary;
  score: number;
  reason: string;
}

export interface SimilarGroup {
  id: string;
  reference: DedupeEntrySummary;
  candidates: SimilarCandidate[];
}

export interface SimilarPreview {
  generatedAt: string;
  windowDays: number;
  totalCheckedEntries: number;
  groups: SimilarGroup[];
  selectableEntryIds: number[];
  scanSource?: "background" | "manual";
  automaticScanEnabled?: boolean;
  scanIntervalMinutes?: number;
  nextScanAt?: string | null;
  categoryTitles?: string[];
}

interface SimilarOptions {
  windowDays?: number;
  categoryTitles?: string[];
}

const DEFAULT_WINDOW_DAYS = 7;
const MIN_TOKEN_COUNT = 4;
const MIN_SHARED_TOKENS = 4;
const MIN_CONTAINMENT = 0.82;
const MIN_JACCARD = 0.68;
const MIN_EVENT_CONTAINMENT = 0.6;
const MIN_EVENT_JACCARD = 0.35;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "before", "by", "for", "from",
  "has", "have", "how", "in", "into", "is", "it", "its", "of", "on", "or", "over", "says",
  "say", "the", "their", "this", "to", "was", "were", "what", "when", "why", "will", "with"
]);
const BOILERPLATE_WORDS = new Set(["analysis", "breaking", "exclusive", "live", "opinion", "reports", "report", "watch"]);
const EVENT_ACTIONS = new Set([
  "acquire", "ban", "breach", "launch", "layoff", "outage", "raise", "release",
  "remove", "shutdown", "sue"
]);
const GENERIC_EVENT_WORDS = new Set([
  ...EVENT_ACTIONS,
  "ai", "amazon", "apple", "appstore", "ceo", "csam", "google", "meta", "microsoft",
  "new", "temporary", "tech", "technology", "update", "violation"
]);
const TOKEN_EQUIVALENTS: Record<string, string> = {
  acquired: "acquire",
  acquires: "acquire",
  acquisition: "acquire",
  banned: "ban",
  banning: "ban",
  bans: "ban",
  blocked: "ban",
  blocking: "ban",
  blocks: "ban",
  bought: "acquire",
  breached: "breach",
  breaches: "breach",
  briefly: "temporary",
  debuted: "launch",
  debuts: "launch",
  delisted: "remove",
  delisting: "remove",
  hacked: "breach",
  hacks: "breach",
  hiked: "raise",
  hikes: "raise",
  increased: "raise",
  increases: "raise",
  introduced: "launch",
  introduces: "launch",
  launched: "launch",
  launches: "launch",
  layoffs: "layoff",
  offline: "outage",
  pulled: "remove",
  pulling: "remove",
  pulls: "remove",
  purchased: "acquire",
  purchases: "acquire",
  raised: "raise",
  raises: "raise",
  released: "release",
  releases: "release",
  removal: "remove",
  removed: "remove",
  removes: "remove",
  removing: "remove",
  rollout: "release",
  shipped: "release",
  ships: "release",
  sued: "sue",
  sues: "sue",
  suing: "sue",
  temporarily: "temporary",
  unveiled: "launch",
  unveils: "launch",
  withdrawn: "remove",
  withdraws: "remove",
  yanked: "remove",
  yanking: "remove",
  yanks: "remove"
};

export function createSimilarPreview(
  entries: MinifluxEntry[],
  options: SimilarOptions = {}
): SimilarPreview {
  const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS;
  const categoryTitles = options.categoryTitles
    ? [...new Set(options.categoryTitles.map((category) => category.trim()).filter(Boolean))]
    : undefined;
  const allowedCategories = new Set(
    categoryTitles?.map(normaliseCategoryTitle) ?? []
  );
  const eligibleEntries = entries
    .filter(isDedupeEligibleEntry)
    .filter((entry) => Boolean(entry.feed?.category?.title?.trim()))
    .filter((entry) =>
      allowedCategories.size === 0 || allowedCategories.has(normaliseCategory(entry))
    )
    .sort(compareEntriesOldestFirst);
  const entryById = new Map(eligibleEntries.map((entry) => [entry.id, entry]));
  const matchesByEntryId = new Map<number, Map<number, SimilarCandidateMatch>>();
  const groups: SimilarGroup[] = [];

  for (let leftIndex = 0; leftIndex < eligibleEntries.length; leftIndex += 1) {
    const left = eligibleEntries[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < eligibleEntries.length; rightIndex += 1) {
      const right = eligibleEntries[rightIndex];
      if (left.feed_id === right.feed_id || isExactMatch(left, right)) {
        continue;
      }

      const match = compareSimilarTitles(left.title, right.title);
      if (match) {
        addPairMatch(matchesByEntryId, left.id, right.id, match);
        addPairMatch(matchesByEntryId, right.id, left.id, match);
      }
    }
  }

  const visitedEntryIds = new Set<number>();
  for (const firstEntry of eligibleEntries) {
    if (visitedEntryIds.has(firstEntry.id) || !matchesByEntryId.has(firstEntry.id)) {
      continue;
    }

    const componentEntryIds = collectConnectedEntryIds(firstEntry.id, matchesByEntryId);
    componentEntryIds.forEach((entryId) => visitedEntryIds.add(entryId));
    const componentEntries = componentEntryIds
      .map((entryId) => entryById.get(entryId))
      .filter((entry): entry is MinifluxEntry => Boolean(entry))
      .sort(compareEntriesOldestFirst);
    const [reference, ...candidateEntries] = componentEntries;
    const candidates = candidateEntries.map((candidate) => ({
      entry: summariseEntry(candidate),
      ...getStrongestComponentMatch(candidate.id, componentEntryIds, matchesByEntryId)
    }));

    groups.push({
      id: `similar-${reference.id}-${candidates.map((candidate) => candidate.entry.id).join("-")}`,
      reference: summariseEntry(reference),
      candidates
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    windowDays,
    totalCheckedEntries: eligibleEntries.length,
    groups,
    categoryTitles,
    selectableEntryIds: groups.flatMap((group) =>
      group.candidates.filter((candidate) => candidate.entry.status === "unread").map((candidate) => candidate.entry.id)
    )
  };
}

export function compareSimilarTitles(
  leftTitle: string,
  rightTitle: string
): SimilarCandidateMatch | null {
  const leftTokens = tokeniseTitle(leftTitle);
  const rightTokens = tokeniseTitle(rightTitle);

  if (leftTokens.size < MIN_TOKEN_COUNT || rightTokens.size < MIN_TOKEN_COUNT) {
    return null;
  }

  const leftNumbers = [...leftTokens].filter((token) => /^\d+$/.test(token));
  const rightNumbers = [...rightTokens].filter((token) => /^\d+$/.test(token));
  if (leftNumbers.length > 0 && rightNumbers.length > 0 && !sameSet(leftNumbers, rightNumbers)) {
    return null;
  }

  const shared = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size;
  const containment = shared / Math.min(leftTokens.size, rightTokens.size);
  const jaccard = shared / union;
  const sharedTokens = [...leftTokens].filter((token) => rightTokens.has(token));
  const sharedActions = sharedTokens.filter((token) => EVENT_ACTIONS.has(token));
  const sharedDistinctiveWords = sharedTokens.filter((token) => !GENERIC_EVENT_WORDS.has(token));

  const isStrictMatch = shared >= MIN_SHARED_TOKENS
    && containment >= MIN_CONTAINMENT
    && jaccard >= MIN_JACCARD
    && (sharedActions.length === 0 || sharedDistinctiveWords.length > 0);

  if (isStrictMatch) {
    return {
      score: roundScore(containment * 0.65 + jaccard * 0.35),
      reason: `${shared} significant title words shared`
    };
  }

  const isSameEvent = shared >= MIN_SHARED_TOKENS
    && containment >= MIN_EVENT_CONTAINMENT
    && jaccard >= MIN_EVENT_JACCARD
    && sharedActions.length > 0
    && sharedDistinctiveWords.length > 0;

  if (!isSameEvent) {
    return null;
  }

  const semanticScore = Math.min(0.95, 0.78 + (shared - MIN_SHARED_TOKENS) * 0.04);
  return {
    score: roundScore(Math.max(semanticScore, containment * 0.65 + jaccard * 0.35)),
    reason: `Same event terms shared: ${[...new Set([...sharedDistinctiveWords, ...sharedActions])].slice(0, 3).join(", ")}`
  };
}

function tokeniseTitle(value: string): Set<string> {
  const tokens = normaliseEntryTitle(value)
    .replace(/\bapp store\b/g, " appstore ")
    .replace(/\bchild sexual abuse material\b/g, " csam ")
    .replace(/\bartificial intelligence\b/g, " ai ")
    .replace(/\bdata cent(?:er|re)\b/g, " datacentre ")
    .replace(/\brolls? out\b/g, " release ")
    .replace(/\bshuts? down\b/g, " shutdown ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((token) => TOKEN_EQUIVALENTS[token] ?? stemToken(token))
    .filter((token) => token.length >= 3 || /^\d+$/.test(token))
    .filter((token) => !STOP_WORDS.has(token) && !BOILERPLATE_WORDS.has(token));

  return new Set(tokens);
}

interface SimilarCandidateMatch {
  score: number;
  reason: string;
}

function addPairMatch(
  matchesByEntryId: Map<number, Map<number, SimilarCandidateMatch>>,
  entryId: number,
  relatedEntryId: number,
  match: SimilarCandidateMatch
) {
  const matches = matchesByEntryId.get(entryId) ?? new Map<number, SimilarCandidateMatch>();
  matches.set(relatedEntryId, match);
  matchesByEntryId.set(entryId, matches);
}

function collectConnectedEntryIds(
  firstEntryId: number,
  matchesByEntryId: Map<number, Map<number, SimilarCandidateMatch>>
): number[] {
  const collected = new Set<number>();
  const pending = [firstEntryId];

  while (pending.length > 0) {
    const entryId = pending.pop();
    if (entryId === undefined || collected.has(entryId)) {
      continue;
    }

    collected.add(entryId);
    for (const relatedEntryId of matchesByEntryId.get(entryId)?.keys() ?? []) {
      pending.push(relatedEntryId);
    }
  }

  return [...collected];
}

function getStrongestComponentMatch(
  entryId: number,
  componentEntryIds: number[],
  matchesByEntryId: Map<number, Map<number, SimilarCandidateMatch>>
): SimilarCandidateMatch {
  const matches = matchesByEntryId.get(entryId);
  const strongestMatch = componentEntryIds
    .flatMap((relatedEntryId) => {
      const match = matches?.get(relatedEntryId);
      return match ? [match] : [];
    })
    .sort((left, right) => right.score - left.score)[0];

  if (!strongestMatch) {
    throw new Error(`Similar article ${entryId} has no matching connection.`);
  }

  return strongestMatch;
}

function roundScore(value: number): number {
  return Math.round(value * 100) / 100;
}

function stemToken(value: string): string {
  if (value.length > 5 && value.endsWith("ies")) {
    return `${value.slice(0, -3)}y`;
  }
  if (value.length > 5 && value.endsWith("es")) {
    return value.slice(0, -2);
  }
  if (value.length > 4 && value.endsWith("s")) {
    return value.slice(0, -1);
  }
  return value;
}

function normaliseCategory(entry: MinifluxEntry): string {
  return normaliseCategoryTitle(entry.feed?.category?.title ?? "");
}

function normaliseCategoryTitle(value: string): string {
  return value.trim().toLocaleLowerCase("en-GB");
}

function isExactMatch(left: MinifluxEntry, right: MinifluxEntry): boolean {
  const leftUrl = normaliseEntryUrl(left.url);
  const rightUrl = normaliseEntryUrl(right.url);
  const leftTitle = normaliseEntryTitle(left.title);
  const rightTitle = normaliseEntryTitle(right.title);
  return Boolean((leftUrl && leftUrl === rightUrl) || (leftTitle && leftTitle === rightTitle));
}

function sameSet(left: string[], right: string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}
