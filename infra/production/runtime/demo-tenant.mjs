// Production equivalent of `pnpm db:demo-tenant` (packages/database/scripts/
// demo-tenant.ts) for the API image, which ships compiled code without tsx.
// It fills an existing demo business with synthetic data using the runtime
// credential from DATABASE_URL (agendoxa_runtime: DML, no DDL). Launch it only
// through infra/production/bin/demo-tenant.sh, which takes the backup and
// asks for the slug twice (docs/references/demo-tenant.md).
import {
  DemoTenantError,
  createDatabase,
  formatDemoTenantSummary,
  parseDemoTenantCommand,
  provisionDemoTenant,
  verifyDemoEvaluator,
} from "@agendoxa/database";

const command = parseDemoTenantCommand(process.env);
if ("error" in command) {
  console.error(command.error);
  process.exit(1);
}
const { slug, edition, ...options } = command;

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!databaseUrl.trim()) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const connection = createDatabase(databaseUrl);
try {
  // DEMO_VERIFY=true only signs the evaluator in against the running API.
  if (process.env.DEMO_VERIFY === "true") {
    const check = await verifyDemoEvaluator(connection.pool, {
      slug,
      apiUrl: process.env.DEMO_VERIFY_API_URL ?? "",
      origin: process.env.DEMO_VERIFY_ORIGIN ?? "",
      password: options.passwords.evaluador ?? "",
    });
    console.log(
      `Evaluator verified: signed in with role ${check.role} and its ${check.permissions} delegable permissions.`,
    );
  } else {
    const result = await provisionDemoTenant(connection.pool, {
      slug,
      edition,
      ...options,
    });
    console.log(formatDemoTenantSummary(slug, edition, result));
  }
} catch (error) {
  if (!(error instanceof DemoTenantError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await connection.close();
}
