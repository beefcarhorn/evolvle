type Props = {
  code: string;
  onCopy: () => void;
  onCopyLink?: () => void;
};

export default function CodeBox({ code, onCopy, onCopyLink }: Props) {
  if (!code) {
    return null;
  }
  return (
    <div className="code-box" role="status">
      <code>{code}</code>
      <div className="code-box-actions">
        <button className="copy-btn" onClick={onCopy} title="Copy code" aria-label="Copy code">
          📋
        </button>
        {onCopyLink && (
          <button className="copy-btn" onClick={onCopyLink} title="Copy share link" aria-label="Copy share link">
            🔗
          </button>
        )}
      </div>
    </div>
  );
}
