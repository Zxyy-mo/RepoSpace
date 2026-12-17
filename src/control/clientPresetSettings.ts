const fullSettings = {
  toolProfile: "full",
  toolResultMode: "text-and-structured",
  sessionMode: "auto",
  maxReadBytes: 1048576,
  maxBatchReadBytes: 4194304,
  maxOutputBytes: 200000
} as const;

export const CLIENT_PRESET_SETTINGS = {
  "gemini-superassistant": {
    ...fullSettings,
    tunnel: "none",
    toolProfile: "compact",
    maxReadBytes: 65536,
    maxBatchReadBytes: 131072,
    maxOutputBytes: 65536
  },
  "gemini-devmode": { ...fullSettings, tunnel: "worker-relay" },
  "local-cli": { ...fullSettings, tunnel: "none" },
  chatgpt: { ...fullSettings, tunnel: "worker-relay" }
} as const;
