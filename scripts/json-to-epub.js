import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import axios from "axios";
import sharp from "sharp";
import AdmZip from "adm-zip";

/* ------------------------------------------------------------------ */
/*  Config                                                             */
/* ------------------------------------------------------------------ */
const WEBP_QUALITY = 75;
const OUTPUT_DIR = "data";
const IMAGE_CACHE_DIR = ".cache/images";
const CONCURRENCY = 6;

/* ------------------------------------------------------------------ */
/*  Small helpers                                                      */
/* ------------------------------------------------------------------ */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function esc(s = "") {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Strip HTML tags / <br> and normalise whitespace for plain-text labels. */
function stripHtml(s = "") {
  return String(s)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\r/g, "")
    .trim();
}

function slugify(s) {
  return (
    String(s)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "item"
  );
}

function hashUrl(url) {
  return crypto.createHash("sha1").update(url).digest("hex").slice(0, 16);
}

function titleOf(item) {
  const t = item.title || {};
  return t.english || t.romaji || t.native || `Item ${item.id}`;
}

/* ------------------------------------------------------------------ */
/*  Image download + WebP q75 (pick smallest blob)                     */
/* ------------------------------------------------------------------ */
async function downloadAndConvert(url) {
  if (!url) return null;
  await fs.mkdir(IMAGE_CACHE_DIR, { recursive: true });
  const cacheFile = path.join(IMAGE_CACHE_DIR, `${hashUrl(url)}.webp`);

  // cache hit
  try {
    const buf = await fs.readFile(cacheFile);
    if (buf.length > 0) return buf;
  } catch {
    /* miss */
  }

  let original;
  try {
    const res = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: 30000,
      headers: { "User-Agent": "json-to-epub/1.0" },
    });
    original = Buffer.from(res.data);
  } catch (e) {
    console.warn(`  ! download failed: ${url} -> ${e.message}`);
    return null;
  }

  // Produce a few candidate WebP encodings and keep the smallest one.
  const candidates = [];
  try {
    candidates.push(
      await sharp(original).webp({ quality: WEBP_QUALITY, effort: 4 }).toBuffer()
    );
    candidates.push(
      await sharp(original)
        .resize({ width: 600, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY, effort: 4 })
        .toBuffer()
    );
    candidates.push(
      await sharp(original)
        .resize({ width: 400, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY, effort: 4 })
        .toBuffer()
    );
  } catch (e) {
    console.warn(`  ! sharp failed: ${url} -> ${e.message}`);
    return null;
  }

  const smallest = candidates.reduce((a, b) => (a.length <= b.length ? a : b));
  await fs.writeFile(cacheFile, smallest);
  return smallest;
}

/* ------------------------------------------------------------------ */
/*  CSS (anime-like theme)                                             */
/* ------------------------------------------------------------------ */
const CSS = `
:root{
  --bg:#0f0b1e;
  --panel:#1b1436;
  --panel-2:#241a4a;
  --accent:#ff5fa2;
  --accent-2:#7b5cff;
  --text:#f3eaff;
  --muted:#b9a9e6;
  --border:#3a2c6b;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--bg);color:var(--text);
  font-family:"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;line-height:1.5}
h1,h2,h3{font-family:"Trebuchet MS","Segoe UI",sans-serif;letter-spacing:.3px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}

/* --- Header banner (used by nav.xhtml) --- */
.hero{
  padding:1.2em 1em;
  background:linear-gradient(135deg,var(--accent) 0%,var(--accent-2) 100%);
  color:#fff;text-align:center;
  border-bottom:3px solid var(--border);
}
.hero h1{margin:0;font-size:1.6em;text-shadow:0 2px 6px rgba(0,0,0,.35)}
.hero p{margin:.3em 0 0;opacity:.9;font-size:.9em}

/* --- nav.xhtml contents list --- */
nav#toc{padding:.8em}
nav#toc h1{font-size:1.3em;color:#fff;margin:.4em 0 .6em}
nav#toc ol{list-style:none;margin:0;padding:0;counter-reset:navitem}
nav#toc li{
  counter-increment:navitem;
  margin:.35em 0;padding:.5em .7em;
  background:var(--panel);
  border:1px solid var(--border);
  border-radius:12px;
  box-shadow:0 2px 8px rgba(0,0,0,.25);
}
nav#toc li::before{
  content:counter(navitem) ".";
  color:var(--accent);
  font-weight:700;
  margin-right:.5em;
}
nav#toc li a{color:var(--text)}

/* --- Item detail pages --- */
.item-page{padding:1em}
.item-card{
  background:var(--panel);border:1px solid var(--border);
  border-radius:18px;padding:1em;
  box-shadow:0 6px 20px rgba(0,0,0,.35);
}
.item-cover{
  display:block;margin:0 auto 1em;max-width:220px;width:100%;
  border-radius:14px;border:3px solid var(--accent);
  box-shadow:0 4px 16px rgba(255,95,162,.35);
}
.item-title{margin:.2em 0 .1em;font-size:1.35em;color:#fff}
.item-native{margin:0 0 .6em;color:var(--muted);font-style:italic}
.badges{display:flex;flex-wrap:wrap;gap:.4em;margin:.4em 0 .8em}
.badge{
  background:var(--panel-2);border:1px solid var(--border);
  color:var(--muted);border-radius:999px;padding:.15em .6em;font-size:.75em;
}
.badge.genre{background:var(--accent-2);color:#fff;border-color:transparent}
.badge.score{background:var(--accent);color:#fff;border-color:transparent}
.synopsis{white-space:pre-wrap;color:var(--text);font-size:.95em}
.facts{margin-top:1em;border-top:1px dashed var(--border);padding-top:.7em;
  font-size:.85em;color:var(--muted)}
.facts div{margin:.2em 0}
`;

