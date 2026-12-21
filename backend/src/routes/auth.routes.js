import { Router } from 'express';
import { login, logout, me } from '../controllers/auth.controller.js';
import { loginRateLimiter, verifyToken } from '../middleware/auth.js';

const router = Router();

router.post('/login', loginRateLimiter, login);
router.get('/me', verifyToken, me);
router.post('/logout', logout);

export default router;
