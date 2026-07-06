// Turn an agency name into a filesystem-friendly slug for the output folder.
//
// We strip diacritics first (NFKD + combining-mark removal) so that real-world
// European names like "Comboios de Portugal" or "Metropolitano de Lisboa"
// produce clean ASCII slugs instead of percent-y or accented folder names.

/**
 * @param {string} name agency name (may contain accents, spaces, punctuation)
 * @returns {string} lowercase hyphen slug, e.g. "Carris Metropolitana" -> "carris-metropolitana"
 */
export function slugify(name) {
  const base = String(name ?? '').trim();
  if (base === '') return 'gtfs';

  const slug = base
    .normalize('NFKD') // split accented letters into base + combining mark
    .replace(/[\u0300-\u036f]/g, '') // drop the combining marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-') // any run of non-alphanumerics becomes one hyphen
    .replace(/^-+|-+$/g, ''); // trim leading/trailing hyphens

  // If a name was entirely non-ASCII (e.g. only CJK), the steps above can empty
  // it out. Fall back to a stable default rather than producing a nameless folder.
  return slug === '' ? 'gtfs' : slug;
}
