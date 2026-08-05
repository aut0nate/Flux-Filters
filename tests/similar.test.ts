import { describe, expect, it } from "vitest";

import { compareSimilarTitles, createSimilarPreview } from "../src/shared/similar";
import type { MinifluxEntry } from "../src/shared/miniflux";

function createEntry(overrides: Partial<MinifluxEntry>): MinifluxEntry {
  const feedId = overrides.feed_id ?? 10;
  return {
    id: 1,
    feed_id: feedId,
    title: "Example article title with enough useful words",
    url: `https://example.com/article-${overrides.id ?? 1}`,
    published_at: "2026-06-01T10:00:00Z",
    status: "unread",
    starred: false,
    feed: {
      id: feedId,
      title: `Feed ${feedId}`,
      feed_url: `https://example.com/feed-${feedId}.xml`,
      site_url: "https://example.com",
      category: {
        id: feedId,
        title: feedId === 10 ? "Technology" : "Business"
      }
    },
    ...overrides
  };
}

describe("conservative similar-title matching", () => {
  it("matches near-identical headlines across categories", () => {
    const match = compareSimilarTitles(
      "OpenAI Overhauls ChatGPT Into 'Superapp' Ahead of Listing",
      "OpenAI plans ChatGPT 'superapp' overhaul ahead of listing, FT reports"
    );

    expect(match).not.toBeNull();
    expect(match?.score).toBeGreaterThanOrEqual(0.9);
  });

  it("does not match stories which only share a subject", () => {
    expect(compareSimilarTitles(
      "World Cup Scotland squad prepares for opening match against Haiti",
      "World Cup France midfielder attends Harvard after tournament omission"
    )).toBeNull();
  });

  it("rejects conflicting numbers to avoid merging different events", () => {
    expect(compareSimilarTitles(
      "Company announces 2025 results after strong final quarter performance",
      "Company announces 2026 results after strong final quarter performance"
    )).toBeNull();
  });

  it("matches the Telegram App Store event despite different headline wording", () => {
    const titles = [
      "Telegram Briefly Removed From App Store",
      "Apple briefly yanked Telegram from the App Store over CSAM violations",
      "Apple temporarily removes Telegram from the App Store over child sexual abuse material",
      "Telegram CEO says an extortionist planted CSAM in a chat to get it pulled from the App Store",
      "Telegram CEO Says Extortionist Manipulated Apple Into App Store Removal"
    ];
    const preview = createSimilarPreview(titles.map((title, index) => createEntry({
      id: index + 1,
      feed_id: index === 4 ? 10 : index + 10,
      title,
      published_at: `2026-08-04T${String(10 + index).padStart(2, "0")}:00:00Z`,
      feed: {
        id: index === 4 ? 10 : index + 10,
        title: index % 2 === 0 ? "MacRumors" : "The Verge",
        feed_url: `https://example.com/feed-${index}.xml`,
        site_url: "https://example.com",
        category: {
          id: index % 2 === 0 ? 3 : 2,
          title: index % 2 === 0 ? "Apple" : "Tech News"
        }
      }
    })), { categoryTitles: ["Apple", "Tech News"] });

    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0].reference.id).toBe(1);
    expect(preview.groups[0].candidates.map((candidate) => candidate.entry.id)).toEqual([2, 3, 4, 5]);
    expect(preview.selectableEntryIds).toEqual([2, 3, 4, 5]);
  });

  it("does not merge different apps removed from the App Store", () => {
    expect(compareSimilarTitles(
      "Apple briefly removes Telegram from App Store over CSAM violations",
      "Apple briefly removes Signal from App Store over CSAM violations"
    )).toBeNull();
  });

  it("creates manual candidates across different categories and feeds", () => {
    const preview = createSimilarPreview([
      createEntry({
        id: 1,
        feed_id: 10,
        title: "OpenAI Overhauls ChatGPT Into Superapp Ahead of Listing",
        published_at: "2026-06-01T10:00:00Z"
      }),
      createEntry({
        id: 2,
        feed_id: 20,
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing",
        published_at: "2026-06-01T11:00:00Z"
      })
    ]);

    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0]).toMatchObject({
      reference: { id: 1, categoryTitle: "Technology" },
      candidates: [{ entry: { id: 2, categoryTitle: "Business" } }]
    });
    expect(preview.selectableEntryIds).toEqual([2]);
  });

  it("groups near-identical titles from different feeds in the same category", () => {
    const preview = createSimilarPreview([
      createEntry({ id: 1, feed_id: 10, title: "OpenAI Overhauls ChatGPT Into Superapp Ahead of Listing" }),
      createEntry({
        id: 2,
        feed_id: 11,
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing",
        feed: {
          id: 11,
          title: "Another Technology Feed",
          feed_url: "https://example.net/feed.xml",
          site_url: "https://example.net",
          category: { id: 10, title: "Technology" }
        }
      })
    ]);

    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0]).toMatchObject({
      reference: { id: 1, feedId: 10, categoryTitle: "Technology" },
      candidates: [{ entry: { id: 2, feedId: 11, categoryTitle: "Technology" } }]
    });
    expect(preview.selectableEntryIds).toEqual([2]);
  });

  it("does not group similar stories from the same feed", () => {
    const preview = createSimilarPreview([
      createEntry({ id: 1, feed_id: 10, title: "OpenAI Overhauls ChatGPT Into Superapp Ahead of Listing" }),
      createEntry({
        id: 2,
        feed_id: 10,
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing"
      })
    ]);

    expect(preview.groups).toHaveLength(0);
  });

  it("only scans configured categories", () => {
    const preview = createSimilarPreview([
      createEntry({ id: 1, feed_id: 10, title: "OpenAI Overhauls ChatGPT Into Superapp Ahead of Listing" }),
      createEntry({
        id: 2,
        feed_id: 11,
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing",
        feed: {
          id: 11,
          title: "Another Technology Feed",
          feed_url: "https://example.net/feed.xml",
          site_url: "https://example.net",
          category: { id: 10, title: "Technology" }
        }
      }),
      createEntry({
        id: 3,
        feed_id: 20,
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing",
        feed: {
          id: 20,
          title: "Business Feed",
          feed_url: "https://business.example/feed.xml",
          site_url: "https://business.example",
          category: { id: 20, title: "Business" }
        }
      })
    ], { categoryTitles: [" technology "] });

    expect(preview.totalCheckedEntries).toBe(2);
    expect(preview.categoryTitles).toEqual(["technology"]);
    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0].candidates.map((candidate) => candidate.entry.id)).toEqual([2]);
  });

  it("shows already-read similar items without making them selectable", () => {
    const preview = createSimilarPreview([
      createEntry({ id: 1, feed_id: 10, title: "OpenAI Overhauls ChatGPT Into Superapp Ahead of Listing" }),
      createEntry({
        id: 2,
        feed_id: 20,
        status: "read",
        title: "OpenAI plans ChatGPT superapp overhaul ahead of listing"
      })
    ]);

    expect(preview.groups).toHaveLength(1);
    expect(preview.groups[0].candidates[0].entry.status).toBe("read");
    expect(preview.selectableEntryIds).toEqual([]);
  });
});
