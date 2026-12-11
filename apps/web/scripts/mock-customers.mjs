import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  applyRestrictionRequestSchema,
  createCustomerRequestSchema,
  customerDetailSchema,
  customerListQuerySchema,
  customerPageSchema,
  idempotencyKeySchema,
  problemSchema,
  removeRestrictionRequestSchema,
  restrictionListSchema,
  restrictionSchema,
  SESSION_COOKIE_PROFILES,
  tenantContextViewSchema,
  updateCustomerRequestSchema,
} from "@agendoxa/shared";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/shared/fixtures/customers.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const customerPath =
  /^\/api\/v1\/tenants\/([^/]+)\/customers(?:\/([^/]+)(\/restrictions(?:\/current\/removal)?)?)?$/;
const emptyTenantMePath = /^\/api\/v1\/tenants\/([^/]+)\/me$/;
const NO_PERMISSION_TENANT_ID = "00000000-0000-4000-8000-000000000097";
const CLUB_NORTE_TENANT_ID = "7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b";
const sessionCookiePrefix = `${SESSION_COOKIE_PROFILES.http.name}=`;
const hasSessionCookie = (request) =>
  (request.headers.cookie ?? "")
    .split(";")
    .some((pair) => pair.trim().startsWith(sessionCookiePrefix));

// Second demo business from ACC-01 (`Club Norte`, Staff read-only). Shares
// Lucía's phone to illustrate BR-CLI-02 tenant isolation with its own clean
// customer record and history.
const clubNorteCustomer = customerDetailSchema.parse({
  id: "9d7e5c3a-1b2f-4a8c-9e0d-3c5a7b9e1f2d",
  fullName: "Martín Sosa",
  phone: fixture.customer.phone,
  reminderPreference: "UNSET",
  waitlistPreference: "UNSET",
  deletionStatus: "NONE",
  deletionDueAt: null,
  currentRestriction: null,
  indicators: {
    noShowCount: 0,
    lateCancellationCount: 0,
    lateRescheduleCount: 0,
    problematic: false,
  },
  createdAt: "2026-10-15T12:00:00Z",
});

const emptyTenantContext = tenantContextViewSchema.parse({
  tenantId: fixture.emptyTenantId,
  membershipId: "00000000-0000-4000-8000-000000001001",
  role: {
    id: "00000000-0000-4000-8000-000000001002",
    name: "Admin",
    systemKey: "ADMIN",
  },
  permissions: ["schedule.view", "customers.manage", "customers.restrict"],
});

const tenants = new Map([
  [
    fixture.tenantId,
    new Map(
      [
        fixture.customer,
        fixture.blockedCustomer,
        fixture.anonymousCustomer,
      ].map((item) => {
        const customer = customerDetailSchema.parse(item);
        return [
          customer.id,
          {
            customer,
            history:
              customer.id === fixture.blockedCustomer.id
                ? restrictionListSchema.parse(fixture.restrictionHistory).items
                : [],
          },
        ];
      }),
    ),
  ],
  [fixture.emptyTenantId, new Map()],
  [
    CLUB_NORTE_TENANT_ID,
    new Map([
      [clubNorteCustomer.id, { customer: clubNorteCustomer, history: [] }],
    ]),
  ],
]);

function send(response, status, body, isProblem = false) {
  const headers = {
    "Content-Type": isProblem ? "application/problem+json" : "application/json",
    "Cache-Control": "no-store",
  };
  if (isProblem) headers["X-Request-Id"] = body.requestId;
  response.writeHead(status, headers);
  response.end(JSON.stringify(body));
  return true;
}

function sendProblem(response, name) {
  const problem = problemSchema.parse(fixture.problems[name]);
  return send(response, problem.status, problem, true);
}

async function parseBody(request, schema) {
  try {
    const raw = await Array.fromAsync(request);
    return schema.safeParse(JSON.parse(Buffer.concat(raw).toString("utf8")));
  } catch {
    return { success: false };
  }
}

function listCustomers(response, url, entries) {
  const parsed = customerListQuerySchema.safeParse(
    Object.fromEntries(url.searchParams),
  );
  if (!parsed.success) return sendProblem(response, "invalidInput");

  const { query: search = "", limit, cursor } = parsed.data;
  const value = search.toLowerCase();
  const customers = [...entries.values()]
    .map(({ customer }) => customer)
    .filter(({ fullName, phone }) =>
      search.startsWith("+")
        ? (phone?.startsWith(search) ?? false)
        : (fullName ?? "").toLowerCase().includes(value),
    )
    .sort(
      (a, b) =>
        (a.fullName ?? "").localeCompare(b.fullName ?? "") ||
        a.id.localeCompare(b.id),
    );
  const cursorFor = (id) =>
    createHash("sha256")
      .update(JSON.stringify([search, id]))
      .digest("base64url");
  const after = customers.findIndex(({ id }) => cursorFor(id) === cursor);
  if (cursor !== undefined && after < 0)
    return sendProblem(response, "invalidInput");
  const items = customers
    .slice(after + 1, after + 1 + limit)
    .map(({ id, fullName, phone, currentRestriction, indicators }) => ({
      id,
      fullName,
      phone,
      currentRestriction,
      problematic: indicators.problematic,
    }));
  const nextCursor =
    customers.length > after + 1 + limit ? cursorFor(items.at(-1).id) : null;
  return send(response, 200, customerPageSchema.parse({ items, nextCursor }));
}

