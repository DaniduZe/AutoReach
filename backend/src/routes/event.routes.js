import { Router } from 'express';
import {
  listEvents,
  getEvent,
  createEvent,
  updateEvent,
  removeEvent,
  checkEventManualSend,
  manualSendEvent
} from '../controllers/event.controller.js';
import { upload, verifyUploadedFlyer } from '../middleware/upload.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

router.get('/', verifyToken, listEvents);
router.get('/:id', verifyToken, getEvent);

router.post('/', verifyToken, requireAdmin, upload.single('flyer'), verifyUploadedFlyer, createEvent);
router.put('/:id', verifyToken, requireAdmin, upload.single('flyer'), verifyUploadedFlyer, updateEvent);
router.delete('/:id', verifyToken, requireAdmin, removeEvent);
router.get('/:id/send-check', verifyToken, requireAdmin, checkEventManualSend);
router.post('/:id/manual-send', verifyToken, requireAdmin, manualSendEvent);

export default router;
