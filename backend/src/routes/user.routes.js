import { Router } from 'express';
import {
  listUsers,
  getUser,
  createUser,
  updateUser,
  removeUser,
  checkBirthdayManualSend,
  manualSendBirthdayEmail
} from '../controllers/user.controller.js';
import { upload, verifyUploadedFlyer } from '../middleware/upload.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

// Read: any authenticated user
router.get('/', verifyToken, listUsers);
router.get('/:id', verifyToken, getUser);

// Write & manual send: admin only
router.post('/', verifyToken, requireAdmin, upload.single('flyer'), verifyUploadedFlyer, createUser);
router.put('/:id', verifyToken, requireAdmin, upload.single('flyer'), verifyUploadedFlyer, updateUser);
router.delete('/:id', verifyToken, requireAdmin, removeUser);
router.get('/:id/send-check', verifyToken, requireAdmin, checkBirthdayManualSend);
router.post('/:id/manual-send', verifyToken, requireAdmin, manualSendBirthdayEmail);

export default router;
