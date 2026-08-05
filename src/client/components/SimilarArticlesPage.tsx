import { useEffect, useMemo, useState } from "react";
import { CheckCheck, Clock3, RefreshCw, ScanSearch } from "lucide-react";

import type { SimilarPreview } from "../../shared/similar";

interface SimilarArticlesPageProps {
  preview: SimilarPreview | null;
  loading: boolean;
  applying: boolean;
  error: string;
  message: string;
  onPreview: () => Promise<void>;
  onApply: (entryIds: number[]) => Promise<void>;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function formatScanTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

export default function SimilarArticlesPage({
  preview,
  loading,
  applying,
  error,
  message,
  onPreview,
  onApply
}: SimilarArticlesPageProps) {
  const [selectedEntryIds, setSelectedEntryIds] = useState<number[]>([]);

  useEffect(() => {
    setSelectedEntryIds(preview?.selectableEntryIds ?? []);
  }, [preview]);

  const selectedEntryIdSet = useMemo(() => new Set(selectedEntryIds), [selectedEntryIds]);

  function toggleEntry(entryId: number, selected: boolean) {
    setSelectedEntryIds((current) =>
      selected
        ? [...new Set([...current, entryId])]
        : current.filter((candidateId) => candidateId !== entryId)
    );
  }

  return (
    <section className="similar-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Conservative title matching</p>
          <h2>Similar Articles</h2>
          <p>
            Review closely matched headlines from different feeds. Stories can be grouped within the
            same category. Newer unread articles are selected for convenience, but nothing changes
            until you confirm the selection.
          </p>
        </div>
        <div className="panel-heading__actions">
          <button type="button" className="ghost-button" onClick={() => void onPreview()} disabled={loading || applying}>
            <RefreshCw aria-hidden="true" /> {loading ? "Scanning…" : "Scan Recent Articles"}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => void onApply(selectedEntryIds)}
            disabled={loading || applying || selectedEntryIds.length === 0}
          >
            <CheckCheck aria-hidden="true" />
            {applying ? "Marking as Read…" : `Mark ${selectedEntryIds.length} Selected as Read`}
          </button>
        </div>
      </div>

      <div className="similar-method">
        <ScanSearch aria-hidden="true" />
        <div>
          <p>
            Matches must share a distinctive subject and strong overlap between significant or
            equivalent event terms. They must come from different feeds and cannot contain conflicting
            numbers. Exact title and URL duplicates are handled on the Duplicate Articles page.
          </p>
          {preview?.categoryTitles?.length ? (
            <p>
              <strong>Scanning categories:</strong> {preview.categoryTitles.join(", ")}
            </p>
          ) : null}
          <div className="similar-scan-status" role="status">
            <Clock3 aria-hidden="true" />
            <span>
              {preview ? `Last scanned ${formatScanTime(preview.generatedAt)}` : "Checking the latest background scan"}
              <small>
                {preview?.automaticScanEnabled
                  ? `The server scans every ${preview.scanIntervalMinutes ?? 60} minutes, even when this page is closed.${preview.nextScanAt ? ` Next scan ${formatScanTime(preview.nextScanAt)}.` : ""}`
                  : "Background scanning needs server-side Miniflux credentials. Manual scans remain available."}
              </small>
            </span>
          </div>
        </div>
      </div>

      {error ? <div className="form-error">{error}</div> : null}
      {message ? <div className="form-success">{message}</div> : null}

      {!preview && !loading ? <div className="empty-state">Run a scan to find conservative title matches from the last 7 days.</div> : null}
      {loading && !preview ? <div className="empty-state">Comparing recent article titles across selected feeds…</div> : null}

      {preview ? (
        <>
          <div className="dedupe-summary">
            <div><span>{preview.totalCheckedEntries}</span><p>Articles Checked</p></div>
            <div><span>{preview.groups.length}</span><p>Similar Groups</p></div>
            <div><span>{selectedEntryIds.length}</span><p>Selected to Read</p></div>
          </div>

          <div className="selection-toolbar">
            <span>{preview.selectableEntryIds.length} newer unread candidates</span>
            <div>
              <button
                type="button"
                className="text-button"
                onClick={() => setSelectedEntryIds(preview.selectableEntryIds)}
                disabled={preview.selectableEntryIds.length === 0 || selectedEntryIds.length === preview.selectableEntryIds.length}
              >
                Select all
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => setSelectedEntryIds([])}
                disabled={selectedEntryIds.length === 0}
              >
                Clear selection
              </button>
            </div>
          </div>

          {preview.groups.length === 0 ? (
            <div className="empty-state">No high-confidence similar headlines were found in the selected categories.</div>
          ) : (
            <div className="similar-groups">
              {preview.groups.map((group) => (
                <article className="similar-group" key={group.id}>
                  <div className="similar-reference">
                    <span className="dedupe-entry__label">Oldest reference</span>
                    <div>
                      <h3><a href={group.reference.url} target="_blank" rel="noreferrer">{group.reference.title}</a></h3>
                      <p>{group.reference.feedTitle} · {group.reference.categoryTitle} · {formatDate(group.reference.publishedAt)}</p>
                    </div>
                  </div>

                  <div className="similar-candidates">
                    {group.candidates.map((candidate) => {
                      const canSelect = candidate.entry.status === "unread";
                      return (
                        <label className={`similar-candidate${canSelect ? "" : " similar-candidate--read"}`} key={candidate.entry.id}>
                          <input
                            type="checkbox"
                            checked={selectedEntryIdSet.has(candidate.entry.id)}
                            disabled={!canSelect || applying}
                            onChange={(event) => toggleEntry(candidate.entry.id, event.target.checked)}
                          />
                          <span className="similar-candidate__content">
                            <span className="similar-candidate__topline">
                              <span className="confidence-badge">{Math.round(candidate.score * 100)}% title match</span>
                              <span>{canSelect ? "Unread" : "Already read"}</span>
                            </span>
                            <strong><a href={candidate.entry.url} target="_blank" rel="noreferrer">{candidate.entry.title}</a></strong>
                            <small>{candidate.entry.feedTitle} · {candidate.entry.categoryTitle} · {formatDate(candidate.entry.publishedAt)}</small>
                            <small>{candidate.reason}</small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
