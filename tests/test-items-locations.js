// Issue #22: Kanka 3.17 moved items from a single `location_id` to a `locations`
// array. This server never interprets entity fields, so the contract to keep is
// that request bodies and response records travel through untouched. Runs the
// real server over stdio against a local stub of the Kanka API.
import assert from "node:assert/strict";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, "..", "index.js");

const items = [
  { id: 1, name: "Sword", entry: "<p>Sharp</p>", entry_parsed: "<p>Sharp</p>", locations: [10, 11] },
  { id: 2, name: "Shield", entry: null, entry_parsed: null, locations: [] },
];

function startStub() {
  const received = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      received.push({ method: req.method, path: url.pathname, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.method === "GET" && url.pathname.endsWith("/items")) {
        res.end(JSON.stringify({ data: items, links: { next: null }, meta: { last_page: 1, total: 2 } }));
      } else if (req.method === "GET") {
        res.end(JSON.stringify({ data: items[0] }));
      } else {
        res.end(JSON.stringify({ data: { id: 3, ...body } }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, received, port: server.address().port }));
  });
}

async function run() {
  const stub = await startStub();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    cwd: join(__dirname, ".."),
    env: {
      ...process.env,
      KANKA_API_TOKEN: "test-token",
      KANKA_API_BASE: `http://127.0.0.1:${stub.port}/1.0`,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "items-locations-test", version: "1.0.0" }, { capabilities: {} });
  const timeout = setTimeout(() => {
    console.error("Items locations test timed out after 20s");
    process.exit(1);
  }, 20000);

  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: { campaignId: 1, ...args } });
    assert.ok(!result.isError, `${name} failed: ${result.content?.[0]?.text}`);
    return JSON.parse(result.content[0].text);
  };

  try {
    await client.connect(transport);

    const created = await call("create_item", { data: { name: "Axe", locations: [10, 12] } });
    assert.deepEqual(stub.received.at(-1).body, { name: "Axe", locations: [10, 12] });
    assert.deepEqual(created.data.locations, [10, 12]);

    await call("update_item", { id: 1, data: { locations: [11] } });
    const put = stub.received.at(-1);
    assert.equal(put.method, "PUT");
    assert.deepEqual(put.body, { locations: [11] });

    const got = await call("get_item", { id: 1 });
    assert.deepEqual(got.data.locations, [10, 11]);

    // Dropping entries must keep the locations array on every record.
    const listed = await call("list_items", { entries: false, entry_filter: "all" });
    assert.deepEqual(listed.data.map((i) => i.locations), [[10, 11], []]);
    assert.deepEqual(listed.data.map((i) => i.has_entry), [true, false]);

    const empty = await call("list_items", { entry_filter: "empty" });
    assert.deepEqual(empty.data.map((i) => i.id), [2]);

    console.log("Items locations pass-through tests passed");
  } finally {
    clearTimeout(timeout);
    await client.close().catch(() => {});
    stub.server.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
