// Group → meshopt-compressed .glb (the kit export pipeline; also used by the agent runner for custom models).
import * as THREE from 'three';
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, quantize, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

export function toDocument(group: THREE.Group): Document {
  const doc = new Document();
  doc.setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const scene = doc.createScene(group.name);
  const rootNode = doc.createNode(group.name);
  scene.addChild(rootNode);
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const mat = m.material as THREE.MeshStandardMaterial;
    const pos = g.attributes.position!.array as Float32Array;
    const nor = g.attributes.normal!.array as Float32Array;
    const col = g.attributes.color?.array as Float32Array | undefined;
    const idx = g.index!.array;
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buffer))
      .setIndices(
        doc
          .createAccessor()
          .setType('SCALAR')
          .setArray(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx))
          .setBuffer(buffer),
      );
    if (col) {
      prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(new Float32Array(col)).setBuffer(buffer));
    }
    const c = mat.color; // linear (three converts hex sRGB → linear)
    const gm = doc
      .createMaterial(mat.name)
      .setBaseColorFactor([c.r, c.g, c.b, 1])
      .setRoughnessFactor(mat.roughness)
      .setMetallicFactor(mat.metalness);
    prim.setMaterial(gm);
    const mesh = doc.createMesh(m.name).addPrimitive(prim);
    rootNode.addChild(doc.createNode(m.name).setMesh(mesh));
  });
  return doc;
}

/** One glb per asset: geometry merged by material, quantized and meshopt-compressed (CONTRACT.md). */
export async function toGlb(group: THREE.Group): Promise<Uint8Array> {
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = toDocument(group);
  await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return io.writeBinary(doc);
}
