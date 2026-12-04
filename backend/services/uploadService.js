import cloudinary from '../config/cloudinary.js';
import { Readable } from 'stream';
import fs from 'fs';

/**
 * Validates actual file magic bytes (file header signature) rather than
 * trusting the client-supplied Content-Type header.
 */
export const detectBufferMediaKind = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image';
  }
  // GIF87a / GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image';
  }

  // ISO BMFF (MP4 / MOV / 3GP) — box type at bytes 4..8
  const boxType = buffer.subarray(4, 8).toString('ascii');
  if (['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(boxType)) {
    return 'video';
  }
  // WebM / Matroska EBML: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'video';
  }
  // MPEG PS/TS: 00 00 01 BA or 00 00 01 B3
  if (
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x01 &&
    (buffer[3] === 0xba || buffer[3] === 0xb3)
  ) {
    return 'video';
  }

  return null;
};

export const validateBufferMagicBytes = (buffer, { allowVideo = false } = {}) => {
  const kind = detectBufferMediaKind(buffer);
  if (kind === 'image') return true;
  if (allowVideo && kind === 'video') return true;
  return false;
};

export const validateFileMagicBytes = async (filePath, { allowVideo = false } = {}) => {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, 16, 0);
    return validateBufferMagicBytes(header.subarray(0, bytesRead), { allowVideo });
  } finally {
    await handle.close();
  }
};

export const uploadToCloudinary = (fileInput, folder, options = {}) => {
  return new Promise((resolve, reject) => {
    const { transformation, allowVideo = false, ...restOptions } = options;

    if (Buffer.isBuffer(fileInput)) {
      if (!validateBufferMagicBytes(fileInput, { allowVideo })) {
        return reject(new Error('Invalid file content signature.'));
      }
    }

    const uploadOptions = {
      folder,
      resource_type: 'image',
      transformation:
        transformation === undefined && restOptions.resource_type && restOptions.resource_type !== 'image'
          ? undefined
          : transformation || [
              { width: 1200, height: 1200, crop: 'limit' },
              { quality: 'auto:good' },
              { fetch_format: 'auto' },
            ],
      ...restOptions,
    };

    if (typeof fileInput === 'string') {
      validateFileMagicBytes(fileInput, { allowVideo })
        .then((valid) => {
          if (!valid) {
            return reject(new Error('Invalid file content signature.'));
          }
          cloudinary.uploader.upload(fileInput, uploadOptions, (error, result) => {
            if (error) reject(error);
            else resolve(result);
          });
        })
        .catch(reject);
      return;
    }

    const uploadStream = cloudinary.uploader.upload_stream(
      uploadOptions,
      (error, result) => {
        if (error) reject(error);
        else resolve(result);
      }
    );

    Readable.from(fileInput).pipe(uploadStream);
  });
};

export const deleteFromCloudinary = async (publicId, resourceType = 'image') => {
  if (!publicId || typeof publicId !== 'string' || publicId.includes('..')) {
    return null;
  }
  try {
    return await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType || 'image',
    });
  } catch (error) {
    throw new Error(`Failed to delete media from Cloudinary: ${error.message}`);
  }
};

/**
 * Parses and validates a strict HTTPS Cloudinary asset URL, returning
 * `{ cloudName, resourceType, publicId }` or `null` if invalid/untrusted.
 */
export const parseCloudinaryAssetUrl = (
  url,
  { allowedResourceTypes = ['image'], expectedCloudName = process.env.CLOUDINARY_CLOUD_NAME } = {}
) => {
  if (!url || typeof url !== 'string' || url.length > 2048) return null;
  // Check raw URL BEFORE WHATWG URL normalization collapses '../' segments
  if (/(?:^|[\\/])\.{1,2}(?:[\\/]|$)|%2e|%5c|\0/i.test(url)) return null;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
    return null;
  }
  if (parsed.username || parsed.password || parsed.port) {
    return null;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (decodedPath.includes('..') || decodedPath.includes('\\') || decodedPath.includes('\0')) {
    return null;
  }

  const parts = decodedPath.split('/').filter(Boolean);
  // Expected: /<cloud_name>/<resource_type>/upload/[s--sig--/][transforms/][v1234/]<public_id>.<ext>
  if (parts.length < 4) return null;

  const [cloudName, resourceType, deliveryType, ...rest] = parts;
  if (expectedCloudName && cloudName !== expectedCloudName) {
    return null;
  }
  if (!allowedResourceTypes.includes(resourceType)) {
    return null;
  }
  if (deliveryType !== 'upload') {
    return null;
  }

  // Locate version segment `v<digits>` if present; otherwise skip any transformation segments containing commas/colons
  let startIdx = 0;
  const versionIdx = rest.findIndex((seg) => /^v\d+$/.test(seg));
  if (versionIdx !== -1) {
    startIdx = versionIdx + 1;
  } else {
    while (
      startIdx < rest.length - 1 &&
      (/^s--/.test(rest[startIdx]) || rest[startIdx].includes(',') || /^[a-z]{1,3}_/.test(rest[startIdx]))
    ) {
      startIdx++;
    }
  }

  const publicIdSegments = rest.slice(startIdx);
  if (publicIdSegments.length === 0) return null;

  const publicId = publicIdSegments.join('/').replace(/\.[^/.]+$/, '');
  if (!publicId || publicId.includes('..') || publicId.startsWith('/')) {
    return null;
  }

  return { cloudName, resourceType, publicId };
};

export const extractPublicId = (url) => {
  const parsed = parseCloudinaryAssetUrl(url, {
    allowedResourceTypes: ['image', 'video'],
    expectedCloudName: process.env.CLOUDINARY_CLOUD_NAME || undefined,
  });
  return parsed ? parsed.publicId : null;
};

export const isOwnedCloudinaryAsset = (url, allowedPrefixes = [], options = {}) => {
  if (!Array.isArray(allowedPrefixes) || allowedPrefixes.length === 0) return false;
  const parsed = parseCloudinaryAssetUrl(url, options);
  if (!parsed) return false;

  return allowedPrefixes.some((prefix) => {
    if (!prefix || typeof prefix !== 'string') return false;
    const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
    return parsed.publicId.startsWith(normalizedPrefix);
  });
};

export const safeDeleteCloudinaryUrl = async (url, allowedPrefixes = [], resourceType = 'image') => {
  const allowedResourceTypes = resourceType === 'video' ? ['video', 'image'] : ['image', 'video'];
  if (!isOwnedCloudinaryAsset(url, allowedPrefixes, { allowedResourceTypes })) {
    return false;
  }
  const parsed = parseCloudinaryAssetUrl(url, { allowedResourceTypes });
  if (!parsed) return false;
  await deleteFromCloudinary(parsed.publicId, parsed.resourceType || resourceType);
  return true;
};

export const uploadMultipleToCloudinary = async (fileBuffers, folder) => {
  return Promise.all(fileBuffers.map((buf) => uploadToCloudinary(buf, folder)));
};

export const sanitizeFolderName = (name) => {
  if (!name) return 'unknown';
  const cleaned = String(name)
    .toLowerCase()
    .replace(/@/g, '_at_')
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[-_]+|[-_]+$/g, '');
  return cleaned || 'unknown';
};

export default {
  detectBufferMediaKind,
  validateBufferMagicBytes,
  validateFileMagicBytes,
  uploadToCloudinary,
  deleteFromCloudinary,
  parseCloudinaryAssetUrl,
  extractPublicId,
  isOwnedCloudinaryAsset,
  safeDeleteCloudinaryUrl,
  uploadMultipleToCloudinary,
  sanitizeFolderName,
};
