import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
// Page and server text must not be read as workflow commands.
const escape = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

function stop(message) {
  console.log(`::error::${escape(message)}`);
  process.exit(1);
}

const key = input("api-key");
const urls = [...new Set(input("urls").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")))];
const country = input("country") || undefined;
const device = input("device") || undefined;
const dir = input("output-dir") || "uprock-pages";

// Forks don't get secrets, so the key is often empty there.
if (!key) stop("The api-key input is empty. Add your UpRock key as a repository secret and pass it in.");
// Checked here because fetch's own error would show the key.
if (!/^[!-~]+$/.test(key)) stop("The api-key input contains characters a key can't have.");
if (!urls.length) stop("The urls input has no pages.");

// git can change line endings between runs. That isn't a change to the page.
const unix = (text) => text.replace(/\r\n/g, "\n");

/** One file per page, country and device. The hash keeps apart addresses that read the same. */
function fileFor(url) {
  const hash = createHash("sha256").update(JSON.stringify([url, country, device])).digest("hex").slice(0, 8);
  const name = url.replace(/^https?:\/\//, "").replace(/[^a-z0-9.-]+/gi, "_").slice(0, 80);
  return join(dir, `${name}-${hash}.md`);
}

async function crawl(url) {
  const response = await fetch("https://edge.uprock.com/v1/crawl", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ url, country, device_type: device, timeout_sec: 90 }),
    signal: AbortSignal.timeout(105_000),
  });
  const page = (await response.json().catch(() => null)) ?? {};
  if (!response.ok) throw new Error(`UpRock ${response.status} ${page.code ?? ""}: ${page.error ?? "request failed"}`);
  // An error page is not the page's new content, so the saved file stays as it was.
  if (page.status_code >= 400) throw new Error(`the site answered ${page.status_code}`);
  if (!page.markdown?.trim()) throw new Error("the page came back empty");
  return unix(page.markdown).trimEnd() + "\n";
}

async function check(url) {
  const file = fileFor(url);
  try {
    const markdown = await crawl(url);
    const saved = await readFile(file, "utf8").then(unix, (e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (saved !== markdown) await writeFile(file, markdown);
    return { url, file, result: saved === null ? "new" : saved === markdown ? "same" : "changed" };
  } catch (e) {
    return { url, file: "", result: "failed", reason: e.cause?.message ?? e.message };
  }
}

await mkdir(dir, { recursive: true });
const pages = [];
const queue = [...urls];
// Three at a time.
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const page = await check(queue.shift());
      pages.push(page);
      const line = escape(`${page.result}: ${page.url}${page.reason ? ` (${page.reason})` : ""}`);
      console.log(page.result === "failed" ? `::error::${line}` : line);
    }
  }),
);

pages.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url));
const only = (result) => pages.filter((p) => p.result === result).map((p) => p.url);
const changed = only("changed");
const failed = only("failed");

const cell = (text) => text.replace(/[\r\n]+/g, " ").replace(/[\\|<`[!]/g, "\\$&");
const rows = pages.map((p) => `| ${cell(p.url)} | ${p.result} | ${cell(p.reason ?? p.file)} |`);
const summary = ["| Page | Result | File or reason |", "|---|---|---|", ...rows, ""].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
if (process.env.GITHUB_OUTPUT)
  await appendFile(process.env.GITHUB_OUTPUT, `changed=${JSON.stringify(changed)}\nfailed=${JSON.stringify(failed)}\n`);

if (failed.length || (changed.length && input("fail-on-change").toLowerCase() === "true")) process.exitCode = 1;
