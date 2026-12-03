import path from 'node:path';

export function nodeMajor(version: string): number {
  const match = /^v?(\d+)\./.exec(version.trim());
  return match ? Number(match[1]) : 0;
}

export function compareMigrations(available: string[], applied: string[]): { missing: string[]; unexpected: string[] } {
  const availableSet = new Set(available);
  const appliedSet = new Set(applied);
  return {
    missing: [...availableSet].filter((name) => !appliedSet.has(name)).sort(),
    unexpected: [...appliedSet].filter((name) => !availableSet.has(name)).sort(),
  };
}

/** Retorna false se uma pasta estiver dentro da outra ou se forem a mesma pasta. */
export function areSeparateDirectories(first: string, second: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const a = normalize(first);
  const b = normalize(second);
  return a !== b && !a.startsWith(`${b}${path.sep}`) && !b.startsWith(`${a}${path.sep}`);
}
