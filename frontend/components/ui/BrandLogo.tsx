export default function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      width={size}
      height={size}
      className="flex-shrink-0"
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="14" fill="#14171C" />
      <rect x="6" y="6" width="52" height="52" rx="10" stroke="#B08D3C" strokeOpacity="0.35" strokeWidth="1.5" />
      <path d="M32 14V50M16.4 23L47.6 41M47.6 23L16.4 41" stroke="#B08D3C" strokeWidth="3.2" strokeLinecap="round" />
      <path
        d="M27 18L32 23L37 18M27 46L32 41L37 46M19 28L23 26L21 21M45 36L41 38L43 43M45 28L41 26L43 21M19 36L23 38L21 43"
        stroke="#F7F6F3"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="32" r="4.5" fill="#14171C" stroke="#B08D3C" strokeWidth="2.5" />
    </svg>
  );
}
