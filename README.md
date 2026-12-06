# notes-krisyotam-mcp

A stateless Model Context Protocol server for public notes on
[notes.krisyotam.com](https://notes.krisyotam.com). It uses `mcp-handler` 2 and
the MCP TypeScript SDK v2 inside a Next.js App Router endpoint.

Every note tool enforces `state = 'public'`. The bibliography tool exposes the
same metadata already returned by the notes site's public bibliography API.
This repo does not provide an arbitrary SQL tool.

## Endpoint

The Streamable HTTP endpoint is:

```text
https://your-deployment.example/mcp
```

The current MCP protocol is served natively. Stateless clients using the
2025-era Streamable HTTP protocol are supported by `mcp-handler`. The removed
HTTP+SSE transport is not supported, and Redis is not required.

## Tools

- `search_notes`: search public note titles, bodies, sources, and tags
- `get_note`: fetch a public note by ID or slug
- `list_notes`: list public notes with optional metadata filters
- `list_tags`: list tags and public note counts
- `get_backlinks`: list public notes linking to a public note
- `search_bibliography`: search bibliography metadata

## Local setup

Requirements: a maintained, patched Node.js release >=24.5.0 with
`X25519MLKEM768` support and pnpm. Both clients check runtime capability before
connecting; the version floor alone does not establish hybrid TLS support.

```sh
cp .env.example .env.local
pnpm install
pnpm dev
```

Set `NOTES_DATABASE_URL` to a Postgres connection string for a database role
that is restricted to `SELECT` on the required tables.
Database connections require authenticated TLS 1.3 and only the hybrid
`X25519MLKEM768` group, using Node's default CA trust and hostname checks.
MD5 authentication is refused; password/token and SCRAM authentication remain
available inside this transport. Peers without these capabilities must be
upgraded before rollout; there is no weaker retry or opt-out.

Credentials retain URL-password then `PGPASSWORD` precedence, including an
empty password when neither is present. Automatic password-file discovery is
disabled. URL certificate-file options are rejected before the driver can
read files; custom trust/client-certificate migration needs separate review.

Test a running server with:

```sh
pnpm test:client -- http://localhost:3000
```

The helper permits explicit loopback HTTP for development. Remote requests
require the same verified hybrid TLS policy. HTTPS redirects to any HTTP
destination are refused before connection, while HTTPS redirects retain
normal fetch method, body, header and streaming behavior.
Run credential-free transport tests with `pnpm test:transport`.

## Vercel

Create a separate Vercel project from this repository, add
`NOTES_DATABASE_URL`, and enable Fluid compute. The database must be reachable
from Vercel over the mandatory database TLS policy above. This source change
does not configure or deploy hosting. Ingress TLS and provider-internal hops
remain provider controls; Vercel is a documented option, not verified hosting.
Kris and the actual operators must inventory peer/runtime capability and
monitor handshake/authentication failures before rollout, retaining strict
rejection while upgrading incompatible peers or MD5-only server verifiers.

Hybrid KEX does not upgrade certificate signatures. The database CA and actual
edge provider must inventory public chains, key sizes and expiry, then plan
compatible ML-DSA/SLH-DSA reissue or explicitly interim RSA-3072+/P-384/P-521.
No keys, certificates, credentials or trust roots are changed here, and no
signed release artifacts were found. Storage/backup/secret encryption and
Git SSH algorithms require separate operator inventory. Revisit these items
when provider metadata, compatible issuance or approved host policy is available.

## License

MIT
