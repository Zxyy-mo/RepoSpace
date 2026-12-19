import { execFileSync } from "node:child_process";
import path from "node:path";
import type { TestProject } from "vitest/node";

export function setup(project: TestProject) {
  // Bridge and Studio spawn Node from dist. Never rewrite it while parallel tests are importing it.
  const root = project.config.root;
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  function build() {
    execFileSync(process.execPath, [tsc, "-p", root], { stdio: "inherit" });
  }
  build();
  project.onTestsRerun(build);
}
