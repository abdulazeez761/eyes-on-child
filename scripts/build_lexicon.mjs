import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const inputCsv = path.join(rootDir, 'profanity_en.csv');
const outputTsv = path.join(
  rootDir,
  'android',
  'monitoring',
  'src',
  'main',
  'resources',
  'lexicons',
  'profanity_en.tsv',
);

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function normalizeTerm(raw) {
  return raw
    .toLowerCase()
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapCategory(catRaw) {
  const c = (catRaw || '').toLowerCase().trim();
  if (c.includes('sexual anatomy') || c.includes('sexual acts')) return 'SEXUAL_CONTENT';
  if (c.includes('racial') || c.includes('ethnic') || c.includes('religious') || c.includes('sexual orientation')) {
    return 'HARASSMENT';
  }
  if (c.includes('insult') || c.includes('disability') || c.includes('physical') || c.includes('animal')) {
    return 'CYBERBULLYING';
  }
  return 'OTHER';
}

function mapSeverity(descRaw, ratingRaw) {
  const d = (descRaw || '').toLowerCase().trim();
  const rating = Number(ratingRaw) || 1.0;
  if (d === 'severe' || rating >= 2.5) {
    return { weight: 65, ambiguous: 0, tier: 'severe' };
  }
  if (d === 'strong' || rating >= 1.8) {
    return { weight: 45, ambiguous: 0, tier: 'strong' };
  }
  return { weight: 20, ambiguous: 1, tier: 'mild' };
}

const raw = fs.readFileSync(inputCsv, 'utf8');
const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
const header = parseCsvLine(lines[0]).map((h) => h.trim());
const idxText = header.indexOf('text');
const idxCat1 = header.indexOf('category_1');
const idxSevRating = header.indexOf('severity_rating');
const idxSevDesc = header.indexOf('severity_description');

if (idxText < 0 || idxCat1 < 0 || idxSevDesc < 0) {
  throw new Error(`Unexpected CSV header: ${header.join(', ')}`);
}

// Deduplicate by normalized term, keeping the highest weight if duplicates exist
const entries = new Map();
let skippedShort = 0;

for (let i = 1; i < lines.length; i++) {
  const cols = parseCsvLine(lines[i]);
  const term = normalizeTerm(cols[idxText] || '');
  // Skip empty or 1-2 char entries to prevent substring/short-token false positives
  if (term.length < 3) {
    skippedShort++;
    continue;
  }
  // Cap n-gram length to 4 words for fast O(N) runtime lookup
  if (term.split(' ').length > 4) continue;

  const category = mapCategory(cols[idxCat1]);
  const sev = mapSeverity(cols[idxSevDesc], cols[idxSevRating]);
  const existing = entries.get(term);
  if (!existing || sev.weight > existing.weight) {
    entries.set(term, { term, category, ...sev });
  }
}

fs.mkdirSync(path.dirname(outputTsv), { recursive: true });
const outLines = ['# term\tcategory\tweight\tambiguous\ttier'];
for (const entry of [...entries.values()].sort((a, b) => a.term.localeCompare(b.term))) {
  outLines.push(`${entry.term}\t${entry.category}\t${entry.weight}\t${entry.ambiguous}\t${entry.tier}`);
}
fs.writeFileSync(outputTsv, outLines.join('\n') + '\n', 'utf8');

const byCat = {};
const byTier = {};
for (const e of entries.values()) {
  byCat[e.category] = (byCat[e.category] || 0) + 1;
  byTier[e.tier] = (byTier[e.tier] || 0) + 1;
}

console.log(
  JSON.stringify(
    {
      inputRows: lines.length - 1,
      uniqueTermsExported: entries.size,
      skippedShort,
      byCategory: byCat,
      byTier,
      outputFile: outputTsv,
    },
    null,
    2,
  ),
);
