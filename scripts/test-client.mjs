import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { createMcpHttpClient } from "./mcp-fetch.mjs";

const origin =
  process.argv.slice(2).find((argument) => argument !== "--") ||
  "http://localhost:3000";

async function main() {
  const endpoint = new URL("/mcp", `${origin}/`);
  const http = createMcpHttpClient(endpoint);
  const client = new Client({
    name: "notes-krisyotam-mcp-test",
    version: "1.0.0",
  });
  const transport = new StreamableHTTPClientTransport(endpoint, { fetch: http.fetch });

  try {
    console.log("Connecting to", endpoint.origin + endpoint.pathname);
    await client.connect(transport);

    const { tools } = await client.listTools();
    console.log("Tools", tools.map(({ name }) => name));

    const result = await client.callTool({
      name: "search_notes",
      arguments: { query: "mathematics" },
    });
    console.log("Result", result);
  } finally {
    try {
      await client.close();
    } finally {
      await http.close();
    }
  }
}

main().catch((error) => {
  const code = error?.cause?.code || error?.code;
  console.error("MCP request failed. Requires Node.js >=24.5.0 with TLS 1.3/X25519MLKEM768, valid certificate trust and a reachable endpoint.");
  if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) console.error(code);
  process.exitCode = 1;
});
