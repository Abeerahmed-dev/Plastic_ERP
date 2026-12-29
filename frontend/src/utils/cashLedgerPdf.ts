export interface CashPdfEntryInput {
  date: string;
  direction: 'INFLOW' | 'OUTFLOW' | 'MEMO';
  description: string;
  amount: number;
}

export interface CashPdfOptions {
  periodTitle: string;
  dateRangeLabel: string;
  totalInflow: number;
  totalOutflow: number;
  netCashFlow: number;
  entries: CashPdfEntryInput[];
  fileName?: string;
}

const PAGE_WIDTH = 595.28; // A4 portrait width (pt)
const PAGE_HEIGHT = 841.89; // A4 portrait height (pt)
const MARGIN_X = 36;
const MARGIN_TOP = 38;
const MARGIN_BOTTOM = 42;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2; // 523.28 pt

function sanitizePdfText(raw: string): string {
  return String(raw || '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfString(text: string): string {
  return sanitizePdfText(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function estimateTextWidth(text: string, fontSize: number, bold = false): number {
  const safe = sanitizePdfText(text);
  let width = 0;
  for (let i = 0; i < safe.length; i++) {
    const ch = safe[i];
    if ('ilI.,:;|!\'"` '.includes(ch)) {
      width += 0.28;
    } else if ('mwMW@%&'.includes(ch)) {
      width += 0.82;
    } else if (ch >= 'A' && ch <= 'Z') {
      width += 0.66;
    } else if (ch >= '0' && ch <= '9') {
      width += 0.56;
    } else {
      width += 0.52;
    }
  }
  return width * fontSize * (bold ? 1.04 : 1);
}

function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const cleaned = sanitizePdfText(text);
  if (!cleaned) return ['-'];

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushHardSplit = (word: string) => {
    let chunk = '';
    for (let i = 0; i < word.length; i++) {
      const next = chunk + word[i];
      if (estimateTextWidth(next, fontSize, bold) > maxWidth && chunk.length > 0) {
        lines.push(chunk);
        chunk = word[i];
      } else {
        chunk = next;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (estimateTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = '';
      }
      if (estimateTextWidth(word, fontSize, bold) > maxWidth) {
        pushHardSplit(word);
      } else {
        current = word;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : ['-'];
}

function formatRsAmount(amount: number): string {
  const n = Math.round(Number(amount || 0) * 100) / 100;
  const absFormatted = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-Rs. ${absFormatted}` : `Rs. ${absFormatted}`;
}

class PdfPageCanvas {
  readonly commands: string[] = [];

  setFillRgb(r: number, g: number, b: number) {
    this.commands.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  }

  setStrokeRgb(r: number, g: number, b: number) {
    this.commands.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  }

  drawRect(
    x: number,
    yTop: number,
    w: number,
    h: number,
    opts?: { fill?: [number, number, number]; stroke?: [number, number, number]; lineWidth?: number }
  ) {
    const yBottom = PAGE_HEIGHT - yTop - h;
    if (opts?.fill) this.setFillRgb(...opts.fill);
    if (opts?.stroke) this.setStrokeRgb(...opts.stroke);
    if (opts?.lineWidth !== undefined) this.commands.push(`${opts.lineWidth.toFixed(2)} w`);
    const op = opts?.fill && opts?.stroke ? 'B' : opts?.fill ? 'f' : 'S';
    this.commands.push(`${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
  }

  drawLine(x1: number, y1Top: number, x2: number, y2Top: number, rgb: [number, number, number], lineWidth = 0.6) {
    const y1 = PAGE_HEIGHT - y1Top;
    const y2 = PAGE_HEIGHT - y2Top;
    this.setStrokeRgb(...rgb);
    this.commands.push(`${lineWidth.toFixed(2)} w`);
    this.commands.push(`${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  drawText(
    text: string,
    x: number,
    yBaselineTop: number,
    opts?: { fontSize?: number; bold?: boolean; rgb?: [number, number, number]; align?: 'left' | 'right' | 'center'; boxWidth?: number }
  ) {
    const fontSize = opts?.fontSize ?? 9;
    const bold = opts?.bold ?? false;
    const rgb = opts?.rgb ?? [0.06, 0.09, 0.16];
    const align = opts?.align ?? 'left';
    const fontKey = bold ? '/F2' : '/F1';

    let drawX = x;
    if (align === 'right' && opts?.boxWidth !== undefined) {
      const w = estimateTextWidth(text, fontSize, bold);
      drawX = Math.max(x, x + opts.boxWidth - w);
    } else if (align === 'center' && opts?.boxWidth !== undefined) {
      const w = estimateTextWidth(text, fontSize, bold);
      drawX = x + Math.max(0, (opts.boxWidth - w) / 2);
    }

    const y = PAGE_HEIGHT - yBaselineTop;
    this.setFillRgb(...rgb);
    this.commands.push(`BT ${fontKey} ${fontSize.toFixed(2)} Tf ${drawX.toFixed(2)} ${y.toFixed(2)} Td (${escapePdfString(text)}) Tj ET`);
  }

  toContentString(): string {
    return this.commands.join('\n');
  }
}

export function buildCashInflowOutflowPdfBytes(options: CashPdfOptions): Uint8Array {
  const { periodTitle, dateRangeLabel, totalInflow, totalOutflow, netCashFlow, entries } = options;

  const pages: PdfPageCanvas[] = [];
  let page = new PdfPageCanvas();
  pages.push(page);
  let y = MARGIN_TOP;

  // Column layout (total = 523.28 pt)
  const colDateX = MARGIN_X;
  const colDateW = 74;
  const colTypeX = colDateX + colDateW;
  const colTypeW = 62;
  const colDescX = colTypeX + colTypeW;
  const colDescW = 227.28;
  const colInX = colDescX + colDescW;
  const colInW = 80;
  const colOutX = colInX + colInW;
  const colOutW = 80;

  const drawTableHeader = (targetPage: PdfPageCanvas, topY: number): number => {
    const h = 22;
    targetPage.drawRect(MARGIN_X, topY, CONTENT_WIDTH, h, {
      fill: [0.05, 0.35, 0.27],
    });
    const baseY = topY + 14.5;
    targetPage.drawText('DATE', colDateX + 6, baseY, { fontSize: 8, bold: true, rgb: [1, 1, 1] });
    targetPage.drawText('FLOW', colTypeX + 6, baseY, { fontSize: 8, bold: true, rgb: [1, 1, 1] });
    targetPage.drawText('DESCRIPTION', colDescX + 6, baseY, { fontSize: 8, bold: true, rgb: [1, 1, 1] });
    targetPage.drawText('INFLOW (PKR)', colInX, baseY, {
      fontSize: 8,
      bold: true,
      rgb: [1, 1, 1],
      align: 'right',
      boxWidth: colInW - 6,
    });
    targetPage.drawText('OUTFLOW (PKR)', colOutX, baseY, {
      fontSize: 8,
      bold: true,
      rgb: [1, 1, 1],
      align: 'right',
      boxWidth: colOutW - 6,
    });
    return topY + h;
  };

  // Document Header
  page.drawText('SABIR PLASTIC STORE', MARGIN_X, y + 12, {
    fontSize: 13,
    bold: true,
    rgb: [0.06, 0.09, 0.16],
  });
  page.drawText('Cash Inflow & Outflow Report', MARGIN_X, y + 27, {
    fontSize: 10.5,
    bold: true,
    rgb: [0.04, 0.45, 0.33],
  });
  const periodMeta = dateRangeLabel ? `${periodTitle} (${dateRangeLabel})` : periodTitle;
  page.drawText(`Period: ${periodMeta}`, MARGIN_X, y + 41, {
    fontSize: 8.8,
    bold: false,
    rgb: [0.28, 0.33, 0.41],
  });
  const nowStr = new Date().toLocaleDateString('en-PK', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
  page.drawText(`Generated: ${nowStr}`, MARGIN_X, y + 41, {
    fontSize: 8.5,
    rgb: [0.4, 0.45, 0.52],
    align: 'right',
    boxWidth: CONTENT_WIDTH,
  });

  y += 50;
  page.drawLine(MARGIN_X, y, MARGIN_X + CONTENT_WIDTH, y, [0.8, 0.84, 0.88], 0.8);
  y += 10;

  // 3 Summary Cards (Inflow, Outflow, Net Cash Flow)
  const cardGap = 10;
  const cardW = (CONTENT_WIDTH - cardGap * 2) / 3;
  const cardH = 40;

  // Card 1: Total Inflow
  page.drawRect(MARGIN_X, y, cardW, cardH, {
    fill: [0.93, 0.99, 0.96],
    stroke: [0.65, 0.9, 0.78],
    lineWidth: 0.7,
  });
  page.drawText('TOTAL CASH INFLOW', MARGIN_X + 10, y + 13, {
    fontSize: 7.5,
    bold: true,
    rgb: [0.04, 0.42, 0.29],
  });
  page.drawText(`+${formatRsAmount(totalInflow)}`, MARGIN_X + 10, y + 30, {
    fontSize: 11.5,
    bold: true,
    rgb: [0.02, 0.47, 0.34],
  });

  // Card 2: Total Outflow
  const card2X = MARGIN_X + cardW + cardGap;
  page.drawRect(card2X, y, cardW, cardH, {
    fill: [1, 0.95, 0.96],
    stroke: [0.98, 0.75, 0.79],
    lineWidth: 0.7,
  });
  page.drawText('TOTAL CASH OUTFLOW', card2X + 10, y + 13, {
    fontSize: 7.5,
    bold: true,
    rgb: [0.72, 0.11, 0.23],
  });
  page.drawText(`-${formatRsAmount(totalOutflow)}`, card2X + 10, y + 30, {
    fontSize: 11.5,
    bold: true,
    rgb: [0.78, 0.12, 0.25],
  });

  // Card 3: Net Cash Flow
  const card3X = card2X + cardW + cardGap;
  page.drawRect(card3X, y, cardW, cardH, {
    fill: [0.95, 0.96, 0.98],
    stroke: [0.78, 0.82, 0.88],
    lineWidth: 0.7,
  });
  page.drawText('NET CASH FLOW', card3X + 10, y + 13, {
    fontSize: 7.5,
    bold: true,
    rgb: [0.22, 0.27, 0.35],
  });
  page.drawText(formatRsAmount(netCashFlow), card3X + 10, y + 30, {
    fontSize: 11.5,
    bold: true,
    rgb: netCashFlow >= 0 ? [0.02, 0.47, 0.34] : [0.78, 0.12, 0.25],
  });

  y += cardH + 14;

  // Table Header
  y = drawTableHeader(page, y);

  if (entries.length === 0) {
    page.drawRect(MARGIN_X, y, CONTENT_WIDTH, 32, {
      fill: [0.98, 0.98, 0.99],
      stroke: [0.88, 0.9, 0.93],
      lineWidth: 0.5,
    });
    page.drawText('No cash inflow or outflow transactions for the selected period.', MARGIN_X, y + 19, {
      fontSize: 9,
      rgb: [0.45, 0.5, 0.57],
      align: 'center',
      boxWidth: CONTENT_WIDTH,
    });
    y += 32;
  } else {
    entries.forEach((entry, idx) => {
      const descLines = wrapText(entry.description || '-', colDescW - 12, 8.5, false);
      const rowH = Math.max(20, descLines.length * 11 + 8);

      if (y + rowH > PAGE_HEIGHT - MARGIN_BOTTOM - 26) {
        page = new PdfPageCanvas();
        pages.push(page);
        y = MARGIN_TOP;
        page.drawText(`Cash Inflow & Outflow Report - ${periodMeta} (cont.)`, MARGIN_X, y + 10, {
          fontSize: 8.5,
          bold: true,
          rgb: [0.35, 0.4, 0.48],
        });
        y += 18;
        y = drawTableHeader(page, y);
      }

      if (idx % 2 === 1) {
        page.drawRect(MARGIN_X, y, CONTENT_WIDTH, rowH, { fill: [0.97, 0.98, 0.99] });
      }
      page.drawLine(MARGIN_X, y + rowH, MARGIN_X + CONTENT_WIDTH, y + rowH, [0.89, 0.91, 0.94], 0.45);

      const firstBaseline = y + 13;
      page.drawText(entry.date, colDateX + 6, firstBaseline, {
        fontSize: 8.3,
        rgb: [0.32, 0.37, 0.45],
      });

      const isMemo = entry.direction === 'MEMO';
      const isInflow = entry.direction === 'INFLOW';
      page.drawText(isMemo ? 'BANK' : isInflow ? 'INFLOW' : 'OUTFLOW', colTypeX + 6, firstBaseline, {
        fontSize: 7.8,
        bold: true,
        rgb: isMemo ? [0.18, 0.35, 0.72] : isInflow ? [0.02, 0.47, 0.34] : [0.78, 0.12, 0.25],
      });

      descLines.forEach((line, lineIdx) => {
        page.drawText(line, colDescX + 6, firstBaseline + lineIdx * 11, {
          fontSize: 8.5,
          rgb: [0.1, 0.13, 0.2],
        });
      });

      if (isMemo) {
        page.drawText(`${formatRsAmount(entry.amount)} (Bank)`, colInX, firstBaseline, {
          fontSize: 8.0,
          bold: true,
          rgb: [0.18, 0.35, 0.72],
          align: 'right',
          boxWidth: colInW - 6,
        });
        page.drawText('-', colOutX, firstBaseline, {
          fontSize: 8.5,
          rgb: [0.6, 0.64, 0.7],
          align: 'right',
          boxWidth: colOutW - 6,
        });
      } else if (isInflow) {
        page.drawText(formatRsAmount(entry.amount), colInX, firstBaseline, {
          fontSize: 8.5,
          bold: true,
          rgb: [0.02, 0.47, 0.34],
          align: 'right',
          boxWidth: colInW - 6,
        });
        page.drawText('-', colOutX, firstBaseline, {
          fontSize: 8.5,
          rgb: [0.6, 0.64, 0.7],
          align: 'right',
          boxWidth: colOutW - 6,
        });
      } else {
        page.drawText('-', colInX, firstBaseline, {
          fontSize: 8.5,
          rgb: [0.6, 0.64, 0.7],
          align: 'right',
          boxWidth: colInW - 6,
        });
        page.drawText(formatRsAmount(entry.amount), colOutX, firstBaseline, {
          fontSize: 8.5,
          bold: true,
          rgb: [0.78, 0.12, 0.25],
          align: 'right',
          boxWidth: colOutW - 6,
        });
      }

      y += rowH;
    });

    // Totals Row
    if (y + 26 > PAGE_HEIGHT - MARGIN_BOTTOM) {
      page = new PdfPageCanvas();
      pages.push(page);
      y = MARGIN_TOP;
    }
    page.drawRect(MARGIN_X, y, CONTENT_WIDTH, 24, {
      fill: [0.94, 0.96, 0.98],
      stroke: [0.75, 0.8, 0.86],
      lineWidth: 0.7,
    });
    const totBaseline = y + 15.5;
    page.drawText(`TOTAL (${entries.length} entries)`, colDateX + 6, totBaseline, {
      fontSize: 8.8,
      bold: true,
      rgb: [0.06, 0.09, 0.16],
    });
    page.drawText(`+${formatRsAmount(totalInflow)}`, colInX, totBaseline, {
      fontSize: 8.8,
      bold: true,
      rgb: [0.02, 0.47, 0.34],
      align: 'right',
      boxWidth: colInW - 6,
    });
    page.drawText(`-${formatRsAmount(totalOutflow)}`, colOutX, totBaseline, {
      fontSize: 8.8,
      bold: true,
      rgb: [0.78, 0.12, 0.25],
      align: 'right',
      boxWidth: colOutW - 6,
    });
  }

  // Page numbers on all pages
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    p.drawText(`Page ${idx + 1} of ${totalPages}`, MARGIN_X, PAGE_HEIGHT - 22, {
      fontSize: 8,
      rgb: [0.45, 0.5, 0.58],
      align: 'right',
      boxWidth: CONTENT_WIDTH,
    });
  });

  // Assemble PDF 1.4 document with exact byte offsets
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;

  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    offset += bytes.length;
  };

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };

  pushStr('%PDF-1.4\n');
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Objects: 1=Catalog, 2=Pages, 3=Helvetica, 4=Helvetica-Bold, then for each page: content + page
  const pageObjIds: number[] = [];
  const objects: string[] = [];

  // Placeholder slots for 1..4
  objects.push(''); // 1
  objects.push(''); // 2
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'); // 4

  pages.forEach((p) => {
    const contentStr = p.toContentString();
    const contentBytesLen = encoder.encode(contentStr).length;
    const contentId = objects.length + 1;
    objects.push(`<< /Length ${contentBytesLen} >>\nstream\n${contentStr}\nendstream`);

    const pageId = objects.length + 1;
    pageObjIds.push(pageId);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`
    );
  });

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`;

  const xrefOffsets: number[] = [0];
  objects.forEach((body, idx) => {
    xrefOffsets.push(offset);
    pushStr(`${idx + 1} 0 obj\n${body}\nendobj\n`);
  });

  const xrefStart = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < xrefOffsets.length; i++) {
    pushStr(`${String(xrefOffsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const result = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) {
    result.set(chunk, pos);
    pos += chunk.length;
  }
  return result;
}

export function downloadCashInflowOutflowPdf(options: CashPdfOptions): void {
  const bytes = buildCashInflowOutflowPdfBytes(options);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.fileName || 'cash-inflow-outflow.pdf';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
