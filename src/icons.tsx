interface IconProps {
  size?: number;
}

export function LogoMark({ size = 24 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="5.5" fill="#18211C" />
      <rect x="4.6" y="5.8" width="2.6" height="2" rx="0.7" fill="#F4F5EF" />
      <rect x="4.6" y="9.9" width="2.6" height="2" rx="0.7" fill="#F4F5EF" opacity="0.72" />
      <rect x="4.6" y="14" width="2.6" height="2" rx="0.7" fill="#F4F5EF" opacity="0.42" />
      <path d="M9.4 4.7v14.6" stroke="#D2452F" strokeWidth="1.3" strokeLinecap="round" />
      <rect x="11.6" y="5.8" width="7.8" height="2" rx="0.7" fill="#F4F5EF" />
      <rect x="11.6" y="9.9" width="5.4" height="2" rx="0.7" fill="#F4F5EF" opacity="0.72" />
      <rect x="11.6" y="14" width="7" height="2" rx="0.7" fill="#F4F5EF" opacity="0.42" />
    </svg>
  );
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function IconFolder({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M2 4.6c0-.6.4-1 1-1h2.7l1.4 1.5H13c.6 0 1 .4 1 1V12c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1V4.6Z" />
    </svg>
  );
}

export function IconFile({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M4 2h5.2L12.5 5.3V14H4V2Z" />
      <path d="M9 2v3.5h3.5" />
    </svg>
  );
}

export function IconColumns({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" />
      <path d="M6.1 3v10M9.9 3v10" />
    </svg>
  );
}

export function IconTranspose({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M2.8 5.6h9.6" />
      <path d="M10 3.2 12.4 5.6 10 8" />
      <path d="M13.2 10.4H3.6" />
      <path d="M6 8 3.6 10.4 6 12.8" />
    </svg>
  );
}

export function IconCopy({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <rect x="5.4" y="5.4" width="8" height="8" rx="1.2" />
      <path d="M3.4 10.6H3.2c-.44 0-.8-.36-.8-.8V3.4c0-.44.36-.8.8-.8h6.4c.44 0 .8.36.8.8v.2" />
    </svg>
  );
}

export function IconPlus({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function IconSave({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M2.6 2.6h8.3l2.5 2.5v8.3H2.6V2.6Z" />
      <path d="M5 2.6v3.6h5V2.6" />
      <path d="M4.6 13.4V9.2h6.8v4.2" />
    </svg>
  );
}

export function IconTrash({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M2.8 4.4h10.4" />
      <path d="M6.2 4.4V2.9h3.6v1.5" />
      <path d="M4.3 4.4l.6 8.2c.04.5.4.8.9.8h4.4c.5 0 .86-.3.9-.8l.6-8.2" />
      <path d="M6.6 6.9v3.9M9.4 6.9v3.9" />
    </svg>
  );
}

export function IconDrop({ size = 40 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" {...stroke} strokeWidth={2}>
      <path d="M20 7v17" />
      <path d="M13 17.5 20 24.5l7-7" />
      <path d="M7 28.5v2.5c0 1.1.9 2 2 2h22c1.1 0 2-.9 2-2v-2.5" />
    </svg>
  );
}

export function IconChevronRight({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M6.2 3.6 10.6 8l-4.4 4.4" />
    </svg>
  );
}

export function IconCheck({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke} strokeWidth={1.8}>
      <path d="M3.4 8.4 6.6 11.5 12.6 4.8" />
    </svg>
  );
}

export function IconUpdate({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M13.8 2.4V6h-3.6" />
      <path d="M12.29 9a5.4 5.4 0 1 1-1.27-5.62L13.8 6" />
    </svg>
  );
}

export function IconGlobe({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <circle cx="8" cy="8" r="5.7" />
      <ellipse cx="8" cy="8" rx="2.6" ry="5.7" />
      <path d="M2.5 8h11" />
    </svg>
  );
}

/* Banderas dibujadas en SVG (los emoji de bandera no se renderizan en Windows). */

export function FlagES({ size = 20 }: IconProps) {
  return (
    <svg
      className="flag"
      width={size}
      height={Math.round(size * 0.7)}
      viewBox="0 0 20 14"
      aria-hidden="true"
    >
      <rect width="20" height="14" fill="#AA151B" />
      <rect y="3.5" width="20" height="7" fill="#F1BF00" />
      <rect x="5.2" y="5.2" width="2.6" height="3.6" rx="0.5" fill="#AA151B" opacity="0.9" />
      <rect x="5.9" y="5.9" width="1.2" height="2.2" rx="0.25" fill="#F1BF00" />
    </svg>
  );
}

export function FlagEN({ size = 20 }: IconProps) {
  return (
    <svg
      className="flag"
      width={size}
      height={Math.round(size * 0.7)}
      viewBox="0 0 20 14"
      aria-hidden="true"
    >
      <rect width="20" height="14" fill="#1F3A75" />
      <path d="M0 0 20 14M20 0 0 14" stroke="#FFFFFF" strokeWidth="2.8" />
      <path d="M0 0 20 14M20 0 0 14" stroke="#C8102E" strokeWidth="1" />
      <path d="M10 0v14M0 7h20" stroke="#FFFFFF" strokeWidth="4.4" />
      <path d="M10 0v14M0 7h20" stroke="#C8102E" strokeWidth="2.4" />
    </svg>
  );
}
