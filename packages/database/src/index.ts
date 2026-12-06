export {
  createDatabase,
  runTransaction,
  type DatabaseConnection,
  type DatabaseTransaction,
} from './client.js';
// Re-exported so server adapters build filters with this package's Drizzle
// instance instead of depending on a second copy of `drizzle-orm`.
export { eq } from 'drizzle-orm';
export * from './schema/index.js';
