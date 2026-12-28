import { describe, expect, it, vi } from "vitest";
import { readBoundedResponseBytes } from "../src/net/boundedResponse.js";
import {
  chooseHostname,
  normalizeCustomDomain,
  cloudflareClient,
  prepareDomain,
  deployWithDomain,
  waitForRelay,
  DomainError
} from "../scripts/relay_domain.mjs";
import { offerStudioAddress, parseRelayDeployArgs } from "../scripts/deploy_relay.mjs";

const accountId = "a".repeat(32);
const zoneId = "b".repeat(32);
const service = "repospace-relay";
const hostname = "workspace.dev.example.com";
const fallback = "https://repospace-relay.example.workers.dev";
const token = "test-cf-token-not-for-probes";
const cf = "https://api.cloudflare.com/client/v4";
const zone = { id: zoneId, name: "example.com", status: "active", account: { id: accountId } };
const binding = { zone_id: zoneId, service, hostname, enabled: true, environment: "production" };
const ok = (result: unknown) => Response.json({ success: true, result });
const failure = (status: number, code = 10000) =>
  Response.json({ success: false, errors: [{ code, message: token }] }, { status });
function replies(...choices: string[]) {
  return vi.fn(async () => {
    if (!choices.length) throw new Error("unexpected prompt");
    return choices.shift()!;
  });
}

function fixture() {
  const log = vi.fn();
  let marker = "";
  const publish = vi.fn(async (target?: { deploymentId: string }) => {
    marker = target?.deploymentId ?? "";
    return fallback;
  });
  const bindings = new Map<string, typeof binding>();
  const settings = { noZone: false, dnsConflict: false, dnsForbidden: false, wrongMarker: false, refuseWrite: false };
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    if (!url.startsWith(cf + "/")) {
      const id = settings.wrongMarker && !url.startsWith(fallback) ? "wrong" : marker;
      return new Response("ok", { headers: { "X-RepoSpace-Deployment": id } });
    }
    if (parsed.pathname === "/client/v4/zones") {
      return ok(!settings.noZone && parsed.searchParams.get("name") === zone.name ? [zone] : []);
    }
    if (parsed.pathname === "/client/v4/zones/" + zoneId + "/dns_records")
      return settings.dnsForbidden ? failure(403) : ok(settings.dnsConflict ? [{ name: hostname }] : []);
    if (parsed.pathname === "/client/v4/accounts/" + accountId + "/workers/domains") {
      if (init.method === "PUT") {
        if (settings.refuseWrite) return failure(409, 100116);
        const value = JSON.parse(String(init.body));
        bindings.set(value.hostname, value);
        return ok(value);
      }
      const record = bindings.get(parsed.searchParams.get("hostname") ?? "");
      return ok(record ? [record] : []);
    }
    return failure(404);
  });
  const api = cloudflareClient({ type: "oauth", token }, fetcher, readBoundedResponseBytes);
  const connect = vi.fn(async () => ({ api, fetcher }));
  const verify = (origin: string, id: string) => waitForRelay(origin, id, fetcher, 0);
  const options = { hostname, service, publish, connect, verify, log };
  const writes = () => fetcher.mock.calls.filter(([, init]) => init.method === "PUT");
  return { settings, options, connect, publish, fetcher, writes, bindings, api, log };
}