/* ------------------------------------------------------------------ */
/*  Build XHTML pages                                                  */
/* ------------------------------------------------------------------ */
function xhtmlPage(title, body, cssHref = "styles.css") {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
<head>
  <meta charset="utf-8"/>
  <title>${esc(title)}</title>
  <link rel="stylesheet" type="text/css" href="${cssHref}"/>
</head>
<body>
${body}
</body>
</html>`;
}

function buildItemPage(item, coverFile) {
  const t = item.title || {};
  const alt = t.english || t.romaji || t.native || "";
  const genres = (item.genres || [])
    .map((g) => `<span class="badge genre">${esc(g)}</span>`)
    .join("");
  const score =
    item.averageScore != null
      ? `<span class="badge score">★ ${esc(item.averageScore)}</span>`
      : "";
  const synopsis = item.description
    ? stripHtml(item.description)
    : "No description available.";

  const facts = [];
  if (item.status)
    facts.push(`<div><strong>Status:</strong> ${esc(item.status)}</div>`);
  if (item.volumes != null)
    facts.push(`<div><strong>Volumes:</strong> ${esc(item.volumes)}</div>`);
  if (item.chapters != null)
    facts.push(`<div><strong>Chapters:</strong> ${esc(item.chapters)}</div>`);
  if (item.popularity != null)
    facts.push(`<div><strong>Popularity:</strong> ${esc(item.popularity)}</div>`);
  if (item.startDate?.year)
    facts.push(
      `<div><strong>Started:</strong> ${esc(
        [item.startDate.year, item.startDate.month, item.startDate.day]
          .filter(Boolean)
          .join("-")
      )}</div>`
    );
  if (item.endDate?.year)
    facts.push(
      `<div><strong>Ended:</strong> ${esc(
        [item.endDate.year, item.endDate.month, item.endDate.day]
          .filter(Boolean)
          .join("-")
      )}</div>`
    );

  const staffEdges = item.staff?.edges || [];
  const staff = staffEdges
    .map(
      (e) =>
        `<div><strong>${esc(e.role)}:</strong> ${esc(
          e.node?.name?.full || ""
        )}</div>`
    )
    .join("");

  const coverTag = coverFile
    ? `<img class="item-cover" src="images/${coverFile}" alt="${esc(alt)}"/>`
    : "";

  return xhtmlPage(
    titleOf(item),
    `<div class="item-page">
  <div class="item-card">
    ${coverTag}
    <h1 class="item-title">${esc(titleOf(item))}</h1>
    <p class="item-native">${esc(t.native || "")}${
      t.romaji ? " — " + esc(t.romaji) : ""
    }</p>
    <div class="badges">${genres}${score}</div>
    <div class="synopsis">${esc(synopsis)}</div>
    <div class="facts">${facts.join("")}${staff}</div>
  </div>
</div>`
  );
}

/* ------------------------------------------------------------------ */
/*  Main EPUB builder                                                  */
/* ------------------------------------------------------------------ */
const coverFiles = new Map(); // filename -> Buffer

async function buildEpub(jsonPath, outEpubPath) {
  const raw = await fs.readFile(jsonPath, "utf8");
  const items = JSON.parse(raw);

  // 1) Download + convert covers
  const coverMap = new Map(); // id -> filename
  console.log(`Downloading ${items.length} covers (webp q${WEBP_QUALITY})...`);
  await mapLimit(items, CONCURRENCY, async (item) => {
    const url = item.coverImage?.large || item.coverImage?.extraLarge;
    const buf = await downloadAndConvert(url);
    if (!buf) return;
    const fname = `${slugify(titleOf(item))}-${item.id}.webp`;
    coverMap.set(item.id, fname);
    coverFiles.set(fname, buf);
    console.log(`  ✓ ${fname} (${(buf.length / 1024).toFixed(1)} KB)`);
  });

  // 2) Sort alphabetically (used for spine + NCX order)
  const byAlpha = [...items].sort((a, b) =>
    titleOf(a).localeCompare(titleOf(b), "en", { sensitivity: "base" })
  );

  // 3) Build item pages only
  const pages = new Map(); // filename -> xhtml
  for (const item of items) {
    pages.set(
      `item-${item.id}.xhtml`,
      buildItemPage(item, coverMap.get(item.id))
    );
  }

  // 4) OPF manifest / spine + NCX + nav
  const uid = `urn:uuid:${crypto.randomUUID()}`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");

  const manifest = [
    `<item id="css" href="styles.css" media-type="text/css"/>`,
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
  ];
  const spine = [];
  const idFor = (fn) => "p-" + fn.replace(/[^a-zA-Z0-9]/g, "-");

  // item pages in alphabetical order (matches NCX)
  for (const item of byAlpha) {
    const fn = `item-${item.id}.xhtml`;
    manifest.push(
      `<item id="${idFor(fn)}" href="${fn}" media-type="application/xhtml+xml"/>`
    );
    spine.push(`<itemref idref="${idFor(fn)}"/>`);
  }
  for (const [fname] of coverFiles) {
    manifest.push(
      `<item id="img-${hashUrl(fname)}" href="images/${fname}" media-type="image/webp"/>`
    );
  }

  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${uid}</dc:identifier>
    <dc:title>${esc(path.basename(jsonPath, ".json"))}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>json-to-epub</dc:creator>
    <meta property="dcterms:modified">${now}</meta>
  </metadata>
  <manifest>
    ${manifest.join("\n    ")}
  </manifest>
  <spine toc="ncx">
    ${spine.join("\n    ")}
  </spine>
</package>`;

  // 5) NCX — flat alphabetical list of item pages
  const navPoints = [];
  let playOrder = 1;
  const addNav = (label, src) => {
    navPoints.push(`<navPoint id="np-${playOrder}" playOrder="${playOrder}">
  <navLabel><text>${esc(label)}</text></navLabel>
  <content src="${src}"/>
</navPoint>`);
    playOrder++;
  };
  for (const item of byAlpha) {
    addNav(titleOf(item), `item-${item.id}.xhtml`);
  }

  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${esc(path.basename(jsonPath, ".json"))}</text></docTitle>
  <navMap>
    ${navPoints.join("\n    ")}
  </navMap>
</ncx>`;

  // 6) EPUB3 nav.xhtml — flat alphabetical list of item pages
  const nav = xhtmlPage(
    "Contents",
    `<div class="hero"><h1>Contents</h1><p>${byAlpha.length} titles, A → Z</p></div>
<nav epub:type="toc" id="toc" xmlns:epub="http://www.idpf.org/2007/ops">
  <h1>Table of Contents</h1>
  <ol>
    ${byAlpha
      .map(
        (it) =>
          `<li><a href="item-${it.id}.xhtml">${esc(titleOf(it))}</a></li>`
      )
      .join("\n    ")}
  </ol>
</nav>`
  );

  const container = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  // 7) Zip it up (mimetype first, uncompressed per EPUB spec)
  const zip = new AdmZip();
  zip.addFile("mimetype", Buffer.from("application/epub+zip", "utf8"), "", 0);
  zip.addFile("META-INF/container.xml", Buffer.from(container, "utf8"));
  zip.addFile("OEBPS/content.opf", Buffer.from(opf, "utf8"));
  zip.addFile("OEBPS/toc.ncx", Buffer.from(ncx, "utf8"));
  zip.addFile("OEBPS/nav.xhtml", Buffer.from(nav, "utf8"));
  zip.addFile("OEBPS/styles.css", Buffer.from(CSS, "utf8"));
  for (const [fn, xhtml] of pages) {
    zip.addFile(`OEBPS/${fn}`, Buffer.from(xhtml, "utf8"));
  }
  for (const [fn, buf] of coverFiles) {
    zip.addFile(`OEBPS/images/${fn}`, buf);
  }

  await fs.mkdir(path.dirname(outEpubPath), { recursive: true });
  await fs.writeFile(outEpubPath, zip.toBuffer());
}

/* ------------------------------------------------------------------ */
/*  Entry point                                                        */
/* ------------------------------------------------------------------ */
async function main() {
  const jsonPath = process.argv[2];
  if (!jsonPath) {
    console.error("Usage: node scripts/json-to-epub.js <path-to-json>");
    process.exit(1);
  }
  const baseName = path.basename(jsonPath, ".json");
  const outPath = path.join(OUTPUT_DIR, `${baseName}.epub`);

  console.log(`\n▶ Building ${outPath}`);
  await buildEpub(jsonPath, outPath);
  console.log(`✓ Done: ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
