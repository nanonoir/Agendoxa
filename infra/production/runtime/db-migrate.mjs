// Production equivalent of `pnpm db:migrate` (packages/database/scripts/migrate.ts)
// for the API image, which ships compiled code without tsx. It applies the
// versioned Drizzle migrations bundled in packages/database/drizzle using the
// migrator credential from DATABASE_URL. Run it as a separate release step,
// never from the API server process.
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "@agendoxa/database";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!databaseUrl.trim()) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/drizzle", import.meta.url),
);
const connection = createDatabase(databaseUrl);
try {
  await migrate(connection.db, { migrationsFolder });
  console.log("Database migrations applied.");
} finally {
  await connection.close();
}
