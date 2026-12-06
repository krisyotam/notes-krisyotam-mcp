import { Agent, fetch } from "undici";
import { strictTlsOptions } from "../lib/tls-policy.mjs";

function loopbackHttp(url) {
  return url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** @param {URL} endpoint */
export function createMcpHttpClient(endpoint) {
  if (endpoint.protocol !== "https:" && !loopbackHttp(endpoint)) {
    throw new Error("MCP requires HTTPS, except for explicit loopback HTTP development");
  }
  const agent = new Agent({ connect: strictTlsOptions() });
  return {
    fetch: guardedFetch(agent),
    close: () => agent.close(),
  };
}

/**
 * Each fetch gets its own redirect guard. Undici invokes dispatch for every
 * redirect, before pooling or connecting, and retains normal fetch semantics.
 * @param {import("undici").Dispatcher} agent
 */
export function guardedFetch(agent) {
  /** @param {string | URL | Request} input @param {RequestInit} [init] */
  return async (input, init) => {
    const initial = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    let secure = initial.protocol === "https:";
    const dispatcher = {
      dispatch(options, handler) {
        const url = new URL(options.origin);
        if (url.protocol === "https:") {
          secure = true;
        } else if (secure || !loopbackHttp(url)) {
          throw new Error("MCP plaintext transport or HTTPS redirect downgrade refused");
        }
        return agent.dispatch(options, handler);
      },
    };
    return fetch(input, { ...init, dispatcher });
  };
}
