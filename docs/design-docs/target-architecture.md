# Agendoxa — Architecture: Modular Booking and Customer Service Platform

> **Version:** 1.2 · **Date:** November 4, 2026 · **Status:** Reconciled architecture proposal for team review; not implemented
> **MSG-01:** the WhatsApp provider, connections, handoff and CRM notices in this file follow the accepted [ADR-0002](./decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003](./decisions/ADR-0003-whatsapp-connections-and-handoff.md). Acceptance does not ratify the rest of this architecture, certify WAHA, or mean those components exist.
> **Project:** Devlights bootcamp · Shared codebase with independently operated deployments.  
> **Product scope:** [`mvp.md`](../product-specs/mvp.md) v0.3
> **Functional references (UC-01):** [`uc-01/actors.md`](../product-specs/uc-01/actors.md) and [`uc-01/flows.md`](../product-specs/uc-01/flows.md)  
> **Decision basis:** Historical [2026-11-04 handoff](../../agendoxa_audit_handoff.md) and later product-owner agreements, reconciled in [UC-03](../product-specs/uc-03/business-rules.md) and the [38-entity ERD](./erd.md). Current rules supersede incompatible earlier portions; still **not collectively approved or implemented**.

## 1. Purpose and Documentation Boundaries

This document defines **how Agendoxa's components are organized and integrated**, their responsibilities, dependency rules, technical safeguards, and verifiable architecture constraints. It is **not** the source of truth for the detailed behavior of every use case.

- **`mvp.md`** defines the product scope, exclusions, delivery milestones, and acceptance criteria.
- **`docs/design-docs/target-architecture.md`** defines architectural choices, technical boundaries, and implementation constraints.
- **`docs/product-specs/uc-01/actors.md`** defines actors, permissions, channels, and the use-case index.
- **`docs/product-specs/uc-01/flows.md`** defines UC-01 flows, exceptions, and supporting diagrams.
- **[UC-03 rules](../product-specs/uc-03/business-rules.md)** own business decisions; [invariants](../product-specs/uc-03/invariants.md) own guarantees; [DOM-01](./erd.md) owns conceptual relationships and remaining technical choices.
- Final endpoint contracts, persisted state machines, database schemas, DTOs, screen designs, and prompts are **deferred** to the appropriate implementation/design tasks.

If the documents disagree, **flag and resolve the conflict explicitly** rather than silently treating an outdated example as a requirement.

**Proposed approach:** A **NestJS modular monolith**, organized around business capabilities, with **pragmatic hexagonal architecture** for modules containing significant business rules or external integrations. The Next.js application uses a **feature-first** structure; the codebase lives in a **pnpm + Turborepo monorepo**.

## 2. Architectural Goals and Non-Goals

1. **One booking authority:** Authenticated CRM users and the WhatsApp AI agent invoke the **same backend application use cases**. An informational landing does not create or manage bookings.
2. **Business-first boundaries:** Services, assignable professionals, and physical resources share one booking core without duplicating logic per vertical.
3. **Tenant isolation:** A multi-business deployment must prevent any cross-tenant data or action access.
4. **Independent deployment:** The same code supports shared installations and dedicated installations operated separately.
5. **Controlled evolution:** Messaging, payment providers, public booking, and external integrations can be added later without moving booking rules outside the core.
6. **Operational resilience:** The CRM and booking engine remain usable when WhatsApp, WAHA, or the LLM is unavailable. A channel failure does not roll back a booking or hide an internal CRM notice.
7. **Transactional correctness:** Exclusive holds, confirmed bookings, pending payment reviews, and waitlist offers cannot produce incompatible occupancy.
8. **Simple team operations:** Prefer the fewest necessary deployable processes and avoid architecture that is difficult to review or operate.

**Non-goals:** Microservices, full CQRS, event sourcing, a generalized plugin platform, a third-party/public booking API, automatic payment reconciliation, and speculative scaling mechanisms are **not MVP requirements**.

## 3. Solution Context and High-Level Architecture

```mermaid
flowchart TB
    CUSTOMER[Customer] --> LAND[Next.js informational landing]
    LAND -->|wa.me link| WA[Business WhatsApp]
    CUSTOMER --> WA
    STAFF[Authenticated Staff / Admin] --> CRM[Next.js mobile-first CRM]
    STAFF -.->|Optional direct human reply| WA
    WA <--> WAHA[WAHA on a private network]
    WAHA <-->|Webhooks and conversational sends| MSG[Messaging and conversation control]
    CRM -->|Authenticated HTTP| API[Authorized NestJS use cases]
    MSG -->|Human inbox| CRM
    MSG -->|Durable batch-ready signal| JOBS
    JOBS --> AGENT[LangGraph agent]
    AGENT -->|Conversation facade| MSG
    AGENT -->|Validated customer-scoped tools| API
    API --> CORE[Availability / Bookings / Customers]
    API --> FIN[Charges / Payments / Cash Register]
    CORE --> PG[(PostgreSQL / Drizzle)]
    FIN --> PG
    API --> JOBS[pg-boss: durable jobs]
    JOBS --> MSG
    BANK[Business bank or wallet] -.->|Personnel verify credit manually| STAFF
```

**Logical vs physical components:** `MSG`, `AGENT`, `CORE`, and `FIN` are responsibilities **inside the NestJS modular monolith**, not required standalone services. LangGraph runs inside the NestJS application initially. The proposed MVP channel is one WAHA service on a private network; PostgreSQL remains separate; `pg-boss` uses PostgreSQL. None of WAHA, LangGraph or pg-boss is implemented. There is **no automatic fallback provider**. There is **no Mercado Pago integration or automated bank connection** in the MVP.

**Channels:**

- **Customer self-service:** Individual WhatsApp messages, through the neutral messaging port and the proposed WAHA adapter, then authorized agent tools. Replies use the connection that received the message.
- **Business operations:** Authenticated mobile-first CRM; staff can create/manage bookings independently of WhatsApp. Connection scope does not reduce CRM RBAC.
- **Public landing:** Business information, SEO, and contact links only for numbers that are public, enabled and operational. It has **no reservation calendar, checkout, or booking forms**, and it does not pick a restricted number for the visitor.
- **Optional Google Maps discovery:** A business may manually publish a WhatsApp link in a supported profile; **no Google API integration**.

## 4. Technology Decisions

