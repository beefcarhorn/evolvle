type Props = {
  code: string;
  onCopy: () => void;
};

export default function CodeBox({ code, onCopy }: Props) {
  if (!code) {
    return null;
  }
  return (
    <div className="code-box" role="status">
      <code>{code}</code>
      <button className="copy-btn" onClick={onCopy} title="Copy code" aria-label="Copy code">
        📋
      </button>
    </div>
  );
}
