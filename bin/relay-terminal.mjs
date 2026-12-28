import { createInterface } from "node:readline/promises";
import { main } from "../scripts/deploy_relay.mjs";

// Studio opens an interactive terminal. A browser request alone must never
// start a login, change a Worker, or disclose a credential.
const desktopOAuth = process.argv.includes("--desktop-oauth");
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  throw new Error("Open the deployment guide in an interactive terminal.");
}
const prompt = () => createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
const confirm = prompt();
console.log("RepoSpace · Cloudflare Worker Relay\n");
console.log("将由 Wrangler 检查 Cloudflare 登录状态，创建或更新 repospace-relay。已有密钥会保留。");
console.log("RepoSpace 不会列举账户域名。若有多个账户，请先核对当前 Wrangler 账户。");
if (desktopOAuth) console.log("此 Worker 的所有项目将允许桌面客户端使用本机 IP 回调。");
const answer = await confirm.question("继续部署？[y/N] ");
confirm.close();
if (/^y(es)?$/i.test(answer.trim())) {
  try {
    process.exitCode = await main(desktopOAuth ? ["--desktop-oauth"] : []);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  const done = prompt();
  await done.question("\n按回车关闭此窗口。");
  done.close();
}
