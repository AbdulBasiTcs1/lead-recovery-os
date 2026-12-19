/**
 * Notification boundary. The recovery engine records intents in an
 * outbox; a real email, SMS or WhatsApp provider drains the outbox
 * later. Nothing here claims a message was delivered. An intent stays
 * "queued" until a provider confirms sending, which keeps proof
 * reports honest.
 */
export type NotificationKind = "owner_alert" | "escalation_alert";
export type NotificationStatus = "queued" | "sent" | "failed";

export interface NotificationIntent {
  readonly id: string;
  readonly agencyId: string;
  readonly leadId: string;
  readonly kind: NotificationKind;
  /** Staff member or role the alert is addressed to. */
  readonly recipient: string;
  readonly subject: string;
  readonly body: string;
  readonly status: NotificationStatus;
  readonly createdAt: number;
  /** Deduplication key, unique per agency. */
  readonly dedupeKey: string;
}

export interface NotificationOutbox {
  /** Returns the stored intent, or the existing one for a duplicate dedupe key. */
  enqueue(intent: NotificationIntent): Promise<NotificationIntent>;
  list(agencyId: string): Promise<readonly NotificationIntent[]>;
}

export class InMemoryNotificationOutbox implements NotificationOutbox {
  private readonly intents = new Map<string, NotificationIntent>();

  async enqueue(intent: NotificationIntent): Promise<NotificationIntent> {
    const key = `${intent.agencyId.length}:${intent.agencyId}:${intent.dedupeKey}`;
    const existing = this.intents.get(key);
    if (existing) {
      return existing;
    }
    this.intents.set(key, intent);
    return intent;
  }

  async list(agencyId: string): Promise<readonly NotificationIntent[]> {
    return [...this.intents.values()].filter((intent) => intent.agencyId === agencyId);
  }
}

const globalForOutbox = globalThis as typeof globalThis & {
  leadRecoveryOutbox?: InMemoryNotificationOutbox;
};

/**
 * Shared demo outbox, same process memory limits as the lead
 * repository: queued intents reset when the server restarts, and no
 * provider drains them yet. The Prisma outbox table replaces this
 * behind the same interface once a database exists.
 */
export const notificationOutbox: NotificationOutbox =
  globalForOutbox.leadRecoveryOutbox ?? new InMemoryNotificationOutbox();

// Always register on globalThis, production included. Next.js can load
// this module in more than one bundle (route handlers, instrumentation),
// and every copy must share the one in memory store or the automatic
// sweep would scan an empty repository while the API writes elsewhere.
globalForOutbox.leadRecoveryOutbox = notificationOutbox as InMemoryNotificationOutbox;
