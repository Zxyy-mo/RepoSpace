import { afterEach, expect, it, vi } from "vitest";

// Keep tests away from the real terminal, Wrangler, Cloudflare and secrets.
const { deploy, question, close } = vi.hoisted(() => ({
  deploy: vi.fn(), question: vi.fn(), close: vi.fn()
}));
vi.mock("../scripts/deploy_relay.mjs", () => ({ main: deploy }));
vi.mock("node:readline/promises", () => ({ createInterface: () => ({ question, close }) }));

const original = { argv: process.argv, exitCode: process.exitCode };
const streams = [process.stdin, process.stdout];
const tty = streams.map(stream => Object.getOwnPropertyDescriptor(stream, "isTTY"));
afterEach(() => {
  streams.forEach((stream, i) => {
    if (tty[i]) Object.defineProperty(stream, "isTTY", tty[i]!);
    else Reflect.deleteProperty(stream, "isTTY");
  });
  process.argv = original.argv;
  process.exitCode = original.exitCode;
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.resetModules();
});

async function run(answer: string, interactive = true) {
  for (const stream of streams) Object.defineProperty(stream, "isTTY", { configurable: true, value: interactive });
  process.argv = ["node", "relay-terminal.mjs", "--desktop-oauth", "--show-secrets"];
  vi.spyOn(console, "log").mockImplementation(() => {});
  question.mockResolvedValueOnce(answer);
  deploy.mockResolvedValueOnce(0);
  await import("../bin/relay-terminal.mjs");
}

it("never deploys without a terminal", async () => {
  await expect(run("y", false)).rejects.toThrow(/interactive terminal/);
  expect(deploy).not.toHaveBeenCalled();
});

it.each(["", "n"])("closes without deployment for %j", async answer => {
  await run(answer);
  expect(deploy).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("passes only the desktop callback option after confirmation", async () => {
  await run("y");
  expect(deploy).toHaveBeenCalledExactlyOnceWith(["--desktop-oauth"]);
  expect(close).toHaveBeenCalledTimes(2);
});
