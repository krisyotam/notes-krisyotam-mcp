import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import tls from "node:tls";
import { test } from "node:test";
import postgres from "postgres";
import { MockAgent } from "undici";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { strictTlsOptions } from "../lib/tls-policy.mjs";
import { databaseOptions } from "../lib/database-policy.mjs";
import { createMcpHttpClient, guardedFetch } from "../scripts/mcp-fetch.mjs";

// Constructors get explicit synthetic credentials and in-memory transports.
// The test process also runs without ambient PG settings or password files.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("PG")) delete process.env[name];
}
process.env.PGUSER = "fixture";
process.env.PGDATABASE = "fixture";
process.env.PGHOST = "db.invalid";
process.env.PGPASSWORD = "synthetic-unused";
process.env.PGPASSFILE = "/nonexistent/pqc-fixture-passfile";

const dbUrl = "postgres://fixture:synthetic%40password@db.invalid/fixture";

test("strict TLS capability and credential-free unsupported-runtime failure", (t) => {
  const policy = strictTlsOptions();
  assert.equal(policy.minVersion, "TLSv1.3");
  assert.equal(policy.maxVersion, "TLSv1.3");
  assert.equal(policy.ecdhCurve, "X25519MLKEM768");
  assert.equal(policy.rejectUnauthorized, true);
  const stub = t.mock.method(tls, "createSecureContext", () => { throw Error("fixture"); });
  syncBuiltinESMExports();
  try {
    assert.throws(() => databaseOptions(dbUrl, "fixture"), /X25519MLKEM768 is required/);
    assert.throws(() => createMcpHttpClient(new URL("https://mcp.invalid")), /X25519MLKEM768 is required/);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

test("database credential precedence, file guard and pool/query compatibility", async () => {
  assert.equal(databaseOptions(dbUrl, "fallback").password(), "synthetic@password");
  assert.equal(databaseOptions("postgres://fixture@db.invalid/fixture", "fallback").password(), "fallback");
  assert.equal(databaseOptions("postgres://fixture@db.invalid/fixture", "").password(), "");
  assert.equal(databaseOptions("postgres://fixture:p@ss@db.invalid,db2.invalid/fixture", "").password(), "p@ss");
  assert.equal(databaseOptions("postgres://fixture:p%ZZ@db.invalid/fixture", "").password(), "p%ZZ");
  for (const param of ["sslkey", "sslcert", "sslrootcert"]) {
    assert.throws(() => databaseOptions(`${dbUrl}?${param}=%2Fnonexistent%2Ffixture`, ""), /separate trust\/credential migration/);
  }
  const sql = postgres(`${dbUrl}?sslmode=disable&require_auth=md5`, {
    ...databaseOptions(dbUrl, ""),
    socket: async () => { throw Error("No fixture connection expected"); },
  });
  try {
    assert.equal(sql.options.ssl.rejectUnauthorized, true);
    assert.equal(sql.options.require_auth, "!md5");
    assert.equal(sql.options.pass(), "synthetic@password");
    assert.equal(sql.options.infer, true);
    assert.ok(Number.isNaN(sql.options.types.date.parse("infinity").getTime()), "v3 date parsing retained");
    assert.equal(sql.options.types.date.serialize(new Date("2026-01-01T00:00:00Z")), "2026-01-01T00:00:00.000Z");
    assert.equal(sql.options.max, 1);
    assert.equal(sql.options.idle_timeout, 20);
    assert.equal(sql.options.connect_timeout, 10);
    // Both query APIs used by the route remain lazy, with no socket activity.
    assert.ok(sql`select ${"fixture"}::text`);
    assert.ok(sql.unsafe("select $1::text", ["fixture"]));
  } finally {
    await sql.end();
  }
});

class MemorySocket extends EventEmitter {
  writes = [];
  write(data) {
    this.writes.push(Buffer.from(data));
    this.respond?.(Buffer.from(data));
    return true;
  }
  setKeepAlive() { return this; }
  setNoDelay() { return this; }
  end() { this.destroy(); }
  destroy() { queueMicrotask(() => this.emit("close")); }
  pause() {}
  resume() {}
}

function authentication(type) {
  const frame = Buffer.alloc(type === 5 ? 13 : 9);
  frame[0] = 82;
  frame.writeInt32BE(frame.length - 1, 1);
  frame.writeInt32BE(type, 5);
  return frame;
}

test("real driver refuses plaintext and MD5 before password response, forwarding strict TLS", async (t) => {
  for (const scenario of ["no-tls", "md5", "tls-failure"]) {
    const raw = new MemorySocket();
    const encrypted = new MemorySocket();
    let tlsOptions;
    raw.respond = () => queueMicrotask(() => raw.emit("data", Buffer.from(scenario === "no-tls" ? "N" : "S")));
    encrypted.respond = () => queueMicrotask(() => encrypted.emit("data", authentication(5)));
    const stub = t.mock.method(tls, "connect", (options) => {
      tlsOptions = options;
      queueMicrotask(() => scenario === "tls-failure"
        ? encrypted.emit("error", Object.assign(Error("synthetic handshake rejection"), { code: "ERR_SSL_HANDSHAKE_FAILURE" }))
        : encrypted.emit("secureConnect"));
      return encrypted;
    });
    const sql = postgres(dbUrl, {
      ...databaseOptions(dbUrl, "synthetic"),
      socket: async () => raw,
      fetch_types: false,
    });
    try {
      const code = scenario === "no-tls" ? "SSL_NOT_SUPPORTED" : scenario === "md5" ? "AUTH_METHOD_REFUSED" : "ERR_SSL_HANDSHAKE_FAILURE";
      await assert.rejects(sql.unsafe("select $1::text", ["fixture"]), { code });
      assert.equal(raw.writes.length, 1, "only PostgreSQL SSLRequest on plaintext socket");
      assert.equal(raw.writes[0].readInt32BE(4), 80877103);
      assert.equal(encrypted.writes.some((x) => x[0] === 112), false, "no password response");
      if (scenario !== "no-tls") {
        assert.equal(tlsOptions.minVersion, "TLSv1.3");
        assert.equal(tlsOptions.maxVersion, "TLSv1.3");
        assert.equal(tlsOptions.ecdhCurve, "X25519MLKEM768");
        assert.equal(tlsOptions.rejectUnauthorized, true);
        assert.equal(tlsOptions.servername, "db.invalid");
        assert.equal(tlsOptions.checkServerIdentity, undefined, "Node's identity check is preserved");
      }
    } finally {
      await sql.end({ timeout: 0 });
      stub.mock.restore();
    }
  }
});

test("HTTP helper rejects remote plaintext at setup", () => {
  for (const url of ["http://mcp.invalid", "ftp://mcp.invalid", "http://localhost.mcp.invalid"]) {
    assert.throws(() => createMcpHttpClient(new URL(url)), /MCP requires HTTPS/);
  }
});

test("actual Undici Agent forwards strict TLS and preserves certificate/handshake errors", async (t) => {
  for (const code of ["ERR_SSL_HANDSHAKE_FAILURE", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
    let received;
    const stub = t.mock.method(tls, "connect", (options) => {
      received = options;
      const socket = new MemorySocket();
      queueMicrotask(() => socket.emit("error", Object.assign(Error("synthetic TLS failure"), { code })));
      return socket;
    });
    const http = createMcpHttpClient(new URL("https://mcp.invalid/mcp"));
    try {
      await assert.rejects(http.fetch("https://mcp.invalid/mcp"), (error) => error.cause?.code === code);
      assert.equal(received.minVersion, "TLSv1.3");
      assert.equal(received.maxVersion, "TLSv1.3");
      assert.equal(received.ecdhCurve, "X25519MLKEM768");
      assert.equal(received.rejectUnauthorized, true);
      assert.equal(received.servername, "mcp.invalid");
      assert.equal(received.checkServerIdentity, undefined);
    } finally {
      await http.close();
      stub.mock.restore();
    }
  }
});

// A real dispatcher consumes the streaming request body. Do the same in the
// fixture before MockAgent's synchronous body matching/callbacks run.
function memoryDispatcher(agent, calls = []) {
  return {
    dispatch(options, handler) {
      calls.push(String(options.origin));
      (async () => {
        const chunks = [];
        if (options.body) {
          for await (const chunk of options.body) chunks.push(Buffer.from(chunk));
        }
        agent.dispatch({ ...options, body: Buffer.concat(chunks).toString() }, handler);
      })().catch((error) => handler.onResponseError(null, error));
      return true;
    },
  };
}

test("actual Undici redirects preserve HTTPS POST/body/headers and reject every downgrade before dispatch", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const calls = [];
  const delegate = memoryDispatcher(agent, calls);
  const request = guardedFetch(delegate);
  try {
    agent.get("https://mcp.invalid").intercept({ path: "/mcp", method: "POST", body: "fixture", headers: { "x-fixture": "present" } })
      .reply(307, "", { headers: { location: "/next" } });
    agent.get("https://mcp.invalid").intercept({ path: "/next", method: "POST", body: "fixture", headers: { "x-fixture": "present" } })
      .reply(200, "streamed result");
    assert.equal(await (await request("https://mcp.invalid/mcp", { method: "POST", body: "fixture", headers: { "x-fixture": "present" } })).text(), "streamed result");
    for (const location of ["http://mcp.invalid/plain", "http://127.0.0.1/plain", "http://[::1]/plain"]) {
      agent.get("https://mcp.invalid").intercept({ path: "/downgrade" }).reply(302, "", { headers: { location } });
      const before = calls.length;
      await assert.rejects(request("https://mcp.invalid/downgrade"), (error) => /downgrade refused/.test(error.cause?.message));
      assert.equal(calls.length, before + 1, "HTTP hop never reaches delegate or pool");
    }
    agent.get("http://localhost:3000").intercept({ path: "/mcp" }).reply(200, "local");
    assert.equal(await (await request("http://localhost:3000/mcp")).text(), "local");
    agent.get("http://localhost:3000").intercept({ path: "/upgrade" }).reply(302, "", { headers: { location: "https://mcp.invalid/down" } });
    agent.get("https://mcp.invalid").intercept({ path: "/down" }).reply(302, "", { headers: { location: "http://localhost:3000/plain" } });
    await assert.rejects(request("http://localhost:3000/upgrade"), (error) => /downgrade refused/.test(error.cause?.message));
    agent.assertNoPendingInterceptors();
  } finally {
    await agent.close();
  }
});

test("locked MCP SDK uses guarded fetch for initialize, list and tool requests", async () => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const pool = agent.get("https://mcp.invalid");
  pool.intercept({ path: "/mcp", method: "GET" }).reply(405).persist();
  const methods = [];
  pool.intercept({ path: "/mcp", method: "POST" }).reply((options) => {
    const message = JSON.parse(options.body);
    methods.push(message.method);
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
      : message.method === "tools/list" ? { tools: [] }
      : { content: [{ type: "text", text: "synthetic result" }] };
    return message.id === undefined ? { statusCode: 202 }
      : { statusCode: 200, data: JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), responseOptions: { headers: { "content-type": "application/json" } } };
  }).persist();
  const client = new Client({ name: "fixture", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL("https://mcp.invalid/mcp"), {
    fetch: guardedFetch(memoryDispatcher(agent)),
    authProvider: { token: async () => "synthetic-token" },
  });
  try {
    await client.connect(transport);
    assert.deepEqual(await client.listTools(), { tools: [] });
    assert.equal((await client.callTool({ name: "search_notes", arguments: { query: "fixture" } })).content[0].text, "synthetic result");
    assert.ok(methods.includes("initialize"));
    assert.ok(methods.includes("tools/list"));
    assert.ok(methods.includes("tools/call"));
  } finally {
    await client.close();
    await agent.close();
  }
});
