/**
 * A button that is only an icon, named for a screen reader and on hover. `children` are the
 * shapes of a 24-unit outline icon.
 *
 * `look`: "plain" has no frame, for a row of a list; "framed" stands on its own, as on a
 * picture; "urgent" is filled, for the one thing a row still needs done.
 */
export default function IconButton({ label, pressed, disabled, look = "plain", dense, onClick, children }: {
  label: string
  pressed?: boolean
  disabled?: boolean
  look?: "plain" | "framed" | "urgent"
  /** A little smaller on a phone, for a row that has two of them and little room. */
  dense?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  const colours = pressed || look === "urgent"
    ? "bg-brand text-white hover:bg-brand-dark"
    : look === "framed"
      ? "bg-white border border-cream-border text-foreground hover:border-brand hover:text-brand"
      : "text-muted hover:text-brand"
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`shrink-0 ${dense ? "w-10 h-10" : "w-11 h-11"} md:w-9 md:h-9 inline-flex items-center justify-center rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${colours}`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </button>
  )
}

/** The shapes of the icons used in more than one place. */
export const ICONS = {
  pin: <><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z" /><circle cx="12" cy="10" r="3" /></>,
  bin: <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  share: <path d="M12 15V3m0 0L8 7m4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />,
  download: <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />,
  check: <path d="M20 6 9 17l-5-5" />,
  send: <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" />,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
}

/** One of the icons inside a button that also has words. */
export function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}
