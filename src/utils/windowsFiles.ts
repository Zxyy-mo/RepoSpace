import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import { windowsKoffi } from "./windowsKoffi.js";
import path from "node:path";

type Options = { privateOwner?: boolean; singleLink?: boolean; flags?: number; createParents?: boolean };

function bindings() {
  const ffi = windowsKoffi();
  const kernel = ffi.load("kernel32.dll");
  const adv = ffi.load("advapi32.dll");
  const open = kernel.func("intptr_t __stdcall CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr_t)");
  const close = kernel.func("int __stdcall CloseHandle(intptr_t)");
  const info = kernel.func("int __stdcall GetFileInformationByHandle(intptr_t, void *)");
  const infoEx = kernel.func("int __stdcall GetFileInformationByHandleEx(intptr_t, int, void *, uint32)");
  const error = kernel.func("uint32 __stdcall GetLastError()");
  const driveType = kernel.func("uint32 __stdcall GetDriveTypeW(str16)");
  const mkdir = kernel.func("int __stdcall CreateDirectoryW(str16, void *)");
  const volume = kernel.func("int __stdcall GetVolumeInformationW(str16, void *, uint32, void *, void *, void *, void *, uint32)");
  const finalPath = kernel.func("uint32 __stdcall GetFinalPathNameByHandleW(intptr_t, void *, uint32, uint32)");
  const read = kernel.func("int __stdcall ReadFile(intptr_t, void *, uint32, _Out_ uint32 *, void *)");
  const write = kernel.func("int __stdcall WriteFile(intptr_t, void *, uint32, _Out_ uint32 *, void *)");
  const flush = kernel.func("int __stdcall FlushFileBuffers(intptr_t)");
  const setInfo = kernel.func("int __stdcall SetFileInformationByHandle(intptr_t, int, void *, uint32)");
  const setSecurity = adv.func("int __stdcall SetKernelObjectSecurity(intptr_t, uint32, void *)");
  const free = kernel.func("void * __stdcall LocalFree(void *)");
  const security = adv.func("uint32 __stdcall GetSecurityInfo(intptr_t, int, uint32, _Out_ void **, void *, _Out_ void **, void *, _Out_ void **)");
  const control = adv.func("int __stdcall GetSecurityDescriptorControl(void *, _Out_ uint16 *, _Out_ uint32 *)");
  const getDacl = adv.func("int __stdcall GetSecurityDescriptorDacl(void *, _Out_ int *, _Out_ void **, _Out_ int *)");
  const setDacl = adv.func("uint32 __stdcall SetSecurityInfo(intptr_t, int, uint32, void *, void *, void *, void *)");
  const validAcl = adv.func("int __stdcall IsValidAcl(void *)");
  const getAce = adv.func("int __stdcall GetAce(void *, uint32, _Out_ void **)");
  const validSid = adv.func("int __stdcall IsValidSid(void *)");
  const stringify = adv.func("int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)");
  const tokenInfo = adv.func("int __stdcall GetTokenInformation(intptr_t, int, void *, uint32, _Out_ uint32 *)");
  const fromString = adv.func("int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32, _Out_ void **, void *)");

  // Convert individual binary SIDs, never the descriptor (which substitutes
  // machine/domain-relative aliases such as LA even for the process user).
  function sidString(pointer: bigint | null): string {
    const text = [null];
    if (!pointer || !validSid(pointer) || !stringify(pointer, text) || !text[0]) {
      throw new Error("Invalid Windows SID");
    }
    try { return ffi.decode.string16(text[0]); }
    finally { free(text[0]); }
  }

  // GetCurrentProcessToken() pseudo-handle, TokenUser. TOKEN_USER starts
  // with a PSID and the maximum binary SID is 68 bytes.
  const user = Buffer.alloc(128);
  if (!tokenInfo(-4, 1, user, user.length, [0])) throw new Error("Cannot determine the Windows service user SID");
  const sid = sidString(ffi.decode(user, "void *"));
  const privateSids = [sid, "S-1-5-32-544", "S-1-5-18"]; // user, Administrators and SYSTEM
  const trusted = new Set([
    ...privateSids,
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" // TrustedInstaller
  ]);
  const sd = [null];
  if (!fromString(`D:P(A;OICI;FA;;;${sid})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`, 1, sd, null)) {
    throw new Error("Cannot construct a private directory ACL");
  }
  const sa = ffi.struct({ length: "uint32", descriptor: "void *", inherit: "int" });
  const attributes = Buffer.alloc(ffi.sizeof(sa));
  ffi.encode(attributes, sa, { length: attributes.length, descriptor: sd[0], inherit: 0 });
  // One immutable descriptor per process, shared by all newly created directories.
  return { ffi, open, close, info, error, driveType, mkdir, free, security, validAcl, getAce, sidString, trusted, attributes,
    sid, privateSids, control, getDacl, setDacl, privateDescriptor: sd[0],
    volume, finalPath, read, write, flush, setInfo, setSecurity, infoEx };
}

