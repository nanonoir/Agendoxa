import { SectionHeader } from "@/components/section-header";
import { InboxSkeleton } from "./inbox-skeleton";

export default function InboxLoading() {
  return (
    // Same width as the page (data-crm-wide).
    <div data-crm-wide className="flex flex-col gap-6">
      <SectionHeader
        title="Mensajes"
        description="Conversaciones de WhatsApp: respondé, tomá el control y devolvelo a Doxa."
      />
      <InboxSkeleton />
    </div>
  );
}