async function createCustomer(request, response, entries) {
  const parsed = await parseBody(request, createCustomerRequestSchema);
  if (!parsed.success) return sendProblem(response, "invalidInput");
  const { fullName, phone = null } = parsed.data;
  if (phoneTaken(entries, phone))
    return sendProblem(response, "phoneAlreadyRegistered");
  return send(
    response,
    201,
    addCustomer(entries, randomUUID(), fullName, phone),
  );
}

function addCustomer(entries, id, fullName, phone) {
  const customer = customerDetailSchema.parse({
    ...fixture.blockedCustomer,
    id,
    fullName,
    phone,
    currentRestriction: null,
    indicators: {
      noShowCount: 0,
      lateCancellationCount: 0,
      lateRescheduleCount: 0,
      problematic: false,
    },
    createdAt: new Date().toISOString(),
  });
  entries.set(id, { customer, history: [] });
  return customer;
}

// Lets another mock (OPE-02 `newCustomer`) share this directory: its phones
// answer 409 there, and the records it creates are read and searched here.
export const customerDirectory = {
  phoneTaken: (tenantId, phone) =>
    phoneTaken(tenants.get(tenantId) ?? new Map(), phone),
  add(tenantId, { id, fullName, phone = null }) {
    const entries = tenants.get(tenantId);
    if (entries) addCustomer(entries, id, fullName, phone);
  },
};

function phoneTaken(entries, phone) {
  return (
    !!phone &&
    [...entries.values()].some(({ customer }) => customer.phone === phone)
  );
}

async function updateCustomer(request, response, entries, entry) {
  const parsed = await parseBody(request, updateCustomerRequestSchema);
  if (!parsed.success) return sendProblem(response, "invalidInput");
  const { phone } = parsed.data;
  if (phone !== undefined && entry.customer.phone !== null) {
    return sendProblem(response, "phoneChangeNotSupported");
  }
  if (phoneTaken(entries, phone))
    return sendProblem(response, "phoneAlreadyRegistered");

  entry.customer = customerDetailSchema.parse({
    ...entry.customer,
    ...parsed.data,
  });
  return send(response, 200, entry.customer);
}

async function changeRestriction(request, response, entry, removing) {
  const parsed = await parseBody(
    request,
    removing ? removeRestrictionRequestSchema : applyRestrictionRequestSchema,
  );
  if (!parsed.success) return sendProblem(response, "invalidInput");
  const current = entry.history.find(({ effectiveTo }) => effectiveTo === null);
  if (removing && !current) return sendProblem(response, "noActiveRestriction");

  const now = new Date().toISOString();
  const actor = fixture.activeRestriction.appliedByMembershipId;
  if (current) {
    current.effectiveTo = now;
    current.removedByMembershipId = actor;
    current.removalReason = parsed.data.reason;
  }
  if (removing) {
    entry.customer.currentRestriction = null;
    return send(response, 200, restrictionSchema.parse(current));
  }

  const restriction = restrictionSchema.parse({
    ...fixture.activeRestriction,
    ...parsed.data,
    id: randomUUID(),
    effectiveFrom: now,
  });
  entry.history.unshift(restriction);
  entry.customer.currentRestriction = restriction.kind;
  return send(response, 201, restriction);
}

export async function handleMockCustomers(request, response) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");

  const meMatch = emptyTenantMePath.exec(url.pathname);
  if (
    meMatch &&
    request.method === "GET" &&
    meMatch[1] === fixture.emptyTenantId &&
    !hasSessionCookie(request)
  ) {
    return send(response, 200, emptyTenantContext);
  }

  const match = customerPath.exec(url.pathname);
  if (!match) return false;

  const [, tenantId, customerId, restrictionPath] = match;
  if (tenantId === NO_PERMISSION_TENANT_ID) {
    return sendProblem(response, "missingPermission");
  }
  const entries = tenants.get(tenantId);
  if (!entries) return sendProblem(response, "notFound");

  const entry = customerId ? entries.get(customerId) : undefined;
  if (customerId && !entry) return sendProblem(response, "notFound");

  const isPost = request.method === "POST";
  if (
    isPost &&
    (!entry || restrictionPath) &&
    !idempotencyKeySchema.safeParse(request.headers["idempotency-key"]).success
  ) {
    return sendProblem(response, "invalidIdempotencyKey");
  }

  if (!entry) {
    if (request.method === "GET") return listCustomers(response, url, entries);
    if (isPost) return createCustomer(request, response, entries);
    return sendProblem(response, "notFound");
  }
  if (restrictionPath === "/restrictions" && request.method === "GET") {
    return send(
      response,
      200,
      restrictionListSchema.parse({ items: entry.history }),
    );
  }
  if (restrictionPath && isPost) {
    return changeRestriction(
      request,
      response,
      entry,
      restrictionPath.endsWith("/removal"),
    );
  }
  if (!restrictionPath && request.method === "GET")
    return send(response, 200, entry.customer);
  if (!restrictionPath && request.method === "PATCH") {
    return updateCustomer(request, response, entries, entry);
  }
  return sendProblem(response, "notFound");
}
