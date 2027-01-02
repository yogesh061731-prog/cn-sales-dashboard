import http from "node:http";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

try {
  const { readFileSync } = await import("node:fs");
  const env = readFileSync('.env', 'utf8');
  env.split('\n').forEach(line => {
    const [key, ...val] = line.split('=');
    if (key && val.length) process.env[key.trim()] = val.join('=').trim();
  });
} catch(e) {}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const SHEET_ID = "1tXZjag4kJYqO2ZG5EXwKp559dkUiC3lgoSRiEs1yA-4";
const PORT = Number(process.env.PORT || 4173);
const RESTRUCTURE_MONTH = "2027-01";
// Simple manager login (Yogesh, 2027-01-02): official email allowlist plus
// one shared team password. Password and session secret are read from
// config.local.json on Yogesh's Mac only and are never pushed to GitHub.
let LOCAL_CONFIG = {};
try { LOCAL_CONFIG = JSON.parse(readFileSync(path.join(__dirname, "config.local.json"), "utf8")); } catch {}
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || LOCAL_CONFIG.dashboardPassword || "";
const SESSION_SECRET = process.env.SESSION_SECRET || LOCAL_CONFIG.sessionSecret || "";
const ALLOWED_EMAILS = new Set([
  "yogesh.gautam01@codingninjas.com",
  "richard.daniel@codingninjas.com",
  "aman.jaiswal@codingninjas.com",
  "aakash.kumar@codingninjas.com",
  "priyanka.jaiswal@codingninjas.com",
  "azhaan.yezdani@codingninjas.com",
  "nancy.k@codingninjas.com",
  "pranjali.j@codingninjas.com",
  "rishab.r@codingninjas.com",
  "toffa@codingninjas.com",
  "ishanvi.b@codingninjas.com",
]);
const SESSION_COOKIE = "cn_sales_session";
function b64url(buf) { return Buffer.from(buf).toString("base64url"); }
function signSession(email) {
  const payload = b64url(JSON.stringify({ email, exp: Date.now() + 12 * 60 * 60 * 1000 }));
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}
function sessionEmail(req) {
  if (!SESSION_SECRET) return "";
  const cookie = String(req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith(SESSION_COOKIE + "="));
  if (!cookie) return "";
  const value = decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1));
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return "";
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return "";
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.email || data.exp < Date.now() || !ALLOWED_EMAILS.has(String(data.email).toLowerCase())) return "";
    return String(data.email).toLowerCase();
  } catch { return ""; }
}
function loginPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Yogesh's Sales Desk</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101828;font-family:Arial,sans-serif}.box{background:#1a2235;border:1px solid #2a3347;border-radius:16px;padding:40px 36px;width:min(380px,calc(100vw - 32px));text-align:center;color:#fff;box-sizing:border-box}.logo{width:52px;height:52px;background:#d32f2f;border-radius:12px;display:grid;place-items:center;font-weight:800;margin:0 auto 20px}.sub{color:#8090a8;font-size:13px;margin:8px 0 24px}input{width:100%;height:44px;background:#0d1626;border:1px solid #2a3347;border-radius:8px;color:#fff;font-size:15px;padding:0 16px;outline:none;box-sizing:border-box;margin-bottom:10px}button{width:100%;height:44px;background:#d32f2f;border:none;border-radius:8px;color:#fff;font-size:15px;font-weight:700;cursor:pointer}.err{color:#f87171;font-size:13px;min-height:20px;margin-top:12px}</style></head><body><form class="box" id="f"><div class="logo">CN</div><h2>Yogesh's Sales Desk</h2><div class="sub">Login with your official Coding Ninjas email ID.</div><input id="email" type="email" placeholder="Official email ID" autocomplete="username" required><input id="password" type="password" placeholder="Password" autocomplete="current-password" required><button>Unlock Dashboard</button><div class="err" id="err"></div></form><script>document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();const res=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:document.getElementById('email').value,password:document.getElementById('password').value})});if(res.ok){location.href='/';return;}const d=await res.json().catch(()=>({}));document.getElementById('err').textContent=d.error||'Login failed.';});</script></body></html>`;
}
async function readJsonBody(req) {
  let body = "";
  for await (const chunk of req) { body += chunk; if (body.length > 20000) throw new Error("Body too large"); }
  return JSON.parse(body || "{}");
}
function passwordMatches(input) {
  if (!DASHBOARD_PASSWORD) return false;
  const a = Buffer.from(String(input || ""));
  const b = Buffer.from(DASHBOARD_PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const DISABLE_NOTIFICATIONS = process.env.DISABLE_NOTIFICATIONS === "1";
const FIXTURE_FILE = process.env.SALES_DASHBOARD_FIXTURE_JSON || "";

// January 2027 restructuring (confirmed by Yogesh, 2027-01-01).
// Team Mapping in the sheet is month-effective: for a sale/target month,
// use that month's mapping snapshot if present, otherwise carry forward
// the latest earlier snapshot. A future snapshot never rewrites past
// months. Mid-month transfers therefore take effect from the next month
// unless Yogesh approves a genuine-error correction to the frozen month.
// This built-in January snapshot is only a fallback if the Team Mapping
// tab is absent or empty, so the dashboard still works before sheet setup.
const JAN_TEAMS = [
  { team: "Nancy", role: "ATL", leaderKey: "nancy", productGroup: "Student", reportingManager: "Aman", bdes: ["Sourav", "Vani", "Ansh"] },
  { team: "Pranjali", role: "ATL", leaderKey: "pranjali", productGroup: "Student", reportingManager: "Aman", bdes: ["Alisha", "Shubham B", "Tejas"] },
  { team: "Aman", role: "TL", leaderKey: "aman", productGroup: "Student", reportingManager: "Yogesh", bdes: ["Sushant", "Abhinav", "Anshul", "Aryan", "Shalini", "Varsha", "Tanishika"] },
  { team: "Aakash", role: "TL", leaderKey: "aakash", productGroup: "Gen AI JB", reportingManager: "Richard", bdes: ["Subham", "Rudraksh", "Samuel", "Neelesh", "Soumendu", "Charu", "Giriraj"] },
  { team: "Rishab", role: "ATL", leaderKey: "rishab", productGroup: "DA", reportingManager: "Richard", bdes: ["Palak", "Gevi", "Reasul"] },
  { team: "Toffa", role: "ATL", leaderKey: "toffa", productGroup: "DA", reportingManager: "Richard", bdes: ["Amrinder", "Vansh", "Ayush", "Divya", "Uday"] },
  { team: "Priyanka", role: "TL", leaderKey: "priyanka", productGroup: "DA", reportingManager: "Yogesh", bdes: ["Hemant", "Daksh", "Sameer", "Kushal", "Harsh", "Tushar", "Gurleen", "Shraddha", "Randeep"] },
  { team: "Azhaan", role: "TL", leaderKey: "azhaan", productGroup: "DA", reportingManager: "Yogesh", bdes: ["Sanchit", "Siddharth", "Bhugarb", "Rishabh", "Harshit", "Disha", "Anushka", "Bhavi", "Priyanshu"] },
  { team: "Ishanvi", role: "ATL", leaderKey: "ishanvi", productGroup: "DA", reportingManager: "Yogesh", bdes: ["Riya", "Arpit", "Soham"] },
];
const JAN_ROLLUPS = [
  { manager: "Richard", role: "Senior Manager", label: "Richard (Senior Manager)", teams: ["Aakash", "Rishab", "Toffa"] },
  { manager: "Aman", role: "TL Rollup", label: "Aman Student Rollup", teams: ["Aman", "Nancy", "Pranjali"] },
];
// Spelling variants seen in the sheet/plan. Shubham B (Student, Pranjali)
// and Subham (Gen AI JB, Aakash) are treated as two different people, as
// in December data; Sales Input dropdowns must use those exact spellings.
const COUNSELLOR_ALIASES = {
  sidharth: "siddharth",
  shradha: "shraddha",
  ishanvi: "ishanvi",
  azhan: "azhaan",
};
function counsellorKeyOf(name) {
  const first = norm(name).replace(/[^a-z ]/g, " ").trim().split(" ")[0] || "";
  return COUNSELLOR_ALIASES[first] || first;
}
function builtInMappingRows() {
  const rows = [];
  for (const t of JAN_TEAMS) {
    rows.push({ effectiveMonth: RESTRUCTURE_MONTH, bdeKey: t.leaderKey, bdeName: t.team, team: t.team, reportingManager: t.reportingManager, productGroup: t.productGroup, active: true, notes: t.role });
    for (const bde of t.bdes) rows.push({ effectiveMonth: RESTRUCTURE_MONTH, bdeKey: counsellorKeyOf(bde), bdeName: bde, team: t.team, reportingManager: t.reportingManager, productGroup: t.productGroup, active: true, notes: "" });
  }
  return rows;
}
function parseMonthValue(v) {
  const s = clean(v);
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 7);
  const dmy = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${String(dmy[2]).padStart(2, "0")}`;
  const serial = Number(s);
  if (serial > 30000 && serial < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  return "";
}
function parseDateParts(dateRaw) {
  const s = clean(dateRaw);
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return { year: Number(iso[1]), monthNum: Number(iso[2]), day: Number(iso[3]), month: `${iso[1]}-${String(iso[2]).padStart(2, "0")}` };
  const sep = s.includes("/") ? "/" : "-";
  const parts = s.split(sep);
  if (parts.length !== 3) return null;
  const a = Number(parts[0]), b = Number(parts[1]), c = Number(parts[2]);
  if (c >= 1000) return { year: c, monthNum: b, day: a, month: `${c}-${String(b).padStart(2, "0")}` };
  if (a >= 1000) return { year: a, monthNum: b, day: c, month: `${a}-${String(b).padStart(2, "0")}` };
  return null;
}
function bucketOf(statusRaw) {
  const sn = norm(statusRaw);
  if (["full payment recieved", "full payment received", "manual payment"].includes(sn)) return "Complete/RFD";
  if (sn === "refund requested") return "Refund Requested";
  if (sn === "down payment") return "Down Payment";
  if (sn === "loan in progress") return "Loan In Progress";
  return "Other";
}
function amountOf(v) {
  const ar = clean(v).toLowerCase().replace(/,/g, "").replace(/\s+/g, "");
  const mul = ar.endsWith("k") ? 1000 : 1;
  return (parseFloat(ar.endsWith("k") ? ar.slice(0, -1) : ar) || 0) * mul;
}
function achievementValue(productGroup, totalAmount, dpAmount) {
  if (productGroup === "Student" || productGroup === "Students") {
    if (totalAmount < 50000) return 0.25;
    if (totalAmount < 91000) return 1;
    return 2;
  }
  if (productGroup === "FDE") return totalAmount >= 80000 ? 1 : 0.5;
  // DA / JB / Gen AI JB slab (Aakash moved to this slab from Jan 2027).
  if (totalAmount < 100000) return 0.5;
  if (dpAmount === 1000) return 0.8;
  return 1;
}
function oldProductGroup(manager) {
  if (manager === "Aman") return "Students";
  if (manager === "Aakash") return "FDE";
  return "JB";
}
function workingDayInfo(month) {
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let total = 0;
  for (let d = 1; d <= days; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 0) total++;
  const ist = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const cur = `${ist.getFullYear()}-${String(ist.getMonth() + 1).padStart(2, "0")}`;
  let elapsed = 0;
  if (month < cur) elapsed = total;
  else if (month === cur) {
    for (let d = 1; d <= ist.getDate(); d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 0) elapsed++;
  }
  return { total, elapsed };
}


