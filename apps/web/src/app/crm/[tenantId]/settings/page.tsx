// Entry of the Configuration section: business data, services, resources,
// base hours and staff (FEF-01 §7.1). The only place where that data will be
// edited. Static until its screens exist.
export default function SettingsPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Configuración</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        Datos del negocio, servicios, recursos, horarios y personal. Sección en
        preparación.
      </p>
    </>
  );
}
