import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Write the bundled viewer (view.html) into the output root. The viewer is a
// plain HTML asset shipped with the package (src/site/view.html) and copied
// verbatim — deterministic content, so bundle reproducibility is unaffected.

const VIEWER_ASSET = fileURLToPath(new URL('../site/view.html', import.meta.url));

export async function writeViewer(outputDir) {
  const html = await readFile(VIEWER_ASSET);
  await writeFile(path.join(outputDir, 'view.html'), html);
}
