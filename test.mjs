// Runs the action against a stand-in for the API: node --test
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const mock = `globalThis.fetch = async (_, { body }) => {
  const { url } = JSON.parse(body);
  const [status, page] = JSON.parse(process.env.PAGES)[url];
  return new Response(typeof page === "string" ? page : JSON.stringify(page), { status });
};`;
const ok = (markdown, status_code = 200) => [200, { markdown, status_code }];

async function run(cwd, pages, inputs = {}) {
  const env = { PATH: process.env.PATH, PAGES: JSON.stringify(pages), GITHUB_OUTPUT: join(cwd, "out"), GITHUB_STEP_SUMMARY: join(cwd, "summary") };
  const all = { "api-key": "k", urls: Object.keys(pages).join("\n"), ...inputs };
  for (const [name, value] of Object.entries(all)) env[`INPUT_${name.toUpperCase()}`] = value;
  await writeFile(env.GITHUB_OUTPUT, "");
  const args = ["--import", `data:text/javascript,${encodeURIComponent(mock)}`, join(import.meta.dirname, "index.mjs")];
  const { code = 0, stdout } = await promisify(execFile)("node", args, { cwd, env }).catch((e) => e);
  const out = Object.fromEntries((await readFile(env.GITHUB_OUTPUT, "utf8")).split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s)));
  return { code, stdout, out };
}
const folder = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "crawl-action-"));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
};
const u = "https://a.test/p";

test("new, same, then changed", async (t) => {
  const cwd = await folder(t);
  assert.match((await run(cwd, { [u]: ok("one") })).stdout, /^new: /);
  assert.match((await run(cwd, { [u]: ok("one") })).stdout, /^same: /);
  const [file] = await readdir(join(cwd, "uprock-pages"));
  await writeFile(join(cwd, "uprock-pages", file), "one\r\n");
  assert.match((await run(cwd, { [u]: ok("one") })).stdout, /^same: /);
  const changed = await run(cwd, { [u]: ok("two") });
  assert.deepEqual([changed.code, changed.out.changed], [0, JSON.stringify([u])]);
  assert.equal((await run(cwd, { [u]: ok("three") }, { "fail-on-change": "True" })).code, 1);
});

test("a failed page fails the run and keeps the saved file", async (t) => {
  const cwd = await folder(t);
  await run(cwd, { [u]: ok("one") });
  for (const bad of [ok("down", 503), ok(""), ok(" \n"), [502, null], [502, { code: "CRAWL_FAILED", error: "x" }], [502, "<html>"]]) {
    const r = await run(cwd, { [u]: bad });
    assert.deepEqual([r.code, r.out.failed], [1, JSON.stringify([u])]);
  }
  assert.match((await run(cwd, { [u]: ok("one") })).stdout, /^same: /);
});

test("addresses and countries that read the same get their own files", async (t) => {
  const cwd = await folder(t);
  const pages = { "https://a.test/?q=1": ok("1"), "https://a.test/&q=1": ok("2") };
  await run(cwd, pages);
  await run(cwd, pages, { country: "DE" });
  assert.equal((await readdir(join(cwd, "uprock-pages"))).length, 4);
});

test("server text can't add workflow commands or markdown", async (t) => {
  const cwd = await folder(t);
  const { stdout } = await run(cwd, { [u]: [502, { error: "x\n::set-output name=a::b ![i](https://b.test)" }] });
  assert.equal(stdout.trim().split("\n").length, 1);
  assert.match(await readFile(join(cwd, "summary"), "utf8"), /\\!\\\[i\]/);
});

test("missing or broken inputs stop early, without showing the key", async (t) => {
  const cwd = await folder(t);
  assert.match((await run(cwd, {}, { "api-key": "" , urls: u })).stdout, /api-key input is empty/);
  const { stdout } = await run(cwd, {}, { "api-key": "sec\nret", urls: u });
  assert.equal(stdout, "::error::The api-key input contains characters a key can't have.\n");
  assert.match((await run(cwd, {}, { urls: "# none\n\n" })).stdout, /no pages/);
});
