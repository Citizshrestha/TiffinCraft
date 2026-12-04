import fs from 'fs';
import {
  uploadToCloudinary,
  safeDeleteCloudinaryUrl,
  sanitizeFolderName
} from '../services/uploadService.js';
import db from '../config/db.js';

/**
 * POST /api/upload/meal-image
 * Generic meal image upload — uses the authenticated user's ID as the cook folder.
 */
export const uploadMealImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No image file provided.' });
    }

    const cookId = req.user.id;
    const folder = `tiffincraft/meals/${cookId}`;

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      transformation: [
        { width: 800, height: 600, crop: 'fill', gravity: 'auto' },
        { quality: 'auto:good' },
        { fetch_format: 'auto' },
      ],
    });

    return res.status(200).json({
      success: true,
      message: 'Image uploaded successfully.',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
        format: result.format,
      },
    });
  } catch (error) {
    console.error('uploadMealImage (uploadController) error:', error);
    if (error.message === 'Invalid file content signature.') {
      return res.status(400).json({ success: false, message: 'Invalid image file.' });
    }
    return res.status(500).json({ success: false, message: 'Failed to upload image.' });
  }
};

/**
 * POST /api/upload/profile-image
 * Generic profile image upload — scoped to tiffincraft/profiles/<username>/
 */
export const uploadProfileImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No image file provided.' });
    }

    const userId = req.user.id;

    const [users] = await db.promise().query(
      'SELECT profile_image, full_name, email FROM users WHERE id = ?',
      [userId]
    );

    const username = sanitizeFolderName(users[0]?.full_name || users[0]?.email || String(userId));
    const folder = `tiffincraft/profiles/${username}`;

    if (users[0]?.profile_image) {
      await safeDeleteCloudinaryUrl(users[0].profile_image, [folder]).catch(() => {});
    }

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      transformation: [
        { width: 400, height: 400, crop: 'fill', gravity: 'face' },
        { quality: 'auto:good' },
        { fetch_format: 'auto' },
      ],
    });

    const imageUrl = result.secure_url;

    await db.promise().query('UPDATE users SET profile_image = ? WHERE id = ?', [imageUrl, userId]);

    return res.status(200).json({
      success: true,
      message: 'Profile image uploaded successfully.',
      data: {
        url: imageUrl,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
        format: result.format,
      },
    });
  } catch (error) {
    console.error('uploadProfileImage (uploadController) error:', error);
    if (error.message === 'Invalid file content signature.') {
      return res.status(400).json({ success: false, message: 'Invalid image file.' });
    }
    return res.status(500).json({ success: false, message: 'Failed to upload profile image.' });
  }
};

/**
 * POST /api/upload/document
 * Upload a payment screenshot proof.
 * Stored under tiffincraft/documents/<userId>/<purpose>/<referenceId>
 */
export const uploadDocument = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No document provided.' });
    }

    const userId = req.user.id;
    const role = req.user.role;
    const purpose = String(req.body.purpose || '').trim();
    const referenceId = Number(req.body.reference_id);

    if (!Number.isInteger(referenceId) || referenceId <= 0) {
      return res.status(400).json({ success: false, message: 'A valid reference_id is required.' });
    }

    const allowedPurpose =
      (role === 'customer' && ['order_payment', 'subscription_payment'].includes(purpose)) ||
      (role === 'cook' && purpose === 'commission_payment');
    if (!allowedPurpose) {
      return res.status(403).json({ success: false, message: 'This upload purpose is not allowed for your account.' });
    }

    let ownsReference = false;
    if (purpose === 'order_payment') {
      const [rows] = await db.promise().query(
        'SELECT id FROM orders WHERE id = ? AND customer_id = ? LIMIT 1',
        [referenceId, userId]
      );
      ownsReference = rows.length > 0;
    } else if (purpose === 'subscription_payment') {
      const [rows] = await db.promise().query(
        'SELECT id FROM subscriptions WHERE id = ? AND customer_id = ? LIMIT 1',
        [referenceId, userId]
      );
      ownsReference = rows.length > 0;
    } else if (purpose === 'commission_payment') {
      const [rows] = await db.promise().query(
        'SELECT id FROM commission_settlements WHERE id = ? AND cook_id = ? LIMIT 1',
        [referenceId, userId]
      );
      ownsReference = rows.length > 0;
    }

    if (!ownsReference) {
      return res.status(403).json({ success: false, message: 'That payment record does not belong to you.' });
    }

    const folder = `tiffincraft/documents/${userId}/${purpose}/${referenceId}`;

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      resource_type: 'image',
      transformation: [
        { width: 1600, height: 1600, crop: 'limit' },
        { quality: 'auto:good' },
      ],
    });

    return res.status(200).json({
      success: true,
      message: 'Document uploaded successfully.',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        format: result.format,
      },
    });
  } catch (error) {
    console.error('uploadDocument error:', error);
    if (error.message === 'Invalid file content signature.') {
      return res.status(400).json({ success: false, message: 'Invalid image file.' });
    }
    return res.status(500).json({ success: false, message: 'Failed to upload document.' });
  }
};

