// Nest module graph check (#74). It reads the `imports` metadata of the real
// modules and fails on:
// - an import cycle between modules;
// - any `forwardRef`, which only hides a cycle. A cycle is resolved by moving
//   the multi-owner operation to a coordinator in `workflows/` (CON-01 §7.1),
//   never with `forwardRef`; an exception is discussed with the team before
//   this check is relaxed (backend guide §14);
// - an `undefined` import, which is what an ES module import cycle leaves in
//   the metadata before Nest fails with a less clear message;
// - a business module importing another business module that `allowedImports`
//   does not list (MOD-DM-07).
//
// It only reads decorator metadata: no Nest application or injector is
// created, so no provider factory runs and no database connection is opened.
import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { forwardRef, Module } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { PrivateCatalogModule } from './composition/private-catalog.module.js';
import { PrivateTenantProfileModule } from './composition/private-tenant-profile.module.js';
import { IdentityModule } from './modules/identity/index.js';

type ModuleClass = abstract new (...args: never[]) => unknown;

/**
 * Business modules each module under `src/modules` may import, by class name
 * (MOD-DM-07: dependencies only point to lower levels). Every module found
 * under `src/modules` must have an entry. Adding `identity` or `bookings` means
 * adding its entry here, for example `BookingsModule: ['TenantsModule',
 * 'CatalogModule']`. `TenantsModule` is the lowest level: modules that start
 * transactions import it for `TRANSACTION_RUNNER`, so it imports none.
 * Platform modules such as `DatabaseModule` are not listed.
 */
const allowedImports: Readonly<Record<string, readonly string[]>> = {
  TenantsModule: [],
  CatalogModule: ['TenantsModule'],
  CustomersModule: [],
  AgentModule: [],
  DurableAgentModule: [],
  IdentityModule: ['TenantsModule'],
  BookingsModule: ['CatalogModule', 'TenantsModule'],
  NotificationsModule: [],
  MessagingModule: ['TenantsModule', 'CustomersModule'],
};

interface Edge {
  target: ModuleClass | undefined;
  viaForwardRef: boolean;
}

/**
 * The modules an entry of `imports` points to, normalizing Nest's forms. The
 * extra `imports` of a dynamic module are recorded as edges of that module.
 */
function edgesOf(
  module: ModuleClass,
  dynamicImports: Map<ModuleClass, unknown[]>,
): Edge[] {
  const entries = [
    ...((Reflect.getMetadata('imports', module) as unknown[] | undefined) ??
      []),
    ...(dynamicImports.get(module) ?? []),
  ];
  return entries.map((entry): Edge => {
    if (typeof entry === 'function') {
      return { target: entry as ModuleClass, viaForwardRef: false };
    }
    if (entry && typeof entry === 'object') {
      if ('forwardRef' in entry && typeof entry.forwardRef === 'function') {
        return {
          target: (entry.forwardRef as () => ModuleClass | undefined)(),
          viaForwardRef: true,
        };
      }
      if ('module' in entry && typeof entry.module === 'function') {
        const dynamic = entry as { module: ModuleClass; imports?: unknown[] };
        dynamicImports.set(dynamic.module, [
          ...(dynamicImports.get(dynamic.module) ?? []),
          ...(dynamic.imports ?? []),
        ]);
        return { target: dynamic.module, viaForwardRef: false };
      }
    }
    return { target: undefined, viaForwardRef: false };
  });
}

/** Every problem in the graph reachable from `roots`, as readable messages. */
function findGraphProblems(
  roots: readonly ModuleClass[],
  allowed: Readonly<Record<string, readonly string[]>> = {},
  businessModules: ReadonlySet<ModuleClass> = new Set(),
): string[] {
  const problems: string[] = [];
  const done = new Set<ModuleClass>();
  const path: ModuleClass[] = [];
  const dynamicImports = new Map<ModuleClass, unknown[]>();

  const visit = (module: ModuleClass): void => {
    const open = path.indexOf(module);
    if (open >= 0) {
      const cycle = [...path.slice(open), module].map((m) => m.name);
      problems.push(`Import cycle: ${cycle.join(' -> ')}`);
      return;
    }
    if (done.has(module)) return;
    path.push(module);
    for (const edge of edgesOf(module, dynamicImports)) {
      if (!edge.target) {
        problems.push(
          `${module.name} has an undefined import (an ES import cycle?)`,
        );
        continue;
      }
      if (edge.viaForwardRef) {
        problems.push(
          `${module.name} uses forwardRef to ${edge.target.name}; move the operation to a workflows/ coordinator`,
        );
      }
      if (
        businessModules.has(module) &&
        businessModules.has(edge.target) &&
        !(allowed[module.name] ?? []).includes(edge.target.name)
      ) {
        problems.push(
          `${module.name} may not import ${edge.target.name} (MOD-DM-07)`,
        );
      }
      visit(edge.target);
    }
    path.pop();
    done.add(module);
  };

  roots.forEach(visit);
  return [...new Set(problems)];
}