// ── Email config ─────────────────────────────────────────────
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const EMAIL_FROM = "onboarding@resend.dev";
const EMAIL_REPLY_TO = "yogesh.gautam01@codingninjas.com";
const EMAIL_TO = ["yogesh061731@gmail.com"]; // temporary until domain verified

// ── WhatsApp config ──────────────────────────────────────────
const TWILIO_SID = process.env.TWILIO_SID || "";
const TWILIO_TOKEN = process.env.TWILIO_TOKEN || "";
const TWILIO_FROM = "whatsapp:+14155238886";
const WHATSAPP_TO = ["whatsapp:+918178131435"];

// ── CSV parser ───────────────────────────────────────────────
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (quoted) {
      if (ch === '"' && next === '"') { cell += '"'; i++; }
      else if (ch === '"') { quoted = false; }
      else { cell += ch; }
    } else if (ch === '"') { quoted = true; }
    else if (ch === ',') { row.push(cell); cell = ""; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== '\r') { cell += ch; }
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function clean(v) { return String(v ?? "").trim(); }
function norm(v) { return clean(v).toLowerCase().replace(/[\s\n\r]+/g, " "); }
function parseNum(v) { return parseFloat(clean(v).replace(/,/g, "")) || 0; }
function parsePct(v) {
  const s = clean(v);
  if (s.endsWith("%")) return parseFloat(s) / 100 || 0;
  return parseFloat(s) || 0;
}
function monthLabel(k) {
  if (!k || !k.includes("-")) return k;
  const [y, mo] = k.split("-").map(Number);
  return new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, mo - 1, 1)));
}
function rowsToObjects(rows) {
  if (rows.length < 2) return [];
  const hdr = rows[0].map(h => norm(h));
  return rows.slice(1).filter(r => r.some(c => clean(c))).map(r => {
    const o = {};
    hdr.forEach((h, i) => o[h] = clean(r[i] ?? ""));
    return o;
  });
}

function findVal(r, ...keywords) {
  for (const kw of keywords) {
    if (r[kw] !== undefined) return r[kw];
  }
  for (const kw of keywords) {
    const words = kw.split(" ").filter(Boolean);
    const found = Object.entries(r).find(([k]) => words.every(w => k.includes(w)));
    if (found) return found[1];
  }
  return "";
}

