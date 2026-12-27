import type { OrderStore, ScanOrder } from './checkout.ts';

const directory = '.mta-data';
const pathFor = (id: string) => `${directory}/${id}.json`;

async function write(id: string, order: ScanOrder, insert: boolean) {
  await Deno.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await Deno.makeTempFile({ dir: directory });
  try {
    await Deno.writeTextFile(temporary, JSON.stringify(order));
    if (insert) await Deno.link(temporary, pathFor(id));
    else await Deno.rename(temporary, pathFor(id));
    return true;
  } catch (error) {
    if (insert && error instanceof Deno.errors.AlreadyExists) return false;
    throw error;
  } finally {
    await Deno.remove(temporary).catch(error => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
  }
}

export const diskOrders: OrderStore = {
  async get(id) {
    try {
      return JSON.parse(await Deno.readTextFile(pathFor(id)));
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return null;
      throw error;
    }
  },
  insert: (id, order) => write(id, order, true),
  save: async (id, order) => { await write(id, order, false); },
};