let api: ReturnType<typeof bindings> | undefined;
function win() { return api ??= bindings(); }

export class WindowsAccessGrantError extends Error {
  constructor(readonly file: string) {
    super(`Windows state ACL grants access to another principal (${file}). Check Properties > Security for this path.`);
  }
}

function readAcl(handle: number | bigint, inspectProtection = false) {
  const w = win();
  const sd = [null], owner = [null], acl = [null];
  // SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
  // Owner, DACL and ACE pointers all borrow the returned descriptor.
  if (w.security(handle, 1, 5, owner, null, acl, null, sd)) throw new Error("Cannot read Windows owner/DACL");
  try {
    const ownerSid = w.sidString(owner[0]);
    if (!w.trusted.has(ownerSid) || !acl[0] || !w.validAcl(acl[0])) {
      throw new Error("Unsafe Windows state owner/DACL");
    }
    const count = w.ffi.decode(acl[0], 4, "uint16"); // ACL.AceCount
    if (!count) throw new Error("Empty Windows state DACL");
    const control = [0];
    if (inspectProtection && !w.control(sd[0], control, [0])) throw new Error("Cannot read Windows DACL protection");
    const entries = [];
    for (let i = 0; i < count; i++) {
      const ace: Array<bigint | null> = [null];
      if (!w.getAce(acl[0], i, ace) || !ace[0]) throw new Error("Invalid Windows state ACE");
      // Only ACCESS_ALLOWED_ACE and ACCESS_DENIED_ACE have this layout:
      // ACE_HEADER, ACCESS_MASK, then the variable-length SID.
      const header = Buffer.from(w.ffi.view(ace[0], 4));
      const type = header[0], flags = header[1], size = header.readUInt16LE(2);
      if ((type !== 0 && type !== 1) || size < 16) throw new Error("Unsupported Windows state ACE");
      const body = Buffer.from(w.ffi.view(ace[0], size));
      if (16 + 4 * body[9] > size) throw new Error("Truncated Windows state SID");
      const trustee = w.sidString(ace[0] + 8n);
      entries.push({ type, flags, trustee, mask: body.readUInt32LE(4) });
    }
    return { ownerSid, entries, protectedDacl: Boolean(control[0] & 0x1000) }; // SE_DACL_PROTECTED
  } finally {
    w.free(sd[0]);
  }
}

function checkAcl(handle: number | bigint, privateLeaf: boolean, file: string): void {
  const w = win();
  for (const { type, flags, trustee, mask } of readAcl(handle).entries) {
    if (type === 1 || w.trusted.has(trustee)) continue;
    if (!privateLeaf && (flags & 0x08)) continue; // INHERIT_ONLY_ACE
    // Ancestors may be listable and allow creation of siblings (e.g. C:\).
    // No other principal may replace a child, redirect this directory or change its ACL.
    const harmless = 0x80000000 | 0x20000000 | 0x1200af; // GENERIC_READ, GENERIC_EXECUTE, file rights
    if (privateLeaf || (mask & ~harmless)) throw new WindowsAccessGrantError(file);
  }
}

// Some tools add a read grant to a previously private profile directory.
// Only restore our exact protected template plus one explicit OI|CI R/RX grant.
// Never replace custom ACLs, deny entries, inherited permissions or write grants.
function restoreStudioAcl(handle: number | bigint, file: string): void {
  const w = win();
  const { ownerSid, entries, protectedDacl } = readAcl(handle, true);
  // Another Studio process may already have restored the directory.
  if (entries.every(e => e.type === 1 || w.trusted.has(e.trustee))) return;
  if (ownerSid !== w.sid || !protectedDacl || entries.length !== 4 ||
      !entries.every(e => e.type === 0 && e.flags === 3) ||
      !w.privateSids.every(sid => entries.some(e => e.trustee === sid && e.mask === 0x1f01ff)) ||
      !entries.some(e => !w.trusted.has(e.trustee) && (e.mask === 0x120089 || e.mask === 0x1200a9))) {
    throw new WindowsAccessGrantError(file);
  }
  const present = [0], dacl = [null];
  if (!w.getDacl(w.privateDescriptor, present, dacl, [0]) || !present[0] || !dacl[0] || !w.validAcl(dacl[0]) ||
      w.setDacl(handle, 1, 0x80000004, null, null, dacl[0], null)) { // SE_FILE_OBJECT, PROTECTED_DACL | DACL
    throw new Error(`Cannot restore private Windows permissions for ${file}`);
  }
  checkAcl(handle, true, file);
}

