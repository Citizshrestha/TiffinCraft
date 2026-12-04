import multer from 'multer';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

// Memory storage for small image uploads (capped at 5 MB)
const imageMemoryStorage = multer.memoryStorage();

// Disk storage in OS temp dir for chat media (up to 25 MB) so concurrent video
// uploads never buffer large payloads into Node.js heap memory.
const chatDiskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
    cb(null, `tc-chat-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  }
});

const fileFilter = (_req, file, cb) => {
  const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];

  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only JPEG, PNG, GIF, and WebP images are allowed.'), false);
  }
};

const upload = multer({
  storage: imageMemoryStorage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
    files: 10
  }
});

const chatMediaFileFilter = (_req, file, cb) => {
  const allowedMimeTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp',
    'video/mp4',
    'video/mpeg',
    'video/quicktime',
    'video/webm',
    'video/x-matroska',
    'video/3gpp'
  ];

  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only images and videos are allowed.'), false);
  }
};

const CHAT_MEDIA_MAX_MB = 25;

const chatMediaUpload = multer({
  storage: chatDiskStorage,
  fileFilter: chatMediaFileFilter,
  limits: {
    fileSize: CHAT_MEDIA_MAX_MB * 1024 * 1024,
    files: 1
  }
});

export const uploadSingle = (fieldName) => upload.single(fieldName);
export const uploadMultiple = (fieldName, maxCount = 10) => upload.array(fieldName, maxCount);
export const uploadFields = (fields) => upload.fields(fields);
export const uploadChatMediaSingle = (fieldName) => chatMediaUpload.single(fieldName);

export const handleUploadError = (error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      const isChatMedia = req.originalUrl?.includes('/chat-media');
      return res.status(400).json({
        success: false,
        message: `File size too large. Maximum size is ${isChatMedia ? CHAT_MEDIA_MAX_MB : 5}MB.`
      });
    }
    if (error.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({
        success: false,
        message: 'Too many files uploaded.'
      });
    }
    return res.status(400).json({
      success: false,
      message: `Upload error: ${error.message}`
    });
  }

  if (error) {
    return res.status(400).json({
      success: false,
      message: error.message
    });
  }

  next();
};

export default {
  uploadSingle,
  uploadMultiple,
  uploadFields,
  uploadChatMediaSingle,
  handleUploadError
};
