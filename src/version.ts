import { createRequire } from "node:module";

export const REPOSPACE_VERSION: string = createRequire(import.meta.url)("../package.json").version;
