type ExportStatus = {
  safetyMode?: string;
  running: boolean;
  legacyBridge?: boolean;
  configSummary?: { authMode?: string };
  relayAuthMode?: string;
};

export function isStaticBearerToken(value: string | undefined): value is string {
  return Boolean(value && /^[A-Za-z0-9._~+\/-]+=*$/.test(value));
}

// A saved preset may differ from the process that is still serving requests.
export function canExportToExtension(mode: string, status: ExportStatus): boolean {
  return mode === "read-only-strict" &&
    status.safetyMode === "read-only-strict" &&
    status.running && !status.legacyBridge &&
    status.configSummary?.authMode === "static-bearer" &&
    status.relayAuthMode !== "oauth";
}
