/**
 * Apply 0662 celebration schedule window.
 * Run from dashboard: npx tsx scripts/run-0662-celebration-schedule-window.ts
 */
import postgres from "postgres";
import * as fs from "fs";
import * as path from "path";

const envPath = path.join(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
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
      path.join(process.cwd(), "drizzle", "0662_celebration_schedule_window.sql"),
      "utf-8"
    );
    await sql.unsafe(migration);
    const cols = await sql<{ column_name: string; is_nullable: string }[]>`
      SELECT column_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'celebration_banners'
        AND column_name IN ('starts_at', 'ends_at')
      ORDER BY column_name
    `;
    const cons = await sql<{ conname: string }[]>`
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.celebration_banners'::regclass
        AND conname = 'celebration_banners_window_chk'
    `;
    console.log(JSON.stringify({ cols, windowCheck: cons.length === 1 }));
  } finally {
    await sql.end();
  }
}

void main();
