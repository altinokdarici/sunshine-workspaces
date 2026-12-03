const rays = [
  0,
  45,
  90,
  135,
  180,
  225,
  270,
  315,
];

export const BrandMark = () => (
  <svg className="brand-mark" viewBox="0 0 32 32" width={22} height={22} aria-hidden="true">
    <defs>
      <linearGradient id="brand-sun" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#ffcc4d" />
        <stop offset="1" stopColor="#f08c2e" />
      </linearGradient>
    </defs>
    <g stroke="#f5a623" strokeWidth={2.4} strokeLinecap="round">
      {rays.map((deg) => (
        <line key={deg} x1="16" y1="2.5" x2="16" y2="6" transform={`rotate(${deg} 16 16)`} />
      ))}
    </g>
    <circle cx="16" cy="16" r="7" fill="url(#brand-sun)" />
  </svg>
);
