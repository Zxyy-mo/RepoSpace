import path from "node:path";
import { z } from "zod";
import { normalizeRelayBaseUrl, writePrivateFileAtomic } from "../control/bridgeController.js";
import { ensureSafeDirectory, isMissingFile, openRegularFile, readBoundedFile } from "../utils/safeFile.js";
import { acquireProcessLock } from "../utils/processLock.js";
import { windowsKoffi } from "../utils/windowsKoffi.js";

// Keep this file out of project configuration, relay runner state and child environments.
// The .env. prefix is also excluded by RepoSpace's workspace read/snapshot policies.
const fileName = ".env.worker-credentials";
const maxSize = 2 * 1024 * 1024;
const Field = z.enum(["token", "password"]);
const secret = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^[^\s\x00-\x1f\x7f]+$/);
const entry = z.strictObject({
  origin: z.string().max(2048),
  token: z.string().optional(),
  password: z.string().optional(),
  updatedAt: z.string()
});
const storeSchema = z.strictObject({ version: z.literal(1), entries: z.array(entry) });
const target = { origin: z.string().min(1).max(2048) };
export const WorkerCredentialRequest = z.discriminatedUnion("action", [
  z.strictObject({
    ...target,
    action: z.literal("save"),
    token: secret.max(512).optional(),
    password: secret.optional()
  }),
  z.strictObject({ ...target, action: z.literal("remember") }),
  z.strictObject({ ...target, action: z.literal("forget") }),
  z.strictObject({ ...target, action: z.literal("reveal"), field: Field })
]);
type Item = z.infer<typeof entry>;
type Key = z.infer<typeof Field>;

// DPAPI user scope. Bind each encrypted value to its Worker origin and purpose.
function win32Bindings() {
  const ffi = windowsKoffi();
  const crypt = ffi.load("crypt32.dll");
  const blob = ffi.struct({ size: "uint32", bytes: "void *" });
  const protect = crypt.func("int __stdcall CryptProtectData(void *, void *, void *, void *, void *, uint32, void *)");
  const unprotect = crypt.func(
    "int __stdcall CryptUnprotectData(void *, void *, void *, void *, void *, uint32, void *)"
  );
  const free = ffi.load("kernel32.dll").func("void * __stdcall LocalFree(void *)");
  return (input: Buffer, context: Buffer, decrypt: boolean) => {
    const pack = (buf: Buffer) => {
      const data = Buffer.alloc(ffi.sizeof(blob));
      ffi.encode(data, blob, { size: buf.length, bytes: buf });
      return data;
    };
    const output = Buffer.alloc(ffi.sizeof(blob));
    const operation = decrypt ? unprotect : protect;
    if (!operation(pack(input), null, pack(context), null, null, 1, output)) {
      throw new Error("当前 Windows 用户无法访问此凭据。");
    }
    const { size, bytes } = ffi.decode(output, blob);
    try {
      const view = Buffer.from(ffi.view(bytes, size));
      try {
        return view.toString(decrypt ? "utf8" : "base64");
      } finally {
        view.fill(0);
      }
    } finally {
      free(bytes);
    }
  };
}

let dpapi: ReturnType<typeof win32Bindings> | undefined;
function transform(value: string, origin: string, field: Key, decrypt: boolean) {
  if (process.platform !== "win32") return value;
  const input = Buffer.from(value, decrypt ? "base64" : "utf8");
  const context = Buffer.from(JSON.stringify(["repospace-worker-v1", origin, field]));
  try {
    return (dpapi ??= win32Bindings())(input, context, decrypt);
  } finally {
    input.fill(0);
  }
}

async function readItems(dir: string): Promise<Item[]> {
  const file = await openRegularFile(path.join(dir, fileName), { singleLink: true, privateOwner: true }).catch((e) => {
    if (!isMissingFile(e)) throw e;
  });
  if (!file) return [];
  try {
    const content = await readBoundedFile(file, maxSize);
    try {
      const store = storeSchema.parse(JSON.parse(content.toString("utf8")));
      for (const item of store.entries) {
        if (normalizeRelayBaseUrl(item.origin).origin !== item.origin) throw new Error();
      }
      return store.entries;
    } catch {
      throw new Error("本机 Worker 凭据文件格式无效，请恢复备份。");
    }
  } finally {
    await file.close();
  }
}

export async function workerCredentialSummary(dir: string) {
  const entries = await readItems(dir);
  return entries.map(({ origin, token, password, updatedAt }) => ({
    origin,
    hasToken: !!token,
    hasPassword: !!password,
    updatedAt
  }));
}

export async function workerSecret(dir: string, url: string, field: Key) {
  const { origin } = normalizeRelayBaseUrl(url);
  const item = (await readItems(dir)).find((it) => it.origin === origin);
  if (!item?.[field]) return undefined;
  try {
    return transform(item[field], origin, field, true);
  } catch {
    throw new Error("本机凭据无法读取，请重新保存或移除。");
  }
}

export async function editWorkerCredentials(dir: string, request: z.infer<typeof WorkerCredentialRequest>) {
  const parsed = WorkerCredentialRequest.safeParse(request);
  if (!parsed.success) throw new Error("请检查中继地址和凭据格式。");
  const action = parsed.data;
  const { origin } = normalizeRelayBaseUrl(action.origin);
  if (action.action === "reveal") {
    const value = await workerSecret(dir, origin, action.field);
    if (!value) throw new Error("此 Worker 没有保存这项凭据。");
    return { value };
  }
  await ensureSafeDirectory(dir, { privateOwner: true });
  const release = await acquireProcessLock(path.join(dir, "locks", "worker-credentials.sqlite"), 2000);
  try {
    const all = await readItems(dir);
    const items = all.filter((it) => it.origin !== origin);
    if (action.action === "remember") {
      items.unshift(all.find((it) => it.origin === origin) ?? { origin, updatedAt: new Date().toISOString() });
    } else if (action.action === "save") {
      if (!action.token && !action.password) throw new Error("请至少填写一项凭据。");
      const item: Item = { ...all.find((it) => it.origin === origin), origin, updatedAt: new Date().toISOString() };
      for (const field of Field.options) {
        const value = action[field];
        if (value) item[field] = transform(value, origin, field, false);
      }
      if (
        item.token &&
        item.password &&
        transform(item.token, origin, "token", true) === transform(item.password, origin, "password", true)
      )
        throw new Error("浏览器审批密码和管理令牌必须不同。");
      items.unshift(item);
    }
    const content = JSON.stringify({ version: 1, entries: items });
    if (Buffer.byteLength(content) > maxSize) throw new Error("凭据文件过大。");
    await writePrivateFileAtomic(dir, fileName, content);
    return { ok: true };
  } finally {
    release();
  }
}
