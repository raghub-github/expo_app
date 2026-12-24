/**
 * Apply 0661 celebration system-user targets.
 * Run from dashboard: npx tsx scripts/run-0661-celebration-system-users.ts
 */
import postgres from "postgres";
import * as fs from "fs";
import * as path from "path";

const envPath = path.join(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const m = line.match(/^\s*([^#=]+)=(.*)$/);
    if (m && !process.env[m[1].trim()]) {
      process.env[m[1].trim()] = m[2].replace(/^["']|["']$/g, "").trim();
    }
  }
}

const databaseUrlRaw = process.env.DATABASE_URL || process.env.NEXT_PUBLIC_DATABASE_URL;
if (!databaseUrlRaw) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
const databaseUrl: string = databaseUrlRaw;

async function main() {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const migration = fs.readFileSync(
      path.join(process.cwd(), "drizzle", "0661_celebration_system_user_targets.sql"),
      "utf-8"
    );
    await sql.unsafe(migration);
    const columns = await sql<{ column_name: string }[]>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'celebration_banner_targets'
      ORDER BY column_name
    `;
    console.log(columns.map((row) => row.column_name).join(","));
  } finally {
    await sql.end();
  }
}

void main();
