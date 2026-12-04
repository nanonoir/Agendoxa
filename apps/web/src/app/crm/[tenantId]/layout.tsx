import Link from "next/link";

// The CRM's single private layout, shared by both lanes (FEF-01 map in
// docs/design-docs/target-architecture.md §7.1): Operation at /crm/[tenantId]
// and its subpaths, Configuration under /crm/[tenantId]/settings.
//
// Not protected yet: the session check arrives with sign-in. The tenantId in
// the URL only selects context and grants nothing; the API checks every
// request (API-DM-07). Until then these pages show no private data and make
// no authenticated calls.
export default async function CrmLayout({
  children,
  params,
}: LayoutProps<"/crm/[tenantId]">) {
  // The segment arrives as it appears in the URL (still percent-encoded), so
  // it is reused as is; encoding it again would change the link.
  const { tenantId } = await params;
  const base = `/crm/${tenantId}`;
  const sections = [
    { href: base, label: "Operación" },
    { href: `${base}/settings`, label: "Configuración" },
  ];

  return (
    <div className="flex flex-1 flex-col">
      <nav
        aria-label="Secciones del CRM"
        className="border-b border-zinc-200 dark:border-zinc-800"
      >
        <ul className="mx-auto flex w-full max-w-3xl gap-1 px-2">
          {sections.map((section) => (
            <li key={section.href}>
              <Link
                href={section.href}
                className="inline-flex min-h-11 items-center px-3 font-medium"
              >
                {section.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-2 px-4 py-8">
        {children}
      </main>
    </div>
  );
}
