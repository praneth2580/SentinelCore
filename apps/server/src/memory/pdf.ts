// A small PDF writer: one A4 page of text lines and JPEG pictures. Enough for a face sheet,
// without a PDF library. Pure: see memory.test.ts.

export type PdfText = { x: number; y: number; size: number; text: string; bold?: boolean; grey?: boolean };
export type PdfImage = { x: number; y: number; width: number; height: number; jpeg: Buffer };

export const A4 = { width: 595, height: 842 };

/** Width, height and colour channels of a JPEG, from its frame header. */
export function jpegInfo(jpeg: Buffer): { width: number; height: number; components: number } | null {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null;
    const marker = jpeg[i + 1];
    const length = jpeg.readUInt16BE(i + 2);
    // Start-of-frame markers (baseline, progressive and the rest), not DHT/JPG/DAC.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(i + 5), width: jpeg.readUInt16BE(i + 7), components: jpeg[i + 9] };
    }
    i += 2 + length;
  }
  return null;
}

// The standard fonts' WinAnsi encoding: Latin-1, plus a few typographic marks.
const WIN_ANSI: Record<string, number> = { "–": 0x96, "—": 0x97, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "…": 0x85 };

function pdfString(text: string): Buffer {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = WIN_ANSI[ch] ?? ch.codePointAt(0)!;
    const byte = code <= 0xff && (code >= 0x20 || code === 0x09) ? code : 0x3f; // "?" for what the font lacks
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) bytes.push(0x5c);
    bytes.push(byte);
  }
  return Buffer.from([0x28, ...bytes, 0x29]);
}

export function buildPdf(texts: PdfText[], images: PdfImage[], title: string): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer | string) => objects.push(typeof body === "string" ? Buffer.from(body, "latin1") : body) ;
  const usable = images.map((img) => ({ img, info: jpegInfo(img.jpeg) })).filter((x) => x.info);

  // 1 catalog, 2 pages, 3 page, 4-5 fonts, 6 content, 7 info, then one object per picture.
  const imageRefs = usable.map((_, i) => `/Im${i + 1} ${8 + i} 0 R`).join(" ");
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Contents 6 0 R ` +
      `/Resources << /Font << /F1 4 0 R /F2 5 0 R >> /XObject << ${imageRefs} >> >> >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  const content: Buffer[] = [];
  usable.forEach(({ img }, i) => {
    content.push(Buffer.from(`q ${img.width.toFixed(2)} 0 0 ${img.height.toFixed(2)} ${img.x.toFixed(2)} ${img.y.toFixed(2)} cm /Im${i + 1} Do Q\n`, "latin1"));
  });
  for (const t of texts) {
    content.push(Buffer.from(`BT ${t.grey ? "0.4 g" : "0 g"} /${t.bold ? "F2" : "F1"} ${t.size} Tf ${t.x.toFixed(2)} ${t.y.toFixed(2)} Td `, "latin1"),
                 pdfString(t.text), Buffer.from(" Tj ET\n", "latin1"));
  }
  const stream = Buffer.concat(content);
  add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, "latin1"), stream, Buffer.from("\nendstream", "latin1")]));
  add(Buffer.concat([Buffer.from("<< /Title ", "latin1"), pdfString(title), Buffer.from(" /Producer (SentinelCore) >>", "latin1")]));
  for (const { img, info } of usable) {
    add(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${info!.width} /Height ${info!.height} ` +
                  `/ColorSpace /${info!.components === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 ` +
                  `/Filter /DCTDecode /Length ${img.jpeg.length} >>\nstream\n`, "latin1"),
      img.jpeg, Buffer.from("\nendstream", "latin1")]));
  }

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let offset = parts[0].length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(offset);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(chunk);
    offset += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n",
                ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`),
                `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${offset}\n%%EOF\n`].join("");
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}
