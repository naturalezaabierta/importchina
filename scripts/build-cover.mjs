// Reconstruye la portada del PDF con la ilustración completa y un pie de página limpio.
import fs from "node:fs";
import sharp from "sharp";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const A4 = [595.28, 841.89];
const NAVY = rgb(7 / 255, 27 / 255, 59 / 255);
const YELLOW = rgb(1, 201 / 255, 40 / 255);
const WHITE = rgb(1, 1, 1);

// 1. Ilustración a JPEG (misma imagen original, sin recortes)
await sharp("portada-china-freight-secrets.png")
  .resize({ width: 1700, withoutEnlargement: false })
  .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
  .toFile("_cover.jpg");

const art = await sharp("_cover.jpg").metadata();
const ratio = art.width / art.height;
const footer = 44;
const imgW = A4[0];
const imgH = imgW / ratio;
const imgY = A4[1] - imgH;

const src = await PDFDocument.load(fs.readFileSync("guia-china-freight-secrets.pdf"));
const out = await PDFDocument.create();

const page = out.addPage(A4);
page.drawRectangle({ x: 0, y: 0, width: A4[0], height: A4[1], color: WHITE });

const image = await out.embedJpg(fs.readFileSync("_cover.jpg"));
page.drawImage(image, { x: 0, y: imgY, width: imgW, height: imgH });

// Pie de página
page.drawRectangle({ x: 0, y: 0, width: A4[0], height: footer, color: NAVY });
page.drawRectangle({ x: 0, y: footer, width: A4[0], height: 2.2, color: YELLOW });

const bold = await out.embedFont(StandardFonts.HelveticaBold);
const regular = await out.embedFont(StandardFonts.Helvetica);

const left = "CHINA FREIGHT SECRETS";
const right = "GUÍA DEL IMPORTADOR INTELIGENTE · 10 PÁGINAS";
const baseline = 17;
page.drawText(left, { x: 34, y: baseline, size: 9, font: bold, color: WHITE });
page.drawText(right, {
  x: A4[0] - 34 - regular.widthOfTextAtSize(right, 7.6),
  y: baseline,
  size: 7.6,
  font: regular,
  color: YELLOW,
});

// 2. Páginas interiores originales (2 a 10)
const interior = await out.copyPages(src, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
interior.forEach((p) => out.addPage(p));

const bytes = await out.save({ useObjectStreams: true });
fs.writeFileSync("_guia-v2.pdf", bytes);
console.log("PDF nuevo:", (bytes.length / 1024 / 1024).toFixed(2), "MB ·", out.getPageCount(), "páginas");
console.log("imagen:", imgW.toFixed(1) + "x" + imgH.toFixed(1), "· pie:", footer);
