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
  public: { ...fullSettings, tunnel: "worker-relay" },
  "gemini-devmode": { ...fullSettings, tunnel: "worker-relay" },
  "local-cli": { ...fullSettings, tunnel: "none" },
  chatgpt: { ...fullSettings, tunnel: "worker-relay" }
} as const;

export function defaultsToOAuth(preset: keyof typeof CLIENT_PRESET_SETTINGS | undefined): boolean {
  return preset === "public" || preset === "gemini-devmode";
}

export function defaultClientOrigins(preset?: keyof typeof CLIENT_PRESET_SETTINGS): string[] {
  const common = ["https://chatgpt.com", "https://chat.openai.com", "https://gemini.google.com"];
  return preset === "public" ? [...common, "https://claude.ai", "https://app.devin.ai"] : common;
}

// Shared by the browser form and Studio's admin API. The Worker independently
// enforces its callback policy and compares the original URI on authorization.
export const MAX_STATIC_REDIRECT_URIS = 16;

export function isValidExactHttpsRedirectUri(value: string): boolean {
  if (value.length > 2048 || !/^https:\/\/[^/?@]+(?:[/?]|$)/i.test(value) || /[#\\\s*\u0000-\u001f\u007f]/.test(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
