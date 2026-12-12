import { randomUUID } from 'node:crypto';
import type { ExternalSenderIdentity } from '../../src/modules/messaging/application/ports/messaging-transport.port.js';

interface CustomerContact {
  readonly id: string;
  readonly tenantId: string;
  readonly phone: string | null;
}

export class CustomerIdentityDouble {
  private readonly contacts: CustomerContact[];
  private readonly conversations = new Map<string, string>();
  readonly events: 'verified_phone_conflict'[] = [];

  constructor(contacts: readonly CustomerContact[] = []) {
    this.contacts = [...contacts];
  }

  resolve(tenantId: string, sender: ExternalSenderIdentity): string {
    const conversation = JSON.stringify([
      tenantId,
      sender.provider,
      sender.providerInstanceKey,
      sender.connectionId,
      sender.externalSenderId,
    ]);
    const linkedId = this.conversations.get(conversation);
    const verifiedPhone = sender.verifiedPhoneE164;
    const match = verifiedPhone
      ? this.contacts.find(
          (contact) =>
            contact.tenantId === tenantId && contact.phone === verifiedPhone,
        )
      : undefined;

    if (linkedId) {
      if (verifiedPhone) {
        const index = this.contacts.findIndex(
          (contact) => contact.tenantId === tenantId && contact.id === linkedId,
        );
        const linked = this.contacts[index]!;
        if (
          (linked.phone !== null && linked.phone !== verifiedPhone) ||
          (match && match.id !== linkedId)
        ) {
          this.events.push('verified_phone_conflict');
        } else if (linked.phone === null) {
          this.contacts[index] = { ...linked, phone: verifiedPhone };
        }
      }
      return linkedId;
    }

    const id = match?.id ?? randomUUID();
    if (!match) {
      this.contacts.push({ id, tenantId, phone: verifiedPhone ?? null });
    }
    this.conversations.set(conversation, id);
    return id;
  }
}
