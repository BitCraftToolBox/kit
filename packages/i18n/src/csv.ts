/**
 * Parses RFC 4180 CSV into rows of cells: quoted fields may contain commas, newlines and doubled
 * quotes. Accepts LF and CRLF line ends. A trailing line end does not produce an empty row.
 */
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let i = 0;
    const n = text.length;
    if (text.charCodeAt(0) === 0xfeff) i = 1;
    while (i < n) {
        let cell: string;
        if (text[i] === '"') {
            let end = ++i;
            let value = "";
            for (;;) {
                end = text.indexOf('"', end);
                if (end === -1) {
                    value += text.slice(i);
                    i = n;
                    break;
                }
                if (text[end + 1] === '"') {
                    value += text.slice(i, end + 1);
                    i = end = end + 2;
                    continue;
                }
                value += text.slice(i, end);
                i = end + 1;
                break;
            }
            // Malformed: text after the closing quote stays in the cell, up to the next delimiter.
            let rest = i;
            while (rest < n && text[rest] !== "," && text[rest] !== "\n" && text[rest] !== "\r") rest++;
            value += text.slice(i, rest);
            i = rest;
            cell = value;
        } else {
            let end = i;
            while (end < n && text[end] !== "," && text[end] !== "\n" && text[end] !== "\r") end++;
            cell = text.slice(i, end);
            i = end;
        }
        row.push(cell);
        if (text[i] === ",") {
            i++;
            if (i === n) row.push("");
        } else {
            if (text[i] === "\r") i++;
            if (text[i] === "\n") i++;
            rows.push(row);
            row = [];
        }
    }
    if (row.length > 0) rows.push(row);
    return rows;
}
