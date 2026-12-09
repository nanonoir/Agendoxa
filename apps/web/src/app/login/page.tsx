import { redirect } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { sessionDestination } from "@/features/access/format-retry-after";
import {
  LoginForm,
  type LoginInitialNotice,
} from "@/features/access/login-form";
import { getCurrentSession } from "@/lib/api/session";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sessionResult = await getCurrentSession();
  if (sessionResult.kind === "authenticated") {
    redirect(sessionDestination(sessionResult.session));
  }

  const query = await searchParams;
  const rawReason = Array.isArray(query.reason)
    ? query.reason[0]
    : query.reason;

  let initialNotice: LoginInitialNotice | undefined;
  if (sessionResult.kind === "unavailable") {
    initialNotice = "unavailable";
  } else if (rawReason === "expired") {
    initialNotice = "expired";
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-12">
      <SectionHeader
        title="Iniciar sesión"
        description="Ingresá con tu cuenta de personal para acceder al CRM de Agendoxa."
      />
      <LoginForm initialNotice={initialNotice} />
    </main>
  );
}