| Responsibility | Choice | Architectural rule |
|---|---|---|
| Monorepo | **pnpm workspaces + Turborepo** | Explicit package boundaries and unified development/build scripts. |
| Web | **Next.js App Router, TypeScript, Tailwind CSS** | Mobile-first authenticated CRM and informational landing in one app, organized by feature. |
| Backend | **NestJS + TypeScript** | One modular monolith and one implementation of each authoritative business use case. |
| Persistence | **PostgreSQL + Drizzle ORM** | Versioned migrations, transactional writes, tenant-scoped access. |
| Exclusive scheduling | **PostgreSQL `tstzrange`, GiST / `btree_gist` where applicable** | Database-enforced overlap protection for exclusive resources, including blocking claims. |
| Durable background work | **pg-boss** | Hold expiry, five-minute waitlist offers, deferred external reminders, retries and reconciliation. Conversation expiry is a persisted instant, not one timer per reply. Internal CRM notices do not require it unless their projection does ([ADR-0002](./decisions/ADR-0002-whatsapp-provider-strategy.md)). |
| Conversational agent | **LangGraph.js** | One shared graph and typed, authorized tools. Checkpoints stay isolated by tenant and conversation. |
| WhatsApp pilot | **WAHA on a private network; GOWS only after qualification** | Sole MVP provider behind a neutral port ([ADR-0002](./decisions/ADR-0002-whatsapp-provider-strategy.md), `Accepted`). No automatic provider, engine or number switch. Not implemented and not certified by this document. |
| MVP payments | **Manual bank/wallet transfers and cash** | Staff/Admin verify actual accreditation; no integrated payment gateway. |
| Deployment | **Docker Compose** | Reproducible local setup and independent installations. |
| CI / images | **GitHub Actions + GHCR** | Targeted checks and versioned container artifacts. |

**Not included:** A mandatory Redis instance, Mercado Pago webhooks, bank APIs, Google Calendar synchronization, and public third-party booking integrations. Choose actual dependency versions in package manifests and the lockfile; a tool selection alone does not justify an abstract interface or new service.

## 5. Monorepo Organization

```text
agendoxa/
??? apps/                     # Proposed web and API responsibilities
??? packages/                 # Proposed database, shared and optional UI packages
??? docs/
?   ??? product-specs/
?   ?   ??? mvp.md
?   ?   ??? uc-01/            # actors.md and flows.md
?   ??? design-docs/
?       ??? target-architecture.md
??? infra/                    # Proposed operational configuration
??? .github/workflows/        # Proposed CI/CD
??? pnpm-workspace.yaml
??? turbo.json
??? package.json
??? .env.example
```

**Dependency and ownership rules:**

- `apps/web` consumes **HTTP contracts** and shared portable types. It does **not** import NestJS application internals, Drizzle repositories, or server-only database code.
- `packages/shared` holds reusable API/data contracts and validation schemas, **not a second booking core** or secrets.
- `packages/database` remains server-only. It does not provide an excuse for modules to query another module's private tables directly.
- `packages/ui` contains reusable view components; vertical-specific booking behavior stays in its feature or the backend.
- Create packages and layers **only when used**; the tree is illustrative, not a checklist of empty folders.
- Turborepo coordinates tasks and caching; Docker Compose handles services and deployment topology.

## 6. Backend Organization: Business Modules and Pragmatic Hexagonal Architecture

### 6.1 Business Capability Boundaries

The following are **logical responsibilities**, not a requirement to create a NestJS module for every row on day one.

| Capability / possible module | Owns | Must not do |
|---|---|---|
| `tenants` | Business configuration, timezone, feature settings, validated tenant context. | Assume every installation contains multiple tenants. |
| `identity` | Personnel authentication, one tenant role per membership, role-only capabilities, protected Admin and configurable Staff/custom roles. | Treat a tenant ID/subdomain as authorization or add direct member permissions. |
| `customers` | Tenant-scoped requester records, attendee context, other operational incidents and manual restrictions; no-show count reads current Booking outcomes. | Duplicate no-shows as CustomerIncident or give the AI unrestricted profile access. |
| `catalog` | Services, prices/durations, resources and compatibility; calendars, blocks, openings and per-field policy resolution. | Build separate booking engines or treat a window read as an exclusive lock. |
| `bookings` | Lifecycle, applied deposit calculation/snapshots, sole occupancy and transitions; waitlist entries, priority, progressive/broadcast invitations and atomic claims. | Depend on WhatsApp, Next.js, or an LLM; give later invitees false exclusivity or request payment before HOLD. |
| `payments` | Charges, verified payments, allocations, evidence review, refunds and corrections; tenant-shared cash sessions, movements and discrepancies. | Credit an image, mutate paid amounts, exceed funds/debt or rewrite a closed cash session. |
| `notifications` | One internal CRM notice per successful automatic create, cancel or reschedule. Deferred external notices keep attempt outcomes and consent rechecks, and are not active in this increment. | Own customer consent; duplicate a notice; change booking state; send an independent WhatsApp notice in the MVP; treat an internal notice as a provider attempt. |
| `messaging` | Neutral WhatsApp port, proposed WAHA adapter, several connections, normalized messages, handoff and inbox state. | Grant business privileges; decide commercial policy; switch provider automatically; put provider secrets in the agent. |
| `agent` | One LangGraph graph, isolated conversation context, tool schemas and error escalation. | Write directly to booking/payment persistence; become a second booking core; admit a new mutation during handoff. |

**Boundaries to preserve:** `bookings` owns occupancy and transitions; `payments` owns obligations, verified funds and physical-cash records. A payment is **not** service completion. Waitlist is a bookings subfeature; cash is a payments subfeature. `audit` and `assets` are technical modules. Multi-owner business operations are coordinated above owners, not duplicated within them; single-owner commands need no wrapper merely for technical dependencies. See [CON-01](./modules.md).

