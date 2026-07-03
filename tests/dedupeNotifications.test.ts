import { describe, expect, it } from "vitest";

import {
  collectDedupeNotificationFingerprints,
  createDedupeNotificationFingerprints,
  filterDedupeRunForNotification
} from "../src/shared/dedupeNotifications";
import type { DedupeAuditRun, DedupeEntrySummary } from "../src/shared/dedupe";

function createSummary(overrides: Partial<DedupeEntrySummary>): DedupeEntrySummary {
  return {
    id: 1,
    feedId: 10,
    feedTitle: "Example Feed",
    title: "Example article",
    url: "https://example.com/story?utm_source=rss",
    publishedAt: "2026-07-03T10:00:00Z",
    status: "unread",
    ...overrides
  };
}

function createRun(overrides: Partial<DedupeAuditRun> = {}): DedupeAuditRun {
  const keeper = createSummary({
    id: 1,
    status: "read",
    title: "Kept article",
    url: "https://example.com/story?utm_source=rss"
  });
  const duplicate = createSummary({
    id: 2,
    title: "Filtered article",
    url: "https://example.com/story?utm_campaign=rss"
  });

  return {
    id: "run-1",
    mode: "automatic",
    createdAt: "2026-07-03T10:00:00Z",
    windowDays: 7,
    totalUnreadEntries: 1,
    totalCheckedEntries: 2,
    markedReadCount: 1,
    markedReadEntryIds: [2],
    groups: [
      {
        id: "url-example",
        stage: "url",
        reason: "Same normalised URL",
        score: 1,
        keeper,
        duplicates: [duplicate]
      }
    ],
    ...overrides
  };
}

describe("dedupe notification helpers", () => {
  it("creates URL and title fingerprints for a filtered entry", () => {
    expect(
      createDedupeNotificationFingerprints(
        createSummary({
          title: "  Example Article  - BBC ",
          url: "https://Example.com/story?utm_source=rss#comments"
        })
      )
    ).toEqual(["url:https://example.com/story", "title:example article"]);
  });

  it("filters out groups where the duplicate URL or title has already been notified", () => {
    const run = createRun();
    const seenFingerprints = new Set(["url:https://example.com/story"]);

    const filteredRun = filterDedupeRunForNotification(run, seenFingerprints);

    expect(filteredRun.groups).toHaveLength(0);
    expect(filteredRun.markedReadCount).toBe(0);
    expect(filteredRun.markedReadEntryIds).toEqual([]);
  });

  it("keeps only newly notified duplicates within a mixed group", () => {
    const run = createRun({
      groups: [
        {
          id: "url-example",
          stage: "url",
          reason: "Same normalised URL",
          score: 1,
          keeper: createSummary({ id: 1, status: "read" }),
          duplicates: [
            createSummary({
              id: 2,
              title: "Already seen",
              url: "https://example.com/seen"
            }),
            createSummary({
              id: 3,
              title: "New article",
              url: "https://example.com/new"
            })
          ]
        }
      ],
      markedReadCount: 2,
      markedReadEntryIds: [2, 3]
    });
    const seenFingerprints = new Set(["title:already seen"]);

    const filteredRun = filterDedupeRunForNotification(run, seenFingerprints);

    expect(filteredRun.markedReadCount).toBe(1);
    expect(filteredRun.markedReadEntryIds).toEqual([3]);
    expect(filteredRun.groups[0].duplicates).toHaveLength(1);
    expect(filteredRun.groups[0].duplicates[0].id).toBe(3);
  });

  it("collects keeper and duplicate fingerprints from notified groups", () => {
    expect(collectDedupeNotificationFingerprints(createRun())).toEqual([
      "url:https://example.com/story",
      "title:kept article",
      "title:filtered article"
    ]);
  });
});