async function loadSheetCsv(sheetName) {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for sheet "${sheetName}"`);
  return parseCsv(await response.text());
}

// ── XLSX workbook export ─────────────────────────────────────
// The gviz CSV feed can serve a stale cached copy for a day or more
// (seen 2026-12-04/05: Nabin Bhatra's Rs 1,20,000 filled in the live
// sheet, blank in the feed, so the dashboard showed Bhugarb at 1.5
// instead of 2). The full workbook download
// (.../export?format=xlsx) is a different serving path and was up to
// date both times. So the dashboard now reads the workbook first and
// only falls back to the gviz feed if the download fails.
// Dependency-free: Node's built-in zlib inflates the zip, and the
// sheet XML is read with small regexes (Google's export writes plain
// cached <v> values, so no formula evaluation is needed).
function decodeXml(s) {
  return String(s ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function unzipXlsx(buf, keep) {
  // Find the end-of-central-directory record and walk the central
  // directory (local headers carry zero sizes here: bit 3 is set).
  // `keep` skips inflating entries the dashboard never reads, notably
  // the 30 MB Source Reconciliation sheet and the drawings.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("XLSX: no end-of-central-directory record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("XLSX: bad central directory entry");
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    const lh = localOff;
    if (buf.readUInt32LE(lh) !== 0x04034b50) throw new Error("XLSX: bad local header");
    const dataStart = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
    if (!keep || keep(name)) {
      const comp = buf.subarray(dataStart, dataStart + compSize);
      files.set(name, method === 8 ? zlib.inflateRawSync(comp) : Buffer.from(comp));
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
function excelSerialToString(serial, formatCode) {
  const days = Math.floor(Number(serial));
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  if (formatCode && /yyyy-mm/i.test(formatCode)) return `${y}-${String(m).padStart(2, "0")}`;
  return `${day}-${m}-${y}`;
}
function parseXlsxWorkbook(buf, onlyNames) {
  // Two passes over the zip: first only the small meta files, so the
  // wanted worksheet paths are known before inflating anything big.
  const META = new Set(["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/sharedStrings.xml"]);
  const metaFiles = unzipXlsx(buf, (n) => META.has(n));
  const getMeta = (name) => { const f = metaFiles.get(name); if (!f) throw new Error(`XLSX: missing ${name}`); return f.toString("utf8"); };
  // Sheet names -> worksheet files, via workbook.xml + its rels.
  const rels = new Map();
  for (const m of getMeta("xl/_rels/workbook.xml.rels").matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) rels.set(m[1], m[2]);
  const sheets = new Map();
  for (const tag of getMeta("xl/workbook.xml").matchAll(/<sheet [^>]*\/>/g)) {
    const name = / name="([^"]+)"/.exec(tag[0])?.[1];
    const rid = / r:id="([^"]+)"/.exec(tag[0])?.[1];
    if (name && rid && rels.get(rid)) sheets.set(name, "xl/" + rels.get(rid).replace(/^\//, ""));
  }
  const wantedFiles = new Set([...sheets].filter(([name]) => !onlyNames || onlyNames.has(name)).map(([, f]) => f));
  const files = unzipXlsx(buf, (n) => META.has(n) || wantedFiles.has(n));
  const get = (name) => { const f = files.get(name); if (!f) throw new Error(`XLSX: missing ${name}`); return f.toString("utf8"); };
  // Number formats: custom codes + each style's numFmtId.
  const styles = files.has("xl/styles.xml") ? get("xl/styles.xml") : "";
  const fmtCodes = new Map();
  for (const m of styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)) fmtCodes.set(Number(m[1]), decodeXml(m[2]));
  const styleFmts = [];
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || "";
  for (const m of xfs.matchAll(/<xf [^>]*numFmtId="(\d+)"/g)) styleFmts.push(Number(m[1]));
  const isDateFmt = (id) => {
    if ([14, 15, 16, 17, 22].includes(id)) return true;
    const code = fmtCodes.get(id) || "";
    return /y/i.test(code) && (/m/i.test(code) || /d/i.test(code));
  };
  // Shared strings.
  const shared = [];
  if (files.has("xl/sharedStrings.xml")) {
    for (const si of get("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join(""));
    }
  }
  const colIndex = (letters) => { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const out = new Map();
  for (const [name, file] of sheets) {
    if (onlyNames && !onlyNames.has(name)) continue; // e.g. skip the 27k-row Source Reconciliation tab
    const xml = get(file);
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of rowMatch[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1], inner = c[2] || "";
        const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1];
        if (!ref) continue;
        const type = / t="([^"]+)"/.exec(attrs)?.[1] || "";
        const styleId = / s="(\d+)"/.exec(attrs)?.[1];
        let val = "";
        if (type === "inlineStr") {
          val = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join("");
        } else {
          const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          if (v !== undefined) {
            if (type === "s") val = shared[Number(v)] ?? "";
            else if (type === "e") val = "";
            else if (type === "str") val = decodeXml(v);
            else if (styleId !== undefined && isDateFmt(styleFmts[Number(styleId)] ?? 0) && /^-?\d+(\.\d+)?$/.test(v)) {
              val = excelSerialToString(v, fmtCodes.get(styleFmts[Number(styleId)] ?? 0) || "");
            } else val = v;
          }
        }
        row[colIndex(ref)] = val;
      }
      // Trim trailing empty cells, keep the row only if it has content.
      let end = row.length;
      while (end > 0 && (row[end - 1] === undefined || row[end - 1] === "")) end--;
      if (end > 0) rows.push(Array.from({ length: end }, (_, i) => row[i] ?? ""));
    }
    out.set(name, rows);
  }
  return out;
}
async function loadWorkbookXlsx() {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=xlsx`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for XLSX export`);
  // Only the tabs the dashboard reads; the rest (Source Reconciliation,
  // TS, Target Sheet, Dashboard) are never parsed.
  const onlyNames = new Set(["Rebuilt MOM", "Rebuilt BDE Rankings", "Azhaan", "Nazim", "Priyanka", "Sneha", "Aman", "Richard", "Aakash", "Sales Input", "Team Mapping", "Manual Targets"]);
  return parseXlsxWorkbook(Buffer.from(await response.arrayBuffer()), onlyNames);
}

function parseMOM(rows) {
  return rowsToObjects(rows)
    .filter(r => r.month && r.manager && r.month.match(/^\d{4}-\d{2}$/))
    .map(r => ({
      month: r.month, monthLabel: monthLabel(r.month), manager: r.manager,
      totalEntries: parseNum(findVal(r, "total dump entries")),
      complete: parseNum(findVal(r, "complete/rfd")),
      achievement: parseNum(r["achievement count"] || Object.entries(r).find(([k])=>k.includes("achievement")&&k.includes("count"))?.[1] || "0"),
      refunds: parseNum(findVal(r, "refunds")),
      downPayment: parseNum(findVal(r, "down payment")),
      loanInProgress: parseNum(findVal(r, "loan in progress")),
      completedAmount: parseNum(findVal(r, "completed amount")),
      target: parseNum(findVal(r, "target")),
      achievementPct: parsePct(findVal(r, "achievement %")),
      refundRate: parsePct(findVal(r, "refund rate")),
      activeBdes: parseNum(findVal(r, "active bdes")),
      productivity: parseNum(findVal(r, "productivity/bde")),
      totalWorkingDays: parseNum(findVal(r, "total working days")),
      workingDaysElapsed: parseNum(findVal(r, "working days elapsed")),
      targetTillDate: parseNum(findVal(r, "target till date")),
      mtdDeficit: parseNum(findVal(r, "mtd deficit")),
      requiredDrr: parseNum(findVal(r, "required drr")),
    }));
}

function parseBDE(rows) {
  return rowsToObjects(rows)
    .filter(r => r.month && r.manager && r["bde/counsellor"] && r.month.match(/^\d{4}-\d{2}$/))
    .map(r => ({
      month: r.month, manager: r.manager,
      counsellor: r["bde/counsellor"], counsellorKey: r["counsellor key"],
      totalEntries: parseNum(findVal(r, "total dump entries")),
      complete: parseNum(findVal(r, "complete/rfd")),
      orderCount: parseNum(findVal(r, "order count")),
      achievement: parseNum(r["achievement count"] || Object.entries(r).find(([k])=>k.includes("achievement")&&k.includes("count"))?.[1] || "0"),
      refunds: parseNum(findVal(r, "refunds")),
      downPayment: parseNum(findVal(r, "down payment")),
      loanInProgress: parseNum(findVal(r, "loan in progress")),
      completedAmount: parseNum(findVal(r, "completed amount")),
      target: parseNum(findVal(r, "target")),
      achievementPct: parsePct(findVal(r, "achievement %")),
      refundRate: parsePct(findVal(r, "refund rate")),
      overallRank: parseNum(findVal(r, "overall rank")),
      status: findVal(r, "status flag", "status"),
    }));
}

// ── January 2027 restructuring data builders ─────────────────
function parseTeamMapping(rows) {
  return rowsToObjects(rows).map(r => ({
    effectiveMonth: parseMonthValue(findVal(r, "effective month", "month")),
    bdeKey: counsellorKeyOf(findVal(r, "bde key", "counsellor key") || findVal(r, "bde name", "bde", "counsellor name")),
    bdeName: clean(findVal(r, "bde name", "bde", "counsellor name", "display name")),
    team: clean(findVal(r, "frontline team", "team", "manager")),
    reportingManager: clean(findVal(r, "reporting manager", "reporting")),
    productGroup: clean(findVal(r, "product group", "product")) || "DA",
    active: !["no", "false", "0", "inactive"].includes(norm(findVal(r, "active") || "yes")),
    notes: clean(findVal(r, "notes", "note", "role")),
  })).filter(r => r.effectiveMonth && r.bdeKey && r.team);
}
function parseManualTargets(rows) {
  return rowsToObjects(rows).map(r => ({
    month: parseMonthValue(r.month),
    manager: clean(r.manager),
    bdeKey: counsellorKeyOf(findVal(r, "counsellor key", "bde key") || findVal(r, "display name", "bde name")),
    bdeName: clean(findVal(r, "display name", "bde name", "bde/counsellor")),
    target: parseNum(findVal(r, "monthly target", "target")),
  })).filter(r => r.month >= RESTRUCTURE_MONTH && r.bdeKey);
}
function parseSalesInput(rows) {
  const headerIdx = rows.findIndex(r => {
    const h = r.map(x => norm(x));
    return h.some(x => x.includes("counsellor")) && h.some(x => x.includes("learner") || x.includes("total amount") || x.includes("status"));
  });
  if (headerIdx < 0) return [];
  const hdr = rows[headerIdx].map(h => norm(h));
  const col = (...names) => {
    for (const n of names) { const i = hdr.indexOf(n); if (i >= 0) return i; }
    for (const n of names) { const i = hdr.findIndex(h => n.split(" ").every(w => h.includes(w))); if (i >= 0) return i; }
    return -1;
  };
  const idx = {
    date: col("enrollment date", "date"), counsellor: col("counsellor name", "counsellor", "bde name"),
    learner: col("learner's name", "learner name", "learner"), amount: col("total amount", "amount"),
    status: col("status", "loan stage"), dp: col("dp amount", "dp"),
  };
  const out = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    const dateRaw = clean(row[idx.date] || "");
    const parsed = parseDateParts(dateRaw);
    if (!parsed || parsed.month < RESTRUCTURE_MONTH) continue;
    const counsellor = clean(row[idx.counsellor] || "");
    const learner = clean(row[idx.learner] || "");
    const statusRaw = clean(row[idx.status] || "");
    if (!counsellor && !learner && !statusRaw) continue;
    out.push({
      date: dateRaw, month: parsed.month, counsellor, counsellorKey: counsellorKeyOf(counsellor),
      learner, amount: amountOf(row[idx.amount] || ""), dpAmount: amountOf(row[idx.dp] || ""),
      status: statusRaw, bucket: bucketOf(statusRaw),
    });
  }
  return out;
}
function buildJanData({ salesInputRows, teamMappingRows, manualTargetRows }) {
  const quality = { mappingSource: "Team Mapping tab", mappingMonthUsed: {}, duplicateMappingKeys: [], duplicateTargetKeys: [], duplicateBdeNames: [], unmappedSales: [], missingTargets: [] };
  let mappingRows = parseTeamMapping(teamMappingRows || []);
  if (!mappingRows.length) { mappingRows = builtInMappingRows(); quality.mappingSource = "built-in January 2027 fallback (Team Mapping tab absent or empty)"; }
  const snapshots = new Map();
  for (const r of mappingRows) {
    if (!snapshots.has(r.effectiveMonth)) snapshots.set(r.effectiveMonth, []);
    snapshots.get(r.effectiveMonth).push(r);
  }
  const snapshotMonths = [...snapshots.keys()].sort();
  const snapshotFor = (month) => {
    const usable = snapshotMonths.filter(m => m <= month).at(-1);
    if (usable) { quality.mappingMonthUsed[month] = usable; return snapshots.get(usable); }
    quality.mappingMonthUsed[month] = RESTRUCTURE_MONTH + " (built-in fallback)";
    return builtInMappingRows();
  };
  const targets = parseManualTargets(manualTargetRows || []);
  const salesIn = parseSalesInput(salesInputRows || []);
  const months = [...new Set([...targets.map(r => r.month), ...salesIn.map(r => r.month)])].sort();
  const momRows = [], bdeRows = [], sales = [], rollupRows = [];
  for (const month of months) {
    const snapshot = snapshotFor(month);
    const byKey = new Map();
    const nameTeams = new Map();
    for (const r of snapshot) {
      if (!nameTeams.has(r.bdeKey)) nameTeams.set(r.bdeKey, new Set());
      nameTeams.get(r.bdeKey).add(r.team);
      if (!r.active) continue;
      if (byKey.has(r.bdeKey)) quality.duplicateMappingKeys.push({ month, bdeKey: r.bdeKey, teams: [byKey.get(r.bdeKey).team, r.team] });
      else byKey.set(r.bdeKey, r);
    }
    for (const [key, teams] of nameTeams) if (teams.size > 1) quality.duplicateBdeNames.push({ month, bdeKey: key, teams: [...teams] });
    const leaderKeyByTeam = new Map();
    for (const r of snapshot) if (r.active && (norm(r.notes).includes("tl") || norm(r.notes).includes("atl") || counsellorKeyOf(r.bdeName) === counsellorKeyOf(r.team))) leaderKeyByTeam.set(r.team, r.bdeKey);
    // Targets: mapping wins over the Manager column, so old manager names
    // in Manual Targets still land on the January frontline team.
    const targetById = new Map();
    const pseudoBdes = new Map();
    for (const t of targets.filter(r => r.month === month)) {
      const mapped = byKey.get(t.bdeKey);
      const team = mapped ? mapped.team : (snapshot.some(r => r.team === t.manager) ? t.manager : "Unmapped");
      const id = `${t.bdeKey}|${team}`;
      if (targetById.has(id)) quality.duplicateTargetKeys.push({ month, bdeKey: t.bdeKey, team });
      targetById.set(id, t.target); // last row wins; duplicate is reported, never double-counted
      if (!mapped && !pseudoBdes.has(id)) pseudoBdes.set(id, { bdeKey: t.bdeKey, bdeName: t.bdeName || t.bdeKey, team, reportingManager: "", productGroup: "DA", active: true, notes: "Missing from Team Mapping" });
    }
    for (const r of snapshot) {
      if (!r.active) continue;
      const isLeader = leaderKeyByTeam.get(r.team) === r.bdeKey;
      if (!isLeader && !targetById.has(`${r.bdeKey}|${r.team}`)) quality.missingTargets.push({ month, bdeKey: r.bdeKey, bdeName: r.bdeName, team: r.team });
    }
    const monthSales = [];
    for (const s of salesIn.filter(r => r.month === month)) {
      const mapped = byKey.get(s.counsellorKey);
      const team = mapped ? mapped.team : "Unmapped";
      const productGroup = mapped ? mapped.productGroup : "DA";
      const orderCount = s.bucket === "Complete/RFD" ? achievementValue(productGroup, s.amount, s.dpAmount) : 0;
      const isSelf = mapped && leaderKeyByTeam.get(team) === s.counsellorKey;
      if (!mapped) quality.unmappedSales.push({ month, counsellor: s.counsellor, learner: s.learner, date: s.date });
      const row = {
        ...s, manager: team, team, reportingManager: mapped ? mapped.reportingManager : "",
        productGroup, orderCount, achievement: (!mapped || isSelf) ? 0 : orderCount, source: "Sales Input",
      };
      monthSales.push(row); sales.push(row);
      const id = `${s.counsellorKey}|${team}`;
      if (!mapped && !pseudoBdes.has(id)) pseudoBdes.set(id, { bdeKey: s.counsellorKey, bdeName: s.counsellor, team, reportingManager: "", productGroup, active: true, notes: "Missing from Team Mapping" });
    }
    const bdeDefs = [...snapshot.filter(r => r.active), ...pseudoBdes.values()];
    const seenBde = new Set();
    const monthBdes = [];
    for (const def of bdeDefs) {
      const id = `${def.bdeKey}|${def.team}`;
      if (seenBde.has(id)) continue;
      seenBde.add(id);
      const rows = monthSales.filter(s => s.counsellorKey === def.bdeKey && s.team === def.team);
      const complete = rows.filter(s => s.bucket === "Complete/RFD").length;
      const refunds = rows.filter(s => s.bucket === "Refund Requested").length;
      const achievement = rows.reduce((a, s) => a + s.achievement, 0);
      const target = targetById.get(id) || 0;
      const bde = {
        month, manager: def.team, team: def.team, reportingManager: def.reportingManager,
        productGroup: def.productGroup, counsellor: def.bdeName, counsellorKey: def.bdeKey,
        totalEntries: rows.length, complete, orderCount: rows.reduce((a, s) => a + s.orderCount, 0),
        achievement, refunds,
        downPayment: rows.filter(s => s.bucket === "Down Payment").length,
        loanInProgress: rows.filter(s => s.bucket === "Loan In Progress").length,
        completedAmount: rows.filter(s => s.bucket === "Complete/RFD").reduce((a, s) => a + s.amount, 0),
        target, achievementPct: target > 0 ? achievement / target : (achievement > 0 ? 1 : 0),
        refundRate: rows.length ? refunds / rows.length : 0, overallRank: 0, status: "",
        isLeader: leaderKeyByTeam.get(def.team) === def.bdeKey,
      };
      monthBdes.push(bde); bdeRows.push(bde);
    }
    const teamOrder = [...JAN_TEAMS.map(t => t.team), ...[...new Set(snapshot.map(r => r.team))].filter(t => !JAN_TEAMS.some(x => x.team === t)).sort()];
    if (monthSales.some(s => s.team === "Unmapped") || monthBdes.some(b => b.team === "Unmapped")) teamOrder.push("Unmapped");
    const wd = workingDayInfo(month);
    const monthMoms = [];
    for (const team of [...new Set(teamOrder)]) {
      const rows = monthSales.filter(s => s.team === team);
      const bdes = monthBdes.filter(b => b.team === team);
      if (!snapshot.some(r => r.team === team) && !rows.length && !bdes.length) continue;
      const meta = snapshot.find(r => r.team === team) || {};
      const achievement = rows.reduce((a, s) => a + s.achievement, 0);
      const target = bdes.reduce((a, b) => a + b.target, 0);
      const refunds = rows.filter(s => s.bucket === "Refund Requested").length;
      const activeBdes = bdes.filter(b => !b.isLeader && (b.target > 0 || b.totalEntries > 0)).length;
      const targetTillDate = wd.total ? target * wd.elapsed / wd.total : 0;
      const remaining = wd.total - wd.elapsed;
      const mom = {
        month, monthLabel: monthLabel(month), manager: team, team,
        reportingManager: meta.reportingManager || "", productGroup: meta.productGroup || "DA",
        role: (JAN_TEAMS.find(t => t.team === team) || {}).role || ((snapshot.find(r => r.team === team && /^(tl|atl)$/i.test(clean(r.notes))) || {}).notes || ""),
        rowType: "frontline", totalEntries: rows.length,
        complete: rows.filter(s => s.bucket === "Complete/RFD").length,
        achievement, refunds,
        downPayment: rows.filter(s => s.bucket === "Down Payment").length,
        loanInProgress: rows.filter(s => s.bucket === "Loan In Progress").length,
        completedAmount: rows.filter(s => s.bucket === "Complete/RFD").reduce((a, s) => a + s.amount, 0),
        target, achievementPct: target > 0 ? achievement / target : 0,
        refundRate: rows.length ? refunds / rows.length : 0,
        activeBdes, productivity: activeBdes ? achievement / activeBdes : 0,
        totalWorkingDays: wd.total, workingDaysElapsed: wd.elapsed, targetTillDate,
        mtdDeficit: Math.max(0, targetTillDate - achievement),
        requiredDrr: remaining > 0 ? Math.max(0, target - achievement) / remaining : 0,
      };
      monthMoms.push(mom); momRows.push(mom);
    }
    for (const roll of JAN_ROLLUPS) {
      const rows = monthMoms.filter(r => roll.teams.includes(r.team));
      if (!rows.length) continue;
      const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
      const achievement = sum("achievement"), target = sum("target"), entries = sum("totalEntries"), refunds = sum("refunds");
      const targetTillDate = sum("targetTillDate"), remaining = wd.total - wd.elapsed;
      rollupRows.push({
        month, monthLabel: monthLabel(month), manager: roll.manager, team: roll.label, label: roll.label,
        teams: roll.teams, reportingManager: "Yogesh", productGroup: "Rollup", role: roll.role, rowType: "rollup",
        totalEntries: entries, complete: sum("complete"), achievement, refunds,
        downPayment: sum("downPayment"), loanInProgress: sum("loanInProgress"),
        completedAmount: sum("completedAmount"), target,
        achievementPct: target > 0 ? achievement / target : 0,
        refundRate: entries ? refunds / entries : 0,
        activeBdes: sum("activeBdes"), productivity: sum("activeBdes") ? achievement / sum("activeBdes") : 0,
        totalWorkingDays: wd.total, workingDaysElapsed: wd.elapsed, targetTillDate,
        mtdDeficit: Math.max(0, targetTillDate - achievement),
        requiredDrr: remaining > 0 ? Math.max(0, target - achievement) / remaining : 0,
      });
    }
  }
  return { momRows, bdeRows, sales, rollupRows, dataQuality: quality, months };
}

async function dashboardData() {
const MANAGERS = ["Azhaan", "Nazim", "Priyanka", "Sneha", "Aman", "Richard", "Aakash"];
  let momRows, bdeRows, rawTabs, dataSource;
  let salesInputRows = [], teamMappingRows = [], manualTargetRows = [];
  if (FIXTURE_FILE) {
    // Local test fixture only: JSON { tabs: { "Sheet Name": [[...rows]] } }.
    const fixture = JSON.parse(readFileSync(FIXTURE_FILE, "utf8"));
    const sheet = (name) => fixture.tabs?.[name] || [];
    momRows = parseMOM(sheet("Rebuilt MOM"));
    bdeRows = parseBDE(sheet("Rebuilt BDE Rankings"));
    rawTabs = MANAGERS.map(m => sheet(m));
    salesInputRows = sheet("Sales Input"); teamMappingRows = sheet("Team Mapping"); manualTargetRows = sheet("Manual Targets");
    dataSource = "Local test fixture";
  } else try {
    const wb = await loadWorkbookXlsx();
    const sheet = (name) => wb.get(name) || [];
    momRows = parseMOM(sheet("Rebuilt MOM"));
    bdeRows = parseBDE(sheet("Rebuilt BDE Rankings"));
    rawTabs = MANAGERS.map(m => sheet(m));
    salesInputRows = sheet("Sales Input"); teamMappingRows = sheet("Team Mapping"); manualTargetRows = sheet("Manual Targets");
    dataSource = "Rebuilt MOM + Rebuilt BDE Rankings (XLSX export)";
  } catch (err) {
    console.error("XLSX load failed, falling back to gviz feed:", err.message);
    const optionalCsv = (name) => loadSheetCsv(name).catch(() => []);
    [momRows, bdeRows, ...rawTabs] = await Promise.all([
      loadSheetCsv("Rebuilt MOM").then(parseMOM),
      loadSheetCsv("Rebuilt BDE Rankings").then(parseBDE),
      ...MANAGERS.map(m => loadSheetCsv(m)),
    ]);
    [salesInputRows, teamMappingRows, manualTargetRows] = await Promise.all([
      optionalCsv("Sales Input"), optionalCsv("Team Mapping"), optionalCsv("Manual Targets"),
    ]);
    dataSource = "Rebuilt MOM + Rebuilt BDE Rankings (live)";
  }
  // Old manager/Rebuilt tabs are frozen history up to Dec 2026. January
  // 2027 onward comes only from Sales Input + Team Mapping + Manual
  // Targets, so a stray January row in an old tab cannot double-count.
  momRows = momRows.filter(r => r.month < RESTRUCTURE_MONTH);
  bdeRows = bdeRows.filter(r => r.month < RESTRUCTURE_MONTH);
  const sales = [];
  MANAGERS.forEach((manager, idx) => {
    const rows = rawTabs[idx];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const dateRaw = clean(row[0] || "");
      if (!dateRaw) continue;
      // Skip date-only separator rows (a date in col A, nothing else):
      // the XLSX export includes them, the old feed dropped them, and
      // they are not sales (amount 0, no counsellor, learner or status).
      if (!clean(row[1] || "") && !clean(row[2] || "") && !clean(row[5] || "") && !clean(row[6] || "")) continue;
      const sep = dateRaw.includes('/') ? '/' : '-';
      const parts = dateRaw.split(sep);
      if (parts.length !== 3) continue;
      const a = Number(parts[0]), b = Number(parts[1]), c = Number(parts[2]);
      let month = "";
      if (c >= 1000) month = `${c}-${String(b).padStart(2,'0')}`;
      else if (a >= 1000) month = `${a}-${String(b).padStart(2,'0')}`;
      if (!month || month >= RESTRUCTURE_MONTH) continue;
      const statusRaw = clean(row[6] || "");
      const sn = statusRaw.toLowerCase().replace(/\s+/g,' ').trim();
      let bucket = "Other";
      if (["full payment recieved","full payment received","manual payment"].includes(sn)) bucket = "Complete/RFD";
      else if (sn === "refund requested") bucket = "Refund Requested";
      else if (sn === "down payment") bucket = "Down Payment";
      else if (sn === "loan in progress") bucket = "Loan In Progress";
      const ar = clean(row[5]||"").toLowerCase().replace(/,/g,'').replace(/\s+/g,'');
      const mul = ar.endsWith('k') ? 1000 : 1;
      const totalAmount = (parseFloat(ar.endsWith('k') ? ar.slice(0,-1) : ar) || 0) * mul;
      const dpRaw = clean(row[8]||"").toLowerCase().replace(/,/g,'').replace(/\s+/g,'');
      const dpMul = dpRaw.endsWith('k') ? 1000 : 1;
      const dpAmount = (parseFloat(dpRaw.endsWith('k') ? dpRaw.slice(0,-1) : dpRaw) || 0) * dpMul;
let orderCount = 0;
if (bucket === "Complete/RFD") {
  if (["aman"].includes(manager.toLowerCase())) {
    // ── Students rules (DP-independent) ──
    if (totalAmount < 50000) {
      orderCount = 0.25;                 // < ₹50k → 0.25
    } else if (totalAmount < 91000) {
      orderCount = 1;                    // ₹50k – ₹91k → 1
    } else {
      orderCount = 2;                    // ₹91k – ₹150k → 2
    }
  } else if (manager.toLowerCase() === "aakash") {
    // ── FDE rules (amount-based only, DP doesn't matter) ──
    if (totalAmount >= 80000) {
      orderCount = 1;                    // ≥ ₹80k → 1
    } else {
      orderCount = 0.5;                  // < ₹80k → 0.5
    }
  } else {
    // ── JB rules (existing) ──
    if (totalAmount < 100000) {
      orderCount = 0.5;
    } else if (dpAmount === 5000) {
      orderCount = 1;
    } else if (dpAmount === 1000) {
      orderCount = 0.8;
    } else {
      orderCount = 1;
    }
  }
}
// Down Payment / Loan / Other rows → achievement 0 (DP alone is not an order)
     const counsellor = clean(row[1] || "");
// Own self-booked orders don't count toward achievement for any TL
// (Azhaan, Nazim, Priyanka, Richard, Aman and Aakash; Aakash added 2026-12-30
// at Yogesh's instruction, he is a TL like the others).
// Sneha's individual orders DO count (she's not in the exclusion list).
const achievement = ["azhaan", "nazim", "priyanka", "richard", "aman", "aakash"].includes(manager.toLowerCase())
&& counsellor.toLowerCase().trim() === manager.toLowerCase() ? 0 : orderCount;
      sales.push({ date: dateRaw, month, manager, team: manager, reportingManager: "", productGroup: oldProductGroup(manager), counsellor, counsellorKey: counsellorKeyOf(counsellor), learner: clean(row[2]||""), amount: totalAmount, dpAmount, bucket, status: statusRaw, orderCount, achievement, source: manager });
    }
  });
  // Recalculate completedAmount from raw sales (RFD rows only)
  try {
    bdeRows.forEach(bde => {
      const bdeKey = (bde.counsellorKey || '').toLowerCase().trim();
      if (!bdeKey) return;
      const rfdSales = sales.filter(s =>
        s.month === bde.month &&
        s.bucket === 'Complete/RFD' &&
        s.counsellor.toLowerCase().replace(/[^a-z ]/g,'').trim().split(' ')[0] === bdeKey
      );
      bde.completedAmount = rfdSales.reduce((a, s) => a + s.amount, 0);
    });
    // Recalculate MOM completedAmount from BDE rows
    momRows.forEach(mom => {
      const bdeSub = bdeRows.filter(b => b.month === mom.month && b.manager === mom.manager);
      mom.completedAmount = bdeSub.reduce((a, b) => a + b.completedAmount, 0);
    });
  } catch(e) {
    console.error('completedAmount recalc failed:', e.message);
  }

  // Recalculate MOM completedAmount from BDE rows
  momRows.forEach(mom => {
    const bdeSub = bdeRows.filter(b => b.month === mom.month && b.manager === mom.manager);
    mom.completedAmount = bdeSub.reduce((a, b) => a + b.completedAmount, 0);
  });
// ── Recompute RFD & Achievement for ALL managers (server-side) ──
// RFD = count of rows with status full payment received / manual payment (each = 1).
// Achievement = sum of weighted achievement per row (self-sales already zeroed above).
// This keeps both columns consistent, for every manager including Sneha.
momRows.forEach(mom => {
  const rows = sales.filter(s => s.month === mom.month && s.manager === mom.manager);
  mom.complete = rows.filter(s => s.bucket === 'Complete/RFD').length;   // RFD count
  mom.achievement = rows.reduce((a, s) => a + s.achievement, 0);         // weighted achievement
  if (mom.target) mom.achievementPct = mom.achievement / mom.target;
  const remainingDays = mom.totalWorkingDays - mom.workingDaysElapsed;
  mom.mtdDeficit = Math.max(0, mom.targetTillDate - mom.achievement);
  mom.requiredDrr = remainingDays > 0 ? Math.max(0, mom.target - mom.achievement) / remainingDays : 0;
});
// Recalculate BDE achievement from sales + zero out self-booked orders
bdeRows.forEach(bde => {
  const bdeKey = (bde.counsellor || "").toLowerCase().trim();
  const managerKey = (bde.manager || "").toLowerCase();
  
  // Find matching sales for this BDE in this month
  const matchingSales = sales.filter(s => 
    s.month === bde.month && 
    s.manager === bde.manager &&
    s.counsellor.toLowerCase().replace(/[^a-z ]/g, '').trim().split(' ')[0] === 
    (bde.counsellorKey || '').toLowerCase().trim()
  );
  
  // Recalculate achievement from sales (weighted achievement)
  let recalculatedAch = matchingSales.reduce((a, s) => a + s.achievement, 0);
  
  // Zero out self-booked orders
  const isSelf = ["azhaan", "nazim", "aakash", "priyanka", "richard", "aman"].includes(managerKey)
    && bdeKey === managerKey;
  
  if (isSelf) {
    bde.achievement = 0;
  } else {
    bde.achievement = recalculatedAch;
  }
  
  // Recalculate ach%
  if (bde.target > 0) bde.achievementPct = bde.achievement / bde.target;
  else bde.achievementPct = bde.achievement > 0 ? 1 : 0;
});
  // Team rules (confirmed by Yogesh, 2026-11-04):
  // Vivek was never on the team, so his rows never reach the dashboard.
  // Sneha left the team; her numbers are valid only till Aug 2026 (2026-08).
  const keepRow = (manager, month) => {
    const m = String(manager || "").toLowerCase();
    if (m === "vivek") return false;
    if (m === "sneha" && month > "2026-08") return false;
    if (m === "nazim" && month > "2026-11") return false;
    return true;
  };
  const jan = buildJanData({ salesInputRows, teamMappingRows, manualTargetRows });
  const momRowsOut = [...momRows.filter(r => keepRow(r.manager, r.month)).map(r => ({ ...r, team: r.manager, reportingManager: "", productGroup: oldProductGroup(r.manager), rowType: "frontline" })), ...jan.momRows];
  const bdeRowsOut = [...bdeRows.filter(r => keepRow(r.manager, r.month)).map(r => ({ ...r, team: r.manager, reportingManager: "", productGroup: oldProductGroup(r.manager) })), ...jan.bdeRows];
  const salesOut = [...sales.filter(r => keepRow(r.manager, r.month)), ...jan.sales];
  const months = [...new Set(momRowsOut.map(r => r.month))].sort();
  const latestMonth = months.at(-1);
  // momRows holds frontline teams only. Richard/Aman rollups live in
  // rollupRows as views, so KPI, funnel, summary and chart totals that
  // sum momRows can never double-count them.
  return { generatedAt: new Date().toISOString(), dataSource, latestMonth, latestMonthLabel: monthLabel(latestMonth), months, momRows: momRowsOut, rollupRows: jan.rollupRows, bdeRows: bdeRowsOut, sales: salesOut, dataQuality: jan.dataQuality };
}

async function sendEmail(subject, htmlBody) {
  if (!RESEND_API_KEY) { console.log("RESEND_API_KEY not set, skipping email"); return; }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: EMAIL_FROM, to: EMAIL_TO, reply_to: EMAIL_REPLY_TO, subject, html: htmlBody }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(data));
    console.log(`Email sent. ID: ${data.id}`);
  } catch (err) { console.error("Email send failed:", err.message); }
}

async function sendWhatsApp(message) {
  if (!TWILIO_SID || !TWILIO_TOKEN) { console.log("Twilio credentials not set, skipping WhatsApp"); return; }
  const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
  const auth = Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString("base64");
  for (const to of WHATSAPP_TO) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Authorization": `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ From: TWILIO_FROM, To: to, Body: message }) });
      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data));
      console.log(`WhatsApp sent to ${to}. SID: ${data.sid}`);
    } catch (err) { console.error(`WhatsApp failed for ${to}:`, err.message); }
  }
}

