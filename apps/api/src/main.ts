import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { readIdentityRuntimeConfig } from './composition/identity-runtime-config.js';
import { configureHttp } from './platform/http/configure-http.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

async function bootstrap() {
  // Read after `.env` is loaded; invalid settings stop startup.
  const app = await NestFactory.create(
    AppModule.register(readIdentityRuntimeConfig()),
    { rawBody: true },
  );
  configureHttp(app);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001);
}
await bootstrap();
