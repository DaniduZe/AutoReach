import { Router } from 'express';
import {
  fetchSettings,
  saveSettings,
  listEmailLogs
} from '../controllers/settings.controller.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

router.get('/', verifyToken, fetchSettings);
router.put('/', verifyToken, requireAdmin, saveSettings);
router.get('/logs', verifyToken, listEmailLogs);

export default router;
