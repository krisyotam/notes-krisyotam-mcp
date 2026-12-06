import { createMcpHandler } from "mcp-handler";
import postgres from "postgres";
import { z } from "zod";
import { databaseOptions } from "../../lib/database-policy.mjs";

export const runtime = "nodejs";

const BASE_URL = "https://notes.krisyotam.com";

type NoteRow = {
  id: string;
  slug: string;
  title: string | null;
  type: string | null;
  tags: string[] | null;
  status: string | null;
  certainty: string | null;
  importance: number | string | null;
  stime: string | null;
  etime: string | null;
  source: string | null;
  body?: string | null;
  preview?: string | null;
};

type BibliographyRow = {
  citekey: string;
  type: string | null;
  title: string | null;
  author: string | null;
  year: string | null;
  journal: string | null;
  doi: string | null;
  url: string | null;
};

let database: ReturnType<typeof postgres> | undefined;

function getDatabase() {
  const connectionString = process.env.NOTES_DATABASE_URL;
  if (!connectionString) {
    throw new Error("NOTES_DATABASE_URL is not configured");
  }

  database ??= postgres(
    connectionString,
    databaseOptions(connectionString, process.env.PGPASSWORD || ""),
  );

  return database;
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function excerpt(body: string | null | undefined, max = 180) {
  if (!body) return "";
  const plain = body
    .replace(/^---[\s\S]*?---/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max).trimEnd()}...` : plain;
}

function formatNote(row: NoteRow) {
  const metadata = [row.type, row.status, ...(row.tags || []).map((tag) => `#${tag}`)]
    .filter(Boolean)
    .join(" | ");
  const preview = row.preview || excerpt(row.body);
  return [
    row.title || row.slug,
    metadata,
    `${BASE_URL}/${row.slug}`,
    preview,
  ]
    .filter(Boolean)
    .join("\n   ");
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, "\\$&");
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const handler = createMcpHandler((server) => {
  server.registerTool(
    "search_notes",
    {
      title: "Search public notes",
      description: "Search public note titles, bodies, sources, and tags, with optional type and tag filters.",
      inputSchema: z
        .object({
          query: z.string().min(1).max(200),
          type: z.string().min(1).max(80).optional(),
          tag: z.string().min(1).max(80).optional(),
          limit: z.number().int().min(1).max(50).optional().default(20),
        })
        .strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ query, type, tag, limit }) => {
      const sql = getDatabase();
      const pattern = `%${query}%`;
      const rows = await sql.unsafe<NoteRow[]>(
        `SELECT id, slug, title, type, tags, status, certainty, importance,
                stime, etime, source, LEFT(body, 1000) AS body
         FROM notes
         WHERE state = 'public'
           AND (
             title ILIKE $1
             OR COALESCE(body, '') ILIKE $1
             OR COALESCE(source, '') ILIKE $1
             OR array_to_string(COALESCE(tags, ARRAY[]::text[]), ' ') ILIKE $1
           )
           AND ($2::text IS NULL OR type = $2)
           AND ($3::text IS NULL OR $3 = ANY(COALESCE(tags, ARRAY[]::text[])))
         ORDER BY importance DESC NULLS LAST, stime DESC NULLS LAST, title
         LIMIT $4`,
        [pattern, type ?? null, tag ?? null, limit],
      );

      if (rows.length === 0) return textResult(`No public notes found for "${query}".`);
      return textResult(`${rows.length} notes:\n\n${rows.map(formatNote).join("\n\n")}`);
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get a public note",
      description: "Fetch a public note by its six-character ID or slug.",
      inputSchema: z.object({ id_or_slug: z.string().min(1).max(300) }).strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ id_or_slug }) => {
      const sql = getDatabase();
      const rows = await sql<NoteRow[]>`
        SELECT id, slug, title, type, tags, status, certainty, importance,
               stime, etime, source, body
        FROM notes
        WHERE (id = ${id_or_slug} OR slug = ${id_or_slug})
          AND state = 'public'
        LIMIT 1
      `;
      if (rows.length === 0) return textResult(`No public note found for: ${id_or_slug}`);

      const note = rows[0];
      const metadata = [
        `ID: ${note.id}`,
        `Slug: ${note.slug}`,
        note.type ? `Type: ${note.type}` : "",
        note.status ? `Status: ${note.status}` : "",
        note.certainty ? `Certainty: ${note.certainty}` : "",
        note.importance !== null ? `Importance: ${note.importance}` : "",
        note.tags?.length ? `Tags: ${note.tags.join(", ")}` : "",
        note.source ? `Source: ${note.source}` : "",
      ].filter(Boolean);

      return textResult(
        `${note.title || note.slug}\n${metadata.join("\n")}\n\n${note.body || ""}\n\n${BASE_URL}/${note.slug}`,
      );
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List public notes",
      description: "List public notes with optional type, status, and tag filters.",
      inputSchema: z
        .object({
          type: z.string().min(1).max(80).optional(),
          status: z.string().min(1).max(80).optional(),
          tag: z.string().min(1).max(80).optional(),
          limit: z.number().int().min(1).max(100).optional().default(50),
        })
        .strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ type, status, tag, limit }) => {
      const sql = getDatabase();
      const rows = await sql.unsafe<NoteRow[]>(
        `SELECT id, slug, title, type, tags, status, certainty, importance,
                stime, etime, source
         FROM notes
         WHERE state = 'public'
           AND ($1::text IS NULL OR type = $1)
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR $3 = ANY(COALESCE(tags, ARRAY[]::text[])))
         ORDER BY stime DESC NULLS LAST, title
         LIMIT $4`,
        [type ?? null, status ?? null, tag ?? null, limit],
      );

      if (rows.length === 0) return textResult("No public notes match those filters.");
      return textResult(`${rows.length} notes:\n\n${rows.map(formatNote).join("\n\n")}`);
    },
  );

  server.registerTool(
    "list_tags",
    {
      title: "List public note tags",
      description: "List tags used by public notes with note counts.",
      inputSchema: z
        .object({ limit: z.number().int().min(1).max(200).optional().default(100) })
        .strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ limit }) => {
      const sql = getDatabase();
      const rows = await sql<{ tag: string; count: string }[]>`
        SELECT tag, COUNT(*)::text AS count
        FROM notes, unnest(COALESCE(tags, ARRAY[]::text[])) AS tag
        WHERE state = 'public' AND btrim(tag) != ''
        GROUP BY tag
        ORDER BY COUNT(*) DESC, tag
        LIMIT ${limit}
      `;
      if (rows.length === 0) return textResult("No tags found on public notes.");
      return textResult(rows.map((row) => `${row.tag} (${row.count})`).join("\n"));
    },
  );

  server.registerTool(
    "get_backlinks",
    {
      title: "Get public note backlinks",
      description: "List public notes that link to a specified public note.",
      inputSchema: z.object({ id_or_slug: z.string().min(1).max(300) }).strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ id_or_slug }) => {
      const sql = getDatabase();
      const targets = await sql<{ id: string; slug: string; title: string | null }[]>`
        SELECT id, slug, title
        FROM notes
        WHERE (id = ${id_or_slug} OR slug = ${id_or_slug})
          AND state = 'public'
        LIMIT 1
      `;
      if (targets.length === 0) return textResult(`No public note found for: ${id_or_slug}`);

      const target = targets[0];
      const markdownPattern = `%${escapeLike(target.slug)}.md%`;
      const wikiPattern = `%[[${escapeLike(target.slug)}]]%`;
      const rows = await sql.unsafe<NoteRow[]>(
        `SELECT id, slug, title, type, tags, status, body
         FROM notes
         WHERE state = 'public'
           AND id != $1
           AND (body LIKE $2 ESCAPE '\\' OR body LIKE $3 ESCAPE '\\')
         ORDER BY title`,
        [target.id, markdownPattern, wikiPattern],
      );

      if (rows.length === 0) {
        return textResult(`No public backlinks found for ${target.title || target.slug}.`);
      }

      const lines = rows.map((row) => {
        const contexts = (row.body || "")
          .split("\n")
          .filter((line) => line.includes(`${target.slug}.md`) || line.includes(`[[${target.slug}]]`))
          .map((line) => line.trim())
          .slice(0, 3);
        return `${row.title || row.slug}\n   ${BASE_URL}/${row.slug}${
          contexts.length ? `\n   ${contexts.join("\n   ")}` : ""
        }`;
      });

      return textResult(
        `${rows.length} public backlinks to ${target.title || target.slug}:\n\n${lines.join("\n\n")}`,
      );
    },
  );

  server.registerTool(
    "search_bibliography",
    {
      title: "Search the bibliography",
      description: "Search bibliography metadata by citekey, title, author, journal, DOI, or year.",
      inputSchema: z
        .object({
          query: z.string().min(1).max(200),
          limit: z.number().int().min(1).max(50).optional().default(20),
        })
        .strict(),
      annotations: readOnlyAnnotations,
    },
    async ({ query, limit }) => {
      const sql = getDatabase();
      const pattern = `%${query}%`;
      const rows = await sql<BibliographyRow[]>`
        SELECT citekey, type, title, author, year, journal, doi, url
        FROM bibliography
        WHERE citekey ILIKE ${pattern}
           OR COALESCE(title, '') ILIKE ${pattern}
           OR COALESCE(author, '') ILIKE ${pattern}
           OR COALESCE(journal, '') ILIKE ${pattern}
           OR COALESCE(doi, '') ILIKE ${pattern}
           OR COALESCE(year, '') ILIKE ${pattern}
        ORDER BY year DESC NULLS LAST, author, title
        LIMIT ${limit}
      `;
      if (rows.length === 0) return textResult(`No bibliography entries found for "${query}".`);

      const lines = rows.map((row) =>
        [
          row.title || row.citekey,
          [row.author, row.year, row.journal].filter(Boolean).join(" | "),
          `Citekey: ${row.citekey}`,
          row.doi ? `DOI: ${row.doi}` : "",
          row.url || "",
        ]
          .filter(Boolean)
          .join("\n   "),
      );
      return textResult(`${rows.length} bibliography entries:\n\n${lines.join("\n\n")}`);
    },
  );
});

export { handler as GET, handler as POST };
