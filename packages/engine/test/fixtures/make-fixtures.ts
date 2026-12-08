// Generates the binary and HTML fixtures. Run: pnpm -F engine exec tsx test/fixtures/make-fixtures.ts
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { Document, Packer, Paragraph } from 'docx';

const dir = dirname(fileURLToPath(import.meta.url));
const out = (name: string) => join(dir, name);

const PAGE_ONE =
  'Photosynthesis is the process by which green plants, algae and some bacteria convert light energy into chemical energy. ' +
  'Chlorophyll inside the chloroplasts absorbs sunlight, mostly in the red and blue wavelengths. ' +
  'The light reactions split water molecules, releasing oxygen and producing the energy carriers ATP and NADPH.';
const PAGE_TWO =
  'The Calvin cycle then uses ATP and NADPH to fix carbon dioxide into sugars such as glucose. ' +
  'These sugars fuel the plant, are stored as starch, and form the base of most food chains on Earth. ' +
  'Rates of photosynthesis depend on light intensity, carbon dioxide concentration and temperature.';

function wrap(text: string, width = 80): string[] {
  const lines: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    if ((line + ' ' + w).trim().length > width) {
      lines.push(line);
      line = w;
    } else line = (line + ' ' + w).trim();
  }
  if (line) lines.push(line);
  return lines;
}

async function textPdf(pages: string[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = pdf.addPage([612, 792]);
    wrap(text).forEach((l, i) => page.drawText(l, { x: 50, y: 720 - i * 18, size: 12, font }));
  }
  return pdf.save();
}

await writeFile(out('two-pages.pdf'), await textPdf([PAGE_ONE, PAGE_TWO]));
await writeFile(out('101-pages.pdf'), await textPdf(Array.from({ length: 101 }, (_, i) => `Page ${i + 1}. ${PAGE_ONE}`)));

const scanned = await PDFDocument.create();
const sp = scanned.addPage([612, 792]);
sp.drawRectangle({ x: 40, y: 40, width: 532, height: 712, color: rgb(0.85, 0.85, 0.85) });
await writeFile(out('scanned.pdf'), await scanned.save());

const doc = new Document({
  sections: [
    {
      children: [
        new Paragraph('Tides are caused mainly by the gravitational pull of the Moon on the oceans.'),
        new Paragraph(
          'The Sun also contributes. When the Sun, Moon and Earth line up, the combined pull produces larger spring tides; ' +
            'when they form a right angle, the pull partly cancels and produces smaller neap tides. ' +
            'Most coasts see two high tides and two low tides each lunar day, though local geography changes the pattern.',
        ),
      ],
    },
  ],
});
await writeFile(out('short.docx'), await Packer.toBuffer(doc));

const articleParas = [
  'Bees communicate the location of food through a behaviour known as the waggle dance. A forager that has found a rich patch of flowers returns to the hive and performs a figure-eight pattern on the vertical comb.',
  'The angle of the straight run in the dance, measured against gravity, tells nestmates the direction of the food relative to the sun. The duration of the waggle indicates distance: roughly one second of waggling for every kilometre.',
  'Karl von Frisch decoded this system in the 1940s and shared a Nobel Prize in 1973 for the work. Later experiments with robotic bees confirmed that other workers do read and act on the information.',
  'The dance is not identical across all honeybee species. The Asian honeybee dances on a horizontal surface and points directly at the food, while the European honeybee relies on gravity as a reference.',
  'Researchers have also found that bees adjust their dance when conditions change. On cloudy days they use polarised light patterns in the sky, and they correct for the movement of the sun over the course of the day.',
  'Scouts searching for a new nest site use a related dance to vote. Multiple scouts advertise different sites, and the colony reaches a decision once enough dancers favour the same location.',
  'Understanding the waggle dance has helped scientists study collective decision making, and it inspires algorithms in robotics and distributed computing where many simple agents must agree without a central leader.',
  'Habitat loss and pesticides threaten pollinators worldwide. Protecting bees matters not only for honey but for the many crops and wild plants that depend on their pollination services every year.',
];
await writeFile(
  out('article.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>How Bees Dance | Nature Notes</title></head>
<body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article>
<h1>How Bees Dance</h1>
${articleParas.map((p) => `<p>${p}</p>`).join('\n')}
</article>
<footer>Copyright Nature Notes</footer>
</body></html>
`,
);

await writeFile(
  out('paywall.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Subscribe to read</title></head>
<body>
<div class="gate"><h1>Members only</h1><p>Log in or subscribe to continue reading.</p>
<form><input type="email" placeholder="Email"><button>Log in</button></form></div>
<script>window.__paywall = true;</script>
</body></html>
`,
);
console.log('fixtures written');
