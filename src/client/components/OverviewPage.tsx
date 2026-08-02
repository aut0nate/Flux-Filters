import { AlertTriangle, ArrowRight, BookOpenText, Copy, Library } from "lucide-react";
import { Link } from "react-router-dom";

import SummaryCards from "./SummaryCards";

interface OverviewPageProps {
  totalFeeds: number;
  feedsWithRules: number;
  failedFeeds: number;
  starredEntries: number;
  filteredArticles: number;
  totalBlockRules: number;
  totalAllowRules: number;
}

export default function OverviewPage({
  totalFeeds,
  feedsWithRules,
  failedFeeds,
  starredEntries,
  filteredArticles,
  totalBlockRules,
  totalAllowRules
}: OverviewPageProps) {
  const attentionItems = [
    {
      to: "/failed-feeds",
      label: "Feed health",
      title: failedFeeds === 0 ? "All feeds are healthy" : `${failedFeeds} ${failedFeeds === 1 ? "feed needs" : "feeds need"} attention`,
      description: failedFeeds === 0 ? "Miniflux is not reporting any current failures." : "Review the latest errors and retry affected feeds.",
      value: failedFeeds,
      icon: AlertTriangle,
      tone: failedFeeds > 0 ? "alert" : "quiet"
    },
    {
      to: "/review",
      label: "Review queue",
      title: starredEntries === 0 ? "Your review queue is clear" : `${starredEntries} starred ${starredEntries === 1 ? "article" : "articles"}`,
      description: "Turn useful reading context into precise feed rules.",
      value: starredEntries,
      icon: BookOpenText,
      tone: starredEntries > 0 ? "accent" : "quiet"
    },
    {
      to: "/duplicates",
      label: "Duplicate articles",
      title: filteredArticles === 0 ? "No recent duplicate activity" : `${filteredArticles} recently marked read`,
      description: "Find exact title or URL matches and keep the oldest copy.",
      value: filteredArticles,
      icon: Copy,
      tone: "quiet"
    }
  ] as const;

  return (
    <div className="page-stack page-enter">
      <header className="page-heading page-heading--hero">
        <div>
          <p className="eyebrow">Your reading desk</p>
          <h1>What needs your attention?</h1>
          <p className="page-intro">Review feed health, shape new rules, and keep your reading stream intentional.</p>
        </div>
        <Link className="primary-button button-link" to="/feeds">
          <Library aria-hidden="true" /> Browse feeds <ArrowRight aria-hidden="true" />
        </Link>
      </header>

      <section className="attention-grid" aria-label="Items requiring attention">
        {attentionItems.map((item, index) => {
          const Icon = item.icon;
          return (
            <Link
              className={`attention-card attention-card--${item.tone}`}
              style={{ "--reveal-order": index } as React.CSSProperties}
              to={item.to}
              key={item.to}
            >
              <span className="attention-card__icon"><Icon aria-hidden="true" /></span>
              <span className="attention-card__body">
                <span className="eyebrow">{item.label}</span>
                <strong>{item.title}</strong>
                <small>{item.description}</small>
              </span>
              <span className="attention-card__value" aria-hidden="true">{item.value.toString().padStart(2, "0")}</span>
              <ArrowRight className="attention-card__arrow" aria-hidden="true" />
            </Link>
          );
        })}
      </section>

      <section className="section-heading">
        <div>
          <p className="eyebrow">At a glance</p>
          <h2>Your filter library</h2>
        </div>
        <Link className="text-link" to="/feeds">View all feeds <ArrowRight aria-hidden="true" /></Link>
      </section>

      <SummaryCards
        totalFeeds={totalFeeds}
        feedsWithRules={feedsWithRules}
        failedFeeds={failedFeeds}
        totalBlockRules={totalBlockRules}
        totalAllowRules={totalAllowRules}
      />
    </div>
  );
}
