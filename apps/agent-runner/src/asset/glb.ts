// Reads a .glb back (meshopt + quantized, as the kit writes them) into plain world-space triangle lists,
// so the self-check and the preview look at exactly the bytes that get submitted.
import { NodeIO, type Accessor } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

export interface MeshData {
  material: string;
  /** Linear base colour. */
  color: [number, number, number];
  alphaMode: string;
  /** World-space positions, normals (xyz per vertex), AO multiplier per vertex (1 if none). */
  positions: Float32Array;
  normals: Float32Array;
  ao: Float32Array;
  indices: Uint32Array;
}

export interface GlbData {
  rootName: string;
  meshes: MeshData[];
}

function read(acc: Accessor, n: number): Float32Array {
  const count = acc.getCount();
  const out = new Float32Array(count * n);
  const el: number[] = [];
  for (let i = 0; i < count; i++) {
    acc.getElement(i, el); // denormalizes quantized data
    for (let k = 0; k < n; k++) out[i * n + k] = el[k] ?? 0;
  }
  return out;
}

/** Inverse-transpose of the upper 3x3 of a column-major 4x4. */
function normalMatrix(m: number[]): number[] {
  const [a, b, c, , d, e, f, , g, h, i] = m as [number, number, number, number, number, number, number, number, number, number, number];
  const A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g;
  const det = a * A + b * B + c * C || 1;
  // cofactor matrix / det = inverse transpose (column-major result)
  return [
    A / det, B / det, C / det,
    -(b * i - c * h) / det, (a * i - c * g) / det, -(a * h - b * g) / det,
    (b * f - c * e) / det, -(a * f - c * d) / det, (a * e - b * d) / det,
  ];
}

export async function readGlb(bytes: Uint8Array): Promise<GlbData> {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.readBinary(bytes);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const meshes: MeshData[] = [];
  let rootName = '';
  scene?.traverse((node) => {
    if (!rootName) rootName = node.getName();
    const mesh = node.getMesh();
    if (!mesh) return;
    const m = node.getWorldMatrix() as unknown as number[];
    const nm = normalMatrix(m);
    for (const prim of mesh.listPrimitives()) {
      const posAcc = prim.getAttribute('POSITION');
      if (!posAcc) continue;
      const p = read(posAcc, 3);
      const norAcc = prim.getAttribute('NORMAL');
      const nr = norAcc ? read(norAcc, 3) : new Float32Array(p.length);
      const colAcc = prim.getAttribute('COLOR_0');
      const col = colAcc ? read(colAcc, colAcc.getElementSize()) : null;
      const count = posAcc.getCount();
      const positions = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const ao = new Float32Array(count).fill(1);
      for (let v = 0; v < count; v++) {
        const x = p[v * 3]!, y = p[v * 3 + 1]!, z = p[v * 3 + 2]!;
        positions[v * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        positions[v * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        positions[v * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        const nx = nr[v * 3]!, ny = nr[v * 3 + 1]!, nz = nr[v * 3 + 2]!;
        let ox = nm[0]! * nx + nm[3]! * ny + nm[6]! * nz;
        let oy = nm[1]! * nx + nm[4]! * ny + nm[7]! * nz;
        let oz = nm[2]! * nx + nm[5]! * ny + nm[8]! * nz;
        const len = Math.hypot(ox, oy, oz) || 1;
        ox /= len; oy /= len; oz /= len;
        normals[v * 3] = ox;
        normals[v * 3 + 1] = oy;
        normals[v * 3 + 2] = oz;
        if (col) ao[v] = col[v * (colAcc!.getElementSize())]!;
      }
      const idxAcc = prim.getIndices();
      const indices = idxAcc ? Uint32Array.from(idxAcc.getArray() as ArrayLike<number>) : Uint32Array.from({ length: count }, (_, i) => i);
      const mat = prim.getMaterial();
      const f = mat?.getBaseColorFactor() ?? [1, 1, 1, 1];
      meshes.push({
        material: mat?.getName() ?? '',
        color: [f[0]!, f[1]!, f[2]!],
        alphaMode: mat?.getAlphaMode() ?? 'OPAQUE',
        positions,
        normals,
        ao,
        indices,
      });
    }
  });
  return { rootName, meshes };
}