function buildEmailHtml(data) {
  const latest = data.latestMonth;
  const mom = data.momRows.filter(r => r.month === latest);
  const totalAch = mom.reduce((a, r) => a + r.achievement, 0);
  const totalTgt = mom.reduce((a, r) => a + r.target, 0);
  const totalPct = totalTgt ? ((totalAch / totalTgt) * 100).toFixed(1) : "0.0";
  const refundAlerts = mom.filter(r => r.refundRate > 0.15);
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const dateStr = now.toLocaleDateString("en-IN", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const achColor = totalAch / totalTgt >= 0.8 ? "#15803d" : totalAch / totalTgt >= 0.5 ? "#b7791f" : "#b42318";
  const managerRows = [...mom].sort((a, b) => b.achievementPct - a.achievementPct).map(r => {
    const pctVal = (r.achievementPct * 100).toFixed(1);
    const color = r.achievementPct >= 0.8 ? "#15803d" : r.achievementPct >= 0.5 ? "#b7791f" : "#b42318";
    const deficitColor = r.mtdDeficit > 0 ? "#b42318" : "#15803d";
    return `<tr>
      <td style="padding:10px 14px;border-bottom:1px solid #edf1f6;font-weight:600">${r.manager}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #edf1f6;text-align:center">${r.achievement} / ${r.target}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #edf1f6;text-align:center;color:${color};font-weight:700">${pctVal}%</td>
      <td style="padding:10px 14px;border-bottom:1px solid #edf1f6;text-align:center;color:${deficitColor};font-weight:600">${r.mtdDeficit.toFixed(1)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #edf1f6;text-align:center;color:${r.refundRate > 0.15 ? '#b42318' : '#15803d'}">${(r.refundRate * 100).toFixed(1)}%</td>
    </tr>`;
  }).join("");
  const alertSection = refundAlerts.length > 0
    ? `<div style="margin:24px 0;padding:16px 20px;background:#fff1f2;border-left:4px solid #b42318;border-radius:6px"><div style="font-weight:700;color:#b42318;margin-bottom:8px">⚠️ Refund Rate Alert (above 15%)</div>${refundAlerts.map(r => `<div style="color:#b42318;font-size:14px;margin:4px 0">• ${r.manager}: ${(r.refundRate * 100).toFixed(1)}% refund rate</div>`).join("")}</div>`
    : `<div style="margin:24px 0;padding:16px 20px;background:#f0fdf4;border-left:4px solid #15803d;border-radius:6px"><div style="color:#15803d;font-weight:600">✅ All refund rates within 15% threshold</div></div>`;
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"/></head><body style="margin:0;padding:0;background:#f5f7fb;font-family:Inter,Arial,sans-serif"><div style="max-width:600px;margin:0 auto;padding:24px 16px"><div style="background:#101828;border-radius:12px 12px 0 0;padding:24px 28px"><div style="display:flex;align-items:center;gap:12px"><div style="width:40px;height:40px;background:#e53935;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;font-weight:800;color:#fff;font-size:14px">CN</div><div><div style="color:#fff;font-size:18px;font-weight:700">Yogesh's Sales Desk</div><div style="color:#8090a8;font-size:12px">Daily Summary · ${dateStr}</div></div></div></div><div style="background:#fff;padding:24px 28px;border-left:1px solid #dce3ed;border-right:1px solid #dce3ed"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#687386;margin-bottom:12px">Overall · ${monthLabel(latest)}</div><div style="display:flex;gap:16px;flex-wrap:wrap"><div style="flex:1;min-width:120px;background:#f5f7fb;border-radius:8px;padding:14px 16px"><div style="font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Achievement</div><div style="font-size:28px;font-weight:700;color:${achColor};margin:6px 0 2px">${totalAch.toFixed(1)}</div><div style="font-size:12px;color:#687386">${totalPct}% of ${totalTgt} target</div></div><div style="flex:1;min-width:120px;background:#f5f7fb;border-radius:8px;padding:14px 16px"><div style="font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Total Target</div><div style="font-size:28px;font-weight:700;color:#14213d;margin:6px 0 2px">${totalTgt}</div><div style="font-size:12px;color:#687386">${monthLabel(latest)}</div></div></div></div><div style="background:#fff;padding:0 28px 24px;border-left:1px solid #dce3ed;border-right:1px solid #dce3ed"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#687386;padding:20px 0 12px">Team Breakdown</div><table style="width:100%;border-collapse:collapse;border:1px solid #edf1f6;border-radius:8px;overflow:hidden"><thead><tr style="background:#f5f7fb"><th style="padding:10px 14px;text-align:left;font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Manager</th><th style="padding:10px 14px;text-align:center;font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Ach / Target</th><th style="padding:10px 14px;text-align:center;font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Ach %</th><th style="padding:10px 14px;text-align:center;font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">MTD Deficit</th><th style="padding:10px 14px;text-align:center;font-size:11px;color:#687386;font-weight:700;text-transform:uppercase">Refund %</th></tr></thead><tbody>${managerRows}</tbody></table></div><div style="background:#fff;padding:0 28px 8px;border-left:1px solid #dce3ed;border-right:1px solid #dce3ed">${alertSection}</div><div style="background:#f5f7fb;border:1px solid #dce3ed;border-top:none;border-radius:0 0 12px 12px;padding:16px 28px;text-align:center"><div style="font-size:11px;color:#687386">Auto-generated by <strong>Yogesh's Sales Desk</strong> · <a href="https://cn-sales-dashboard-production.up.railway.app" style="color:#087f8c">Open Dashboard</a></div></div></div></body></html>`;
}

function buildWhatsAppMessage(data) {
  const latest = data.latestMonth;
  const mom = data.momRows.filter(r => r.month === latest);
  const totalAch = mom.reduce((a, r) => a + r.achievement, 0);
  const totalTgt = mom.reduce((a, r) => a + r.target, 0);
  const totalPct = totalTgt ? ((totalAch / totalTgt) * 100).toFixed(1) : "0.0";
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const dateStr = now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", year: "numeric" });
  const achEmoji = totalAch / totalTgt >= 0.8 ? "🟢" : totalAch / totalTgt >= 0.5 ? "🟡" : "🔴";
  const managerLines = [...mom].sort((a, b) => b.achievementPct - a.achievementPct).map(r => {
    const pct = (r.achievementPct * 100).toFixed(1);
    const emoji = r.achievementPct >= 0.8 ? "🟢" : r.achievementPct >= 0.5 ? "🟡" : "🔴";
    const deficit = r.mtdDeficit > 0 ? ` | Deficit: ${r.mtdDeficit.toFixed(1)}` : " | ✅ On pace";
    return `${emoji} *${r.manager}* → ${r.achievement.toFixed(1)}/${r.target} (${pct}%)${deficit}`;
  }).join("\n");
  const refundAlerts = mom.filter(r => r.refundRate > 0.15);
  const alertLines = refundAlerts.length > 0
    ? `⚠️ *REFUND ALERTS*\n${refundAlerts.map(r => `• ${r.manager}: ${(r.refundRate * 100).toFixed(1)}% refund rate`).join("\n")}`
    : `✅ *All refund rates within 15%*`;
  return `🎯 *Sales Desk — Daily Summary*\n📅 ${dateStr}\n\n━━━━━━━━━━━━━━━━━━━━\n📊 *OVERALL* ${achEmoji}\nAchievement: *${totalAch.toFixed(1)} / ${totalTgt}* (${totalPct}%)\n\n━━━━━━━━━━━━━━━━━━━━\n👥 *TEAM BREAKDOWN*\n${managerLines}\n\n━━━━━━━━━━━━━━━━━━━━\n${alertLines.trim()}\n\n━━━━━━━━━━━━━━━━━━━━\n🔗 _Open Dashboard_\nhttps://cn-sales-dashboard-production.up.railway.app`;
}

function scheduleDaily() {
  function msUntilNext930() {
    const now = new Date();
    const ist = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
    const next = new Date(ist);
    next.setHours(9, 30, 0, 0);
    if (ist >= next) next.setDate(next.getDate() + 1);
    return next - ist;
  }
  async function sendDailySummary() {
    try {
      console.log("Sending daily summary...");
      const data = await dashboardData();
      const ist = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
      const dateStr = ist.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
      await Promise.all([
        sendEmail(`Sales Desk · Daily Summary · ${dateStr}`, buildEmailHtml(data)),
        sendWhatsApp(buildWhatsAppMessage(data)),
      ]);
    } catch (err) { console.error("Daily summary failed:", err.message); }
    setTimeout(sendDailySummary, msUntilNext930());
  }
  const ms = msUntilNext930();
  console.log(`Daily summary scheduled — next send in ${Math.floor(ms/3600000)}h ${Math.floor((ms%3600000)/60000)}m`);
  setTimeout(sendDailySummary, ms);
}

function contentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  return "application/octet-stream";
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (url.pathname === "/login") {
      if (sessionEmail(req)) { res.writeHead(302, { Location: "/" }); res.end(); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(loginPage());
      return;
    }
    if (url.pathname === "/auth/login" && req.method === "POST") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (!DASHBOARD_PASSWORD || !SESSION_SECRET) { res.writeHead(503); res.end(JSON.stringify({ error: "Login is not configured yet." })); return; }
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!ALLOWED_EMAILS.has(email) || !passwordMatches(body.password)) {
        res.writeHead(403); res.end(JSON.stringify({ error: "Email or password is incorrect." })); return;
      }
      const secure = String(req.headers["x-forwarded-proto"] || "").includes("https") || String(req.headers.host || "").includes("ngrok");
      res.writeHead(200, { "Set-Cookie": `${SESSION_COOKIE}=${encodeURIComponent(signSession(email))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${secure ? "; Secure" : ""}` });
      res.end(JSON.stringify({ ok: true, email }));
      return;
    }
    if (url.pathname === "/logout") {
      res.writeHead(302, { Location: "/login", "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
      res.end();
      return;
    }
    if (!sessionEmail(req)) {
      if (url.pathname.startsWith("/api/")) { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "Login required" })); return; }
      res.writeHead(302, { Location: "/login" }); res.end(); return;
    }
    if (url.pathname === "/api/data") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(await dashboardData()));
      return;
    }
    if (url.pathname === "/api/test-email") {
      const data = await dashboardData();
      await sendEmail("TEST — Sales Desk Daily Summary", buildEmailHtml(data));
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Test email sent! Check your inbox.");
      return;
    }
    if (url.pathname === "/api/test-whatsapp") {
      const data = await dashboardData();
      await sendWhatsApp(buildWhatsAppMessage(data));
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("WhatsApp test sent! Check your phone.");
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("API route not found");
      return;
    }
    const filePath = path.join(PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end("Forbidden"); return; }
    res.setHeader("Content-Type", contentType(filePath));
    res.end(await fs.readFile(filePath));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(err.stack || String(err));
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Sales dashboard running at http://localhost:${PORT}`);
  if (!DISABLE_NOTIFICATIONS) scheduleDaily();
  else console.log("Notifications disabled (DISABLE_NOTIFICATIONS=1)");
});