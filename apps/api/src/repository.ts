import type { StoreSettings } from "@kofra/schema";

/** One app as the storefront lists it: the app, its listing and its latest published release. */
export interface CatalogueEntry {
  slug: string;
  name: string;
  summary: string;
  type: string;
  version: string;
  channel: string;
  publisher: string;
  updatedAt: string;
  downloads: number;
  source: "web" | "ci" | "cli" | "mcp";
  signed: boolean;
}

export interface CatalogueQuery {
  type?: string;
  q?: string;
}

export interface UserRecord {
  id: string;
  storeId: string;
  email: string;
  name?: string;
  passwordHash: string;
  isAdmin: boolean;
}

/**
 * Storage the API depends on. The in-memory version backs tests and `kofra dev`; the
 * Postgres version implements the same interface against db/migrations.
 */
export interface Repository {
  getStore(): Promise<StoreSettings | undefined>;
  /** Creates the store and its first admin together. Fails if a store already exists. */
  completeSetup(store: StoreSettings, admin: UserRecord): Promise<void>;
  findUserByEmail(email: string): Promise<UserRecord | undefined>;
  listCatalogue(query?: CatalogueQuery): Promise<CatalogueEntry[]>;
}

export class SetupAlreadyDoneError extends Error {
  constructor() {
    super("this store has already been set up");
  }
}

export class MemoryRepository implements Repository {
  private store: StoreSettings | undefined;
  private users = new Map<string, UserRecord>();
  private catalogue: CatalogueEntry[] = [];

  /** Adds catalogue entries directly; used by tests and demo mode. */
  seedCatalogue(entries: CatalogueEntry[]) {
    this.catalogue.push(...entries);
  }

  async listCatalogue(query: CatalogueQuery = {}) {
    const q = query.q?.trim().toLowerCase();
    return this.catalogue
      .filter((e) => !query.type || e.type === query.type)
      .filter((e) => !q || `${e.name} ${e.summary} ${e.publisher}`.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getStore() {
    return this.store;
  }

  async completeSetup(store: StoreSettings, admin: UserRecord) {
    if (this.store) throw new SetupAlreadyDoneError();
    this.store = store;
    this.users.set(admin.email.toLowerCase(), admin);
  }

  async findUserByEmail(email: string) {
    return this.users.get(email.toLowerCase());
  }
}
