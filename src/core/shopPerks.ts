import type {
  ModuleShopService,
  ShopPerkDefinition,
} from "@lumi/module-contracts";

interface ShopPerkEntry {
  readonly perk: ShopPerkDefinition;
  readonly owner?: string;
}

const KeyPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

export class ShopPerkRegistry {
  private readonly entries = new Map<string, ShopPerkEntry>();

  register(perk: ShopPerkDefinition, owner?: string): () => void {
    if (!KeyPattern.test(perk.key)) {
      throw new Error(
        `Shop perk key "${perk.key}" must be lowercase words separated by dots, dashes, or underscores.`,
      );
    }
    if (this.entries.has(perk.key)) {
      throw new Error(`Shop perk "${perk.key}" is already registered.`);
    }
    this.entries.set(perk.key, { perk, ...(owner ? { owner } : {}) });
    return () => {
      if (this.entries.get(perk.key)?.perk === perk) {
        this.entries.delete(perk.key);
      }
    };
  }

  get(key: string): ShopPerkDefinition | undefined {
    return this.entries.get(key)?.perk;
  }

  list(): ShopPerkDefinition[] {
    return Array.from(this.entries.values(), (entry) => entry.perk).sort(
      (left, right) => left.name.localeCompare(right.name),
    );
  }

  removeModule(moduleName: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.owner === moduleName) {
        this.entries.delete(key);
      }
    }
  }

  forModule(moduleName?: string | null): ModuleShopService {
    const owner = moduleName ?? undefined;
    return {
      register: (perk) => this.register(perk, owner),
      get: (key) => this.get(key),
      list: () => this.list(),
    };
  }
}
