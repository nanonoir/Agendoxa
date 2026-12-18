import {
  customerRestrictions,
  customers,
  type DatabaseConnection,
} from '@agendoxa/database';
import { uuidSchema, type CustomerListQuery } from '@agendoxa/shared';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import {
  InvalidCustomerCursorError,
  type CustomerReads,
} from '../../../contracts/customer-reads.js';
import { toRestriction } from './drizzle-customer-restrictions.js';

const customerFields = {
  id: customers.id,
  fullName: customers.fullName,
  phone: customers.phone,
  currentRestriction: customerRestrictions.kind,
};
// Customers without a name (WhatsApp senders, executed deletions) go last.
const unnamed = sql<number>`(${customers.fullName} IS NULL)::int`;
const sortName = sql<string>`lower(coalesce(${customers.fullName}, ''))`;
const sameCustomer = and(
  eq(customerRestrictions.tenantId, customers.tenantId),
  eq(customerRestrictions.customerId, customers.id),
);
const activeRestriction = and(
  sameCustomer,
  isNull(customerRestrictions.effectiveTo),
);

function searchBy(query: string | undefined) {
  if (query === undefined) return;
  const literal = query.replace(/[\\%_]/g, '\\$&');
  return query.startsWith('+')
    ? sql`${customers.phone} LIKE ${literal + '%'}`
    : sql`${customers.fullName} ILIKE ${'%' + literal + '%'}`;
}

function encodeCursor(id: string) {
  return Buffer.from(id).toString('base64url');
}

function decodeCursor(cursor: string) {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!uuidSchema.safeParse(id).success || encodeCursor(id) !== cursor) {
    throw new InvalidCustomerCursorError();
  }
  return id;
}

@Injectable()
export class DrizzleCustomerReads implements CustomerReads {
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  async list(tenantId: string, { query, cursor, limit }: CustomerListQuery) {
    const { db } = this.connection;
    const filters = and(eq(customers.tenantId, tenantId), searchBy(query));
    let after;
    if (cursor !== undefined) {
      const id = decodeCursor(cursor);
      const [anchor] = await db
        .select({ unnamed, name: sortName })
        .from(customers)
        .where(and(filters, eq(customers.id, id)));
      if (!anchor) throw new InvalidCustomerCursorError();
      after = sql`(${unnamed}, ${sortName}, ${customers.id}) > (${anchor.unnamed}, ${anchor.name}, ${id})`;
    }

    const rows = await db
      .select(customerFields)
      .from(customers)
      .leftJoin(customerRestrictions, activeRestriction)
      .where(and(filters, after))
      .orderBy(asc(unnamed), asc(sortName), asc(customers.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    return {
      items,
      nextCursor:
        rows.length > limit ? encodeCursor(items[limit - 1]!.id) : null,
    };
  }

  async get(tenantId: string, customerId: string) {
    const [customer] = await this.connection.db
      .select({
        ...customerFields,
        reminderPreference: customers.reminderPreference,
        waitlistPreference: customers.waitlistPreference,
        deletionStatus: customers.deletionStatus,
        deletionDueAt: customers.deletionDueAt,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .leftJoin(customerRestrictions, activeRestriction)
      .where(
        and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)),
      );
    return customer
      ? {
          ...customer,
          deletionDueAt: customer.deletionDueAt?.toISOString() ?? null,
          createdAt: customer.createdAt.toISOString(),
        }
      : null;
  }

  async listRestrictions(tenantId: string, customerId: string) {
    const rows = await this.connection.db
      .select({ restriction: customerRestrictions })
      .from(customers)
      .leftJoin(customerRestrictions, sameCustomer)
      .where(
        and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)),
      )
      .orderBy(
        desc(customerRestrictions.effectiveFrom),
        desc(customerRestrictions.id),
      );
    if (rows.length === 0) return null;
    return rows.flatMap(({ restriction }) =>
      restriction ? [toRestriction(restriction)] : [],
    );
  }
}
