// Business selection entry (FEF-01 §7.1). Static: it lists nothing and
// redirects nowhere yet. The future flow after sign-in, by the user's active
// memberships:
// - none: a message that the account is not linked to any business, with no
//   business data;
// - one: straight to /crm/[tenantId], without this page;
// - several: this page lists them and navigates to /crm/[tenantId].
// Choosing a business selects context; it never authorizes (CU-17 A3).
export default function SelectBusinessPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-2 px-4 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">
        Elegí un negocio
      </h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        La selección de negocio estará disponible con el inicio de sesión.
      </p>
    </main>
  );
}
