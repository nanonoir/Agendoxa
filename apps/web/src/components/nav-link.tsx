import Link from "next/link";

// Navigation link with an unambiguous active state (FEF-03). It does not
// detect the route itself: the caller decides `active`, so it stays usable
// from server and client components. The active link gets aria-current.
export function NavLink({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`inline-flex min-h-11 items-center border-b-2 px-3 focus-visible:-outline-offset-2 ${
        active
          ? "border-accent font-semibold text-foreground"
          : "border-transparent font-medium text-muted hover:text-foreground"
      }`}
    >
      {children}
    </Link>
  );
}
