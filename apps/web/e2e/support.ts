// Demo data of the local mocks (scripts/mock-session.mjs and the shared
// agenda fixture). The password is the mock's public demo one, not a secret.
export const adminState = "playwright/.auth/admin.json";
export const admin = {
  email: "ana@example.com",
  password: "correct horse battery",
};
export const tenantId = "2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01";
export const agendaPath = `/crm/${tenantId}/agenda`;

// The fixture's day, which the mock moves to today: customers by professional.
export const bookingsByProfessional = {
  Martín: ["Lucía Fernández", "Diego Romero", "Cliente sin nombre"],
  Lucas: ["Sofía Demo", "Martina Sosa"],
  Bruno: ["Tomás Gómez"],
} as const;
