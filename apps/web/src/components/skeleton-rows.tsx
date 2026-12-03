export const SkeletonRows = ({ count }: { count: number }) => {
  const keys = Array.from(
    {
      length: count,
    },
    (_, i) => `skeleton-${i}`,
  );
  return (
    <div className="card rows" role="status" aria-busy="true" aria-label="Loading">
      {keys.map((k) => (
        <div key={k} className="row skeleton">
          <span className="shimmer dot-bar" />
          <span className="shimmer w40" />
          <span className="shimmer thin w20" />
        </div>
      ))}
    </div>
  );
};
