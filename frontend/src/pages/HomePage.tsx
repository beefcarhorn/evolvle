type Props = {
  puzzleNumber: string | null;
  todayLabel: string;
  footerText: string;
  showLogin: boolean;
  onLogin: () => void;
  onStartDaily: () => void;
};

export default function HomePage({ puzzleNumber, todayLabel, footerText, showLogin, onLogin, onStartDaily }: Props) {
  return (
    <section className="wordle-landing">
      <div className="wordle-bg wordle-bg-main" />
      <div className="wordle-bg wordle-bg-grid" />
      <div className="wordle-bg wordle-bg-vignette" />

      <div className="wordle-center">
        <img src="/evolvle-mark.svg" alt="Evolvle logo" className="wordle-logo" />
        <h1>Evolvle</h1>
        <p className="wordle-description">Six tries to solve an evolving polyomino puzzle.</p>

        <div className="wordle-actions">
          {showLogin && <button className="cta-muted" onClick={onLogin}>Login</button>}
          <button className="cta-primary" onClick={onStartDaily}>Play</button>
        </div>

        <div className="wordle-meta">
          <span>{todayLabel}</span>
          <span>·</span>
          <span>Puzzle #{puzzleNumber ?? "---"}</span>
        </div>

        <footer className="wordle-footer">{footerText}</footer>
      </div>
    </section>
  );
}
