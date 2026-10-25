import BlockLoader from "./BlockLoader";

type Props = {
  code: string;
  /** A new code is on its way; any current code is dimmed until it lands. */
  pending?: boolean;
  onCopy: () => void;
  onCopyLink?: () => void;
};

export default function CodeBox({ code, pending = false, onCopy, onCopyLink }: Props) {
  if (!code && pending) {
    return (
      <div className="code-box code-box-placeholder" role="status" aria-live="polite">
        <BlockLoader size="sm" />
        <span>Generating code...</span>
      </div>
    );
  }
  if (!code) {
    return null;
  }
  return (
    <div className={pending ? "code-box code-box-pending" : "code-box"} role="status" aria-busy={pending}>
      <code>{code}</code>
      <div className="code-box-actions">
        <button className="copy-btn" onClick={onCopy} disabled={pending} title="Copy code" aria-label="Copy code">
          📋
        </button>
        {onCopyLink && (
          <button className="copy-btn" onClick={onCopyLink} disabled={pending} title="Copy share link" aria-label="Copy share link">
            🔗
          </button>
        )}
      </div>
    </div>
  );
}
