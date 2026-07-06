// Streaming CSV reader for the raw/ mirror.
//
// Reads a file as a stream and yields one row object at a time, so we never hold
// the whole file — or the whole serialized JSON — as a single string. This
// matters for national feeds: a stop_times.txt alone can exceed V8's maximum
// string length (~536 million chars), and building it in one piece throws
// "Invalid string length". Streaming sidesteps that entirely.
//
// Handles the same CSV cases as a normal parser — quoted fields, escaped quotes
// (""), commas and newlines inside quotes, CRLF endings, a leading UTF-8 BOM —
// but incrementally, carrying parser state across chunk boundaries. The source
// stream must be opened with utf8 encoding so multi-byte characters are never
// split mid-character between chunks.

/**
 * Async generator yielding one row object (string values, verbatim headers) at
 * a time from a CSV readable.
 * @param {AsyncIterable<string>} readable a stream opened with { encoding: 'utf8' }
 * @returns {AsyncGenerator<Record<string, string>>}
 */
export async function* csvRecords(readable) {
  let buffer = '';
  let bomStripped = false;
  let header = null;

  for await (const chunk of readable) {
    buffer += chunk;
    if (!bomStripped && buffer.length > 0) {
      if (buffer.charCodeAt(0) === 0xfeff) buffer = buffer.slice(1);
      bomStripped = true;
    }

    const { records, consumed } = parseComplete(buffer, false);
    if (consumed > 0) buffer = buffer.slice(consumed);

    for (const cells of records) {
      if (header === null) {
        header = cells.map((h) => h.trim());
        continue;
      }
      yield toObject(header, cells);
    }
  }

  // Flush whatever remains once the stream ends (file without a trailing newline,
  // or a final record still buffered).
  if (!bomStripped && buffer.length > 0 && buffer.charCodeAt(0) === 0xfeff) {
    buffer = buffer.slice(1);
  }
  const { records } = parseComplete(buffer, true);
  for (const cells of records) {
    if (header === null) {
      header = cells.map((h) => h.trim());
      continue;
    }
    yield toObject(header, cells);
  }
}

function toObject(header, cells) {
  const obj = {};
  for (let c = 0; c < header.length; c++) obj[header[c]] = cells[c] ?? '';
  return obj;
}

// Parse as many *complete* records as possible from `buffer`. A record is
// complete once a newline is seen outside quotes. Returns the parsed records and
// how many characters were consumed; the unconsumed tail (at most one partial
// record) is kept by the caller for the next chunk. With `final = true`, any
// trailing record and ambiguous end-of-buffer quote are finalized.
function parseComplete(buffer, final) {
  const records = [];
  let field = '';
  let record = [];
  let inQuotes = false;
  let fieldStarted = false;
  let consumed = 0;
  const n = buffer.length;
  let i = 0;

  const endRecord = () => {
    if (fieldStarted || field !== '' || record.length > 0) {
      record.push(field);
      records.push(record);
      record = [];
    }
    field = '';
    fieldStarted = false;
  };

  while (i < n) {
    const ch = buffer[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n) {
          if (buffer[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          inQuotes = false;
          i += 1;
          continue;
        }
        if (final) {
          inQuotes = false;
          i += 1;
          continue;
        }
        break; // a lone quote at the chunk end is ambiguous; wait for more
      }
      field += ch;
      fieldStarted = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      record.push(field);
      field = '';
      fieldStarted = true;
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (i + 1 >= n && !final) break; // CRLF might straddle the chunk boundary
      endRecord();
      i += 1;
      if (buffer[i] === '\n') i += 1;
      consumed = i;
      continue;
    }
    if (ch === '\n') {
      endRecord();
      i += 1;
      consumed = i;
      continue;
    }

    field += ch;
    fieldStarted = true;
    i += 1;
  }

  if (final && (fieldStarted || field !== '' || record.length > 0)) {
    record.push(field);
    records.push(record);
    consumed = n;
  }

  return { records, consumed };
}
