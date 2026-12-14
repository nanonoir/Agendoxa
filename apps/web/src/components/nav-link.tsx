import Link from "next/link";

// Navigation link with an unambiguous active state (FEF-03). It does not
// detect the route itself: the caller decides `active`, so it stays usable
// from server and client components. The active link gets aria-current.
//
// `variant` only changes the look: "underline" (default) marks the active
// link with a bottom border, "pill" with a filled rounded background (CRM top
// bar) and "tab" stacks an optional icon over the label (mobile bottom bar).
// Every variant keeps a 44px minimum target.
const variants = {
  underline: {
    base: "inline-flex min-h-11 items-center border-b-2 px-3 focus-visible:-outline-offset-2",
    active: "border-accent font-semibold text-foreground",
    idle: "border-transparent font-medium text-muted hover:text-foreground",
  },
  pill: {
    base: "inline-flex min-h-11 items-center gap-2 rounded-[10px] px-3 text-sm",
    active: "bg-accent/10 font-semibold text-accent",
    idle: "font-medium text-muted hover:bg-surface hover:text-foreground",
  },
  tab: {
    base: "flex min-h-14 min-w-11 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[10px] leading-none min-[400px]:text-[11px] focus-visible:-outline-offset-2",
    active: "bg-accent/10 font-semibold text-accent",
    idle: "font-medium text-muted hover:text-foreground",
  },
} as const;

export function NavLink({
  href,
  active,
  variant = "underline",
  icon,
  children,
}: {
  href: string;
  active: boolean;
  variant?: keyof typeof variants;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  const style = variants[variant];
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`${style.base} ${active ? style.active : style.idle}`}
    >
      {icon}
      {children}
    </Link>
  );
}
