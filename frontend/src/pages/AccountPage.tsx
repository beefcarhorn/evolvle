import type { Stats } from "../lib/types";

type AccountStep = "entry" | "password" | "create_password" | "oauth_only" | "oauth_or_password";

type Props = {
  meEmail: string | null;
  stats: Stats | null;
  email: string;
  setEmail: (next: string) => void;
  password: string;
  setPassword: (next: string) => void;
  step: AccountStep;
  message: string;
  busy: boolean;
  providers: Array<"google">;
  onContinueEmail: () => void;
  onCreatePassword: () => void;
  onLoginPassword: () => void;
  onOAuth: (provider: "google") => void;
  onBack: () => void;
  onGoLanding: () => void;
  onLogout: () => void;
};

function showProvider(providers: Array<"google">, provider: "google") {
  return providers.length === 0 || providers.includes(provider);
}

export default function AccountPage(props: Props) {
  if (props.meEmail) {
    return (
      <section className="auth-landing">
        <div className="wordle-bg wordle-bg-main" />
        <div className="wordle-bg wordle-bg-grid" />
        <div className="wordle-bg wordle-bg-vignette" />

        <div className="auth-layout">
          <button className="landing-arrow-wrap" onClick={props.onGoLanding} aria-label="Back to landing">
            <span className="landing-arrow">←</span>
            <span className="landing-arrow-label">Back</span>
          </button>

          <div className="auth-card">
            <h2>Account</h2>
            <p className="auth-subtitle">Signed in as {props.meEmail}</p>
            {props.stats && (
              <div className="stats">
                <span>Played: {props.stats.gamesPlayed}</span>
                <span>Wins: {props.stats.gamesWon}</span>
                <span>Win rate: {props.stats.winRate}%</span>
                <span>Streak: {props.stats.currentStreak}</span>
              </div>
            )}
            <button onClick={props.onLogout}>Logout</button>
          </div>
        </div>
      </section>
    );
  }

  const canShowOauth = props.step === "entry" || props.step === "oauth_only" || props.step === "oauth_or_password";

  return (
    <section className="auth-landing">
      <div className="wordle-bg wordle-bg-main" />
      <div className="wordle-bg wordle-bg-grid" />
      <div className="wordle-bg wordle-bg-vignette" />

      <div className="auth-layout">
        <button className="landing-arrow-wrap" onClick={props.onGoLanding} aria-label="Back to landing">
          <span className="landing-arrow">←</span>
          <span className="landing-arrow-label">Back</span>
        </button>

        <div className="auth-card">
          <h2>Login or create an account</h2>
          <p className="auth-subtitle">Use your email or continue with Google.</p>

          {props.step === "entry" ? (
            <div className="auth-email-row">
              <input
                placeholder="you@example.com"
                value={props.email}
                onChange={(event) => props.setEmail(event.target.value)}
                autoComplete="email"
                disabled={props.busy}
              />
              <button onClick={props.onContinueEmail} disabled={props.busy}>Continue</button>
            </div>
          ) : (
            <p className="auth-email-pill">{props.email}</p>
          )}

          {props.message && <p className="auth-message">{props.message}</p>}

          {(props.step === "password" || props.step === "oauth_or_password") && (
            <div className="auth-password-flow">
              <input
                placeholder="Enter password"
                value={props.password}
                type="password"
                onChange={(event) => props.setPassword(event.target.value)}
                autoComplete="current-password"
                disabled={props.busy}
              />
              <button onClick={props.onLoginPassword} disabled={props.busy}>Login</button>
            </div>
          )}

          {(props.step === "create_password" || props.step === "oauth_only") && (
            <div className="auth-password-flow">
              <input
                placeholder="Create password (8+ chars)"
                value={props.password}
                type="password"
                onChange={(event) => props.setPassword(event.target.value)}
                autoComplete="new-password"
                disabled={props.busy}
              />
              <button onClick={props.onCreatePassword} disabled={props.busy}>Create account</button>
            </div>
          )}

          {canShowOauth && (
            <>
              <div className="auth-divider"><span>or</span></div>
              <div className="oauth-stack">
                {showProvider(props.providers, "google") && (
                  <button className="oauth-modern-btn oauth-google-modern" onClick={() => props.onOAuth("google")} disabled={props.busy || !props.email.trim()}>
                    <img src="/google-logo.png" alt="Google" className="oauth-logo" />
                    <span>Continue with Google</span>
                  </button>
                )}
              </div>
            </>
          )}

          {props.step !== "entry" && (
            <button className="auth-link-btn" onClick={props.onBack} disabled={props.busy}>Use a different email</button>
          )}
        </div>
      </div>
    </section>
  );
}
