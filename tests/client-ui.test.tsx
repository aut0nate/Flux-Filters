// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchSimilarPreview } from "../src/client/api";
import App from "../src/client/App";
import AppShell from "../src/client/components/AppShell";
import FeedSidebar from "../src/client/components/FeedSidebar";
import SimilarArticlesPage from "../src/client/components/SimilarArticlesPage";
import StarredQueue from "../src/client/components/StarredQueue";
import type { MinifluxEntry, MinifluxFeed } from "../src/shared/miniflux";
import type { SimilarPreview } from "../src/shared/similar";

const feed: MinifluxFeed = {
  id: 42,
  title: "The Daily Signal",
  feed_url: "https://example.com/feed.xml",
  site_url: "https://example.com",
  block_filter_entry_rules: "EntryTitle=(?i)spoiler",
  keep_filter_entry_rules: ""
};

const starredEntry: MinifluxEntry = {
  id: 101,
  feed_id: 42,
  title: "An interesting sponsored dispatch",
  url: "https://example.com/sponsored-dispatch",
  content: "<p>The selected phrase should become a rule.</p>",
  published_at: "2026-08-01T10:00:00Z",
  status: "unread",
  starred: true,
  tags: [],
  feed
};

vi.mock("../src/client/api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  applyDedupeEntries: vi.fn(),
  applySimilarEntries: vi.fn(),
  fetchDedupeAudit: vi.fn().mockResolvedValue({ runs: [] }),
  fetchDedupePreview: vi.fn(),
  fetchFeed: vi.fn().mockResolvedValue({
    id: 42,
    title: "The Daily Signal",
    feed_url: "https://example.com/feed.xml",
    site_url: "https://example.com",
    block_filter_entry_rules: "EntryTitle=(?i)spoiler",
    keep_filter_entry_rules: ""
  }),
  fetchFeeds: vi.fn().mockResolvedValue([{
    id: 42,
    title: "The Daily Signal",
    feed_url: "https://example.com/feed.xml",
    site_url: "https://example.com",
    block_filter_entry_rules: "EntryTitle=(?i)spoiler",
    keep_filter_entry_rules: ""
  }]),
  fetchStarredEntries: vi.fn().mockResolvedValue({
    total: 1,
    entries: [{
      id: 101,
      feed_id: 42,
      title: "An interesting sponsored dispatch",
      url: "https://example.com/sponsored-dispatch",
      content: "<p>The selected phrase should become a rule.</p>",
      published_at: "2026-08-01T10:00:00Z",
      status: "unread",
      starred: true,
      tags: ["sponsor"],
      feed: {
        id: 42,
        title: "The Daily Signal",
        feed_url: "https://example.com/feed.xml",
        site_url: "https://example.com"
      }
    }]
  }),
  fetchSimilarPreview: vi.fn().mockResolvedValue({
    generatedAt: "2026-08-02T12:00:00Z",
    windowDays: 7,
    totalCheckedEntries: 0,
    groups: [],
    selectableEntryIds: [],
    scanSource: "background",
    automaticScanEnabled: true,
    scanIntervalMinutes: 60,
    nextScanAt: "2026-08-02T13:00:00Z"
  }),
  markDedupeEntriesUnread: vi.fn(),
  refreshAllFeeds: vi.fn(),
  refreshFeed: vi.fn(),
  saveFeedRules: vi.fn(),
  testConnection: vi.fn(),
  toggleEntryBookmark: vi.fn()
}));

