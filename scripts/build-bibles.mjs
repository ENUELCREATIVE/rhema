// Builds public/bibles/<ID>.json in the shape the app reads:
//   { "b": [ [bookName, [ [verse1, verse2, …], …chapters ] ], …66 books ] }
//
// Usage: node scripts/build-bibles.mjs <ID> <source-folder-or-file>
// The source folder holds one JSON file per book, in the format
//   { "book": "Genesis", "chapters": [ { "chapter": "1", "verses": [ { "verse": "1", "text": "…" } ] } ] }
// with file names like genesis.json, 1-samuel.json, Song-of-Solomon.json (case ignored).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAMES = ['Genesis','Exodus','Leviticus','Numbers','Deuteronomy','Joshua','Judges','Ruth','1 Samuel','2 Samuel','1 Kings','2 Kings','1 Chronicles','2 Chronicles','Ezra','Nehemiah','Esther','Job','Psalms','Proverbs','Ecclesiastes','Song of Solomon','Isaiah','Jeremiah','Lamentations','Ezekiel','Daniel','Hosea','Joel','Amos','Obadiah','Jonah','Micah','Nahum','Habakkuk','Zephaniah','Haggai','Zechariah','Malachi','Matthew','Mark','Luke','John','Acts','Romans','1 Corinthians','2 Corinthians','Galatians','Ephesians','Philippians','Colossians','1 Thessalonians','2 Thessalonians','1 Timothy','2 Timothy','Titus','Philemon','Hebrews','James','1 Peter','2 Peter','1 John','2 John','3 John','Jude','Revelation'];

const [id, src] = process.argv.slice(2);
if (!id || !src) {
  console.error('Usage: node scripts/build-bibles.mjs <ID> <source-folder>');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const key = (s) => s.toLowerCase().replace(/\.json$/, '').replace(/[^a-z0-9]/g, '');

// A single file ({ books: [ { name, chapters } ] }, as in scrollmapper/bible_databases)
// or a folder of per-book files.
let getBook;
if (fs.statSync(src).isFile()) {
  const books = JSON.parse(fs.readFileSync(src, 'utf8')).books;
  if (!books || books.length !== 66) throw new Error(`Expected 66 books in ${src}, found ${books && books.length}`);
  getBook = (name, i) => books[i];
} else {
  const files = fs.readdirSync(src);
  getBook = (name) => {
    const f = files.find((x) => key(x) === key(name));
    if (!f) throw new Error(`No file for ${name} in ${src}`);
    return JSON.parse(fs.readFileSync(path.join(src, f), 'utf8'));
  };
}

const b = NAMES.map((name, i) => {
  const j = getBook(name, i);
  const chapters = [...j.chapters]
    .sort((a, c) => +a.chapter - +c.chapter)
    .map((ch) => [...ch.verses].sort((a, c) => +a.verse - +c.verse).map((v) => String(v.text).trim()));
  return [name, chapters];
});

const outDir = path.join(root, 'public', 'bibles');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, id + '.json'), JSON.stringify({ b }));
console.log(`wrote public/bibles/${id}.json (${b.reduce((n, [, c]) => n + c.length, 0)} chapters)`);
