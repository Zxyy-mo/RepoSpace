import { windowsKoffi } from "./windowsKoffi.js";

function bindings() {
  const ffi = windowsKoffi();
  const kernel = ffi.load("kernel32.dll");
  return {
    ffi,
    open: kernel.func("intptr_t __stdcall OpenProcess(uint32, int, uint32)"),
    close: kernel.func("int __stdcall CloseHandle(intptr_t)"),
    terminate: kernel.func("int __stdcall TerminateProcess(intptr_t, uint32)"),
    wait: kernel.func("uint32 __stdcall WaitForSingleObject(intptr_t, uint32)"),
    query: ffi.load("ntdll.dll").func("int32 __stdcall NtQueryInformationProcess(intptr_t, int, void *, uint32, _Out_ uint32 *)")
  };
}

let api: ReturnType<typeof bindings> | undefined;
function win() { return api ??= bindings(); }

export function windowsProcessCommand(pid: number): string | undefined {
  const w = win();
  const handle = w.open(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!handle) return;
  try {
    // ProcessCommandLineInformation returns a UNICODE_STRING followed by
    // its UTF-16 data. Both lengths are USHORTs, measured in bytes.
    const width = w.ffi.sizeof("void *");
    const buffer = Buffer.alloc(2 * width + 0x10000);
    const returned = [0];
    if (w.query(handle, 60, buffer, buffer.length, returned) !== 0 ||
        returned[0] < 2 * width || returned[0] > buffer.length) return;
    const length = buffer.readUInt16LE();
    const maximum = buffer.readUInt16LE(2);
    const offset = Number(BigInt(w.ffi.decode(buffer, width, "uintptr_t")) - w.ffi.address(buffer));
    if (!length || length % 2 || length > maximum || offset < 2 * width ||
        offset % 2 || offset + length > returned[0]) return;
    const command = buffer.toString("utf16le", offset, offset + length);
    return command.includes("\0") ? undefined : command;
  } finally {
    w.close(handle);
  }
}

// Hold the process object across the final ownership check and terminate
// through that same handle. A reused PID must never redirect the stop.
export function openWindowsStopTarget(pid: number) {
  const w = win();
  const handle = w.open(0x100001, 0, pid); // SYNCHRONIZE | PROCESS_TERMINATE
  if (!handle) return;
  return {
    terminate: () => Boolean(w.terminate(handle, 1)),
    exited: () => w.wait(handle, 0) === 0,
    close: () => w.close(handle)
  };
}
