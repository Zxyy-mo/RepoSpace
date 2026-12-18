#!/usr/bin/env node
import { bridgeHelp, runBridge } from "../bin/bridge.mjs";

const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
try {
  if (!args.length || (args.length === 1 && ["--help", "-h"].includes(args[0]))) {
    console.log(bridgeHelp);
  } else if (["ui", "studio"].includes(args[0])) {
    process.argv = [process.execPath, process.argv[1], ...args.slice(1)];
    await import("../dist/cli/studioServer.js");
  } else {
    await runBridge(args);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