/** The module classes declared in `src/modules/*\/*.module.ts`. */
async function discoverBusinessModules(): Promise<ModuleClass[]> {
  const root = new URL('./modules/', import.meta.url);
  const modules: ModuleClass[] = [];
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const dir = new URL(`${folder.name}/`, root);
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.module.ts')) continue;
      const exports = (await import(new URL(file, dir).href)) as Record<
        string,
        unknown
      >;
      for (const value of Object.values(exports)) {
        if (typeof value === 'function' && value.name.endsWith('Module')) {
          modules.push(value as ModuleClass);
        }
      }
    }
  }
  return modules;
}

describe('Nest module graph', () => {
  it('has no cycle, forwardRef or disallowed import among the real modules', async () => {
    const business = await discoverBusinessModules();

    expect(business.map((m) => m.name)).toEqual(
      expect.arrayContaining(['TenantsModule', 'CatalogModule']),
    );
    expect(
      findGraphProblems(
        [AppModule, ...business],
        allowedImports,
        new Set(business),
      ),
    ).toEqual([]);
  });

  it('keeps the private catalog composition acyclic and out of AppModule', async () => {
    const business = await discoverBusinessModules();
    // The composition is not under src/modules, so only cycles and forwardRef
    // apply to it. It imports `identity` as a dynamic module.
    const identity = IdentityModule.register({
      bcrypt: { concurrency: 1, queueSize: 1, waitMs: 1_000 },
      admission: { maxKeys: 1, maxInflight: 1, maxWaitMs: 1_000 },
      http: { publicOrigin: 'http://localhost', cookieProfile: 'http' },
    });
    @Module({
      imports: [
        PrivateCatalogModule.register(identity),
        PrivateTenantProfileModule.register(identity),
      ],
    })
    class Activation {}

    expect(
      findGraphProblems([Activation, AppModule, ...business], allowedImports),
    ).toEqual([]);
    expect(Reflect.getMetadata('imports', AppModule)).not.toContain(
      PrivateCatalogModule,
    );
  });

  it('lists every module under src/modules in allowedImports', async () => {
    const unlisted = (await discoverBusinessModules())
      .map((m) => m.name)
      .filter((name) => !(name in allowedImports));

    expect(unlisted).toEqual([]);
  });

  describe('detects', () => {
    it('the #74 case: identity imports tenants and tenants imports it back', () => {
      @Module({})
      class TenantsModule {}
      @Module({ imports: [TenantsModule] })
      class IdentityModule {}
      // Plain metadata, no forwardRef: the cycle itself must be caught.
      Reflect.defineMetadata('imports', [IdentityModule], TenantsModule);

      const problems = findGraphProblems(
        [IdentityModule],
        { TenantsModule: [], IdentityModule: ['TenantsModule'] },
        new Set<ModuleClass>([TenantsModule, IdentityModule]),
      );

      expect(problems).toContain(
        'Import cycle: IdentityModule -> TenantsModule -> IdentityModule',
      );
      expect(problems).toContain(
        'TenantsModule may not import IdentityModule (MOD-DM-07)',
      );
    });

    it('a cycle hidden behind forwardRef', () => {
      @Module({ imports: [forwardRef(() => BModule)] })
      class AModule {}
      @Module({ imports: [AModule] })
      class BModule {}

      const problems = findGraphProblems([AModule]);

      expect(problems).toContain(
        'AModule uses forwardRef to BModule; move the operation to a workflows/ coordinator',
      );
      expect(problems).toContain('Import cycle: AModule -> BModule -> AModule');
    });

    it('a cycle of three modules', () => {
      @Module({})
      class CModule {}
      @Module({ imports: [CModule] })
      class BModule {}
      @Module({ imports: [BModule] })
      class AModule {}
      Reflect.defineMetadata('imports', [AModule], CModule);

      expect(findGraphProblems([AModule])).toEqual([
        'Import cycle: AModule -> BModule -> CModule -> AModule',
      ]);
    });

    it('a cycle through a dynamic module', () => {
      @Module({})
      class AModule {}
      @Module({})
      class BModule {}
      Reflect.defineMetadata(
        'imports',
        [{ module: BModule, imports: [AModule] }],
        AModule,
      );

      expect(findGraphProblems([AModule])).toEqual([
        'Import cycle: AModule -> BModule -> AModule',
      ]);
    });

    it('an undefined import', () => {
      @Module({})
      class AModule {}
      // What a module file sees when an ES import cycle has not finished
      // evaluating the class it imports.
      Reflect.defineMetadata('imports', [undefined], AModule);

      expect(findGraphProblems([AModule])).toEqual([
        'AModule has an undefined import (an ES import cycle?)',
      ]);
    });

    it('a business import that allowedImports does not list', () => {
      @Module({})
      class LowModule {}
      @Module({ imports: [LowModule] })
      class HighModule {}

      expect(
        findGraphProblems(
          [HighModule],
          { LowModule: [], HighModule: [] },
          new Set<ModuleClass>([LowModule, HighModule]),
        ),
      ).toEqual(['HighModule may not import LowModule (MOD-DM-07)']);
    });
  });
});
