/**
 * Native launch splash matching Zomato's centered brand stack, with GatiMitra branding.
 *
 * Wordmark is "GatiMitra" (G and M capital), set a little wider than the
 * "CRAFTED FOR CONVENIENCE" tagline. Hairline + a larger, uncrushed
 * tagline sit under it so the slogan stays readable on the mint field.
 *
 * Renders Poppins Black from @expo-google-fonts/poppins so native → JS handoff
 * stays the same face.
 *
 * Usage: node scripts/generate-native-splash.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const outDir = path.join(projectRoot, "assets/images");
const repoRoot = path.resolve(projectRoot, "../..");

/** Solid mint — Zomato uses flat brand red; we use flat GatiMitra mint. */
const SPLASH_MINT = "#14b8a6";

const BRAND_OUT = path.join(outDir, "splash-brand.png");
const ANDROID12_OUT = path.join(outDir, "splash-android12.png");

const BRAND_W = 1284;
const BRAND_H = 2778;
const ICON = 1024;

/**
 * Zomato splash wordmark, measured on a 382×842 capture:
 * glyph box is 42px tall (4.99% of screen height).
 * "GatiMitra" is longer than a short wordmark, so width grows at the same font size.
 */
const ZOMATO_WORD_HEIGHT_RATIO = 42 / 842;

function resolvePoppinsBlackTtf() {
  const candidates = [
    path.join(repoRoot, "node_modules/@expo-google-fonts/poppins/900Black/Poppins_900Black.ttf"),
    path.join(projectRoot, "node_modules/@expo-google-fonts/poppins/900Black/Poppins_900Black.ttf"),
  ];
  try {
    const pkgDir = path.dirname(require.resolve("@expo-google-fonts/poppins/package.json"));
    candidates.unshift(path.join(pkgDir, "900Black/Poppins_900Black.ttf"));
  } catch {
    /* ignore */
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function escapeXml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fontFaceCss(ttfPath) {
  if (!ttfPath) return "";
  const abs = path.resolve(ttfPath).replace(/\\/g, "/");
  const href = abs.startsWith("/") ? `file://${abs}` : `file:///${abs}`;
  return `
  <defs>
    <style type="text/css"><![CDATA[
      @font-face {
        font-family: "PoppinsBlack";
        src: url("${href}");
        font-weight: 900;
        font-style: normal;
      }
    ]]></style>
  </defs>`;
}

function brandStack(width, height, ttfPath) {
  const wordHeight = Math.round(height * ZOMATO_WORD_HEIGHT_RATIO);
  // Measured Poppins Black "GatiMitra" paints about 1.38× the x-height estimate
  // because t/i ascenders are included. 144px on a 2778 canvas matches Zomato's 42/842.
  const titleSize = Math.round(height * 0.0518);
  // Tagline was ~7/42 of the wordmark and then squeezed with textLength, which
  // made "CRAFTED FOR CONVENIENCE" a thin unreadable strip. Keep it large.
  const tagSize = Math.max(28, Math.round(wordHeight * (13 / 42)));
  const cx = width / 2;
  const family = ttfPath ? "PoppinsBlack" : "Arial Black, Arial, sans-serif";
  const titleY = Math.round(height * 0.5 + wordHeight * 0.28);
  // Slightly wider than the wordmark so the hairline still spans "GatiMitra".
  const lineW = Math.round(titleSize * 5.42);
  const lineY = titleY + Math.round(titleSize * 0.28);
  const tagY = lineY + Math.round(tagSize * 2.15);

  return `
  <text x="${cx}" y="${titleY}" text-anchor="middle" fill="#ffffff" font-size="${titleSize}" font-family="${escapeXml(family)}" font-weight="900" letter-spacing="8">GatiMitra</text>
  <rect x="${cx - lineW / 2}" y="${lineY}" width="${lineW}" height="4" rx="2" fill="#ffffff"/>
  <text x="${cx}" y="${tagY}" text-anchor="middle" fill="#ffffff" font-size="${tagSize}" font-family="${escapeXml(family)}" font-weight="700" letter-spacing="2.5">CRAFTED FOR CONVENIENCE</text>`;
}

function brandSvg(width, height, ttfPath) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  ${fontFaceCss(ttfPath)}
  <rect width="${width}" height="${height}" fill="${SPLASH_MINT}"/>
  ${brandStack(width, height, ttfPath)}
</svg>`;
}

function android12Svg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${ICON}" height="${ICON}" viewBox="0 0 ${ICON} ${ICON}">
  <rect width="${ICON}" height="${ICON}" fill="${SPLASH_MINT}"/>
</svg>`;
}

async function renderSvg(svg, outPath, width, height) {
  await sharp(Buffer.from(svg), { density: 144 })
    .resize(width, height, { fit: "fill" })
    .png()
    .toFile(outPath);
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const poppinsBlack = resolvePoppinsBlackTtf();
  if (!poppinsBlack) {
    console.warn(
      "[generate-native-splash] Poppins_900Black.ttf not found — using Arial Black fallback."
    );
  } else {
    console.log(`[generate-native-splash] Using Poppins Black: ${poppinsBlack}`);
  }
  await renderSvg(brandSvg(BRAND_W, BRAND_H, poppinsBlack), BRAND_OUT, BRAND_W, BRAND_H);
  await renderSvg(android12Svg(), ANDROID12_OUT, ICON, ICON);
  console.log(
    JSON.stringify(
      {
        splashMint: SPLASH_MINT,
        layout: "windowBackground-brand + mint-A12-icon + js-cover",
        font: poppinsBlack ? "Poppins_900Black" : "ArialBlack-fallback",
        wordmark: "GatiMitra",
        outputs: [
          path.relative(projectRoot, BRAND_OUT),
          path.relative(projectRoot, ANDROID12_OUT),
        ],
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
