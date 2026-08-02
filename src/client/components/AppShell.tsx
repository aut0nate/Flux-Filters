import { useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BookOpenText,
  Copy,
  Library,
  LogOut,
  Menu,
  RefreshCw,
  ScanSearch,
  Sparkles,
  X
} from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";

import ThemeToggle from "./ThemeToggle";

type ThemeMode = "dark" | "light";

interface AppShellProps {
  children: ReactNode;
  username: string;
  serverUrl: string;
  version: string;
  starredCount: number;
  failedCount: number;
  theme: ThemeMode;
  loadingFeeds: boolean;
  onThemeChange: (theme: ThemeMode) => void;
  onRefresh: () => void;
  onLogout: () => void;
}

const navigation = [
  { to: "/", label: "Overview", icon: Sparkles, end: true },
  { to: "/feeds", label: "Feeds", icon: Library },
  { to: "/review", label: "Review Queue", icon: BookOpenText, badge: "starred" },
  { to: "/duplicates", label: "Duplicate Articles", icon: Copy },
  { to: "/similar", label: "Similar Articles", icon: ScanSearch },
  { to: "/failed-feeds", label: "Failed Feeds", icon: AlertTriangle, badge: "failed" }
] as const;

export default function AppShell({
  children,
  username,
  serverUrl,
  version,
  starredCount,
  failedCount,
  theme,
  loadingFeeds,
  onThemeChange,
  onRefresh,
  onLogout
}: AppShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    }

    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [menuOpen]);

  return (
    <div className="app-frame">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="mobile-header">
        <NavLink className="mobile-brand" to="/" aria-label="Flux Filters overview">
          <span className="brand-monogram" aria-hidden="true">F</span>
          <span>Flux Filters</span>
        </NavLink>
        <button
          type="button"
          className="icon-button"
          aria-label={menuOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((current) => !current)}
        >
          {menuOpen ? <X /> : <Menu />}
        </button>
      </header>

      {menuOpen ? (
        <button
          type="button"
          className="navigation-scrim"
          aria-label="Close navigation"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}

      <aside className={`app-rail${menuOpen ? " app-rail--open" : ""}`} aria-label="Application navigation">
        <NavLink className="rail-brand" to="/" aria-label="Flux Filters overview">
          <span className="brand-monogram" aria-hidden="true">F</span>
          <span className="rail-brand__copy">
            <strong>Flux Filters</strong>
            <small>Reading, refined.</small>
          </span>
        </NavLink>

        <nav className="primary-navigation">
          <p className="rail-label">Workspace</p>
          {navigation.map((item) => {
            const Icon = item.icon;
            const badge = item.badge === "starred" ? starredCount : item.badge === "failed" ? failedCount : null;

            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={"end" in item ? item.end : false}
                className={({ isActive }) => `nav-item${isActive ? " nav-item--active" : ""}`}
              >
                <Icon aria-hidden="true" />
                <span>{item.label}</span>
                {badge !== null ? <span className={`nav-count${item.badge === "failed" && badge > 0 ? " nav-count--alert" : ""}`}>{badge}</span> : null}
              </NavLink>
            );
          })}
        </nav>

        <div className="rail-footer">
          <div className="account-card">
            <span className="account-avatar" aria-hidden="true">{username.slice(0, 1).toUpperCase()}</span>
            <span>
              <strong>{username}</strong>
              <small title={serverUrl}>Miniflux {version}</small>
            </span>
          </div>

          <div className="rail-utilities">
            <ThemeToggle theme={theme} onChange={onThemeChange} />
            <button type="button" className="utility-button" onClick={onRefresh} disabled={loadingFeeds}>
              <RefreshCw className={loadingFeeds ? "is-spinning" : ""} aria-hidden="true" />
              <span>{loadingFeeds ? "Refreshing" : "Refresh feeds"}</span>
            </button>
            <button type="button" className="utility-button" onClick={onLogout}>
              <LogOut aria-hidden="true" />
              <span>Log out</span>
            </button>
          </div>
        </div>
      </aside>

      <main className="app-main" id="main-content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
