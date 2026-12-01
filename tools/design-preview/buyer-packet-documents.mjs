// The same drawing instructions render each fixture's PDF and its browser preview.
const width = 560;
const height = 560;
const title = "Buyer closing statement";
const ink = "#171717";
const quiet = "#575757";
const border = "#dedbd5";
const highlight = "#f4f1eb";

function documentPage(revision, details = {}) {
  const revised = revision === 2;
  const credit = revised ? "-$2,500.00" : "Not recorded";
  const balance = revised ? "$740,300.00" : "$742,800.00";
  const rows = [
    ["Contract price", "$750,000.00"],
    ["Earnest deposit", "-$15,000.00"],
    ["Closing costs", "$7,800.00"],
    ["Seller credit", credit],
  ];
  const shapes = [];
  const rect = (x, y, w, h, color) => shapes.push({ kind: "rect", x, y, w, h, color });
  const text = (x, y, label, size, color = ink, bold = false) =>
    shapes.push({ kind: "text", x, y, label, size, color, bold });
  const rule = y => rect(36, y, 488, 1, border);

  rect(0, 0, width, height, "#ffffff");
  text(36, 45, "FORTMARK  /  FICTIONAL SAMPLE", 12, quiet, true);
  text(36, 86, details.title ?? title, 31, ink, true);
  text(36, 110, details.address ?? "Sample Coastal Residence  |  MLS SAMPLE-001", 15, quiet);
  rect(418, 125, 106, 28, highlight);
  text(430, 144, "VERSION " + revision, 12, ink, true);
  rule(163);

  text(36, 191, "Actual closing", 13, quiet);
  text(36, 215, "Nov 15, 2026", 18, ink, true);
  text(298, 191, "Scheduled closing", 13, quiet);
  text(298, 215, "Nov 18, 2026", 18, ink, true);
  rule(236);

  text(36, 263, details.summary ?? "Buyer settlement summary", 17, ink, true);
  rows.forEach(([label, amount], index) => {
    const y = 297 + index * 32;
    if (index === 3) rect(36, y - 19, 488, 28, highlight);
    text(48, y, label, 15, ink, index === 3);
    text(392, y, amount, 15, ink, index === 3);
  });
  rule(415);
  text(48, 449, "Sample balance due", 16, ink, true);
  text(392, 449, balance, 17, ink, true);
  rule(479);
  text(36, 507, "Preview only. Fictional figures and dates for testing.", 13, quiet);

  return { shapes, balance };
}

function escapePdfText(value) {
  return value.replace(/[\\()]/g, character => "\\" + character);
}

function renderPdf(shapes) {
  const commands = shapes.map(shape => {
    const color = shape.color.slice(1).match(/../g).map(value => (parseInt(value, 16) / 255).toFixed(4)).join(" ");
    if (shape.kind === "rect") {
      return color + " rg " + [shape.x, height - shape.y - shape.h, shape.w, shape.h].join(" ") + " re f";
    }
    const font = shape.bold ? "/F2" : "/F1";
    return "BT " + color + " rg " + font + " " + shape.size + " Tf " + shape.x + " " +
      (height - shape.y) + " Td (" + escapePdfText(shape.label) + ") Tj ET";
  }).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + width + " " + height +
      "] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    "<< /Length " + commands.length + " >>\nstream\n" + commands + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return pdf + "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" + offsets.join("") +
    "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}

function escapeXml(value) {
  const characters = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
  return value.replace(/[&<>]/g, character => characters[character]);
}

function renderPreview(shapes) {
  const nodes = shapes.map(shape => shape.kind === "rect"
    ? '<rect x="' + shape.x + '" y="' + shape.y + '" width="' + shape.w + '" height="' + shape.h + '" fill="' + shape.color + '"/>'
    : '<text x="' + shape.x + '" y="' + shape.y + '" fill="' + shape.color + '" font-size="' + shape.size +
      '" font-weight="' + (shape.bold ? 700 : 400) + '">' + escapeXml(shape.label) + '</text>').join("");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height +
    '" font-family="Arial, Helvetica, sans-serif">' + nodes + '</svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

export const BUYER_PACKET_DOCUMENTS = Object.freeze([1, 2].map(revision => {
  const { shapes, balance } = documentPage(revision);
  return Object.freeze({
    revision,
    title,
    filename: "sample-buyer-closing-statement-v" + revision + ".pdf",
    contentType: "application/pdf",
    text: renderPdf(shapes),
    previewUrl: renderPreview(shapes),
    previewDescription: title + ", version " + revision + ". " +
      (revision === 2 ? "Records a $2,500 seller credit. " : "Seller credit is missing. ") +
      "The sample balance due is " + balance + ". Actual closing November 15, 2026.",
  });
}));

export function sampleChecklistClosingPdfs(side) {
  const buyer = side === "buyer";
  const details = {
    title: buyer ? "Buyer closing statement" : "Listing closing statement",
    address: buyer ? "Sample Harbor Purchase" : "Sample Seabreeze Listing",
    summary: "Settlement summary",
  };
  return [1, 2].map(revision => ({
    filename: `sample-${side}-checklist-settlement-v${revision}.pdf`,
    text: renderPdf(documentPage(revision, details).shapes),
  }));
}
