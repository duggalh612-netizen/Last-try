// api/live.js
import fetch from "node-fetch";
import * as cheerio from "cheerio";

/**
 * Usage:
 * /api/live?train=12955&date=05-Sep-2025&code=harshduggal0090
 * date is optional. code is mandatory.
 */

const SECRET = "harshduggal0090";

// Small helpers
const ok = (res, data) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(data);
};
const bad = (res, code, msg) => res.status(code).json({ error: msg });

export default async function handler(req, res) {
  // CORS preflight
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(200).end();
  }

  const { train, date, code } = req.query;

  if (code !== SECRET) return bad(res, 403, "Unauthorized");
  if (!train) return bad(res, 400, "Missing ?train=<trainNo>");

  // 1) Try ERAIL “live” page (more structured text)
  const urls = [
    // ERAIL live-running status patterns (we'll try both common paths)
    `https://erail.in/rail/live-train-status/${encodeURIComponent(train)}/${encodeURIComponent(date || "")}`,
    `https://erail.in/train-running-status/${encodeURIComponent(train)}`
  ];

  // Generic fetch with desktop UA
  async function grab(url) {
    const resp = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } });
    if (!resp.ok) throw new Error(`Fetch failed ${resp.status}`);
    return await resp.text();
  }

  // Robust parser that:
  // - Finds headline/status text
  // - Finds a progress table by looking for table headers containing “Station”, “Sch Arr/Dep”, etc.
  // - Builds a clean JSON
  function parse(html) {
    const $ = cheerio.load(html);

    // Headline / status block (fallbacks)
    const headline =
      $(".RunningStatus, #runningstatus, .rsdiv, #divRunningStatus").text().trim() ||
      $("h1,h2,h3,p").filter((_, el) => $(el).text().toLowerCase().includes("running status")).first().text().trim() ||
      "";

    // Train name (best-effort)
    const trainName =
      $("#spnTrainName, .trainname, .trainName, .h_trainname").first().text().trim() ||
      ($("title").text().split("|")[0] || "").trim();

    // Try to find a table that looks like a status/progress table
    let table = null;
    $("table").each((_, t) => {
      const head = $(t).find("tr").first().text().toLowerCase();
      if (
        head.includes("station") &&
        (head.includes("arr") || head.includes("dep") || head.includes("status") || head.includes("delay"))
      ) {
        table = $(t);
        return false; // break
      }
    });

    // Extract rows
    const stops = [];
    if (table) {
      const headers = [];
      table.find("tr").each((i, tr) => {
        const tds = $(tr).find("th,td");
        if (i === 0) {
          tds.each((_, th) => headers.push($(th).text().trim().toLowerCase()));
        } else if (tds.length) {
          const row = {};
          tds.each((j, td) => {
            const key = headers[j] || `col_${j}`;
            row[key] = $(td).text().replace(/\s+/g, " ").trim();
          });
          // Normalize common fields
          stops.push({
            station: row["station"] || row["station name"] || row["col_0"] || "",
            sch_arr: row["sch arr"] || row["sch. arr"] || row["scheduled arrival"] || "",
            act_arr: row["act arr"] || row["act. arr"] || row["actual arrival"] || "",
            sch_dep: row["sch dep"] || row["sch. dep"] || row["scheduled departure"] || "",
            act_dep: row["act dep"] || row["act. dep"] || row["actual departure"] || "",
            halt: row["halt"] || "",
            day: row["day"] || "",
            distance: row["distance"] || row["km"] || "",
            status: row["status"] || row["remark"] || "",
          });
        }
      });
    }

    // Heuristics: current & next station from stops (first with “Arrived/Departed/ETA” hints)
    let current_station = "";
    let next_station = "";
    for (let i = 0; i < stops.length; i++) {
      const s = (stops[i].status || "").toLowerCase();
      if (s.includes("arrived") || s.includes("departed") || s.includes("pf")) {
        current_station = stops[i].station;
        next_station = (stops[i + 1] && stops[i + 1].station) || "";
      }
    }

    return {
      train_no: String(train).trim(),
      train_name: trainName || "",
      date: date || "",
      headline: headline || "",
      current_station,
      next_station,
      stops
    };
  }

  // Try sources in order; if parsing fails, still return raw HTML for your own parsing
  for (const u of urls) {
    try {
      const html = await grab(u);
      const out = parse(html);
      // If we parsed at least some stops OR got a headline, consider success
      if ((out.stops && out.stops.length) || out.headline) {
        return ok(res, { source: u, ...out });
      }
      // If not parsed, still give raw html (last resort)
      return ok(res, { source: u, raw_html: html });
    } catch (e) {
      // try next url
    }
  }

  return bad(res, 502, "Could not fetch/parse live status from sources");
}
