// Getting a dropped image ready to publish, in the browser, with no library:
//   - the type comes from the file's own bytes (PNG, JPEG, GIF, WebP, AVIF; never SVG);
//   - it's drawn onto a canvas and saved again, which drops all metadata (camera, GPS
//     location, …) and lets us shrink it: at most MAX_IMAGE_WIDTH wide, WebP;
//   - GIFs are kept as they are, so animations survive (GIFs carry no photo metadata);
//   - it must fit in one Bulletin upload.
// The result is exactly what will be uploaded; the preview shows these bytes too.
import { blake2b } from '@noble/hashes/blake2.js';
import { cidFromHash } from '../cid.ts';
import { bytesToHex } from '../envelope.ts';
import { formatBytes, gifSize, looksLikeSvg, MAX_IMAGE_BYTES, sniffImageType, targetSize, type ImageType } from '../images.ts';

export interface PreparedImage {
  bytes: Uint8Array;
  type: ImageType;
  width: number;
  height: number;
  /** Size of the file the author dropped, to show what was saved. */
  originalBytes: number;
  hash: string;
  cid: string;
  /** blob: URL of `bytes`, for the preview. */
  url: string;
}

export class ImageProblem extends Error {}

const QUALITY_STEPS = [0.82, 0.7, 0.55];
const SCALE_STEPS = [1, 0.75, 0.5];

function finish(bytes: Uint8Array, type: ImageType, width: number, height: number, originalBytes: number): PreparedImage {
  const hash = bytesToHex(blake2b(bytes, { dkLen: 32 }));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  return { bytes, type, width, height, originalBytes, hash, cid: cidFromHash(hash), url };
}

function canvasOf(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  return Object.assign(document.createElement('canvas'), { width, height });
}

async function encode(canvas: OffscreenCanvas | HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality }).catch(() => null);
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function hasTransparency(ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, width: number, height: number): boolean {
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

export async function prepareImage(file: Blob, name: string): Promise<PreparedImage> {
  const original = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(original);
  if (!type) {
    throw new ImageProblem(
      looksLikeSvg(original)
        ? `“${name}” is an SVG. Only PNG, JPEG, GIF, WebP and AVIF images can be published.`
        : `“${name}” isn’t a PNG, JPEG, GIF, WebP or AVIF image.`,
    );
  }

  if (type === 'image/gif') {
    if (original.length > MAX_IMAGE_BYTES) {
      throw new ImageProblem(`“${name}” is a ${formatBytes(original.length)} GIF; the limit is ${formatBytes(MAX_IMAGE_BYTES)}. Try a shorter or smaller GIF.`);
    }
    const size = gifSize(original) ?? { width: 0, height: 0 };
    return finish(original, type, size.width, size.height, original.length);
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([original as BlobPart], { type })); // applies the photo's rotation
  } catch {
    throw new ImageProblem(`“${name}” couldn’t be opened as an image.`);
  }

  try {
    let transparent: boolean | null = null;
    for (const scale of SCALE_STEPS) {
      const size = targetSize(bitmap.width, bitmap.height, scale);
      const canvas = canvasOf(size.width, size.height);
      const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
      if (!ctx) throw new ImageProblem('This browser can’t prepare images (no canvas).');
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      for (const quality of QUALITY_STEPS) {
        let blob = await encode(canvas, 'image/webp', quality);
        // Browsers without WebP encoding hand back PNG: use JPEG instead, unless the image needs transparency.
        if (blob && blob.type !== 'image/webp') {
          transparent ??= hasTransparency(ctx, size.width, size.height);
          if (!transparent) blob = await encode(canvas, 'image/jpeg', quality);
        }
        if (!blob) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const outType = sniffImageType(bytes);
        if (outType && bytes.length <= MAX_IMAGE_BYTES) return finish(bytes, outType, size.width, size.height, original.length);
        if (outType === 'image/png') break; // lossless: lower quality won't help, try a smaller size
      }
    }
  } finally {
    bitmap.close();
  }
  throw new ImageProblem(`“${name}” is still over ${formatBytes(MAX_IMAGE_BYTES)} after shrinking it. Try a smaller image.`);
}
