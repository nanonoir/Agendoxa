// Production executor of the evaluation profile (functional pilot SPEC-01) for
// the API image. Adds fictitious customers and terminal historical bookings to
// an operating business with the runtime credential (agendoxa_runtime: DML, no
// DDL); it never writes configuration, future occupancy, messages or jobs.
// Launch it only through infra/production/bin/evaluation-profile.sh.
import {
  EvaluationProfileError,
  createDatabase,
  formatEvaluationProfileSummary,
  provisionEvaluationProfile,
} from "@agendoxa/database";

const slug = process.env.EVALUATION_TENANT_SLUG?.trim() ?? "";
const edition = process.env.EVALUATION_EDITION?.trim() || "1";
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
  console.error("Set EVALUATION_TENANT_SLUG to the business slug.");
  process.exit(1);
}
if (process.env.EVALUATION_CONFIRM !== slug) {
  console.error("Set EVALUATION_CONFIRM to the same slug to confirm.");
  process.exit(1);
}
const databaseUrl = process.env.DATABASE_URL ?? "";
if (!databaseUrl.trim()) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const connection = createDatabase(databaseUrl);
try {
  const result = await provisionEvaluationProfile(connection.pool, {
    slug,
    edition,
  });
  console.log(formatEvaluationProfileSummary(slug, edition, result));
} catch (error) {
  if (!(error instanceof EvaluationProfileError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await connection.close();
}
