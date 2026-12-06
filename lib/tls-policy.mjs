import { createSecureContext } from "node:tls";

export function strictTlsOptions() {
  const options = {
    minVersion: /** @type {const} */ ("TLSv1.3"),
    maxVersion: /** @type {const} */ ("TLSv1.3"),
    ecdhCurve: "X25519MLKEM768",
    rejectUnauthorized: true,
  };
  try {
    createSecureContext(options);
  } catch {
    throw new Error(
      "TLS 1.3 with X25519MLKEM768 is required; use a maintained Node.js >=24.5.0 build with hybrid TLS support",
    );
  }
  return options;
}