describe("editorial application navigation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem("flux-filters-theme", "light");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("marks the current route and lets the user change theme", async () => {
    const onThemeChange = vi.fn();

    render(
      <MemoryRouter initialEntries={["/review"]}>
        <AppShell
          username="nathan"
          serverUrl="https://miniflux.example.com"
          version="2.2.13"
          starredCount={3}
          failedCount={1}
          theme="light"
          loadingFeeds={false}
          onThemeChange={onThemeChange}
          onRefresh={vi.fn()}
          onLogout={vi.fn()}
        >
          <p>Review content</p>
        </AppShell>
      </MemoryRouter>
    );

    expect(screen.getByRole("link", { name: /Review Queue/i })).toHaveClass("nav-item--active");
    await userEvent.click(screen.getByRole("button", { name: "Dark theme" }));
    expect(onThemeChange).toHaveBeenCalledWith("dark");
  });

  it("opens a feed editor directly from its URL", async () => {
    window.localStorage.setItem(
      "flux-filters-session",
      JSON.stringify({
        serverUrl: "https://miniflux.example.com",
        apiToken: "test-token",
        username: "nathan",
        version: "2.2.13"
      })
    );

    render(
      <MemoryRouter initialEntries={["/feeds/42"]}>
        <App />
      </MemoryRouter>
    );

    expect(await screen.findByRole("heading", { name: "The Daily Signal" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Feeds" })).toHaveClass("nav-item--active");
  });

  it("returns to the exact starred item after adding a rule", async () => {
    const scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    window.localStorage.setItem(
      "flux-filters-session",
      JSON.stringify({
        serverUrl: "https://miniflux.example.com",
        apiToken: "test-token",
        username: "nathan",
        version: "2.2.13"
      })
    );

    render(
      <MemoryRouter initialEntries={["/review"]}>
        <App />
      </MemoryRouter>
    );

    await userEvent.click(await screen.findByRole("button", { name: "sponsor" }));
    expect(await screen.findByRole("heading", { name: "The Daily Signal" })).toBeInTheDocument();

    const reviewBackButtons = screen.getAllByRole("button", { name: /Back to review queue/i });
    await userEvent.click(reviewBackButtons[0]);

    expect(await screen.findByRole("heading", { name: "Starred Filter Candidates" })).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" }));
    expect(scrollIntoView.mock.instances.some((instance) => instance?.id === "starred-entry-101")).toBe(true);
    expect(screen.getByRole("button", { name: "Unstar" })).toBeInTheDocument();
  });

  it("runs similar article scans independently of page navigation every 60 minutes", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(
      "flux-filters-session",
      JSON.stringify({
        serverUrl: "https://miniflux.example.com",
        apiToken: "test-token",
        username: "nathan",
        version: "2.2.13"
      })
    );

    try {
      render(
        <MemoryRouter initialEntries={["/feeds"]}>
          <App />
        </MemoryRouter>
      );

      await vi.waitFor(() => expect(fetchSimilarPreview).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole("link", { name: "Similar Articles" }));
      expect(screen.getByRole("heading", { name: "Similar Articles" })).toBeInTheDocument();
      expect(fetchSimilarPreview).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      await vi.waitFor(() => expect(fetchSimilarPreview).toHaveBeenCalledTimes(2));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("core review and feed interactions", () => {
  it("keeps feed health and selection visible in the library", async () => {
    const onSelectFeed = vi.fn();

    render(
      <FeedSidebar
        feeds={[feed, { ...feed, id: 43, title: "Broken Feed", parsing_error_count: 2 }]}
        selectedFeedId={42}
        search=""
        onSearchChange={vi.fn()}
        onlyWithRules={false}
        onOnlyWithRulesChange={vi.fn()}
        onSelectFeed={onSelectFeed}
      />
    );

    expect(screen.getByRole("button", { name: /The Daily Signal/i })).toHaveClass("feed-item--selected");
    expect(screen.getByLabelText("Feed failing")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Broken Feed/i }));
    expect(onSelectFeed).toHaveBeenCalledWith(43);
  });

  it("offers title, content, and combined rules for selected title text", async () => {
    const onAddRules = vi.fn();
    const onAddRule = vi.fn();

    render(
      <StarredQueue
        entries={[starredEntry]}
        total={1}
        loading={false}
        error=""
        minifluxServerUrl="https://miniflux.example.com"
        onRefresh={vi.fn()}
        onAddRule={onAddRule}
        onAddRules={onAddRules}
        onUnstar={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const title = screen.getByText(starredEntry.title);
    const range = document.createRange();
    range.selectNodeContents(title);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.mouseUp(title);

    expect(await screen.findByRole("button", { name: "Add Title Rule" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Content Rule" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add Both Rules" }));

    await waitFor(() => expect(onAddRules).toHaveBeenCalledTimes(1));
    const [, rules] = onAddRules.mock.calls[0];
    expect(rules.map((rule: { field: string }) => rule.field)).toEqual(["EntryTitle", "EntryContent"]);
    expect(onAddRule).not.toHaveBeenCalled();
  });

  it("only submits selected unread candidates from similar article groups", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const preview: SimilarPreview = {
      generatedAt: "2026-08-02T12:00:00Z",
      windowDays: 7,
      totalCheckedEntries: 3,
      selectableEntryIds: [202],
      scanSource: "background",
      automaticScanEnabled: true,
      scanIntervalMinutes: 60,
      nextScanAt: "2026-08-02T13:00:00Z",
      groups: [{
        id: "similar-201-202-203",
        reference: {
          id: 201,
          title: "Flux Filters launches a conservative similar article scanner",
          url: "https://example.com/reference",
          publishedAt: "2026-08-01T08:00:00Z",
          status: "unread",
          feedTitle: "Reference Feed",
          categoryTitle: "Technology"
        },
        candidates: [{
          entry: {
            id: 202,
            title: "Flux Filters launches its conservative similar articles scanner",
            url: "https://example.net/unread",
            publishedAt: "2026-08-01T09:00:00Z",
            status: "unread",
            feedTitle: "Unread Feed",
            categoryTitle: "Software"
          },
          score: 0.91,
          reason: "6 significant title words shared"
        }, {
          entry: {
            id: 203,
            title: "Flux Filters launches a conservative similar article scanner today",
            url: "https://example.org/read",
            publishedAt: "2026-08-01T10:00:00Z",
            status: "read",
            feedTitle: "Read Feed",
            categoryTitle: "News"
          },
          score: 0.88,
          reason: "6 significant title words shared"
        }]
      }]
    };

    render(
      <SimilarArticlesPage
        preview={preview}
        loading={false}
        applying={false}
        error=""
        message=""
        onPreview={vi.fn().mockResolvedValue(undefined)}
        onApply={onApply}
      />
    );

    const unreadCandidate = screen.getByRole("checkbox", { name: /91% title match/i });
    const readCandidate = screen.getByRole("checkbox", { name: /88% title match/i });
    expect(unreadCandidate).toBeChecked();
    expect(readCandidate).toBeDisabled();
    expect(screen.getByText(/Last scanned 2 Aug 2026/i)).toBeInTheDocument();
    expect(screen.getByText(/server scans every 60 minutes/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Select all" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Mark 1 Selected as Read" }));
    expect(onApply).toHaveBeenCalledWith([202]);

    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(unreadCandidate).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Clear selection" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Select all" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Mark 0 Selected as Read" })).toBeDisabled();
  });
});
