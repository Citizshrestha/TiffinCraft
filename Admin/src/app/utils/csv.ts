function sanitizeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  let val = String(raw);
  if (/^[=+\-@\t\r]/.test(val) && !/^-?\d+(\.\d+)?$/.test(val)) {
    val = `'${val}`;
  }
  const escaped = val.replace(/"/g, '""');
  return /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
}

export function exportCSV(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const lines = [
    headers.map(sanitizeCsvCell).join(","),
    ...rows.map(row =>
      headers.map(h => sanitizeCsvCell(row[h])).join(",")
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
