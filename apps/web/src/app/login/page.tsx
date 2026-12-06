// Sign-in entry (FEF-01 §7.1). Static: no form, session or redirect yet.
// After sign-in, the flow continues as described in /select-business.
export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-2 px-4 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">Iniciar sesión</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        El inicio de sesión todavía no está disponible.
      </p>
    </main>
  );
}
