import { useState } from "react";
import { ArrowRight, Eye, EyeOff, KeyRound, Rss } from "lucide-react";

import ThemeToggle from "./ThemeToggle";

interface LoginScreenProps {
  initialServerUrl: string;
  onSubmit: (payload: { serverUrl: string; apiToken: string }) => Promise<void>;
  loading: boolean;
  error: string;
  theme: "dark" | "light";
  onThemeChange: (theme: "dark" | "light") => void;
}

export default function LoginScreen({
  initialServerUrl,
  onSubmit,
  loading,
  error,
  theme,
  onThemeChange
}: LoginScreenProps) {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [apiToken, setApiToken] = useState("");
  const [showToken, setShowToken] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSubmit({
      serverUrl,
      apiToken
    });
  }

  return (
    <div className="login-shell">
      <div className="login-atmosphere" aria-hidden="true" />
      <section className="login-editorial" aria-label="Flux Filters introduction">
        <div className="login-editorial__brand">
          <span className="brand-monogram brand-monogram--large" aria-hidden="true">F</span>
          <span>Flux Filters</span>
        </div>
        <div className="login-editorial__copy">
          <p className="eyebrow">A quieter reading list</p>
          <h1>Keep the signal.<br />Filter the noise.</h1>
          <p>Shape precise Miniflux rules from the articles you read, without losing sight of how those rules work.</p>
        </div>
        <p className="login-editorial__note">Built for deliberate readers.</p>
      </section>

      <form className="login-card" onSubmit={handleSubmit}>
        <div className="login-card__topbar">
          <span className="login-card__edition">Personal workspace</span>
          <ThemeToggle theme={theme} onChange={onThemeChange} />
        </div>

        <div className="login-copy">
          <p className="eyebrow">Welcome back</p>
          <h2>Connect to Miniflux</h2>
          <p>Your credentials are used to connect directly to your server.</p>
        </div>

        <label className="field">
          <span>Server address</span>
          <div className="field__input">
            <Rss className="field__icon" aria-hidden="true" />
            <input
              type="url"
              inputMode="url"
              required
              placeholder="https://miniflux.example.com"
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
            />
          </div>
        </label>

        <label className="field">
          <span>API token</span>
          <div className="field__input">
            <KeyRound className="field__icon" aria-hidden="true" />
            <input
              type={showToken ? "text" : "password"}
              required
              placeholder="Paste your Miniflux API token"
              value={apiToken}
              onChange={(event) => setApiToken(event.target.value)}
            />
            <button
              type="button"
              className="field__toggle"
              onClick={() => setShowToken((value) => !value)}
              aria-label={showToken ? "Hide API token" : "Show API token"}
            >
              {showToken ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </button>
          </div>
        </label>

        {error ? <div className="form-error">{error}</div> : null}

        <button className="login-submit" type="submit" disabled={loading}>
          <span>{loading ? "Checking…" : "Open workspace"}</span>
          {!loading ? <ArrowRight aria-hidden="true" /> : null}
        </button>

        <p className="login-footnote">
          Need an API token?{" "}
          <a href="https://miniflux.app/" target="_blank" rel="noreferrer">
            Go to Miniflux official website
          </a>
        </p>
      </form>
    </div>
  );
}
