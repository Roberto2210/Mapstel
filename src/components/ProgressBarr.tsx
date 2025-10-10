// src/components/ProgressBar.jsx
export default function ProgressBar({ value = 0, text = "" }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div style={{ margin: "10px 0" }}>
      {text && <div style={{ marginBottom: 6, fontSize: 13 }}>{text}</div>}
      <div
        style={{
          width: "100%",
          height: 10,
          background: "var(--muted,#eee)",
          borderRadius: 6,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: pct + "%",
            height: "100%",
            background: "var(--accent,#3b82f6)",
            transition: "width .2s ease",
          }}
        />
      </div>
      <div style={{ fontSize: 12, color: "#666", marginTop: 4 }}>
        {Math.round(pct)}%
      </div>
    </div>
  );
}
