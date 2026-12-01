import * as pdfjs from 'pdfjs-dist';
import mammoth from 'mammoth/mammoth.browser.js';

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');

export class UnsupportedFileError extends Error {}

export const isSupportedFile = (name: string) => /\.(pdf|docx|txt|md|markdown|csv|json)$/i.test(name);

/** Extract plain text from an uploaded document. */
export async function parseFile(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return parsePdf(file);
  if (name.endsWith('.docx')) {
    const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return tidy(r.value);
  }
  if (/\.(txt|md|markdown|csv|json)$/.test(name)) return tidy(await file.text());
  throw new UnsupportedFileError(file.name);
}

async function parsePdf(file: File): Promise<string> {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    let s = '';
    for (const it of tc.items) {
      if ('str' in it) s += it.str + (it.hasEOL ? '\n' : '');
    }
    pages.push(s);
  }
  await task.destroy();
  return tidy(pages.join('\n\n'));
}

function tidy(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
