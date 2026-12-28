import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const identifier = /^[a-f0-9]{32}$/i;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const cfOrigin = "https://api.cloudflare.com/client/v4";
const conflict = "该域名已有 DNS 记录或绑定了其他服务。请换一个空闲子域名，已有记录不会被覆盖。";

export class DomainError extends Error {}

export function normalizeCustomDomain(input) {
  const host = String(input ?? "")
    .trim()
    .toLowerCase();
  const labels = host.split(".");
  if (
    host.length > 253 ||
    labels.length < 2 ||
    !labels.every((part) => label.test(part)) ||
    !/^[a-z]/.test(labels.at(-1)) ||
    /(^|\.)(workers\.dev|localhost|local|internal)$/.test(host)
  ) {
    throw new DomainError(
      "请输入完整的自有域名（例如 workspace.dev.example.com），不要包含协议、路径、端口、通配符或 IP。"
    );
  }
  try {
    if (new URL("https://" + host).hostname !== host) throw new Error();
  } catch {
    throw new DomainError("域名格式无效，请检查拼写。");
  }
  return host;
}

// Separate the authenticated Cloudflare client from the unauthenticated TLS probe.
// Do not forward raw errors, headers, URLs from API results or response bodies to the terminal.
export function cloudflareClient(credentials, fetcher, readBytes) {
  let headers;
  if (["oauth", "api_token"].includes(credentials?.type) && credentials.token) {
    headers = { Authorization: "Bearer " + credentials.token };
  } else if (credentials?.type === "api_key" && credentials.key && credentials.email) {
    headers = { "X-Auth-Key": credentials.key, "X-Auth-Email": credentials.email };
  } else {
    throw new DomainError("无法取得 Wrangler 登录凭据，请重新登录 Cloudflare。");
  }

  return async (path, body, { optionalDnsRead = false } = {}) => {
    let response;
    let data;
    try {
      response = await fetcher(cfOrigin + path, {
        method: body ? "PUT" : "GET",
        headers: { ...headers, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(15000)
      });
      const bytes = await readBytes(response, 512 * 1024);
      try {
        data = JSON.parse(bytes.toString("utf8"));
      } catch {
        /* Handle HTTP status below. */
      }
    } catch {
      throw new DomainError("无法连接 Cloudflare API，请检查网络与代理后重试。");
    }
    const code = data?.errors?.[0]?.code;
    if (response.status === 409 || [100116, 100117, 100113].includes(code)) throw new DomainError(conflict);
    // Standard Wrangler OAuth may not include DNS Read. The single-domain attach
    // still checks conflicts atomically. Never request either override option.
    if (optionalDnsRead && response.status === 403 && data?.success === false) return null;
    if ([401, 403].includes(response.status)) {
      throw new DomainError("Cloudflare 拒绝访问。请检查登录账户、站点读取及 Workers 编辑权限。");
    }
    if (!response.ok || data?.success !== true || data.result == null) {
      const detail = Number.isInteger(code) ? "，错误码 " + code : "";
      throw new DomainError("Cloudflare 未确认请求（HTTP " + response.status + detail + "）。请检查域名状态及权限。");
    }
    return data.result;
  };
}

async function findZone(api, hostname, accountId) {
  if (accountId && !identifier.test(accountId)) throw new DomainError("CLOUDFLARE_ACCOUNT_ID 格式不正确。");
  // Match the most specific active zone, including delegated subzones. Never list the user's zones.
  const labels = hostname.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const filter = new URLSearchParams({ name, status: "active" });
    if (accountId) filter.set("account.id", accountId);
    const zones = await api("/zones?" + filter);
    if (!Array.isArray(zones)) throw new DomainError("无法确认 Cloudflare 站点。");
    if (!zones.length) continue;
    const [zone] = zones;
    if (
      zones.length !== 1 ||
      zone?.name !== name ||
      zone.status !== "active" ||
      !identifier.test(zone.id) ||
      !identifier.test(zone.account?.id) ||
      (accountId && zone.account.id !== accountId)
    ) {
      throw new DomainError("无法唯一确认域名所属账户。请核对站点或设置 CLOUDFLARE_ACCOUNT_ID。");
    }
    return zone;
  }
  throw new DomainError("当前 Cloudflare 账户下没有匹配的已启用站点，请检查拼写、域名托管和账户权限。");
}

function checkBinding(domain, plan) {
  if (
    domain?.hostname !== plan.hostname ||
    domain.service !== plan.service ||
    domain.zone_id !== plan.zoneId ||
    (domain.environment && domain.environment !== "production") ||
    domain.enabled === false
  ) {
    throw new DomainError(conflict);
  }
}

async function existingBinding(api, plan) {
  const result = await api(plan.path + "?hostname=" + plan.hostname);
  if (!Array.isArray(result) || result.length > 1) throw new DomainError("无法确认域名的唯一绑定。");
  if (!result.length) return false;
  checkBinding(result[0], plan);
  return true;
}

async function checkDns(api, { zoneId, hostname }, optionalDnsRead) {
  const dns = await api("/zones/" + zoneId + "/dns_records?name=" + hostname + "&per_page=1", undefined, {
    optionalDnsRead
  });
  if (dns === null && optionalDnsRead) return false;
  if (!Array.isArray(dns) || dns.length) throw new DomainError(conflict);
  return true;
}