describe("Worker custom domains", () => {
  it("defaults to workers.dev and supports cancellation or explicit custom-domain selection", async () => {
    expect(await chooseHostname(replies(""))).toBeUndefined();
    expect(await chooseHostname(replies("3"))).toBeNull();
    expect(await chooseHostname(replies("2", "https://invalid", "2"))).toBeUndefined();
    expect(await chooseHostname(replies("2", "", ""))).toBeNull();
    expect(await chooseHostname(replies("2", "bad", "1", hostname.toUpperCase()))).toBe(hostname);
    expect(await chooseHostname(replies("invalid", "2", hostname))).toBe(hostname);
    expect(parseRelayDeployArgs(["--custom-domain=" + hostname.toUpperCase(), "--yes"])).toMatchObject({
      customDomain: hostname,
      yes: true
    });
    expect(() =>
      parseRelayDeployArgs(["--public-origin", "https://one.example.com", "--custom-domain", hostname])
    ).toThrow(/cannot be used together/);
  });
  it.each([
    "",
    "localhost",
    "foo",
    "127.0.0.1",
    "*.example.com",
    "name@host.com",
    "https://foo.test",
    "example.com/",
    "example.com:443",
    "foo..com",
    "-.example.com",
    "foo.local",
    "a.workers.dev",
    "a".repeat(64) + ".test",
    "a.b\n.test",
    "a.test?bad",
    "a.test#bad"
  ])("rejects %j before asking for credentials", async (input) => {
    expect(() => normalizeCustomDomain(input)).toThrow();
    const f = fixture();
    await expect(deployWithDomain({ ...f.options, hostname: input })).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.publish).not.toHaveBeenCalled();
  });
  it("only looks up exact zone names, DNS and domain; adds a single host, then checks this deployment without credentials", async () => {
    const f = fixture();
    const origin = await deployWithDomain({ ...f.options, ask: replies("y") });
    expect(origin).toBe("https://" + hostname);
    expect(f.publish).toHaveBeenCalledExactlyOnceWith({
      accountId,
      deploymentId: expect.stringMatching(/^[a-f0-9]{32}$/)
    });
    const calls = f.fetcher.mock.calls;
    expect(
      calls.filter(([url]) => url.includes("/zones?")).map(([url]) => new URL(url).searchParams.get("name"))
    ).toEqual([hostname, "dev.example.com", "example.com"]);
    expect(calls.find(([url]) => url.includes("dns_records"))?.[0]).toContain("name=" + hostname);
    for (const [url, init] of calls.slice(0, -1)) {
      expect(url.startsWith(cf + "/")).toBe(true);
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + token);
      if (url.includes("/domains") && init.method === "GET")
        expect(new URL(url).searchParams.get("hostname")).toBe(hostname);
    }
    expect(f.writes()).toHaveLength(1);
    expect(JSON.parse(String(f.writes()[0][1].body))).toEqual({ hostname, service, zone_id: zoneId, enabled: true });
    const [probe, init] = calls.at(-1)!;
    expect(probe).toBe(origin + "/healthz");
    expect(init.redirect).toBe("error");
    expect(init.headers).toBeUndefined();
    expect(JSON.stringify(f.log.mock.calls)).not.toContain(token);
  });
  it("reuses existing active bindings and preserves other hostnames", async () => {
    const f = fixture();
    f.bindings.set(hostname, binding);
    f.bindings.set("other.example.com", { ...binding, hostname: "other.example.com" });
    expect(await deployWithDomain(f.options)).toBe("https://" + hostname);
    expect(f.writes()).toEqual([]);
    expect(f.bindings.size).toBe(2);
  });
  it("rejects unrelated, disabled and conflicting bindings, unavailable zones and occupied DNS before publishing", async () => {
    for (const changes of [
      { service: "other" },
      { zone_id: "different" },
      { enabled: false },
      { hostname: "different.example.com" }
    ]) {
      const f = fixture();
      f.bindings.set(hostname, { ...binding, ...changes });
      await expect(deployWithDomain(f.options)).rejects.toThrow(/不会被覆盖/);
      expect(f.publish).not.toHaveBeenCalled();
    }
    for (const key of ["dnsConflict", "noZone"] as const) {
      const f = fixture();
      f.settings[key] = true;
      await expect(deployWithDomain(f.options)).rejects.toThrow(/尚未部署/);
      expect(f.publish).not.toHaveBeenCalled();
    }
    const f = fixture();
    await expect(prepareDomain(f.api, hostname, service, "d".repeat(32))).rejects.toThrow(/账户/);
  });
  it("allows retry, fallback and cancellation without unexpected deployment", async () => {
    const f = fixture();
    expect(await deployWithDomain({ ...f.options, hostname: "bad", ask: replies("1", hostname, "y") })).toBe(
      "https://" + hostname
    );
    const second = fixture();
    expect(await deployWithDomain({ ...second.options, ask: replies("n", "3") })).toBeNull();
    expect(second.publish).not.toHaveBeenCalled();
    const third = fixture();
    third.settings.noZone = true;
    expect(await deployWithDomain({ ...third.options, ask: replies("2") })).toBe(fallback);
    expect(third.publish.mock.calls).toEqual([[]]);
    expect(third.writes()).toHaveLength(0);
  });
  it("never overwrites a domain that became occupied after confirmation", async () => {
    const f = fixture();
    f.publish.mockImplementationOnce(async () => {
      f.bindings.set(hostname, { ...binding, service: "other" });
      return fallback;
    });
    await expect(deployWithDomain(f.options)).rejects.toThrow(/已部署/);
    expect(f.writes()).toHaveLength(0);
  });
  it("stops before the write if DNS changes or DNS read access is revoked during deployment", async () => {
    for (const key of ["dnsConflict", "dnsForbidden"] as const) {
      const f = fixture();
      f.publish.mockImplementationOnce(async () => {
        f.settings[key] = true;
        return fallback;
      });
      await expect(deployWithDomain(f.options)).rejects.toThrow(/已部署/);
      expect(f.writes()).toHaveLength(0);
    }
  });
  it("leaves conflict enforcement to the single-host API when DNS read is unavailable; never forces overrides", async () => {
    const f = fixture();
    f.settings.dnsForbidden = true;
    f.settings.refuseWrite = true;
    expect(await deployWithDomain({ ...f.options, ask: replies("yes", "2") })).toBe(fallback);
    expect(f.writes()).toHaveLength(1);
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.log.mock.calls)).not.toContain(token);
    expect(f.fetcher.mock.calls.at(-1)?.[0]).toBe(fallback + "/healthz");
  });
  it("retries certificate validation without publishing or writing the domain again", async () => {
    const f = fixture();
    const verify = vi.fn(f.options.verify).mockRejectedValueOnce(new DomainError("等待证书"));
    expect(await deployWithDomain({ ...f.options, ask: replies("y", "4", "y"), verify })).toBe("https://" + hostname);
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(f.writes()).toHaveLength(1);
    expect(verify).toHaveBeenCalledTimes(2);
  });
  it("never accepts a generic health page, and retains a pending binding on cancel or fallback", async () => {
    const f = fixture();
    f.settings.wrongMarker = true;
    await expect(deployWithDomain(f.options)).rejects.toThrow(/HTTPS 验证超时/);
    expect(await deployWithDomain({ ...f.options, ask: replies("y", "3") })).toBeNull();
    expect(f.bindings.has(hostname)).toBe(true);
    expect(await deployWithDomain({ ...f.options, ask: replies("y", "2") })).toBe(fallback);
    expect(f.writes()).toHaveLength(1);
  });
  it("can correct the hostname after publication and a fallback failure without changing accounts", async () => {
    const f = fixture();
    const another = "new.example.com";
    const verify = vi
      .fn(f.options.verify)
      .mockRejectedValueOnce(new DomainError("pending certificate"))
      .mockRejectedValueOnce(new DomainError("fallback not ready"));
    const result = await deployWithDomain({ ...f.options, ask: replies("y", "2", "1", another, "y"), verify });
    expect(result).toBe("https://" + another);
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(f.bindings.has(hostname)).toBe(true);
    expect(f.bindings.has(another)).toBe(true);
    const query = f.fetcher.mock.calls.find(([url]) => url.includes("name=" + another))?.[0] ?? "";
    expect(new URL(query).searchParams.get("account.id")).toBe(accountId);
  });
  it("never forwards secrets from API or network errors to output", async () => {
    for (const fetcher of [
      async () => failure(403),
      async () => new Response(token),
      async () => {
        throw new Error(token);
      }
    ]) {
      const api = cloudflareClient({ type: "api_token", token }, fetcher, readBoundedResponseBytes);
      await expect(prepareDomain(api, hostname, service)).rejects.not.toThrow(token);
    }
  });
  it("remembers a verified origin only after confirmation without moving secrets", async () => {
    const save = vi.fn();
    const origin = "https://" + hostname;
    expect(await offerStudioAddress({ question: replies("n") }, origin, save)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(await offerStudioAddress({ question: replies("") }, origin, save)).toBe(true);
    expect(save).toHaveBeenCalledExactlyOnceWith({ action: "remember", origin });
  });
});
