/**
 * Minimal single-page A4 PDF writer for invoices. No dependency: the MVP
 * invoice is text, one page, Helvetica/Helvetica-Bold with WinAnsiEncoding so
 * French accents render. Documents are immutable snapshots; the renderer is
 * deterministic for a given snapshot.
 */

interface PdfText {
  text: string;
  x: number;
  y: number;
  size: number;
  bold?: boolean;
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;

function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function textOp(line: PdfText): string {
  const font = line.bold ? '/F2' : '/F1';
  return `BT ${font} ${line.size} Tf 1 0 0 1 ${line.x.toFixed(2)} ${line.y.toFixed(2)} Tm (${escapeText(line.text)}) Tj ET`;
}

/** Renders the text lines into a valid single-page PDF buffer. */
export function renderPdf(lines: PdfText[]): Buffer {
  const content = lines.map(textOp).join('\n');
  const contentBytes = Buffer.from(content, 'latin1');

  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH.toFixed(2)} ${PAGE_HEIGHT.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${contentBytes.length} >>\nstream\n${content}\nendstream`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(body, 'latin1');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.concat([Buffer.from(body, 'latin1'), Buffer.from(xref, 'latin1'), Buffer.from(trailer, 'latin1')]);
}

export const PDF_PAGE = { width: PAGE_WIDTH, height: PAGE_HEIGHT };
export type { PdfText };
