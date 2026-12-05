// Title and optional short description at the top of a section (FEF-03).
// Shared by both lanes; the page keeps its single <h1> here.
export function SectionHeader({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">
        {title}
      </h1>
      {description ? <p className="text-muted">{description}</p> : null}
    </header>
  );
}
