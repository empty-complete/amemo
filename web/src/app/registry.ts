import type { Command, DataSource, Plugin } from "./plugin";

export function createRegistry() {
  const plugins = new Map<string, Plugin>();
  const commands = new Map<string, Command>();
  const dataSources = new Map<string, DataSource>();

  function check<T extends { id: string }>(map: Map<string, T>, items: T[] | undefined, owner: string) {
    for (const it of items ?? []) {
      if (map.has(it.id)) throw new Error(`плагин ${owner}: id ${it.id} уже зарегистрирован`);
    }
  }

  return {
    plugins,
    commands,
    dataSources,
    register(p: Plugin) {
      if (plugins.has(p.id)) throw new Error(`плагин ${p.id} уже зарегистрирован`);
      check(commands, p.commands, p.id);
      check(dataSources, p.dataSources, p.id);
      for (const c of p.commands ?? []) commands.set(c.id, c);
      for (const d of p.dataSources ?? []) dataSources.set(d.id, d);
      plugins.set(p.id, p);
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;
