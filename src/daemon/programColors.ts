/**
 * Colours a program set with OSC 4 (palette), OSC 10/11/12 (foreground, background, cursor):
 * xterm.js applies them in the window but keeps no record a snapshot could carry, so the daemon
 * tracks them itself — a re-attached window then shows the program's colours again. OSC 104 and
 * 110/111/112 reset them; queries (`?`) change nothing. Values are kept as the program wrote
 * them (bounded), and only plain colour specifications are accepted.
 */

/** A colour as programs write it: `rgb:…`, `#…`, or an X11 colour name. */
const SPEC = /^(?:rgb:[0-9a-fA-F/]{1,20}|#[0-9a-fA-F]{3,12}|[A-Za-z0-9 ]{1,40})$/;

const DYNAMIC: Readonly<Record<number, string>> = { 10: 'fg', 11: 'bg', 12: 'cursor' };

export class ProgramColors {
  private readonly palette = new Map<number, string>();
  private readonly dynamic = new Map<number, string>();

  /** An OSC with its payload (the part after `<number>;`). */
  handle(osc: number, data: string): void {
    if (osc === 4) {
      const fields = data.split(';');
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const index = Number(fields[i]);
        const spec = fields[i + 1] ?? '';
        if (!Number.isInteger(index) || index < 0 || index > 255 || !SPEC.test(spec)) continue;
        this.palette.set(index, spec);
      }
    } else if (osc === 104) {
      if (data === '') this.palette.clear();
      for (const field of data.split(';')) {
        if (field !== '') this.palette.delete(Number(field));
      }
    } else if (osc in DYNAMIC) {
      // OSC 10;fg;bg;cursor: each further value sets the next one.
      data.split(';').forEach((spec, offset) => {
        const target = osc + offset;
        if (target in DYNAMIC && SPEC.test(spec)) this.dynamic.set(target, spec);
      });
    } else if (osc >= 110 && osc <= 112) {
      this.dynamic.delete(osc - 100);
    }
  }

  /** The sequences that set the colours again (empty when the program set none). */
  serialize(): string {
    let out = '';
    for (const [index, spec] of [...this.palette].sort((a, b) => a[0] - b[0])) {
      out += `\u001b]4;${index};${spec}\u001b\\`;
    }
    for (const [osc, spec] of [...this.dynamic].sort((a, b) => a[0] - b[0])) {
      out += `\u001b]${osc};${spec}\u001b\\`;
    }
    return out;
  }
}

/** The OSC numbers ProgramColors follows. */
export const PROGRAM_COLOR_OSCS = [4, 10, 11, 12, 104, 110, 111, 112] as const;
