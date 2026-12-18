import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export function windowsKoffi(): typeof import("koffi").default {
  try {
    const ffi = require("koffi");
    if (typeof ffi.load !== "function") throw new Error("Invalid native module");
    return ffi;
  } catch (cause) {
    throw new Error(
      "Windows ACL and Job protection require the koffi native binding. Reinstall with platform-specific optional dependencies enabled.",
      { cause }
    );
  }
}
