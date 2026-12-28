/// <reference types="node" />

import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";

/**
 * Wholly synthetic bank files in the layouts Mizan's parsers read. Every name,
 * number, date, and amount here is invented.
 */

const PDF_PADDING = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");

function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  let i = 0;
  let j = 0;
  return Buffer.from(data.map((byte) => {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    return byte ^ state[(state[i]! + state[j]!) & 255]!;
  }));
}

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const padded = (password: string) => Buffer.concat([Buffer.from(password, "latin1"), PDF_PADDING]).subarray(0, 32);

interface PdfText {
  x: number;
  y: number;
  text: string;
}

/** A one-page PDF locked with the standard 40-bit handler, enough to exercise real password prompts. */
export function lockedPdf(password: string, texts: PdfText[]): Buffer {
  const id = md5(Buffer.from("synthetic"));
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  const owner = rc4(md5(padded("owner")).subarray(0, 5), padded(password));
  const key = md5(padded(password), owner, permissions, id).subarray(0, 5);
  const user = rc4(key, PDF_PADDING);

  const page = texts
    .map(({ x, y, text }) => `BT /F1 9 Tf ${x} ${y} Td (${text.replace(/[\\()]/g, "\\$&")}) Tj ET`)
    .join("\n");
  const contentNumber = 4;
  const content = rc4(
    md5(key, Buffer.from([contentNumber, 0, 0, 0, 0])).subarray(0, 10),
    Buffer.from(page, "latin1"),
  );

  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from("\nendstream")]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
    Buffer.from(`<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P -4 >>`),
  ];
  const chunks = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = chunks[0]!.length;
  objects.forEach((body, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    chunks.push(chunk);
    length += chunk.length;
  });
  chunks.push(Buffer.from([
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f `,
    ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n `),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>] >>`,
    `startxref\n${length}\n%%EOF`,
  ].join("\n")));
  return Buffer.concat(chunks);
}

/** A DFCC-shaped card statement: ISO period beside its label, a separate due date, DD/MM/YYYY rows. */
export function cardPdf(password: string, options: {
  card: string;
  period: [string, string];
  due: string;
  rows: { date: string; description: string; amount: string }[];
}): Buffer {
  return lockedPdf(password, [
    { x: 20, y: 760, text: "Statement Period" },
    { x: 320, y: 760, text: "Payment Due Date" },
    { x: 20, y: 746, text: `${options.period[0]} - ${options.period[1]}` },
    { x: 320, y: 746, text: options.due },
    { x: 20, y: 700, text: `${options.card} - 000011112222 - SAMPLE HOLDER` },
    ...options.rows.flatMap((row, index) => {
      const y = 670 - index * 15;
      return [
        { x: 20, y, text: row.date },
        { x: 120, y, text: row.date },
        { x: 220, y, text: row.description },
        { x: 500, y, text: row.amount },
      ];
    }),
  ]);
}

/** Wrap a page the way the encrypted HTML statements are wrapped. */
function lockedHtml(password: string, script: string): string {
  const salt = md5(Buffer.from(script));
  const iv = md5(salt);
  const key = pbkdf2Sync(password, salt, 15_000, 16, "sha1");
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const embedded = Buffer.concat([cipher.update(`<html><script>${script}</script></html>`, "utf8"), cipher.final()]).toString("base64");
  return `<html><script>
    var salt = "${salt.toString("hex")}";
    var iv = "${iv.toString("hex")}";
    var embedded = "${embedded}";
  </script></html>`;
}

export function cardHtml(password: string, options: {
  card: string;
  /** e.g. "24-Oct-2031 to 23-Nov-2031" */
  period: string;
  /** Dates carry no year, e.g. "12 NOV". */
  rows: { date: string; description: string; amount: number }[];
}): string {
  const cards = [{
    cardNo: options.card,
    primaryCardStatus: "true",
    consumerTransactions: options.rows.map((row, index) => ({
      txId: index + 1, postDate: row.date, txDate: row.date, description: row.description,
      txCurrency: "LKR", txAmount: row.amount, txConvertedAmount: row.amount, crDr: "Dr",
    })),
  }];
  return lockedHtml(password, `var cardTransactionsDataList = ${JSON.stringify(cards)}; var statementPeriod = "${options.period}" ;`);
}

export function savingsHtml(password: string, options: {
  /** e.g. "01-11-2031 to 30-11-2031" */
  period: string;
  accounts: {
    number: string;
    currency: string;
    /** Dates like "15-11-2031". */
    rows: { date: string; description: string; debit?: number; credit?: number }[];
  }[];
}): string {
  const accounts = options.accounts.map((account) => `
    var stData = [];
    ${account.rows.map((row) => `stData.push({
      transactionDateFull: "${row.date}",
      savingsTransactionDetails: "${row.description}",
      transactionDebit: "${row.debit ?? 0}",
      transactionCredit: "${row.credit ?? 0}",
      runningTotal: "0"
    });`).join("\n")}
    savingsDataList.push({
      savingsAccountNo: "${account.number}",
      savingsAccountType: "Savings",
      savingsCurrency: "${account.currency}",
      transactionData: stData
    });`).join("\n");
  return lockedHtml(password, `
    var statementPeriod = "${options.period}";
    var savingsDataList = [];
    var currentDataList = [];
    ${accounts}`);
}
