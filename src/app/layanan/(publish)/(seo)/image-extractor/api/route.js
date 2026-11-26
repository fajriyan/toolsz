import axios from "axios";
import https from "https";
import * as cheerio from "cheerio";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

export async function POST(req) {
  try {
    const { url: rawUrl, includeBackground = false } = await req.json();

    if (!rawUrl)
      return Response.json(
        { error: "URL tidak boleh kosong" },
        { status: 400 },
      );

    let url = rawUrl.trim();
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;

    const httpsAgent = new https.Agent({ rejectUnauthorized: false });

    async function fetchHTML(target, retries = 3) {
      try {
        const res = await axios.get(target, {
          headers: {
            "User-Agent": USER_AGENT,
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
            "Accept-Encoding": "gzip, deflate, br",
            Connection: "keep-alive",
            "Upgrade-Insecure-Requests": "1",
            "Cache-Control": "max-age=0",
          },
          httpsAgent,
          timeout: 20000,
          maxRedirects: 10,
        });
        if (res.data?.length < 200 && retries > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return await fetchHTML(target, retries - 1);
        }
        return res.data;
      } catch (error) {
        if (retries > 0) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return await fetchHTML(target, retries - 1);
        }
        throw error;
      }
    }

    const html = await fetchHTML(url);
    const $ = cheerio.load(html);
    const found = [];

    const addUrl = (value, base) => {
      const src = (value || "").trim();
      if (!src) return;
      const normalized = normalizeUrl(src, base);
      if (normalized) found.push(normalized);
    };

    const addSrcset = (value, base) => {
      (value || "")
        .split(",")
        .forEach((part) => addUrl(part.trim().split(/\s+/)[0], base));
    };

    // Background CSS harus dibaca sebelum tag <style>/<link> dibuang.
    if (includeBackground) {
      const addBackgrounds = (css, base) => {
        const clean = (css || "").replace(/\/\*[\s\S]*?\*\//g, "");
        const declarations = clean.match(/background(?:-image)?\s*:[^;}]+/gi) || [];
        // ponytail: var(--bg) tidak di-resolve; tambah resolver custom property bila diperlukan.
        declarations.forEach((decl) => {
          for (const match of decl.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
            addUrl(match[2], base);
          }
        });
      };

      $("style").each((_, el) => addBackgrounds($(el).html(), url));
      $("[style*='background']").each((_, el) =>
        addBackgrounds($(el).attr("style"), url),
      );

      const sheets = $("link[rel~='stylesheet'][href]")
        .map((_, el) => $(el).attr("href"))
        .get()
        .filter(Boolean)
        .slice(0, 10); // ponytail: batasi 10 stylesheet; naikkan bila site punya lebih banyak.

      await Promise.all(
        sheets.map(async (href) => {
          const sheetUrl = normalizeUrl(href, url);
          if (!sheetUrl) return;
          try {
            const res = await axios.get(sheetUrl, {
              responseType: "text",
              httpsAgent,
              timeout: 10000,
              headers: { "User-Agent": USER_AGENT },
            });
            if (typeof res.data === "string") addBackgrounds(res.data, sheetUrl);
          } catch {}
        }),
      );
    }

    const ogImage = $(
      'meta[property="og:image"], meta[name="twitter:image"]',
    ).attr("content");
    if (ogImage) addUrl(ogImage, url);

    $("script, style, noscript, svg, iframe, template, meta, link").remove();
    $("[hidden], [aria-hidden='true'], [style*='display:none']").remove();

    $("img").each((_, el) => {
      const image = $(el);
      ["src", "data-src", "data-original", "poster"].forEach((attr) =>
        addUrl(image.attr(attr), url),
      );
      addSrcset(image.attr("srcset"), url);
    });
    $("source[srcset]").each((_, el) => addSrcset($(el).attr("srcset"), url));

    const uniqueImgs = [...new Set(found)];

    return Response.json({
      url,
      total_images: uniqueImgs.length,
      images: uniqueImgs,
    });
  } catch (err) {
    console.error("Image Extractor error:", err);
    return Response.json(
      { error: `Gagal mengambil gambar: ${err.message}` },
      { status: 500 },
    );
  }
}

function normalizeUrl(src, base) {
  if (/^(data|blob):/i.test(src)) return null;
  if (src.startsWith("//")) return `https:${src}`;
  try {
    return new URL(src, base).toString();
  } catch {
    return null;
  }
}
