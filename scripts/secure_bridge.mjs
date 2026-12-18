#!/usr/bin/env -S node --
import { bridgeHelp, runBridge } from "../bin/bridge.mjs";

const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
try {
  if (!args.length || (args.length === 1 && ["--help", "-h"].includes(args[0]))) {
    console.log(bridgeHelp);
  } else if (["ui", "studio"].includes(args[0])) {
    const { runStudioCli } = await import("../dist/cli/studioServer.js");
    await runStudioCli(args.slice(1));
  } else {
    await runBridge(args);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
