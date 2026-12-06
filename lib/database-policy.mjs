import { strictTlsOptions } from "./tls-policy.mjs";

/** @param {string} connectionString @param {string} fallbackPassword */
export function databaseOptions(connectionString, fallbackPassword) {
  // Match Postgres.js URL credential parsing, including multi-host URLs and
  // passwords containing @. Do not rewrite the URL or discover new credentials.
  const rest = connectionString.slice(connectionString.indexOf("://") + 3);
  const end = rest.search(/[/?]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const at = authority.lastIndexOf("@");
  const userinfo = at === -1 ? "" : authority.slice(0, at);
  const colon = userinfo.indexOf(":");
  let password = colon === -1 ? "" : userinfo.slice(colon + 1);
  try {
    password = decodeURIComponent(password);
  } catch {
    // Postgres.js retains malformed percent escapes verbatim.
  }

  let query;
  try {
    query = new URL(`postgres://x${end === -1 ? "" : rest.slice(end)}`).searchParams;
  } catch {
    throw new Error("Invalid NOTES_DATABASE_URL");
  }
  // v4 adds certificate-file loading before applying explicit ssl options.
  // v3 did not load these files. Refuse the new behavior before construction.
  for (const [name, value] of query) {
    if (value && (name === "sslcert" || name === "sslkey" ||
        (name === "sslrootcert" && value !== "system"))) {
      throw new Error("Database URL certificate-file options require a separate trust/credential migration");
    }
  }

  const credential = password || fallbackPassword;
  return {
    ssl: strictTlsOptions(),
    require_auth: "!md5",
    // A callback remains truthy even for an empty password, preventing v4's
    // new implicit PGPASSFILE/~/.pgpass lookup. Preserve URL > PGPASSWORD.
    password: () => credential,
    // Retain v3's parameter inference and date parsing during the auth upgrade.
    infer: true,
    types: {
      date: {
        to: 1184,
        from: [1082, 1114, 1184],
        serialize: (value) => (value instanceof Date ? value : new Date(value)).toISOString(),
        parse: (value) => new Date(value),
      },
    },
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
  };
}
