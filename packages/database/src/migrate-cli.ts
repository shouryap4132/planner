import { resolve } from "node:path";
import { openDatabase } from "./index.ts";

const url = process.env.DATABASE_URL;
const handle = url
  ? await openDatabase({ kind: "postgres", url })
  : await openDatabase({ kind: "pglite", dir: resolve(process.env.PGLITE_DIR ?? "../../apps/api/.data/pglite") });
await handle.close();
console.log("Migrations applied.");