function segments(file: string) {
  const root = path.parse(file).root;
  const names = file.slice(root.length).split("\\").filter(Boolean);
  if (!/^[a-z]:\\$/i.test(root) || win().driveType(root) !== 3 || names.some(n =>
    /[:\x00-\x1f"<>|?*]|[. ]$|~\d/i.test(n) || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(n))) {
    throw new Error("A canonical path on a fixed local Windows drive is required");
  }
  return { root, names };
}

export function validateWindowsEditPath(file: string) {
  segments(file);
}

function pin(file: string, dir: boolean, acl: boolean, privateLeaf: boolean, singleLink = false,
  access = 0, share = dir ? 1 : 7) {
  const w = win();
  const h = w.open(path.toNamespacedPath(file), access | 0x80 | (acl ? 0x20000 : 0), share, null, 3, 0x02200000, 0);
  if (Number(h) === -1) {
    const code = w.error();
    throw Object.assign(new Error(`Cannot open Windows path (${code}): ${file}`), { code: code === 2 || code === 3 ? "ENOENT" : "EACCES" });
  }
  try {
    const meta = Buffer.alloc(52);
    if (!w.info(h, meta)) throw new Error("Cannot inspect open Windows path");
    const attr = meta.readUInt32LE();
    if ((attr & 0x440) || Boolean(attr & 0x10) !== dir || (singleLink && meta.readUInt32LE(40) !== 1)) {
      throw Object.assign(new Error("Windows reparse point, linked file or unexpected path type"), { code: "ELOOP" });
    }
    if (acl) checkAcl(h, privateLeaf, file);
    return { h, ino: (BigInt(meta.readUInt32LE(44)) << 32n) | BigInt(meta.readUInt32LE(48)), dev: BigInt(meta.readUInt32LE(28)),
      size: meta.readUInt32LE(32) * 0x100000000 + meta.readUInt32LE(36), attr };
  } catch (e) { w.close(h); throw e; }
}

function directories(directory: string, create: boolean, acl: boolean, prepareStudio = false) {
  const { root, names } = segments(directory);
  const w = win(), handles: Array<number | bigint> = [];
  const release = () => { for (const h of handles.reverse()) w.close(h); };
  try {
    let current = root;
    handles.push(pin(current, true, acl, acl && !names.length).h);
    for (const [i, name] of names.entries()) {
      current = path.join(current, name);
      if (create && !w.mkdir(path.toNamespacedPath(current), acl ? w.attributes : null) && w.error() !== 183) {
        throw new Error(`Cannot create secure Windows directory: ${current}`);
      }
      const privateLeaf = acl && i === names.length - 1;
      try {
        handles.push(pin(current, true, acl, privateLeaf).h);
      } catch (error) {
        if (!prepareStudio || !privateLeaf || !(error instanceof WindowsAccessGrantError)) throw error;
        // Re-open without following redirects and inspect the new handle before changing it.
        const { h } = pin(current, true, false, false, false, 0x60000); // READ_CONTROL | WRITE_DAC
        handles.push(h);
        restoreStudioAcl(h, current);
      }
    }
    return release;
  } catch (e) { release(); throw e; }
}

export function windowsDirectory(directory: string, create: boolean, acl: boolean): void {
  directories(directory, create, acl)();
}

export function ensureWindowsStudioDirectory(): void {
  directories(path.join(os.homedir(), ".repospace"), true, true, true)();
}

// The caller owns this lease until release(). Every ancestor is held without
// FILE_SHARE_DELETE or FILE_SHARE_WRITE, including during directory creation.
export function holdWindowsDirectory(directory: string, privateOwner = false) {
  return directories(directory, false, privateOwner);
}

export function checkWindowsEditRoot(directory: string): void {
  const lease = holdEditDirectory(directory);
  lease.release();
  // FILE_ADD_FILE and FILE_ADD_SUBDIRECTORY. Node's access(W_OK) alone does
  // not establish that the current Windows token can create workspace entries.
  win().close(pin(directory, true, false, false, false, 6).h);
  const name = Buffer.alloc(64);
  if (!win().volume(path.parse(directory).root, null, 0, null, null, null, name, name.length / 2) ||
      name.toString("utf16le").split("\0")[0] !== "NTFS") {
    throw new Error("Windows direct editing requires a local NTFS workspace.");
  }
}

function missing(e: unknown) { return (e as NodeJS.ErrnoException)?.code === "ENOENT"; }

// These primitives run synchronously with the parent directory lease held.
// Always check the handle's resolved name as well as rejecting DOS device names,
// alternate streams, 8.3 aliases, reparse points and hard links.
function checkEditName(file: string, h: number | bigint) {
  const expected = path.toNamespacedPath(file);
  const buffer = Buffer.alloc((expected.length + 1) * 2);
  const count = win().finalPath(h, buffer, buffer.length / 2, 0);
  if (!count || count >= buffer.length / 2 ||
      buffer.toString("utf16le", 0, count * 2).toUpperCase() !== expected.toUpperCase()) {
    throw Object.assign(new Error("Unexpected Windows path alias"), { code: "ELOOP" });
  }
}

export function holdEditDirectory(directory: string) {
  const release = holdWindowsDirectory(directory);
  try {
    const dir = pin(directory, true, false, false);
    try {
      checkEditName(directory, dir.h);
      return { release, id: [String(dir.dev), String(dir.ino)] as [string, string] };
    } finally { win().close(dir.h); }
  } catch (error) { release(); throw error; }
}

const DELETE_ACCESS = 0x10000;
const WRITE_DAC = 0x40000;

function removeHandle(h: number | bigint) {
  // FileDispositionInfo. Delete the checked object, never a reopened pathname.
  if (!win().setInfo(h, 4, Buffer.from([1]), 1)) throw new Error("Cannot remove Windows entry");
}

export function removeEmptyEditDirectory(directory: string, id: string) {
  const entry = pin(directory, true, false, false, false, DELETE_ACCESS);
  try {
    checkEditName(directory, entry.h);
    if (entry.dev + ":" + entry.ino !== id) throw new Error("Directory identity changed");
    removeHandle(entry.h);
  } finally { win().close(entry.h); }
}

export function removeEditStage(file: string, id: string) {
  const entry = pin(file, false, false, false, true, DELETE_ACCESS, 1);
  try {
    checkEditName(file, entry.h);
    if (entry.dev + ":" + entry.ino !== id) throw new Error("Stage identity changed");
    removeHandle(entry.h);
  } finally { win().close(entry.h); }
}

function readEditHandle(file: string, access: number, maxSize: number) {
  segments(file);
  const w = win();
  // FILE_READ_DATA, no write/delete sharing during verification.
  const entry = pin(file, false, false, false, true, access | 1, 1);
  try {
    checkEditName(file, entry.h);
    // FileStreamInfo. History covers only the unnamed stream. Never silently
    // discard Zone.Identifier, other named streams or NTFS encryption.
    const streams = Buffer.alloc(1024);
    if ((entry.attr & 0x4000) || !w.infoEx(entry.h, 7, streams, streams.length) ||
        streams.readUInt32LE(0) !== 0 || streams.toString("utf16le", 24, 24 + streams.readUInt32LE(4)) !== "::$DATA") {
      throw Object.assign(new Error("Unsupported Windows data stream"), { code: "ELOOP" });
    }
    if (entry.size > maxSize) throw Object.assign(new Error("File too large"), { code: "EFBIG" });
    const bytes = Buffer.alloc(entry.size);
    const read = [0];
    if (bytes.length && (!w.read(entry.h, bytes, bytes.length, read, null) || read[0] !== bytes.length)) {
      throw new Error("Cannot read Windows file");
    }
    return { ...entry, bytes };
  } catch (error) { w.close(entry.h); throw error; }
}

export function readEditFile(file: string, maxSize: number): Buffer {
  const entry = readEditHandle(file, 0, maxSize);
  try { return entry.bytes; } finally { win().close(entry.h); }
}

function renameEditHandle(handle: number | bigint, file: string, replace: boolean) {
  // FILE_RENAME_INFO has a pointer-sized RootDirectory after ReplaceIfExists.
  const bytes = Buffer.from(path.toNamespacedPath(file), "utf16le");
  const lengthOffset = 2 * win().ffi.sizeof("void *");
  const info = Buffer.alloc(lengthOffset + 4 + bytes.length + 2);
  info[0] = replace ? 1 : 0;
  info.writeUInt32LE(bytes.length, lengthOffset);
  bytes.copy(info, lengthOffset + 4);
  if (!win().setInfo(handle, 3, info, info.length)) {
    const code = win().error();
    throw Object.assign(new Error("Cannot publish Windows file (" + code + ")"), {
      code: code === 80 || code === 183 ? "EEXIST" : "EIO"
    });
  }
}

function copyEditDacl(source: number | bigint, target: number | bigint) {
  const w = win();
  const sd = [null], acl = [null];
  if (w.security(source, 1, 4, null, null, acl, null, sd)) throw new Error("Cannot read file permissions");
  try {
    if (!acl[0] || !w.validAcl(acl[0]) || !w.setSecurity(target, 4, sd[0])) throw new Error("Cannot preserve file permissions");
  } finally { w.free(sd[0]); }
}

// New files use CREATE_NEW staging and a no-clobber rename. Replacements
// inherit the previous file's DACL rather than widening access on publication.
export function publishEditFile(file: string, temporary: string, expected: Buffer | null, desired: Buffer | null,
  recordStage?: (id: string) => void) {
  const w = win();
  segments(file);
  segments(temporary);
  if (path.dirname(file) !== path.dirname(temporary)) throw new Error("Invalid staging directory");
  let stage: number | bigint | undefined;
  let published = false;
  try {
    if (desired) {
      // FILE_WRITE_DATA | DELETE, CREATE_NEW, FILE_FLAG_OPEN_REPARSE_POINT.
      const h = w.open(path.toNamespacedPath(temporary), 2 | DELETE_ACCESS | (expected ? WRITE_DAC : 0), 0,
        expected ? w.attributes : null, 1, 0x00200000, 0);
      if (Number(h) === -1) throw new Error("Cannot stage Windows file");
      stage = h;
      if (recordStage) {
        const meta = Buffer.alloc(52);
        if (!w.info(h, meta)) throw new Error("Cannot inspect Windows staging file");
        const ino = (BigInt(meta.readUInt32LE(44)) << 32n) | BigInt(meta.readUInt32LE(48));
        recordStage(meta.readUInt32LE(28) + ":" + ino);
      }
      const written = [0];
      if ((desired.length && (!w.write(stage, desired, desired.length, written, null) || written[0] !== desired.length)) ||
          !w.flush(stage)) throw new Error("Cannot write Windows file");
    }
    if (expected) {
      // Require write access to the original for a replacement. Do not retain
      // a handle across the rename: NTFS disallows it for FileRenameInfo.
      const current = readEditHandle(file, desired ? 0x20002 : DELETE_ACCESS, expected.length);
      try {
        if (!expected.equals(current.bytes)) throw Object.assign(new Error("Version changed"), { code: "ESTALE" });
        if (stage === undefined) removeHandle(current.h);
        else copyEditDacl(current.h, stage);
      } finally { w.close(current.h); }
    }
    if (stage !== undefined) renameEditHandle(stage, file, expected !== null);
    published = true;
  } finally {
    if (stage !== undefined) {
      try { if (!published) removeHandle(stage); } finally { w.close(stage); }
    }
  }
}

export function windowsSafeFile(file: string, options: Options): boolean {
  win(); // Initialization errors must propagate even for a missing path.
  try {
    segments(file);
    const release = directories(path.dirname(file), false, !!options.privateOwner);
    try { win().close(pin(file, false, !!options.privateOwner, !!options.privateOwner, options.singleLink).h); }
    finally { release(); }
    return true;
  } catch (e) { return missing(e); }
}

export async function windowsOpen(file: string, options: Options) {
  segments(file);
  const acl = !!options.privateOwner;
  const release = directories(path.dirname(file), !!options.createParents, acl);
  let leaf: ReturnType<typeof pin> | undefined;
  try {
    let flags = options.flags ?? constants.O_RDONLY;
    try { leaf = pin(file, false, acl, acl, options.singleLink); }
    catch (e) {
      if (!missing(e) || !(flags & constants.O_CREAT)) throw e;
      flags |= constants.O_EXCL;
    }
    const handle = await fs.open(file, flags & ~constants.O_TRUNC);
    try {
      leaf ??= pin(file, false, acl, acl, options.singleLink);
      const s = await handle.stat({ bigint: true });
      if (!s.isFile() || s.ino !== leaf.ino || s.dev !== leaf.dev || (options.singleLink && s.nlink !== 1n)) {
        throw new Error("Windows file identity changed while opening");
      }
      if (flags & constants.O_TRUNC) await handle.truncate();
      return handle;
    } catch (e) { await handle.close(); throw e; }
  } finally { if (leaf) win().close(leaf.h); release(); }
}
