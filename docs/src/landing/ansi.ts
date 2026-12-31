/** Turns captured terminal output into HTML, one string per log record. */
const NAMES: Record<number, string> = { 31: "red", 32: "green", 33: "yellow", 34: "blue", 37: "white", 97: "white" };

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function ansiToHtml(text: string): string {
  let color = "";
  let bold = false;
  let badge = false;
  let html = "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts every ANSI sequence
  for (const part of text.split(/(\u001b\[\d+m)/)) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts every ANSI sequence
    const code = /^\u001b\[(\d+)m$/.exec(part);
    if (!code) {
      const cls = [badge ? "err" : color, bold && "b"].filter(Boolean).join(" ");
      html += part && cls ? `<span class="${cls}">${escapeHtml(part)}</span>` : escapeHtml(part);
      continue;
    }
    const c = Number(code[1]);
    if (c === 0) [color, bold, badge] = ["", false, false];
    else if (c === 1) bold = true;
    else if (c === 22) bold = false;
    else if (c === 39) color = "";
    else if (c === 49) badge = false;
    else if (c === 101) badge = true;
    else color = NAMES[c] ?? color;
  }
  return html;
}

const jsonToHtml = (line: string) =>
  escapeHtml(line)
    .replace(/("(?:[^"\\]|\\.)*")(:?)/g, (_, s, colon) => (colon ? `<span class="key">${s}</span>:` : `<span class="green">${s}</span>`))
    .replace(/([:,[])(-?\d+(?:\.\d+)?)(?=[,}\]])/g, '$1<span class="yellow">$2</span>')
    .replace(/(<span class="key">"_logMeta"<\/span>:.*})}$/, '<span class="meta">$1</span>}');

export function toRecords(output: string, marks: string[]): string[] {
  const json = output.startsWith("{");
  // A pretty record starts with its timestamp or request id; JSON has one record per line.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC starts every ANSI sequence
  const records = json ? output.split("\n") : output.split(/\n(?=(?:\u001b\[\d+m)*(?:\d{4}-|req_\d))/);
  return records.map((r) => {
    let html = json ? jsonToHtml(r) : ansiToHtml(r);
    for (const m of marks) html = html.replaceAll(m, `<mark>${m}</mark>`);
    return html;
  });
}
