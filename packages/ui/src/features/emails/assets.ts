import { IMAGE_MAX_BYTES, IMAGE_TYPES, type Asset } from '@email-blast/api';
import { api } from '../../lib/api';
import { fileToBase64 } from '../compose/model';

/** What the Worker hosts for emails (POST /assets): PNG, JPEG, GIF, WebP up to 2 MB. */
export { IMAGE_MAX_BYTES, IMAGE_TYPES };
export const IMAGE_ACCEPT = IMAGE_TYPES.join(',');

export type ImageProblem = 'type' | 'size';

/** Checked before uploading, so a refused file says why instead of failing on the server. */
export function imageProblem(file: { type: string; size: number }): ImageProblem | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size > IMAGE_MAX_BYTES) return 'size';
  return null;
}

export async function uploadImage(file: File): Promise<Asset> {
  return api.uploadAsset({ filename: file.name || 'image', contentType: file.type, content: await fileToBase64(file) });
}

/** Safe link targets for email buttons and images. */
export const isLinkUrl = (v: string) => /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(v.trim());
export const isImageUrl = (v: string) => /^https?:\/\/[^\s]+$/i.test(v.trim());
