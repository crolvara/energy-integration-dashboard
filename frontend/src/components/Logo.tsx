/**
 * Brand mark — a solar array drawn as a triangle sliced into three ascending
 * rows: the apex row in the solar accent, the two below in ink. Inline SVG
 * rather than a raster asset so it stays sharp and follows the theme through
 * `currentColor` (see also public/favicon.svg, the same mark for the tab).
 */

interface LogoProps {
  readonly className?: string
}

export function Logo({ className }: LogoProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      role="img"
      aria-label="Energy Integration Dashboard"
      focusable="false"
    >
      {/* Apex row — production. Accent is applied via `color` so the fill can
          stay `currentColor`; CSS custom properties do not resolve as SVG
          presentation attributes. */}
      <path
        d="M16 2 L20.67 11 H11.33 Z"
        fill="currentColor"
        style={{ color: 'var(--accent)' }}
      />
      <path d="M10.3 13 H21.7 L25.07 19.5 H6.93 Z" fill="currentColor" />
      <path d="M5.89 21.5 H26.11 L30 29 H2 Z" fill="currentColor" opacity="0.45" />
    </svg>
  )
}
