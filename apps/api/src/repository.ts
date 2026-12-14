import type { StoreSettings } from "@kofra/schema";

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
}

export class SetupAlreadyDoneError extends Error {
  constructor() {
    super("this store has already been set up");
  }
}

export class MemoryRepository implements Repository {
  private store: StoreSettings | undefined;
  private users = new Map<string, UserRecord>();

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
