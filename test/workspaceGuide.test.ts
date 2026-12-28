import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberGuide, showGuideInitially, workspaceGuideStep } from "../studio/src/lib/workspaceGuide.js";
import type { WorkspaceSettings } from "../studio/src/lib/workspace.js";

function emptyWorkspace(): WorkspaceSettings {
  return {
    name: "Example",
    port: 8765,
    agentPaths: {},
    relayBaseUrl: "",
    relayProxyUrl: "",
    channels: [],
    members: []
  };
}

const project = {
  id: "sample",
  enabled: false,
  directEdit: false,
  sandbox: false,
  agents: [],
  channels: ["public", "extension", "local"]
} satisfies WorkspaceSettings["members"][number];

describe("Studio workspace guide", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("follows project, permission, relay, service and verification state without applying changes", () => {
    const draft = emptyWorkspace();
    const step = (needsRelay = false) => workspaceGuideStep(draft, false, true, needsRelay);
    expect(step()).toBe("add");
    draft.members.push({ ...project });
    expect(step()).toBe("access");
    draft.members[0].enabled = true;
    expect(step()).toBe("channel");
    draft.channels = ["public"];
    expect(step(true)).toBe("channel");
    expect(step()).toBe("start");
    expect(workspaceGuideStep(draft, true, false, false)).toBe("verify");
    expect(workspaceGuideStep(draft, true, true, false)).toBe("start");
    expect(workspaceGuideStep(draft, true, true, true)).toBe("channel");
    expect(draft.members[0].directEdit).toBe(false);
    expect(draft.relayBaseUrl).toBe("");
  });
  it("sends mismatched channels back to project permissions and supports non-public channels", () => {
    const draft = emptyWorkspace();
    draft.members.push({ ...project, enabled: true, channels: ["extension", "local"] });
    draft.channels = ["public"];
    expect(workspaceGuideStep(draft, true, true, false)).toBe("access");
    for (const channel of ["extension", "local"] as const) {
      draft.channels = [channel];
      expect(workspaceGuideStep(draft, false, false, false)).toBe("start");
      expect(workspaceGuideStep(draft, true, false, false)).toBe("verify");
    }
  });
  it("opens for an empty workspace, respects dismissal and stores no project metadata", () => {
    const draft = emptyWorkspace();
    const existing = { ...draft, members: [project] };
    const memory = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value)
    });
    expect(showGuideInitially(draft)).toBe(true);
    expect(showGuideInitially(existing)).toBe(false);
    rememberGuide(false);
    expect(showGuideInitially(draft)).toBe(false);
    rememberGuide(true);
    expect(showGuideInitially(existing)).toBe(true);
    expect(Array.from(memory.values())).toEqual(["open"]);
  });
  it("still works with unavailable browser storage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(showGuideInitially(emptyWorkspace())).toBe(true);
    expect(() => rememberGuide(false)).not.toThrow();
  });
});