export async function prepareDomain(api, host, service, accountId) {
  const hostname = normalizeCustomDomain(host);
  const zone = await findZone(api, hostname, accountId);
  const plan = {
    hostname,
    service,
    zoneName: zone.name,
    zoneId: zone.id,
    accountId: zone.account.id,
    path: "/accounts/" + zone.account.id + "/workers/domains"
  };
  if (await existingBinding(api, plan)) return { ...plan, existing: true };
  return { ...plan, existing: false, dnsChecked: await checkDns(api, plan, true) };
}

export async function bindDomain(api, plan) {
  if (await existingBinding(api, plan)) return;
  if (plan.existing) throw new DomainError("原绑定已变更，请重新确认。");
  if (plan.dnsChecked) await checkDns(api, plan, false);
  // One additive PUT. Never deploy a "routes" array: Wrangler can replace the
  // entire domain set and opt into DNS/origin overrides when stdout is piped.
  const attached = await api(plan.path, {
    hostname: plan.hostname,
    service: plan.service,
    zone_id: plan.zoneId,
    enabled: true
  });
  checkBinding(attached, plan);
}

export async function waitForRelay(origin, deploymentId, fetcher, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const response = await fetcher(origin + "/healthz", {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now())))
      });
      await response.body?.cancel();
      if (response.status === 200 && response.headers.get("x-repospace-deployment") === deploymentId) return;
    } catch {
      /* DNS and TLS can take time to propagate. */
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(3000, remaining));
  } while (Date.now() < deadline);
  throw new DomainError("HTTPS 验证超时，DNS 或证书可能仍在生效。请稍后重试，或检查是否有其他路由拦截 /healthz。");
}

export async function chooseHostname(ask) {
  for (;;) {
    const choice = (
      await ask("\n选择中继地址  [1] 默认 workers.dev  [2] 自动绑定自定义域名  [3] 取消部署  (默认 1): ")
    ).trim();
    if (!choice || choice === "1") return undefined;
    if (choice === "3") return null;
    if (choice !== "2") continue;
    for (;;) {
      const input = await promptHostname(ask);
      try {
        return normalizeCustomDomain(input);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        const next = (
          await ask(error.message + "\n [1] 重新输入域名  [2] 改用 workers.dev  [3] 取消  (默认取消): ")
        ).trim();
        if (next === "2") return undefined;
        if (next !== "1") return null;
      }
    }
  }
}

async function promptHostname(ask) {
  return (
    await ask("仅查询所填域名的所属站点、绑定和 DNS 记录。请输入完整域名（如 workspace.dev.example.com）: ")
  ).trim();
}

// Publish only once. A retry after deployment cannot switch accounts, redeploy,
// rotate credentials or remove a binding which may still be provisioning.
export async function deployWithDomain({
  hostname,
  service,
  accountId,
  ask,
  connect,
  publish,
  log,
  verify = waitForRelay
}) {
  const deploymentId = randomBytes(16).toString("hex");
  let deployed = false;
  let fallback;
  let publishedAccount = accountId;
  let probe;
  let useFallback = false;
  while (true) {
    let plan;
    let client;
    try {
      if (useFallback) {
        useFallback = false;
        log("正在验证备用地址 " + fallback);
        await verify(fallback, deploymentId, probe);
        return fallback;
      }
      hostname = normalizeCustomDomain(hostname);
      client = await connect();
      plan = await prepareDomain(client.api, hostname, service, publishedAccount);
      if (plan.existing) {
        log("该域名已绑定到目标 Worker，将复用原绑定。");
      } else {
        if (!plan.dnsChecked) log("缺少 DNS 读取权限，将由 Cloudflare 在绑定时检查冲突。");
        log("Cloudflare 将创建 DNS 记录和 HTTPS 证书。域名可能出现在公开证书日志中，不会覆盖已有记录。");
      }
      log("站点 " + plan.zoneName + " · 账户尾号 " + plan.accountId.slice(-6) + " · " + hostname + " → " + service);
      if (
        ask &&
        !/^y(es)?$/i.test((await ask(deployed ? "确认使用此域名？[y/N] " : "确认部署并使用此域名？[y/N] ")).trim())
      ) {
        throw new DomainError("未确认此域名。");
      }
      if (!deployed) {
        publishedAccount = plan.accountId;
        probe = client.fetcher;
        fallback = await publish({ accountId: publishedAccount, deploymentId });
        deployed = true;
      }
      await bindDomain(client.api, plan);
      const origin = "https://" + hostname;
      log("已绑定 " + origin + "，正在验证 DNS、HTTPS 证书和本次部署（最长 90 秒）…");
      await verify(origin, deploymentId, client.fetcher);
      log("自定义域名验证通过。");
      return origin;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      const status = deployed ? "Worker 已部署，已有或正在生效的绑定会保留。尚未更新密钥。" : "尚未部署。";
      if (!ask) throw new Error(error.message + " " + status);
      log(error.message + " " + status);
      const canFallback = !deployed || !!fallback;
      const menu =
        " [1] 重新输入域名" +
        (canFallback ? "  [2] 改用 workers.dev" : "") +
        "  [3] 取消" +
        (deployed ? "  [4] 重试当前域名" : "");
      const choice = (await ask(menu + "  (默认取消): ")).trim();
      if (choice === "1") {
        hostname = await promptHostname(ask);
        continue;
      }
      if (choice === "4" && deployed) continue;
      if (choice === "2" && canFallback) {
        if (!deployed) return publish();
        useFallback = true;
        continue;
      }
      return null;
    }
  }
}
