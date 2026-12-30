/** Helpers for the isometric line drawings. Units are SVG user units; z points up. */
const C = Math.cos(Math.PI / 6);
const S = 0.5;
const n = (v: number) => Math.round(v * 100) / 100;

export const at = (x: number, y: number, z = 0): [number, number] => [n((x - y) * C), n((x + y) * S - z)];

const path = (...points: [number, number, number][]) => `M${points.map((p) => at(...p).join(" ")).join("L")}Z`;

/** The three visible faces of a box whose lower back corner sits at x, y, z. */
export function box(x: number, y: number, z: number, w: number, d: number, h: number) {
  const X = x + w;
  const Y = y + d;
  const Z = z + h;
  return {
    top: path([x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]),
    left: path([x, Y, Z], [X, Y, Z], [X, Y, z], [x, Y, z]),
    right: path([X, y, Z], [X, Y, Z], [X, Y, z], [X, y, z]),
  };
}

/** Transforms that lay text on a face, starting at the given point. */
export const onTop = (x: number, y: number, z: number) => `matrix(${n(C)} ${S} ${-n(C)} ${S} ${at(x, y, z).join(" ")})`;
export const onRight = (x: number, y: number, z: number) => `matrix(${n(C)} ${-S} 0 1 ${at(x, y, z).join(" ")})`;