**Role-only authorization:** A global `User` has one tenant-local `Role` per membership. Capabilities come only through `RolePermission` and the system `Permission` catalog; Staff is editable and custom roles are allowed. The backend rechecks effective permissions and active tenant membership, not only JWT/UI claims. Admin has protected full authority; role administration, commercial-policy exceptions, agreed-price changes, refunds and post-close adjustments are non-delegable. Protect the last active Admin and historical actor attribution. Exact capability keys remain detailed design; [UC-03 IAM](../product-specs/uc-03/business-rules.md#3-personnel-roles-and-privileges-iam) is canonical.

### 6.2 Example Internal Structure for a Rule-Heavy Module

```text
apps/api/src/modules/bookings/
├── domain/
│   ├── entities/                    # Domain concepts with invariants
│   ├── value-objects/               # Only if they express real constraints
│   └── policies/                    # Pure booking and transition rules
├── application/
│   ├── use-cases/                   # CreateBooking, RescheduleBooking, etc.
│   ├── ports/                       # Interfaces required by application layer
│   └── models/                      # Internal use-case inputs / outputs
├── adapters/
│   ├── in/http/                    # Controllers and transport DTOs
│   └── out/persistence/            # Drizzle implementation of ports
└── bookings.module.ts              # NestJS DI composition
```

**Pragmatic application:** Do not populate empty directories or wrap every function in a port. A simple CRUD feature may need fewer layers than bookings, payments, or messaging. Add a port where it isolates persistence, an important module boundary, or a replaceable external provider, or enables valuable testing.

### 6.3 Dependency Direction and Composition

```mermaid
flowchart TB
    HTTP[HTTP / webhooks / background jobs / AI tools]
    APP[Application use cases and required ports]
    DOMAIN[Domain rules and concepts]
    ADAPTER[Persistence / messaging / bank-review recording adapters]
    HTTP --> APP
    APP --> DOMAIN
    ADAPTER -.->|Implements application ports| APP
```

| Layer | May use | Must not depend on |
|---|---|---|
| **Domain** | Pure TypeScript and its own business concepts. | NestJS, Drizzle, Next.js, HTTP, LangGraph or providers. |
| **Application** | Domain rules and declared ports/contracts. | Concrete DB adapters, WAHA or other provider clients, or user-interface implementations. |
| **Inbound adapters** | Public use-case entry points and transport DTOs. | Direct SQL or a second implementation of business rules. |
| **Outbound adapters** | Ports and required domain/application types. | Controllers, UI decisions or unrelated private module internals. |
| **NestJS composition** | DI providers and concrete implementations. | Embedded booking/payment policy decisions. |

**Module communication:** Modules expose plain public contracts separately from Nest composition. Do not import another module's private repository/table access. Imports, calls and actual DI bindings must form a DAG, without `forwardRef()` or inverse callbacks hiding a cycle. `bookings` depends on neither `payments` nor `notifications`; coordinators compose those owners. Internal CRM notices use confirmed booking results and do not call `messaging`; that edge is reserved for deferred external notices. `messaging` never depends on `agent`. Call in-process APIs by default; use durable jobs for delayed effects where needed, not a broker for synchronous calls. See [CON-01 §5](./modules.md#5-dependencies).

### 6.4 One Booking Core, Two Transactional Entry Paths

```mermaid
flowchart TB
    CRM[Authenticated CRM operation] --> HTTP[REST controller]
    WA[Customer WhatsApp message] --> LANG[LangGraph authorized tool]
    HTTP --> UC[Book / Cancel / Reschedule use case]
    LANG --> UC
    UC --> AUTH[Tenant, requester and role authorization]
    AUTH --> RULES[Availability, policy and state validation]
    RULES --> TX[Transactional persistence / occupancy coordination]
    TX --> PG[(PostgreSQL)]
    LAND[Informational landing] --> LINK[Open business WhatsApp link]
    LINK --> WA
```

- Controllers translate authenticated HTTP requests into use-case calls; they **do not** perform their own availability calculations.
- AI tools translate validated conversational arguments into **customer-scoped** use-case requests; the backend rechecks tenant, ownership and policy.
- CRM may create a complete manual booking in one operation, without forcing personnel through a ten-minute conversational HOLD.
- WhatsApp booking applies the **ten-minute initial HOLD** after a concrete slot is selected, with or without a deposit.
- The landing leads customers to WhatsApp; **it never calls `CreateBooking` directly**.

### 6.5 Cross-Module Atomicity and Delayed Effects

- Use cases coordinating a booking and a blocking claim **must** establish a clear transaction boundary and preserve the original booking if a reschedule fails.
- Do not hold PostgreSQL transactions open while waiting for a human, WhatsApp delivery, or an LLM response.
- Notifications, expirations and waitlist wakeups are triggered by durable intentions/jobs and must recheck current state when executed.
- Shared state-changing operations must be idempotent where retries or duplicate webhook/messages can occur.
- A successful business transaction and its required follow-up job must not become permanently inconsistent; use a durable intent plus reconciliation, introducing a formal outbox only if warranted.

Multi-owner business coordinators pass one opaque, ORM-neutral scope to owner adapters bound to the same checked-out transaction; participants cannot independently commit or fall back to a pool. Tenant-first guards and consistent ordering, transactional deletion/consent effects, complete payment/booking rechecks, and future rollback/concurrency tests are detailed in [CON-01 §6](./modules.md#62-transactions). A coarse guard is not a throughput guarantee. Durable markers and their recovery ownership remain unresolved T-01/T-05 gates before workers; delayed invalidation cannot replace atomic changes.

## 7. Next.js Frontend: Feature-First Organization

Hexagonal layering is **not mandatory in the frontend**. Keep routes, features, UI components and API access separated by practical responsibility.

```text
apps/web/src/
├── app/
│   ├── (public)/                    # Informational landing and WhatsApp CTA
│   └── (admin)/                     # Authenticated mobile-first CRM
├── features/
│   ├── bookings/
│   ├── availability/
│   ├── customers/
│   ├── payments/
│   ├── cash-register/
│   ├── conversations/
│   └── settings/
├── components/                      # Shared view components
└── lib/
    ├── api/                         # Typed API client / adapters
    └── auth/                        # Session and authorization helpers
```

**Frontend rules:**

- UI validation improves usability, but **NestJS decides** actual availability, policy, pricing and authorization.
- The CRM supports fast mobile workflows: schedule, manual booking, transfer review, payment, close cash, customer incidents, and human message takeover.
- The landing is **read-only business information** with WhatsApp links. It does not show a live availability calendar or a guest booking form.
- Distinguish remote/server state from UI state; do not duplicate canonical booking data across unrelated stores.
- Basic brand customization stays tenant-configurable rather than forking code per customer.
- A third-party ecommerce/site can link to WhatsApp now; public API/embedded booking integration is **post-MVP**.

### 7.1 Frontend work lanes and entry points (FEF-01)

> **Source:** [FEF-01 #46](https://github.com/nanonoir/Agendoxa/issues/46) of [EPIC-07 #45](https://github.com/nanonoir/Agendoxa/issues/45), checked against `develop` on 2026-12-04. People are responsible for deliveries, not folders ([DOC-03 §2](./governance.md#2-ownership-y-responsabilidades)); when and how to coordinate a shared change is [DOC-03 §1](./governance.md#1-niveles-de-decisión). This map only says where each lane starts and what it shares. Proposed paths are starting points for FEF-02, not a URL tree.

**Lanes.** The CRM's users are the business's personnel (Admin and Staff with an active membership); what each one sees depends on their role. The names below say who builds each part, not who uses it. There is one private CRM with a common navigation. Operation and configuration are **sections** of it, not separate applications, layouts or per-person areas.

- **Operation — Agus:** agenda, bookings, customer service, transfer review, payments and cash. These screens may read business data (services, resources, hours, staff) but do not edit it.
- **Configuration, access and public web — Nuria:** business data, services, resources, base hours and staff, plus receiving accounts and payment settings if they get a screen; sign-in and business selection; the public pages. Configuration screens are the only place where that data is edited.
- **Shared bases — Nahuel:** root layout, the CRM's private layout and navigation (FEF-02), global styles and base components (FEF-03), base HTTP client and mocks (FEF-04).

**Tenant in the URL.** CRM API paths carry `{tenantId}` and the server keeps no "current business" ([API-DM-07](./api-contracts.md#api-dm-07-the-tenant-is-a-path-segment-revalidated-on-every-request), [TEN-DM-07](./tenancy.md#ten-dm-07-every-entry-point-has-one-source-of-tenant-context)), so each CRM URL carries the selected tenant too. That keeps two tabs in two businesses apart ([CU-17](../product-specs/uc-02/use-cases.md#cu-17) A4). The segment selects context; it never authorizes (CU-17 A3): the API answers `404` without an active membership and `403` without the permission. A route group such as `(admin)` or `(public)` only organizes files: it is neither a URL segment nor an access check.

| Entry point | Status in `develop` | Scope | Responsible (initial delivery) | Coordinate with the other lane when |
|---|---|---|---|---|
| `src/app/layout.tsx` | Exists: `<html lang="es">`, Bricolage Grotesque (text; weights 400, 500, 600) and DM Mono (hours and figures; 400, 500), latin subset, served from the `@fontsource` packages through `next/font/local` so the build downloads no fonts ([DOC-02 D6](./doc-02-quality-ci.md#d6--web-builds-do-not-download-fonts)), `globals.css`, Agendoxa title and description (FEF-03) | Root layout for every page | Nahuel (FEF-02/03) | Always: it wraps both lanes |
| `src/app/page.tsx` (`/`) | Exists: Next.js starter page; also parses a sample with `healthResponseSchema` (REP-01 check) | What `/` becomes is not decided | Nahuel (FEF-02) | Always |
| `src/app/globals.css` | Exists (FEF-03): semantic tokens that follow the system light/dark mode (`background`, `foreground`, `surface`, `muted`, `border`, `accent`, `focus`) as Tailwind colors, with the "Midnight" palette (dark, gold accent; [#97](https://github.com/nanonoir/Agendoxa/issues/97)); booking status colors (`status-confirmed`, `status-hold`, `status-review`, `status-completed`, `status-no-show`; cancelled and expired use `status-completed`); a `skeleton` fill for loading placeholders with at least 3:1 against `background` and `surface`; text pairs reach 4.5:1, while `border` does not reach 3:1 as an input boundary; `font-sans` and `font-mono` point at the root layout fonts; motion primitives (`animate-enter`, `press`, `animate-shimmer`) that apply only with `prefers-reduced-motion: no-preference`; visible keyboard focus | Global tokens and base styles | Nahuel (FEF-03) | Always |
| `src/app/(public)/businesses/[slug]/page.tsx` (`/businesses/[slug]`) | Exists: provisional page listing active services; not the landing | Public web; stays at this URL. Read-only: no public booking ([API-DM-01](./api-contracts.md#api-dm-01-no-public-booking-the-public-api-is-read-only-landing-information)) | Nuria | It changes a shared surface |
| `src/lib/api/public-catalog.ts` | Exists: `listPublicServices(slug)`, server-only (`API_BASE_URL`, default `http://localhost:3001`), `fetch` with `no-store`, parses `publicServiceListSchema` from `@agendoxa/shared`, `null` on 404/400 | The only web HTTP client today; FEF-04 starts from it | Nahuel (FEF-04) | Its base behavior changes |
| `src/app/(public)/layout.tsx` | Skeleton (FEF-02): passes its pages through unchanged | Layout of the public area; adds no URL segment | Nuria | It changes a shared surface |
| `src/app/login/page.tsx` (`/login`) | Skeleton (FEF-02): static title, no form | Sign-in (`POST /session`) | Nuria | It changes the hand-off below |
| `src/app/select-business/page.tsx` (`/select-business`) | Skeleton (FEF-02): static title; the future flow is in a comment | Business selection among active memberships (`GET /session`); shown only with more than one. Not under `/businesses`, which is public | Nuria | It changes the hand-off below |
| `src/app/crm/[tenantId]/layout.tsx` | Skeleton (FEF-02): shared layout with a two-link navigation (Operación, Configuración) that keeps the `tenantId`. Since FEF-03 the navigation is the client component `crm-nav.tsx`, which marks the active section: Configuración for `settings` and below, Operación for anything else. Not protected; no private data or authenticated calls | CRM private layout and common navigation; will resolve role and permissions (`GET /tenants/{tenantId}/me`) | Nahuel (FEF-02); Nuria plugs in the real session check | Always: both lanes render inside it |
| `src/app/crm/[tenantId]/page.tsx` and further operation sections under `/crm/[tenantId]/…` | Skeleton (FEF-02): static Operation entry | Agenda, bookings, customer service, transfer review, payments, cash | Agus | A change touches the layout, navigation or a shared surface |
| `src/app/crm/[tenantId]/settings/` (`/crm/[tenantId]/settings/…`) | Skeleton (FEF-02): static Configuration entry | Business data, services, resources, base hours, staff; receiving accounts and payment settings if they get a screen | Nuria | Same |
| `src/components/` | Exists (FEF-03): `SectionHeader` (title and description), `NavLink` (link with an active state the caller decides) and `Skeleton` (decorative loading block, used by the generic `crm/[tenantId]/loading.tsx`) | Base view components, added only when a screen uses them | Nahuel (FEF-03); later whoever extends them | A change alters an existing component |
| `src/features/<capability>/` | Proposed | Screens and logic per capability, created with the first screen that needs them | The lane that creates the folder | It is used by the other lane |

**Hand-off from access to the CRM.** The contract between the two lanes is the URL `/crm/[tenantId]`. After sign-in, a user with one active membership goes straight there; with several, `/select-business` lists them and navigates there. With none, for example after every membership was deactivated, the user sees a clear message that the account is not linked to any business, and no tenant data (CU-17). The user has already authenticated, so this does not reveal whether an account exists (CU-17 A1). Agus's sections read `tenantId` from that segment and the role from `GET /tenants/{tenantId}/me`. Until the real session exists, Agus enters `/crm/[tenantId]` directly with FEF-04 mocks and does not wait for authentication. Nuria later adds the session check to the shared CRM layout without changing that URL. Hiding actions by role is usability only; the API checks every request.

Coordinate a change when it affects the other lane, not for each screen. The usual triggers are: the shared files above; the hand-off URL or the `/me` reading; a navigation entry that moves or renames another lane's section; and new exports in `packages/shared` ([CON-02](./api-contracts.md)).

## 8. Multi-Tenancy, Security, and Portability

The detailed proposal for these principles is in [DOM-02 tenancy](./tenancy.md).

### 8.1 Deployment Modes

```text
Operator A: shared installation
  Next.js + NestJS + PostgreSQL + WAHA (proposed, private network)
  ├── Tenant A: barbershop
  ├── Tenant B: sports courts
  └── Tenant C: beauty salon

Operator B: dedicated installation
  Next.js + NestJS + PostgreSQL + WAHA (proposed, private network)
  └── Tenant D: one business
```

Both installations use the **same code and tenant-aware data model**. A dedicated installation does not remove tenant identity; it may simply contain one tenant.

### 8.2 Tenant Boundary and Authentication

- Operational entities and relationships are tenant-owned. Personnel `User` and the system `Permission` catalog are global; memberships and roles are tenant-local. An active membership selects exactly one role owned by that tenant.
- Resolve tenant context from **verified personnel membership or validated channel connection**. A supplied `tenant_id` or subdomain selects context but does not grant access.
- Enforce tenant scope for every read/write, including attachments, conversations, bank evidence, cash sessions, queue jobs, audit logs and customer restrictions.
- Use constrained foreign keys/indices where appropriate (for example, composite tenant-aware references) to prevent cross-business associations.
- Evaluate PostgreSQL **RLS** as defense-in-depth only when its role/connection/transaction implications are understood; do not claim it is active until implemented.
- Store secrets outside the repo, redact them in logs, and never send sensitive connection settings to the browser or LLM context.
- Test negative cases using manipulated resource/customer IDs and two tenants; never trust only the frontend's filtering.

**WhatsApp requester boundary:** Messaging resolves the tenant from the authenticated connection, and the requester from that connection plus the validated external sender. A customer is shared inside the tenant only when a phone is verified; a name never merges customers. Self-service covers bookings that connection's scope allows, including both ends of a reschedule. An attendee name or a different sender does not convey booking authority. CRM staff authority stays role-based and is not cut down to the connection. Technical operators have **no default business-data access**.

### 8.3 Portability Preparation

- Prefer stable identifiers, explicit tenant ownership, and traceable links for business records, messages, receipts, preferences and jobs.
- Do not create irreversible associations between tenants' private data.
- Keep per-installation domains, secrets, webhook endpoints, credentials and infrastructure references separate from portable business data.
- Allow personnel with memberships in more than one tenant without merging the tenants' operational records.
- Review these properties before the first persistent schemas; **tenant export/import and zero-downtime migration tooling are not MVP features**.

## 9. Booking, Payment, Waitlist, and Cash Consistency

### 9.1 Exclusive Booking and Availability

- Interpret business-local dates with the tenant's configured timezone; persist unambiguous instants in PostgreSQL.
- For exclusive resources, represent time intervals consistently (e.g., `[start, end)` with `tstzrange`) and enforce incompatible overlaps at the **database/transaction boundary**, not only in API checks.
- `SlotClaim` is the single occupancy authority, with one Booking or ExclusiveOffer owner (XOR). Include initial HOLD, active initial-deposit review, the guarded rejected-evidence correction window, confirmed bookings, offers and private terminal remainders. [DOM-01](./erd.md#24-module-4--bookings-exclusive-occupancy-and-waitlist) specifies the conceptual claim lifecycle; no competing Booking lock.
- A read-only availability query does **not** reserve a time. A customer selecting a concrete slot starts a **ten-minute HOLD** in the WhatsApp flow, whether or not a deposit applies.
- Timely evidence follows UC-03 preliminary screening: a first clearly unrelated file requests replacement within the original deadline; plausible, second clearly unrelated or uncertain/failed screening enters human review without inactivity timeout. Unresolved screening of timely evidence protects occupancy. Without verified partial funds, initial human rejection uses guarded 15-minute/second-distinct-human-rejection cancellation before start. Any verified partial deposit retains occupied/unconfirmed capacity without automatic missing-remainder/rejection release. Atomically recheck receipt/screening, funds, review and start; explicit authorized cancellation releases immediately and financial review/refund continues separately. No late financial event rebooks a released slot.
- HOLD expiry, initial priority expiry and no-funds correction expiry are distinct guarded/idempotent operations. None releases confirmed, pending-review, verified-partial, newer-HOLD or started private occupancy; initial priority expiry does not invalidate otherwise valid late invitations.
- A permitted reschedule of a confirmed booking whose verified deposit does not cover the destination acquires the new slot and releases the old one atomically, keeping the booking confirmed and requesting any difference afterwards. A failed move preserves the original. Prior policy approval creates no destination claim while pending; full-prepayment restrictions and Admin exceptions still apply.
- Early COMPLETED/NO_SHOW keeps remaining capacity private. An authorized explicit CRM walk-in operation may replace only its chosen portion atomically, preserving original history and restricted residual intervals. Outcome correction never displaces that walk-in. This is not a public release/waitlist event; the ERD's inferred fragment representation remains subject to technical review.
- Effective regular calendars inherit the general schedule when no resource schedule exists; authorized extraordinary openings are usable by both channels but never bypass explicit blocks or active claims. Removing a block is a separate authorized action, not an effect of opening or rescheduling.

The current persistence increment implements `booking_status` with `HOLD`, `PENDING_PAYMENT_REVIEW`, `CONFIRMED`, `CANCELLED`, `COMPLETED`, `NO_SHOW`, and `EXPIRED`. This does not implement workflows or finalize exhaustive transitions. Pending operational close, partial-deposit waiting and review/correction conditions are not additional statuses.

Booking lead time defaults to 0, never past start; future cap defaults off and counts future occupying bookings including third parties when enabled. Recheck selection/cap/occupancy atomically; any-resource assignment uses tenant preference-order or rotation mode. BLOCKED CRM exception uses existing booking permission with warning/actor, not an unblock or other commercial exception. Completion is manual from start, no-show from start + 15 minutes; corrections both ways need permission, mandatory reason/history and destination timing guard, never automatic financial changes or walk-in eviction.

### 9.2 Waitlist Priority and Competing Invitations

- First offer available alternatives unless the customer explicitly requires one fixed day/time. Joining a waitlist requires consent; the entry **does not block** a resource.
- For 1–4 eligible people only first gets five-minute exclusivity; invite another every five minutes while earlier recipients may still claim. With 5+, notify simultaneously. Only initial priority owns an offer claim; later/broadcast invitations have none. Preserve priority deadline separately from claim eligibility.
- A preferred resource is compatible/same-tenant; otherwise any compatible one. Atomic arbitration across all channels closes any initial priority claim and creates one distinct ten-minute booking HOLD for the winning invitation, without mutating claim ownership. Only winner receives transfer instructions; late/concurrent losers get alternatives, never displace a newer claim.
- Initial priority expires regardless of connection; later invitations do not freeze public availability. Confirmed failure gets one valid retry then advance without deleting the entry; unknown outcome follows §10.3. Entry expires when no future requested-range slot remains, or closes on fulfilled booking/withdrawal, not unanswered notice alone.
- A queue holds at most 10 people in the MVP. Round behavior is canonical in [UC-03 BR-WL-15](../product-specs/uc-03/business-rules.md#12-waitlist-and-exclusive-offers-wl); its persistence and concurrency stay ERD T-01/T-05, without new entities or the rejected three-offer cap. Never promise later recipients exclusive priority.

### 9.3 Manual Deposits and Financial Records

- Verified commercial payments use three modes: all professional (default), business deposit/professional remainder, all business. Professional Resource may select an account without a CRM user. Missing account falls back to business, never another professional; absent fallback requires personnel. Business pool uses default or sequential active-account rotation at instruction issue. Preserve booking mode, stage, receiver/account and issued instruction; retries/config changes never rewrite them. Concurrent binding remains T-02/T-05, not bank integration.
- Resolve each policy field by Resource > Service > Tenant, distinguishing inherit/set/disable. FULL_PREPAYMENT dominates ordinary deposit rules unless the permitted Admin CRM exception applies. Preserve agreed commercial conditions when future configuration changes.
- `PaymentReview` evaluates evidence; `Payment` records verified commercial funds. Directly verified CRM cash/transfers may have no review. One review may yield at most one Payment; repeated approval cannot duplicate money. Initial evidence and supplemental reschedule collection follow different lifecycle rules.
- **No image/OCR/AI-only accreditation.** A transfer arriving after the slot is released or an unmatched amount is a human financial incident, never a silent reconfirmation.
- Preliminary image/PDF relevance screening follows [UC-03](../product-specs/uc-03/business-rules.md): a first clearly unrelated file prompts a correct one, a second escalates to human review; plausible evidence enters review and technical uncertainty is not a rejection. No screening result verifies bank credit, resets a HOLD, or creates a review inactivity timeout for timely escalation. [CON-01 §8.2](./modules.md#82-for-con-03-integration-contracts) proposes a replaceable agent adapter; Gemini Flash and five seconds are direction and objective, not guarantees.
- Manual PaymentAllocation supports partial/mixed payments across charges/bookings within one tenant, bounded by both net available funds and debt. Preserve commercial origin even with zero allocations. Excess stays unallocated; never report negative debt or auto-allocate it.
- `Refund` is a separate Admin-managed operation linked to Payment. Executed returns reduce retained funds without mutating original receipts; pending returns and allocations must compete safely for the same funds. A cash return requires an open-session outflow; a manual bank return has no physical CashMovement. AuditEvent is not the financial ledger.
- A permitted reschedule of a confirmed booking with a supplemental deposit difference retains verified funds and stays confirmed after moving even if the supplemental difference remains unpaid. Do not reuse initial-deposit rejection timers for this collection; nonpayment is manual follow-up, not automatic cancellation or return to the old slot.
- Do not hold an open DB transaction during bank-app review. **Risk accepted:** genuinely pending review has no inactivity timeout; explicit rejections follow the correction workflow. No financial incident silently reactivates an expired booking.

Professional changes preserve client credit/actual receiver history; collect only remaining debt and manage internal compensation manually, without blocking an otherwise valid move or automatic commissions/distribution. Recording corrections need permission/reason/immutable linked financial history, recompute debt without fictitious refund/movement or auto-cancellation, and preserve the Admin boundary for closed physical cash. Ledger mechanics remain T-03. Operational business cancellation uses cancellation permission/reason/customer notice; customer policy exceptions remain Admin-only, and financial review cannot freeze an authorized cancelled slot.

### 9.4 Shared Cash Register and Attendance

- **One logical cash register per tenant**, used by multiple employees; every movement includes an accountable actor.
- Cash collection requires an open session. If automatic opening is configured, the first collection opens it; otherwise an authorized role opens it beforehand. Opening cash is explicit/auditable, declared for the first session and reconciled with the previous counted close thereafter. Never fabricate a balance. Serialize collection against close.
- **Closing is always manual**: record responsible user, physical count, expected amount, discrepancies and time. Transfers are separately displayed, **not** counted as physical cash.
- Pending booking balances do not prevent closing. Closed sessions remain immutable; after close, **only Admin** adds a separately audited adjustment.
- Expected physical cash is opening cash plus signed CashMovement amounts. A Payment-linked movement is the same money, not another income. Verified transfers need no physical session and late verification never modifies a closed session; reporting cutoffs remain detailed design.
- Authorized personnel record/correct Booking outcomes. Every NO_SHOW counts against Booking.customer_id, regardless of attendee; CustomerIncident records only other booking-related incidents. BookingEvent preserves corrections; never sum incidents into the no-show count.
- Two current no-show bookings trigger an **internal indicator**, not an automatic penalty. Manual restrictions require role permission, actor and reason; an outcome correction recalculates the indicator without displacing a reused walk-in.
- The register covers service and rental payments, **not** a bar POS, inventory, product sales, tax invoicing or full accounting.

The same CashSession survives midnight until manual close; collections continue with actual timestamps and visible opening time. No automatic daily close or extra professional cash registers is implied.

## 10. LangGraph, WhatsApp, Human Handoff, and Durable Jobs

### 10.1 Bounded LangGraph Agent

The LLM is **an orchestrator and conversation interface**, not an independent business authority.

- Each tool call is linked to a validated tenant and WhatsApp requester identity; NestJS revalidates all inputs, ownership and policy.
- Tools read configured business information and invoke permitted actions (availability, HOLD, confirm without deposit, cancel, reschedule, waitlist, reminder consent).
- The agent cannot fabricate slots/prices, grant discounts, change business settings, check actual bank accreditation, infer no-shows or directly change DB state.
- For payments, the agent can associate **receipt evidence with a pending review**, never approve its own interpretation.
- Capture meaningful context, ask for missing data, and hand off unresolved or out-of-policy requests with a concise conversation summary.
- The booking core and CRM must remain usable when the LLM is disabled or unavailable.
- One graph and one set of tools serve every conversation. Runs may proceed concurrently across conversations. Memory, checkpoints and history stay isolated by tenant and conversation. The agent receives no raw WAHA payload and no provider secret. A live run is not permission to admit a new mutation during handoff.

### 10.2 Messaging Adapter, Connections, and Handoff

Accepted in [ADR-0002](./decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003](./decisions/ADR-0003-whatsapp-connections-and-handoff.md). Not implemented. Module edges are in [CON-01 §5.4](./modules.md#54-channel-limits-agreed-in-msg-01).

- Messaging owns the neutral port. The MVP adapter is WAHA, run separately on a private network. GOWS is the initial engine only if MSG-03 qualifies it. There is no automatic switch of provider, engine or number. A private network does not replace webhook authentication or authorization. Provider failure leaves CRM and bookings usable. This document does not certify WAHA. A commercial pilot also requires reliable detection of native human replies; CRM takeover does not replace that gate. Real traffic stays on OnflowLabs and explicitly authorized numbers.
- Verify the webhook over the raw body before using event fields. Bind the event to one current connection. Deduplicate by stable identity and connection scope. A late event from a retired binding does not enter under a new assignment; if it cannot be distinguished safely, do not route it. Do not assume provider order, history coverage or idempotent resend.
- A tenant may have several connections, each general or limited to resources. That scope covers every WhatsApp booking operation, including both ends of a reschedule. CRM RBAC does not shrink to it. Reply on the originating connection. A conversation is per connection and sender. Link a customer across connections only with a verified phone, never by name.
- Pause keeps assignments and may store inbound events, and it blocks CRM replies and automatic WhatsApp sends on that connection. It does not block internal CRM notices. Retirement frees assignments, keeps history and stops processing. A technical outage is neither pause nor retirement. An active or paused number and its instance stay unique among current connections.
- Group consecutive inbound messages after **five seconds** without another inbound message, using durable state rather than an in-memory timer alone. Persist a neutral batch-ready signal; an agent handler consumes it through the messaging facade. Messaging holds no agent callback.
- Four controls stay independent: global AI, per-connection enablement, per-conversation intervention, and channel availability. Each new confirmed human reply extends one persisted expiry. The default is 30 minutes. Each connection presets 15, 30 or 60 minutes. A preset change does not alter an expiry already running. CRM may take a conversation indefinitely and return it manually; an indefinite takeover does not become temporary because a reply arrives. AI may resume only when the controls that apply allow it. Reactivation does not clear a pending payment review.
- Takeover does not cancel a command the backend already admitted. That command finishes under its normal guarantees and its result stays recorded. A live graph cannot start a new mutation during the takeover. Do not kill the graph. Suppress automatic replies not yet submitted. Keep the historical state of a reply already submitted, without promising withdrawal. Messages received during handoff stay as context and do not start an execution. Never resend a suppressed reply.
- While the ambiguity policy is active, an unidentified origin suspends automatic communication. That suspension is distinct from human handoff. Release it by authorized review or handback, not by an expiry calculated from the ambiguous event. The event does not extend the human expiry. If MSG-03 evidence shows the suspension harms ordinary work, disable only that block and keep recording ambiguities. Confirmed human intervention always starts handoff.
- Do not hold a database transaction open across the provider call. Messaging owns order and idempotence of its effects; it does not delegate those guarantees to pg-boss. An uncertain conversational send is reconciled by evidence or review, not by a blind retry, and it is not an internal-notice problem.
- The landing lists only public, enabled and operational numbers. A resource view includes general connections and connections that cover that resource. A general view names each restricted connection with its resource and does not select one.

### 10.3 Durable Jobs and Notifications

- Use `pg-boss` for ten-minute HOLD expiry, five-minute exclusive-offer expiry, waitlist progression, deferred external reminders and controlled retries. Conversation expiry is the persisted instant in §10.2, not one scheduled timer per human reply. Internal CRM notices do not require pg-boss unless their recoverable projection does.
- Jobs must be **idempotent and state-aware**. A stale expiry or retry cannot cancel a confirmed booking, release an approved slot, double-register a payment, or send a false confirmation.
- Persist intent and a deduplication key for critical tasks; reconcile when a DB commit succeeds but a follow-up enqueue fails. A formal outbox is optional if its added complexity becomes justified.
- **Internal CRM notices (proposed MVP path).** Each successful automatic create, cancel or reschedule yields one deduplicated notice for authorized personnel, including when the WhatsApp reply is suppressed, replayed or WAHA is down. It comes from the confirmed operation result, not from agent text or delivery state. A manual action confirms visually and creates no separate notice. A failed operation creates no success notice. Losing the publication does not revert the booking; the notice must be recoverable inside the tenant. It needs no phone, connection, provider or external-send permission, and it is not a provider `NotificationAttempt`.
- **Deferred external sends.** Persist the logical notice before send and recover after restart, with attempts and optional message correlation. Confirmed failure gets one valid retry; sent, delivered or read get none. An unknown transport result needs status recovery where supported, otherwise personnel attention without automatic resend. That protocol is for conversational uncertainty and future external notices, not for the internal CRM notice. Queue durability is not end-to-end exactly-once delivery.
- Schedule the configured lead-time reminder only when its due instant is after confirmation; otherwise record omission without an attempt. Confirmation is a different notice. Reprogramming invalidates the old reminder; cancellation suppresses it. Calendar rules use tenant timezone and persisted instants use UTC, including day crossings.
- G-4 defers both the question and preference persistence until reminders or the waitlist exist. When active, Customer retains independent choices, including refusal, from one four-option question. Entry stores specific interest/provenance; current preference gates delivery. No repeated per-operation question; chat changes and scoped grant/revocation AuditEvents are atomic, no consent entity/per-message consent audit.
- Before every deferred external attempt, check current consent, slot/offer validity, expiry, connection, recipient and tenant. A delivery failure does not roll back the booking. Those checks do not apply to an internal CRM notice. Reminder consent and waitlist invitations stay deferred (G-4) and are not activated here.
- Removing a catalog block records a durable range/resource reevaluation in bookings even without an earlier booking or round. Invitation dispatch/recovery uses an ingress in `workflows/adapters/in/jobs`: notifications prepares/sends outside the business transaction; the coordinator then records the final attempt outcome through notifications and advances the round or persists its intent through bookings in one transaction. Recovery uses the same coordinator and correlated facts/IDs, without a result-only commit that loses advancement, deleting the entry or extending priority. Neither owner calls back into workflows. Unknown outcomes are never blindly retried.
- Never assume that 600–800 monthly reminders or a specified number of WhatsApp connections is a provider-approved limit or guaranteed capacity; measure the pilot.

Do not extend priority or send stale offers due to outages/restarts. The only automatic deletion in the MVP executes a customer's confirmed request after its 30-day window; no job deletes data for age ([UC-03 §18](../product-specs/uc-03/business-rules.md#18-personal-data-and-retention-dat), TD-01). A manual CRM success is a visual confirmation. An automatic successful create, cancel or reschedule records the internal CRM notice above. Neither depends on reminder consent or on WhatsApp delivery.

## 11. Internal API and Integration Boundaries

- **Authenticated REST** is the primary interface for the CRM and current platform adapters. OpenAPI may be generated from NestJS for internal coordination.
- AI tools are **application adapters** that call authorized use cases, not a separately exposed public administrative API.
- Public unauthenticated endpoints, if needed, expose **read-only landing information**; they do not authorize booking creation, cancellation or rescheduling.
- Validate DTOs at inbound boundaries; keep business-policy and tenant/role checks in application/domain paths.
- Use stable error meanings without leaking secrets or cross-tenant data. The categories, reasons and HTTP statuses are owned by [CON-02 API-DM-09](./api-contracts.md#api-dm-09-one-problem-format-with-stable-codes-and-reasons).
- Verify message webhooks on the raw body and map one unambiguous WhatsApp connection to the tenant; deduplicate by stable identity and connection scope. There are **no Mercado Pago webhooks** in the MVP. The public landing exposes only operational public numbers, as in §10.2.
- **Not in scope:** A published external booking REST API/SDK, third-party booking widgets, ecommerce webhooks or external systems writing directly to Agendoxa tables. These can be designed later with explicit authorization and ownership rules.

## 12. Infrastructure, CI/CD, and Scaling

### 12.1 Local Development and Independent Deployment

- Turborepo orchestrates `dev`, `lint`, `typecheck`, targeted `test`, and `build`, with cache/dependency configuration appropriate to each package.
- Docker Compose today starts PostgreSQL. A later pilot profile may add WAHA on a private network; optional profiles stay acceptable when that integration is not needed. Evolution API is not a local dependency.
- GitHub Actions validates PRs; GHCR can publish reproducibly tagged images as deployment matures.
- Each operator owns the installation's database, secrets, domain, WhatsApp configuration, backups and support.
- Run migrations as controlled release steps with backup/recovery planning; container restart is not a migration strategy.
- Document health checks, sanitized structured logs, minimal backup and a **tested restore procedure** before handling real pilot data.
- Deploy only changed services where practical; a Next.js update should not require restarting PostgreSQL or WAHA.

### 12.2 Capacity Evolution

Start with a NestJS API and a logical job worker **in the same application/process if justified**. If monitoring warrants it, run API and worker as separate processes **sharing code and domain boundaries**, without adopting microservices. Separate agent workload further only if supported by measurements.

**Measure** memory, CPU, disk, webhook throughput, WhatsApp connection reliability and agent usage/costs. A 2-vCPU/4-GB VPS or a specified number of business numbers has **no guaranteed capacity without tests**.

## 13. Testing and Architecture Controls

| Level | What to verify | Minimum-effective approach |
|---|---|---|
| Domain | Time overlap, deposit rules, notice policies, no-show attribution and invariants. | Fast unit tests of pure logic. |
| Application | Staff/Admin/requester authorization, use-case behavior and conflict handling. | Targeted tests with suitable test doubles. |
| Integration | Drizzle persistence, exclusion constraints, race conditions, tenant boundaries and state-aware jobs. | PostgreSQL-backed integration tests. |
| Contracts | CRM controllers, WAHA webhooks against the neutral port, AI tool schemas and permission checks. | Targeted API/tool validation. A double does not certify WAHA. |
| Critical workflows | Manual CRM booking, WhatsApp HOLD/deposit review, waitlist priority, human handoff and cash closing. | Focused integration or E2E tests only where the risk requires a real browser. |
| Operations | Deployment, migrations, restore and health checks. | Reproducible scripts/checklists and documented verification. |

**Must-verify architecture outcomes:**

1. A user/agent from tenant A cannot read, modify or associate tenant B's booking, customer, payment, conversation or cash information, even by tampering with IDs.
2. Two concurrent requests cannot create overlapping **active blocking claims**, including HOLDs, payment review and exclusive waitlist offers.
3. HOLD/offer/correction-window workers recheck ownership, review, deadlines and start time; they never release confirmed, actively reviewed, newer or private started-slot capacity. For both HOLD and correction-window expiry the transaction rechecks timely receipt and unresolved screening before any human review exists, so no worker releases during analysis (BR-SEN-16, INV-SEN-02/03/10); the receipt and screening record commit before the provider call outside the transaction, and the result applies in a new transaction with current-state recheck, never rerolling a HOLD or crediting money. Multi-owner expiry jobs run from `workflows` inbound adapters, not from `bookings`.
4. A receipt cannot mark a deposit paid without recorded human verification; duplicate messages/actions do not duplicate payments or confirmations.
5. The CRM and WhatsApp paths call the same booking core, while the landing never submits a booking.
6. A requester cannot cancel/reschedule another WhatsApp number's bookings, even when the attendee name matches.
7. Role-only permissions are enforced in the backend; protected Admin operations cannot be delegated; cash collection/close/refund races preserve funds and immutable closures.
8. Human handoff, connection disablement, global AI off, channel unavailability and an active ambiguity suspension each stop automatic replies not yet submitted. An admitted command still finishes. Reactivation does not send suppressed replies or treat the handoff backlog as new work. Temporary return uses the persisted expiry (default 30 minutes; preset 15/30/60) and still requires the other controls to allow it.
9. The CRM and booking core work when WAHA or the LLM is unavailable. An internal CRM notice does not depend on the channel. An independent installation can start without another operator's services.

**Cost rule:** Use the least expensive verification level that reliably covers the relevant risk. Do not execute large Playwright/E2E suites during routine feature work; reserve wider suites for critical integration milestones or release/PR-to-main checks when justified.

### 13.1 Reviewable Dependency Rules

- `domain/` does not import NestJS, Drizzle, HTTP, LangGraph, WAHA or any provider.
- Application use cases do not import concrete outbound adapters.
- Controllers and LangGraph tools do not execute SQL or reimplement availability/business rules.
- Every tenant-scoped query/action has verified tenant and actor context.
- A module exposes a narrow public interface; callers do not bypass it with private repository imports.
- No duplicate booking engine exists for CRM, WhatsApp, or either vertical.
- No gratuitous module cycles, `forwardRef()` shortcuts, empty abstraction layers, or unreviewed dependency inversions.

These can be checked partly with lint/import rules and partly through pull-request review.

## 14. Team Implementation Conventions

1. **Responsibility over ceremony:** Do not introduce classes, DTOs, interfaces, mappers or folders without a concrete role.
2. **Shared business vocabulary:** Prefer `Tenant`, `Booking`, `Resource`, `Service`, `Requester`, `Attendee`, `Hold`, `Waitlist`, `Payment`, and `CashSession` consistently across modules. These are **conceptual names**, not mandatory DB tables.
3. **Explicit use-case contracts:** State inputs, outputs, expected conflicts and required actor context.
4. **Correct transaction boundaries:** Application use cases coordinate state changes; persistence provides the transactional mechanisms.
5. **Minimal observability:** Structured logs and meaningful correlation/tenant identifiers, while protecting customer data, message contents, receipts and secrets.
6. **Small reviewable changes:** Keep the build runnable and avoid simultaneous unrelated module refactors.
7. **Document deviations:** A feature-specific exception to an architecture constraint requires a reason and explicit agreement, never an undocumented workaround.

### 14.1 Architecture Decision Records (When Needed)

Significant technical decisions stay in the [design catalog](./index.md), under `docs/design-docs/`, with an explicit review status. When a decision needs an ADR, and how it is reviewed, accepted or superseded, is defined by the [architecture governance](./governance.md); ADRs live in [`decisions/`](./decisions/README.md), the only ADR collection. Do not invent historical approvals. Examples include changing a messaging adapter, splitting the worker or enabling RLS; a trivial endpoint or rename needs no separate decision document. Execution progress belongs in [ExecPlans](../PLANS.md), not a second source of business rules.

## 15. Stage 0: Architecture Foundation Exit Criteria

The repository foundation is ready when:

- [ ] `pnpm` + Turborepo run consistent commands from the root.
- [ ] `apps/web` and `apps/api` start with documented local configuration.
- [ ] PostgreSQL/Drizzle apply at least one reproducible initial migration.
- [ ] Docker Compose starts the required development dependencies.
- [ ] A small representative NestJS module demonstrates the intended domain/application/adapter boundaries without artificial code.
- [ ] Two sample tenants exist and at least one negative isolation check is reproducible.
- [ ] The frontend consumes a real authorized API route without directly querying application databases.
- [ ] Minimal CI validates install, types, relevant tests and build without production secrets.
- [ ] `.env.example`, startup instructions, and pull-request conventions exist.
- [ ] `docs/product-specs/mvp.md`, `docs/design-docs/target-architecture.md`, and UC-01 reference docs are available in the repository.

**Not required for Stage 0:** Implementing all booking workflows, WAHA, AI, cash register, transfer review, or waitlist mechanics. Their architecture is recorded here as a proposal, but implementation follows the MVP's delivery stages. Nothing in this file asserts that WAHA is running.

---

## Proposed Architecture Summary

> **Architecture for team review, not an implementation claim:** A NestJS modular monolith with pragmatic hexagonal boundaries; a feature-first Next.js mobile-first CRM and informational landing; PostgreSQL/Drizzle as the transactional source of truth; pg-boss for durable work; WAHA on a private network, behind a neutral port, plus bounded LangGraph tools for WhatsApp self-service; human-verified commercial payments and a shared physical cash register; pnpm/Turborepo and Docker Compose for independent deployments. [ADR-0002](./decisions/ADR-0002-whatsapp-provider-strategy.md) and [ADR-0003](./decisions/ADR-0003-whatsapp-connections-and-handoff.md) are `Accepted`. There is no automatic provider fallback.
>
> **Central invariant:** No channel or agent duplicates the booking domain, grants itself extra authority, or bypasses transactional exclusive-occupancy controls.
>
> **Deferred evolution:** Public web booking and third-party API, Mercado Pago/bank integrations, POS/inventory, additional channels, and larger-scale distributed infrastructure require separate product decisions.
