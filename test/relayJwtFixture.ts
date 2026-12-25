import crypto from "node:crypto";

type TestSigningKey = {
  kid: string;
  privateKey: crypto.KeyObject;
  publicJwk: {
    kty: "EC";
    crv: "P-256";
    x: string;
    y: string;
    kid: string;
    alg: "ES256";
    use: "sig";
  };
};

export function generateTestEs256Key(kid = "es256-test-1"): TestSigningKey {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  if (!jwk.x || !jwk.y) throw new Error("Failed to export EC public JWK");
  return {
    kid,
    privateKey,
    publicJwk: {
      kty: "EC",
      crv: "P-256",
      x: jwk.x,
      y: jwk.y,
      kid,
      alg: "ES256",
      use: "sig"
    }
  };
}

export function signTestJwt(
  key: TestSigningKey,
  claims: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {}
): string {
  const header = {
    alg: "ES256",
    typ: "at+jwt",
    kid: key.kid,
    ...headerOverrides
  };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.sign(
    "sha256",
    Buffer.from(signingInput, "ascii"),
    { key: key.privateKey, dsaEncoding: "ieee-p1363" }
  );
  return `${signingInput}.${signature.toString("base64url")}`;
}

export function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://relay.example.com/oauth/c/proj-alpha",
    sub: "owner",
    aud: "https://relay.example.com/mcp/proj-alpha",
    cid: "proj-alpha",
    gen: "gen-1",
    gid: "grant-1",
    client_id: "dcr_client_1",
    scope: "mcp",
    token_use: "access",
    iat: now - 5,
    exp: now + 900,
    jti: "jti-1",
    ...overrides
  };
}