/**
 * POST /api/upload/chat-media
 * Upload a chat image/video to <role>/<username>/chats/images|videos.
 */
export const uploadChatMedia = async (req, res) => {
  const tempPath = req.file?.path;
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No media file provided.' });
    }

    const userId = req.user.id;
    const [users] = await db.promise().query(
      'SELECT full_name, email, role FROM users WHERE id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const user = users[0];
    const role = sanitizeFolderName(user.role || req.user.role || 'user');
    const username = sanitizeFolderName(user.full_name || user.email || String(userId));
    const isVideo = req.file.mimetype.startsWith('video/');
    const mediaFolder = isVideo ? 'videos' : 'images';
    const folder = `${role}/${username}/chats/${mediaFolder}`;

    const fileInput = tempPath || req.file.buffer;
    const result = await uploadToCloudinary(fileInput, folder, {
      allowVideo: isVideo,
      resource_type: isVideo ? 'video' : 'image',
      transformation: isVideo
        ? undefined
        : [
            { width: 1200, height: 1200, crop: 'limit' },
            { quality: 'auto:good' },
            { fetch_format: 'auto' },
          ],
    });

    return res.status(200).json({
      success: true,
      message: 'Chat media uploaded successfully.',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
        format: result.format,
        resourceType: result.resource_type,
      },
    });
  } catch (error) {
    console.error('uploadChatMedia error:', error);
    if (error.message === 'Invalid file content signature.') {
      return res.status(400).json({ success: false, message: 'Invalid media file.' });
    }
    return res.status(500).json({
      success: false,
      message: 'Failed to upload chat media.',
    });
  } finally {
    if (tempPath) {
      await fs.promises.unlink(tempPath).catch(() => {});
    }
  }
};

const QR_TYPE_LABELS = { esewa: 'Esewa', khalti: 'Khalti', bank: 'Bank' };
const QR_TYPE_DB_KEYS = { esewa: 'esewa_qr_url', khalti: 'khalti_qr_url', bank: 'bank_qr_url' };

export const uploadBankQr = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No QR image provided.' });
    }

    const qrType = (req.body.qrType || '').toLowerCase();
    if (!QR_TYPE_LABELS[qrType]) {
      return res.status(400).json({ success: false, message: 'qrType must be one of: esewa, khalti, bank.' });
    }

    const isAdmin = req.user.role === 'admin';
    let folderName, existingBankDetailsJson;

    if (isAdmin) {
      const [[settings]] = await db.promise().query(
        'SELECT bank_details FROM platform_settings WHERE id = 1'
      );
      folderName = 'Platform';
      existingBankDetailsJson = settings ? settings.bank_details : null;
    } else {
      const userId = req.user.id;
      const [profiles] = await db.promise().query(
        'SELECT cp.kitchen_name, cp.bank_details, u.full_name FROM cook_profiles cp ' +
        'JOIN users u ON u.id = cp.user_id WHERE cp.user_id = ?',
        [userId]
      );

      if (profiles.length === 0) {
        return res.status(404).json({ success: false, message: 'Cook profile not found.' });
      }

      folderName = sanitizeFolderName(profiles[0].kitchen_name || profiles[0].full_name || String(userId))
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
      existingBankDetailsJson = profiles[0].bank_details;
    }

    const folder = isAdmin
      ? `admin/Platform/Bank Details/${QR_TYPE_LABELS[qrType]}`
      : `cook/${folderName}/Bank Details/${QR_TYPE_LABELS[qrType]}`;

    try {
      const existing = existingBankDetailsJson ? JSON.parse(existingBankDetailsJson) : null;
      const oldUrl = existing ? existing[QR_TYPE_DB_KEYS[qrType]] : null;
      if (oldUrl) {
        await safeDeleteCloudinaryUrl(oldUrl, [folder]).catch(() => {});
      }
    } catch (_) {
      // Malformed/legacy bank_details JSON — nothing to clean up, continue.
    }

    const result = await uploadToCloudinary(req.file.buffer, folder, {
      transformation: [
        { width: 1000, height: 1000, crop: 'limit' },
        { quality: 'auto:good' },
        { fetch_format: 'auto' },
      ],
    });

    return res.status(200).json({
      success: true,
      message: 'QR code uploaded successfully.',
      data: {
        url: result.secure_url,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
        format: result.format,
      },
    });
  } catch (error) {
    console.error('uploadBankQr error:', error);
    if (error.message === 'Invalid file content signature.') {
      return res.status(400).json({ success: false, message: 'Invalid QR image file.' });
    }
    return res.status(500).json({ success: false, message: 'Failed to upload QR code.' });
  }
};

export default { uploadMealImage, uploadProfileImage, uploadDocument, uploadChatMedia, uploadBankQr };
