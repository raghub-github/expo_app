/**
 * Apply 0658 celebration banners.
 * Run from dashboard: npx tsx scripts/run-0658-celebration-banners.ts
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
      path.join(process.cwd(), "drizzle", "0658_celebration_banners.sql"),
      "utf-8"
    );
    await sql.unsafe(migration);
    const colors = fs.readFileSync(
      path.join(process.cwd(), "drizzle", "0659_celebration_banner_colors.sql"),
      "utf-8"
    );
    await sql.unsafe(colors);
    const schedule = fs.readFileSync(
      path.join(process.cwd(), "drizzle", "0660_celebration_schedule_crackers.sql"),
      "utf-8"
    );
    await sql.unsafe(schedule);
    const systemUsers = fs.readFileSync(
      path.join(process.cwd(), "drizzle", "0661_celebration_system_user_targets.sql"),
      "utf-8"
    );
    await sql.unsafe(systemUsers);
    const rows = await sql<{ banners: string | null; targets: string | null }[]>`
      SELECT
        to_regclass('public.celebration_banners')::text AS banners,
        to_regclass('public.celebration_banner_targets')::text AS targets
    `;
    console.log(rows[0]);
  } finally {
    await sql.end();
  }
}

void main();
