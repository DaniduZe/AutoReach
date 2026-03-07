import { Router } from 'express';
import { listUsers, getUser, createUser, updateUser, removeUser } from '../controllers/user.controller.js';
import { upload } from '../middleware/upload.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

// Read: any authenticated user
router.get('/', verifyToken, listUsers);
router.get('/:id', verifyToken, getUser);

// Write: admin only
router.post('/', verifyToken, requireAdmin, upload.single('picture'), createUser);
router.put('/:id', verifyToken, requireAdmin, upload.single('picture'), updateUser);
router.delete('/:id', verifyToken, requireAdmin, removeUser);

export default router;
