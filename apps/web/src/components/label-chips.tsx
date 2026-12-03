export const LabelChips = ({ labels }: { labels: Record<string, string> }) => (
  <span className="chips">
    {Object.entries(labels).map(([k, v]) => (
      <span key={k} className="chip">
        {k}={v}
      </span>
    ))}
  </span>
);
