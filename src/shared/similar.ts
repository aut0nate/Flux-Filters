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
const MIN_TOKEN_COUNT = 5;
const MIN_SHARED_TOKENS = 4;
const MIN_CONTAINMENT = 0.82;
const MIN_JACCARD = 0.68;
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "before", "by", "for", "from",
  "has", "have", "how", "in", "into", "is", "it", "its", "of", "on", "or", "over", "says",
  "say", "the", "their", "this", "to", "was", "were", "what", "when", "why", "will", "with"
]);
const BOILERPLATE_WORDS = new Set(["analysis", "breaking", "exclusive", "live", "opinion", "reports", "report", "watch"]);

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
  const assignedCandidateIds = new Set<number>();
  const groups: SimilarGroup[] = [];

  for (const reference of eligibleEntries) {
    if (assignedCandidateIds.has(reference.id)) {
      continue;
    }

    const candidates = eligibleEntries
      .filter((candidate) => candidate.id !== reference.id)
      .filter((candidate) => !assignedCandidateIds.has(candidate.id))
      .filter((candidate) => compareEntriesOldestFirst(reference, candidate) < 0)
      .filter((candidate) => !isExactMatch(reference, candidate))
      .filter((candidate) => reference.feed_id !== candidate.feed_id)
      .flatMap((candidate) => {
        const match = compareSimilarTitles(reference.title, candidate.title);
        return match ? [{ entry: summariseEntry(candidate), ...match }] : [];
      });

    if (candidates.length === 0) {
      continue;
    }

    for (const candidate of candidates) {
      assignedCandidateIds.add(candidate.entry.id);
    }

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
): { score: number; reason: string } | null {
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

  if (shared < MIN_SHARED_TOKENS || containment < MIN_CONTAINMENT || jaccard < MIN_JACCARD) {
    return null;
  }

  const score = Math.round((containment * 0.65 + jaccard * 0.35) * 100) / 100;
  return {
    score,
    reason: `${shared} significant title words shared`
  };
}

function tokeniseTitle(value: string): Set<string> {
  const tokens = normaliseEntryTitle(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map(stemToken)
    .filter((token) => token.length >= 3 || /^\d+$/.test(token))
    .filter((token) => !STOP_WORDS.has(token) && !BOILERPLATE_WORDS.has(token));

  return new Set(tokens);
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
